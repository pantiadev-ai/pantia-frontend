-- 0046 店舗の発送の連絡から追跡番号を無くす・店舗の登録の項目を減らす・キャストのメッセージの受付を既定で ON にする（2026-12-30 先方の依頼）
--   1. 発送の連絡: 店のキャストの注文を店舗が操作しているときだけ、追跡番号なしで発送を連絡できる（orders.tracking_no は null）。
--      ふつうの出品者と運営のキャラは今までどおり必須。形の違う番号は、店舗でも断る
--   2. 代理配送の到着: 追跡番号が無い荷物は「一緒に発送を連絡した物」（同じ shipped_at）だけを同じ荷物とみる
--   3. 店舗の登録: 代表者名（rep_name）と振込先の名義（payee_name）を必須から外す。列と、今ある店の値は残す（新しい店は空文字）
--   4. メッセージの受付: キャストを作ったときに ON。今あるキャストの OFF は、前の既定のままとみて ON にする（利用中のキャストだけ。監査ログ shop.cast_messages_on に残す）
--   5. お知らせ・台帳の文: 店の人を指す「キャラ」を「キャスト」に
-- 行・列・表は消さない。流し直しても同じ結果になる。画面の配備より先に流す（新しい画面は、代表者名・名義・追跡番号を空で送る）

-- -----------------------------------------------------------------------------
-- 1. 発送の連絡（店舗のキャストの注文だけ、追跡番号なしを許す）
-- -----------------------------------------------------------------------------
-- 今の利用者が、承認済みの店として、自分の店のキャスト p_seller の注文を扱っているか（追跡番号を空にできるのはこのときだけ）。
-- acts_for は使わない（本人や、店でない仕組みで代わりに操作する人まで通さないため）
create or replace function public.ship_tracking_optional(p_seller uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select public.shop_ok((select auth.uid()))
     and exists (select 1 from public.shop_casts c where c.cast_id = p_seller and c.shop_id = (select auth.uid()));
$$;
revoke all on function public.ship_tracking_optional(uuid) from public, anon, authenticated;

-- 発送の連絡（0042 の ship_order のまま。追跡番号の確かめと、購入者へのメッセージの文だけを直した）
create or replace function public.ship_order(p_order uuid, p_carrier text, p_tracking text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid      uuid := (select auth.uid());
  v_o        public.orders;
  v_tracking text := nullif(upper(btrim(coalesce(p_tracking, ''))), '');
  v_carrier  text := case p_carrier when 'yamato' then 'ヤマト運輸' when 'sagawa' then '佐川急便'
                                    when 'japanpost' then '日本郵便' else 'その他' end;
begin
  if not exists (select 1 from public.profiles p where p.id = v_uid and p.status = 'active') then
    raise exception 'pantia:not_allowed' using errcode = '42501';
  end if;
  if p_carrier is null or p_carrier not in ('yamato', 'sagawa', 'japanpost', 'other') or v_tracking !~ '^[0-9A-Z-]{4,30}$' then
    raise exception 'pantia:bad_tracking' using errcode = '22023';
  end if;
  -- 追跡番号なしは、店舗が自分の店のキャストの注文を発送するときだけ
  if v_tracking is null
     and not exists (select 1 from public.orders o where o.id = p_order and public.ship_tracking_optional(o.seller_id)) then
    raise exception 'pantia:bad_tracking' using errcode = '22023';
  end if;
  update public.orders as o set status = 'shipped', shipped_at = now(), carrier = p_carrier, tracking_no = v_tracking
  where o.id = p_order and o.category <> 'media' and public.acts_for(o.seller_id) and public.seller_active(o.seller_id) and o.status in ('paid', 'preparing')
  returning o.* into v_o;
  if not found then
    raise exception 'pantia:bad_state';
  end if;
  perform public.post_system_message(v_o.seller_id, v_o.buyer_id, 'shipping',
    '発送完了しました📦 ' || v_carrier
      || case when v_tracking is not null then ' 追跡番号：' || v_tracking
              when v_o.anonymous then ''
              else '　追跡番号は出品した店舗が管理しています。届かないときは、このメッセージでお問い合わせください。' end
      || case when v_o.anonymous then '　代理配送のため、荷物はいったん運営に届き、運営からお届け先へ発送します（差出人は「代行センター」）。運営から発送したら、追跡番号をお知らせします。' else '' end,
    v_o.id, v_o.listing_id);
  perform public.notify(v_o.buyer_id, 'order', '商品が発送されました', '注文 #' || v_o.order_no || '　' || v_o.title,
    '/orders/' || v_o.id::text);
  if v_o.seller_id <> v_uid then
    perform public.audit(v_uid, 'shop.order_ship', 'order', v_o.id::text,
      jsonb_build_object('order_no', v_o.order_no, 'seller', v_o.seller_id, 'carrier', p_carrier));
  end if;
end;
$$;
revoke all on function public.ship_order(uuid, text, text) from public, anon;
grant execute on function public.ship_order(uuid, text, text) to authenticated;

-- 箱でまとめて発送を連絡する（0040 のまま。追跡番号なしの確かめだけ足した。1件ずつの確かめは ship_order がする）
create or replace function public.ship_shipment(p_order uuid, p_carrier text, p_tracking text)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_box    uuid;
  v_seller uuid;
  v_id     uuid;
  v_n      integer := 0;
  v_track  text := nullif(upper(btrim(coalesce(p_tracking, ''))), '');
begin
  if p_carrier is null or p_carrier not in ('yamato', 'sagawa', 'japanpost', 'other')
     or v_track !~ '^[0-9A-Z-]{4,30}$'
     or (v_track is null
         and not exists (select 1 from public.orders o where o.id = p_order and public.ship_tracking_optional(o.seller_id))) then
    raise exception 'pantia:bad_tracking' using errcode = '22023';
  end if;
  select o.shipment_id, o.seller_id into v_box, v_seller from public.orders o where o.id = p_order and public.acts_for(o.seller_id);
  for v_id in
    select o.id from public.orders o
    where v_box is not null and o.shipment_id = v_box and o.seller_id = v_seller and o.status in ('paid', 'preparing')
    order by o.created_at, o.order_no
    for update
  loop
    perform public.ship_order(v_id, p_carrier, v_track);
    v_n := v_n + 1;
  end loop;
  if v_n = 0 then
    raise exception 'pantia:bad_state';
  end if;
  return v_n;
end;
$$;
revoke all on function public.ship_shipment(uuid, text, text) from public, anon;
grant execute on function public.ship_shipment(uuid, text, text) to authenticated;

-- -----------------------------------------------------------------------------
-- 2. 代理配送の到着（追跡番号が無い店舗の荷物を取り違えない）
-- -----------------------------------------------------------------------------
-- 0036 のまま。追跡番号が無い注文は、同じ発送の連絡（ship_shipment は1回で全部の shipped_at が同じ時刻になる）の物だけをまとめる。
-- 別々に連絡した注文は別の荷物とみて、1つずつ到着を登録する
create or replace function public.admin_proxy_arrived(p_admin uuid, p_order uuid, p_note text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_note text := btrim(replace(coalesce(p_note, ''), E'\r\n', E'\n'), E' \t\r\n　');
  v_o    public.orders;   -- 到着を登録する注文
  v_x    public.orders;   -- 同じ荷物で届いた注文
  v_box  uuid;
  v_nos  bigint[] := '{}';
  v_n    integer := 0;
begin
  perform public.assert_admin(p_admin);
  if char_length(v_note) > 500 or v_note ~ '[\x01-\x09\x0b-\x1f\x7f]' then
    raise exception 'pantia:bad_note' using errcode = '22023';
  end if;
  select o.shipment_id into v_box from public.orders o where o.id = p_order;
  if not found then
    raise exception 'pantia:not_proxy' using errcode = '22023';
  end if;
  perform 1 from public.orders o where o.shipment_id = v_box order by o.created_at, o.order_no for update;
  select * into v_o from public.orders o where o.id = p_order;
  if not v_o.anonymous then
    raise exception 'pantia:not_proxy' using errcode = '22023';
  end if;
  if v_o.status <> 'shipped'
     or exists (select 1 from public.proxy_reships r where r.order_id = p_order and r.arrived_at is not null) then
    raise exception 'pantia:bad_state';
  end if;
  for v_x in
    select o.* from public.orders o
    where o.shipment_id = v_box and o.anonymous and o.status = 'shipped'
      and o.carrier is not distinct from v_o.carrier and o.tracking_no is not distinct from v_o.tracking_no
      and (v_o.tracking_no is not null or o.shipped_at is not distinct from v_o.shipped_at)
      and not exists (select 1 from public.proxy_reships r where r.order_id = o.id and r.arrived_at is not null)
    order by o.order_no
  loop
    insert into public.proxy_reships (order_id, buyer_id, shipment_id, arrived_at, arrived_by, check_note)
    values (v_x.id, v_x.buyer_id, v_x.shipment_id, now(), p_admin, v_note)
    on conflict (order_id) do update
      set arrived_at = excluded.arrived_at, arrived_by = excluded.arrived_by, check_note = excluded.check_note;
    perform public.audit(p_admin, 'order.proxy_arrived', 'order', v_x.id::text,
      jsonb_build_object('order_no', v_x.order_no, 'note', v_note));
    v_nos := v_nos || v_x.order_no;
    v_n := v_n + 1;
  end loop;
  return jsonb_build_object('count', v_n, 'order_nos', to_jsonb(v_nos));
end;
$$;
revoke all on function public.admin_proxy_arrived(uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.admin_proxy_arrived(uuid, uuid, text) to service_role;

-- -----------------------------------------------------------------------------
-- 3. 店舗の登録（代表者名と振込先の名義を必須から外す）
-- -----------------------------------------------------------------------------
-- 空文字を許す（長さの上限と制御文字の決まりは同じ。今ある店の値はそのまま）
alter table public.shops drop constraint if exists shops_rep_name_check;
alter table public.shops add constraint shops_rep_name_check check (char_length(rep_name) <= 40 and rep_name !~ '[[:cntrl:]]');
alter table public.shops drop constraint if exists shops_payee_name_check;
alter table public.shops add constraint shops_payee_name_check check (char_length(payee_name) <= 60 and payee_name !~ '[[:cntrl:]]');

-- 入力の形（0037 のまま。rep_name・payee_name は無くても空でもよい。無ければ空文字）
create or replace function public.shop_clean_info(p_info jsonb, p_partial boolean)
returns jsonb
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_out jsonb := '{}'::jsonb;
  v_key text;
  v_val text;
begin
  if p_info is null or jsonb_typeof(p_info) <> 'object' then
    raise exception 'pantia:bad_request' using errcode = '22023';
  end if;
  for v_key in select jsonb_object_keys(p_info) loop
    if v_key not in ('name', 'rep_name', 'address', 'phone', 'email', 'payee_name') then
      raise exception 'pantia:bad_request' using errcode = '22023';
    end if;
  end loop;
  foreach v_key in array array['name', 'rep_name', 'address', 'phone', 'email', 'payee_name'] loop
    if not (p_info ? v_key) then
      if p_partial then
        continue;
      end if;
      if v_key in ('rep_name', 'payee_name') then
        v_out := v_out || jsonb_build_object(v_key, '');
        continue;
      end if;
      raise exception 'pantia:bad_request' using errcode = '22023';
    end if;
    if jsonb_typeof(p_info -> v_key) <> 'string' then
      raise exception 'pantia:bad_request' using errcode = '22023';
    end if;
    v_val := btrim(regexp_replace(p_info ->> v_key, '[[:cntrl:]]', ' ', 'g'), ' 　');
    if v_key = 'phone' then
      v_val := regexp_replace(v_val, '[- 　]', '', 'g');
      if v_val !~ '^0[0-9]{9,10}$' then
        raise exception 'pantia:bad_request' using errcode = '22023';
      end if;
    elsif v_key = 'email' then
      v_val := lower(v_val);
      if char_length(v_val) > 254 or v_val !~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$' then
        raise exception 'pantia:bad_request' using errcode = '22023';
      end if;
    elsif (char_length(v_val) < 1 and v_key not in ('rep_name', 'payee_name'))
       or char_length(v_val) > (case v_key when 'rep_name' then 40 when 'address' then 200 else 60 end) then
      raise exception 'pantia:bad_request' using errcode = '22023';
    end if;
    v_out := v_out || jsonb_build_object(v_key, v_val);
  end loop;
  return v_out;
end;
$$;
revoke all on function public.shop_clean_info(jsonb, boolean) from public, anon, authenticated;

-- 申込み（0037 のまま。申し込み直しで代表者名・名義が空なら、前に入れた値を残す）
create or replace function public.shop_apply(p_name text, p_rep text, p_address text, p_phone text, p_email text, p_payee text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid    uuid := (select auth.uid());
  v_info   jsonb;
  v_status text;
begin
  if v_uid is null then
    raise exception 'pantia:not_allowed' using errcode = '42501';
  end if;
  v_info := public.shop_clean_info(jsonb_build_object('name', coalesce(p_name, ''), 'rep_name', coalesce(p_rep, ''),
    'address', coalesce(p_address, ''), 'phone', coalesce(p_phone, ''), 'email', coalesce(p_email, ''), 'payee_name', coalesce(p_payee, '')), false);
  perform 1 from public.profiles p where p.id = v_uid and p.status = 'active' for update;
  -- キャラ・管理者・運営のキャラは店舗になれない（管理者のアカウントを店舗にすると、ほかの管理者がログインのメールを替えられてしまう）
  if not found
     or exists (select 1 from public.shop_casts c where c.cast_id = v_uid)
     or exists (select 1 from public.admin_users a where a.user_id = v_uid)
     or exists (select 1 from public.character_accounts ch where ch.user_id = v_uid) then
    raise exception 'pantia:bad_state';
  end if;
  select s.status into v_status from public.shops s where s.user_id = v_uid for update;
  if found then
    if v_status in ('pending', 'approved') then
      raise exception 'pantia:bad_state';
    end if;
    update public.shops set
      name = v_info ->> 'name', rep_name = coalesce(nullif(v_info ->> 'rep_name', ''), rep_name), address = v_info ->> 'address',
      phone = v_info ->> 'phone', email = v_info ->> 'email',
      payee_name = coalesce(nullif(v_info ->> 'payee_name', ''), payee_name),
      status = 'pending', review_note = null, applied_at = now(), decided_at = null, decided_by = null
    where user_id = v_uid;
  else
    insert into public.shops (user_id, name, rep_name, address, phone, email, payee_name)
    values (v_uid, v_info ->> 'name', v_info ->> 'rep_name', v_info ->> 'address', v_info ->> 'phone', v_info ->> 'email', v_info ->> 'payee_name');
  end if;
  perform public.audit(v_uid, 'shop.apply', 'shop', v_uid::text, jsonb_build_object('name', v_info ->> 'name', 'again', v_status is not null));
end;
$$;
revoke all on function public.shop_apply(text, text, text, text, text, text) from public, anon;
grant execute on function public.shop_apply(text, text, text, text, text, text) to authenticated;

-- -----------------------------------------------------------------------------
-- 4. メッセージの受付（キャストを作ったときに ON）
-- -----------------------------------------------------------------------------
-- 0037 は「店舗がキャストの会話を読めない」ので OFF で作っていた。0040 で店舗が読んで返事をできるようになったので、止める理由は無い。
-- 今あるキャストの OFF は、その前の既定のままとみて ON にする（利用中のキャストだけ。運営のキャラとふつうの出品者には触らない）。
-- 流し直したときに、店舗があとから自分で OFF にした物を戻さないように、前の版の shop_create_cast が入っているときだけ動かす
do $$
declare
  v_c record;
begin
  if exists (select 1 from pg_proc p where p.oid = to_regprocedure('public.shop_create_cast(uuid,uuid,date,text,text)')
               and p.prosrc like '%accept_messages = false%') then
    for v_c in
      update public.profiles p set accept_messages = true
      from public.shop_casts c
      where c.cast_id = p.id and p.status = 'active' and not p.accept_messages
      returning p.id, c.shop_id
    loop
      perform public.audit(null, 'shop.cast_messages_on', 'user', v_c.id::text,
        jsonb_build_object('shop_id', v_c.shop_id, 'reason', 'migration_0046'));
    end loop;
  end if;
end;
$$;

-- キャストを結ぶ（0037 のまま。メッセージの受付だけを ON に）
create or replace function public.shop_create_cast(p_shop uuid, p_user uuid, p_checked_on date, p_method text, p_note text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_note  text := btrim(regexp_replace(coalesce(p_note, ''), '[[:cntrl:]]', ' ', 'g'), ' 　');
  v_today date := (now() at time zone 'Asia/Tokyo')::date;
begin
  if p_shop is null or p_user is null or p_user = p_shop then
    raise exception 'pantia:bad_request' using errcode = '22023';
  end if;
  if not public.shop_ok(p_shop) then
    raise exception 'pantia:shop_not_approved' using errcode = '42501';
  end if;
  if p_checked_on is null or p_checked_on > v_today or p_checked_on < v_today - 3650
     or coalesce(p_method, '') not in ('in_person_id', 'id_copy', 'other')
     or char_length(v_note) > 200
     or (p_method = 'other' and v_note = '') then
    raise exception 'pantia:bad_request' using errcode = '22023';
  end if;
  perform 1 from public.profiles where id = p_user for update;
  -- サーバーがこの店のために作ったアカウント（app_metadata はサーバーだけが書ける）で、作ったばかり・未ログイン・ほかの印が無い物だけ
  if not public.shop_fresh_seller(p_user)
     or not exists (select 1 from auth.users u where u.id = p_user and u.raw_app_meta_data ->> 'pantia_shop' = p_shop::text) then
    raise exception 'pantia:bad_state';
  end if;
  insert into public.shop_casts (cast_id, shop_id, checked_on, check_method, check_note, checked_by)
  values (p_user, p_shop, p_checked_on, p_method, v_note, p_shop);
  -- 店舗が確かめた記録をもって KYC を済みにする。キャスト宛てのメッセージは店舗が読んで返事をするので、受け付ける（0040）
  update public.profiles set kyc_status = 'approved', accept_messages = true where id = p_user;
  perform public.audit(p_shop, 'kyc.shop_confirm', 'user', p_user::text,
    jsonb_build_object('from', 'unsubmitted', 'checked_on', p_checked_on, 'method', p_method));
  perform public.audit(p_shop, 'shop.cast_create', 'user', p_user::text, jsonb_build_object('shop_id', p_shop));
end;
$$;
revoke all on function public.shop_create_cast(uuid, uuid, date, text, text) from public, anon, authenticated;
grant execute on function public.shop_create_cast(uuid, uuid, date, text, text) to service_role;

-- -----------------------------------------------------------------------------
-- 5. お知らせ・台帳の文（店の人は「キャスト」）
-- -----------------------------------------------------------------------------
-- 承認（0037 のまま。お知らせの文だけ）
create or replace function public.admin_approve_shop(p_admin uuid, p_shop uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_s public.shops;
  v_p public.profiles;
begin
  perform public.assert_admin(p_admin);
  if p_shop is null or p_shop = p_admin then
    raise exception 'pantia:bad_request' using errcode = '22023';
  end if;
  select * into v_s from public.shops where user_id = p_shop for update;
  if not found or v_s.status not in ('pending', 'revoked') then
    raise exception 'pantia:bad_state';
  end if;
  select * into v_p from public.profiles where id = p_shop for update;
  if not found or v_p.status <> 'active'
     or exists (select 1 from public.shop_casts c where c.cast_id = p_shop)
     or exists (select 1 from public.admin_users a where a.user_id = p_shop)
     or exists (select 1 from public.character_accounts ch where ch.user_id = p_shop) then
    raise exception 'pantia:bad_state';
  end if;
  -- 購入者を出品者にするときは、ロールの変更（admin_role_change_decide）と同じく、進行中の注文があれば断る
  if v_p.role = 'buyer'
     and exists (select 1 from public.orders o where o.buyer_id = p_shop and o.status in ('pending', 'paid', 'preparing', 'shipped')) then
    raise exception 'pantia:open_orders';
  end if;
  -- 店舗は出品者として口座を持ち、入金を受ける（購入者で申し込んだ人は出品者にする）
  update public.profiles set role = 'seller', is_shop = true where id = p_shop;
  update public.shops set status = 'approved', decided_at = now(), decided_by = p_admin, review_note = null where user_id = p_shop;
  perform public.audit(p_admin, 'shop.approve', 'shop', p_shop::text,
    jsonb_build_object('from_role', v_p.role, 'from_status', v_s.status, 'cast_limit', v_s.cast_limit));
  perform public.notify(p_shop, 'system', '店舗プランの申込みが承認されました', '店舗の管理画面から、キャストを登録できます。', '/shop');
end;
$$;
revoke all on function public.admin_approve_shop(uuid, uuid) from public, anon, authenticated;
grant execute on function public.admin_approve_shop(uuid, uuid) to service_role;

-- 店舗の一括の振込申請（0040 のまま。台帳の説明の文だけ。前に書いた行の文は変えない）
create or replace function public.shop_request_payout(p_amount integer)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid     uuid := (select auth.uid());
  v_set     public.site_settings;
  v_bank    public.bank_accounts;
  v_cast    record;
  v_bal     integer;
  v_sum     integer := 0;
  v_n       integer := 0;
  v_balance integer;
  v_id      uuid := gen_random_uuid();
  v_shop    public.shops;
begin
  if v_uid is null or not public.shop_ok(v_uid)
     or not exists (select 1 from public.profiles p where p.id = v_uid and p.role = 'seller' and p.status = 'active') then
    raise exception 'pantia:not_allowed' using errcode = '42501';
  end if;
  -- 同じ店の申請を1本ずつ通す（request_payout と同じ鍵）
  perform pg_advisory_xact_lock(hashtext('pantia.payout:' || v_uid::text));
  -- 店の行を押さえてから、承認済みかをもう一度見る（鍵を待つ間に取り消し・申し込み直しが済んでいたら断る）。
  -- 申請に残す店名と名義も、押さえたこの行の物。押さえている間は、取り消し・申し込み直し・承認の書き換えは待つ（for share）。
  -- 鍵の順は「申請の鍵 → 店の行」。取り消し・承認・申込み・キャラの上限の確かめは店の行だけを取るので、輪にならない（再点検 #49 の2回目）
  select * into v_shop from public.shops where user_id = v_uid for share;
  if not found or v_shop.status <> 'approved' or not public.shop_ok(v_uid) then
    raise exception 'pantia:not_allowed' using errcode = '42501';
  end if;
  select * into v_set from public.site_settings where id;
  select * into v_bank from public.bank_accounts where user_id = v_uid;
  if not found then
    raise exception 'pantia:no_bank';
  end if;
  if exists (select 1 from public.payouts where user_id = v_uid and status = 'requested') then
    raise exception 'pantia:payout_open';
  end if;
  if p_amount is null or p_amount < v_set.min_payout or p_amount <= v_set.payout_fee then
    raise exception 'pantia:below_min';
  end if;
  -- キャラの残高をまとめる（マイナスの残高もまとめる。返金で引かれた分は店が持つ）
  for v_cast in select c.cast_id from public.shop_casts c where c.shop_id = v_uid order by c.cast_id loop
    perform pg_advisory_xact_lock(hashtext('pantia.payout:' || v_cast.cast_id::text));
    select coalesce(sum(e.amount), 0) into v_bal from public.ledger_entries e where e.user_id = v_cast.cast_id;
    if v_bal <> 0 then
      insert into public.ledger_entries (user_id, kind, amount, payout_id, note)
      values (v_cast.cast_id, 'shop_sweep', -v_bal, v_id, '店舗の振込申請へまとめた');
      insert into public.ledger_entries (user_id, kind, amount, payout_id, note)
      values (v_uid, 'shop_sweep', v_bal, v_id,
              left('キャストの売上をまとめた（' || coalesce((select p.nickname from public.profiles p where p.id = v_cast.cast_id), '') || '）', 100));
      v_sum := v_sum + v_bal;
      v_n := v_n + 1;
    end if;
  end loop;
  select coalesce(sum(amount), 0) into v_balance from public.ledger_entries where user_id = v_uid;
  if p_amount > v_balance then
    raise exception 'pantia:over_balance';
  end if;
  insert into public.payouts (id, user_id, amount, fee, net, bank_name, branch_name, account_type, account_number, account_last4, holder_kana,
                              shop_name, shop_payee_name)
  values (v_id, v_uid, p_amount, v_set.payout_fee, p_amount - v_set.payout_fee, v_bank.bank_name, v_bank.branch_name,
          v_bank.account_type, v_bank.account_number, right(v_bank.account_number, 4), v_bank.holder_kana, v_shop.name, v_shop.payee_name);
  insert into public.ledger_entries (user_id, kind, amount, payout_id, note)
  values (v_uid, 'payout', -p_amount, v_id, left('振込申請（' || v_bank.bank_name || '）', 100));
  perform public.audit(v_uid, 'payout.request', 'payout', v_id::text,
    jsonb_build_object('amount', p_amount, 'shop', true, 'swept', v_sum, 'casts', v_n));
  return v_id;
end;
$$;
revoke all on function public.shop_request_payout(integer) from public, anon;
grant execute on function public.shop_request_payout(integer) to authenticated;
