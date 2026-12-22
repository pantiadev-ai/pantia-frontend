-- 0040 shop plan 2 — 店舗プランの第2段（店のキャラの公開を始め、注文・売上・入金を店舗で扱う。2026-12-22）
--
-- 第1段（0037）で作った店舗とキャラの上に、次を足す:
--   1. 止めを外す: shop_cast_held を「使えない店（取り消し・退会）のキャラだけ true」にする（0037 の 3b。trigger と式は残す。
--      承認済みの店のキャラは人前に出し、取り消した店・退会した店のキャラはプロフィール・出品・つぶやきを人前に出さない。再点検 #49）
--   2. 注文の RLS: 出品者の読み（orders_party_read）とお届け先（order_addresses_seller）を acting_ids に。
--      お届け先は今の出品者と同じ範囲（代理配送でない・支払い済み〜発送済み）。代理配送の注文では店にも見せない
--   3. 注文の操作: prepare_order・ship_order・prepare_shipment・ship_shipment・seller_cancel_order_run・seller_order_money を
--      acts_for に（中身は 0004・0030・0035 のまま、出品者の確かめだけ替えた）。呼んだ人が利用中か、に加えて出品者（キャラ）が利用中かも見る。
--      店が操作したときは監査ログに actor＝店舗のユーザーで残す（shop.order_prepare・shop.order_ship。取り消しは order.seller_cancel の actor を
--      呼んだ人にし、detail に出品者を残す）
--   4. 手数料の率: seller_fee_rate（0034）を作り直し、承認済みの店のキャラにも店の率を返す（引数と返り値は同じ）
--   5. 売上と入金: shop_sales（キャラ別の売上と残高）・shop_request_payout（キャラの残高を店の台帳へまとめて、店の口座へ申請）。
--      台帳の種類に shop_sweep を足す。キャラと承認済みの店は request_payout を使えない（店は一括の申請だけ。キャラのマイナスを飛ばさない）。
--      一括の申請には、申請の時の店名と振込先の名義を残す（payouts.shop_name・shop_payee_name。運営の画面は申請の時の物で照らす）
--   6. 店は自分のキャラの商品をカート・お気に入りに入れられない（cart_own_insert・favorites_own_insert）
--   7. 店はキャラのつぶやきに付いたコメントを消せる（post_comments_delete）
--   8. 店舗プランの申込みが届いたら、運営あてに知らせを1通積む（0039 の enqueue_admin_mail。個人情報は書かない）
--   9. 店のキャラとのメッセージ（チャット）: 店はキャラとして会話を読み、返事をする（threads・messages・notifications の RLS と、
--      send_message・mark_thread_read・set_thread_muted・toggle_message_heart・set_thread_negotiating・my_threads・file_report を acting_ids に。
--      購入者の側は auth.uid() のまま）。店から会話を開く shop_open_thread。店は自分のキャラをフォローできない（follows_insert）。
--      キャラあてのメールは、使える店（shop_ok）のアドレスへだけ送る（claim_mail_batch）
--
--  10. 店の退会とロール（再点検 #49）: 店は、キャラの取引中の注文・残高があると退会できない（withdraw_internal。0038 の版から）。
--      承認済みの店は購入者へロールを替えられない（seller_can_leave が shop_role）。利用停止のキャラの注文は店も取り消せない（3 の seller_cancel_order_run）
--
-- 変えない物: 月額の料金（サイトの外で請求）。

-- -----------------------------------------------------------------------------
-- 1. 止めを外す
-- -----------------------------------------------------------------------------
create or replace function public.shop_cast_held(p_user uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  -- 店のキャラで、その店が使えない（取り消し・退会・is_shop を外した）ときだけ止める
  select exists (select 1 from public.shop_casts c where c.cast_id = p_user and not public.shop_ok(c.shop_id));
$$;
revoke all on function public.shop_cast_held(uuid) from public;
grant execute on function public.shop_cast_held(uuid) to anon, authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 2. 注文の RLS（0004 の方針の、出品者の印を acting_ids に）
-- -----------------------------------------------------------------------------
drop policy orders_party_read on public.orders;
create policy orders_party_read on public.orders for select to authenticated
  using (buyer_id = (select auth.uid()) or seller_id in (select public.acting_ids()));

drop policy order_addresses_seller on public.order_addresses;
create policy order_addresses_seller on public.order_addresses for select to authenticated
  using (exists (
    select 1 from public.orders o
    where o.id = order_id and o.seller_id in (select public.acting_ids())
      and not o.anonymous and o.status in ('paid', 'preparing', 'shipped')
  ));

-- -----------------------------------------------------------------------------
-- 3. 注文の操作
-- -----------------------------------------------------------------------------
-- 出品者（本人か、店のキャラ）が利用中か。中から呼ぶだけ
create or replace function public.seller_active(p_seller uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (select 1 from public.profiles p where p.id = p_seller and p.status = 'active');
$$;
revoke all on function public.seller_active(uuid) from public, anon, authenticated;

-- 発送の準備（0004 のまま。出品者の確かめを acts_for に）
create or replace function public.prepare_order(p_order uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_o   public.orders;
begin
  if not exists (select 1 from public.profiles p where p.id = v_uid and p.status = 'active') then
    raise exception 'pantia:not_allowed' using errcode = '42501';
  end if;
  update public.orders as o set status = 'preparing', preparing_at = now()
  where o.id = p_order and public.acts_for(o.seller_id) and public.seller_active(o.seller_id) and o.status = 'paid'
  returning o.* into v_o;
  if not found then
    raise exception 'pantia:bad_state';
  end if;
  perform public.notify(v_o.buyer_id, 'order', '発送の準備に入りました', '注文 #' || v_o.order_no || '　' || v_o.title,
    '/orders/' || v_o.id::text);
  if v_o.seller_id <> v_uid then
    perform public.audit(v_uid, 'shop.order_prepare', 'order', v_o.id::text,
      jsonb_build_object('order_no', v_o.order_no, 'seller', v_o.seller_id));
  end if;
end;
$$;
revoke all on function public.prepare_order(uuid) from public, anon;
grant execute on function public.prepare_order(uuid) to authenticated;

-- 発送（0035 の 12 のまま。出品者の確かめを acts_for に）
create or replace function public.ship_order(p_order uuid, p_carrier text, p_tracking text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid      uuid := (select auth.uid());
  v_o        public.orders;
  v_tracking text := upper(btrim(coalesce(p_tracking, '')));
  v_carrier  text := case p_carrier when 'yamato' then 'ヤマト運輸' when 'sagawa' then '佐川急便'
                                    when 'japanpost' then '日本郵便' else 'その他' end;
begin
  if not exists (select 1 from public.profiles p where p.id = v_uid and p.status = 'active') then
    raise exception 'pantia:not_allowed' using errcode = '42501';
  end if;
  if p_carrier not in ('yamato', 'sagawa', 'japanpost', 'other') or v_tracking !~ '^[0-9A-Z-]{4,30}$' then
    raise exception 'pantia:bad_tracking' using errcode = '22023';
  end if;
  update public.orders as o set status = 'shipped', shipped_at = now(), carrier = p_carrier, tracking_no = v_tracking
  where o.id = p_order and public.acts_for(o.seller_id) and public.seller_active(o.seller_id) and o.status in ('paid', 'preparing')
  returning o.* into v_o;
  if not found then
    raise exception 'pantia:bad_state';
  end if;
  perform public.post_system_message(v_o.seller_id, v_o.buyer_id, 'shipping',
    '発送完了しました📦 ' || v_carrier || ' 追跡番号：' || v_tracking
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

-- まとめて発送（0030 の 6 のまま。箱の出品者を acts_for で確かめ、同じ出品者の注文だけにかける）
create or replace function public.prepare_shipment(p_order uuid)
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
begin
  select o.shipment_id, o.seller_id into v_box, v_seller from public.orders o where o.id = p_order and public.acts_for(o.seller_id);
  for v_id in
    select o.id from public.orders o
    where v_box is not null and o.shipment_id = v_box and o.seller_id = v_seller and o.status = 'paid'
    order by o.created_at, o.order_no
    for update
  loop
    perform public.prepare_order(v_id);
    v_n := v_n + 1;
  end loop;
  if v_n = 0 then
    raise exception 'pantia:bad_state';
  end if;
  return v_n;
end;
$$;
revoke all on function public.prepare_shipment(uuid) from public, anon;
grant execute on function public.prepare_shipment(uuid) to authenticated;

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
begin
  if p_carrier is null or p_carrier not in ('yamato', 'sagawa', 'japanpost', 'other')
     or upper(btrim(coalesce(p_tracking, ''))) !~ '^[0-9A-Z-]{4,30}$' then
    raise exception 'pantia:bad_tracking' using errcode = '22023';
  end if;
  select o.shipment_id, o.seller_id into v_box, v_seller from public.orders o where o.id = p_order and public.acts_for(o.seller_id);
  for v_id in
    select o.id from public.orders o
    where v_box is not null and o.shipment_id = v_box and o.seller_id = v_seller and o.status in ('paid', 'preparing')
    order by o.created_at, o.order_no
    for update
  loop
    perform public.ship_order(v_id, p_carrier, p_tracking);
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

-- 出品者の取り消しの中身（0035 の 14 のまま。出品者の確かめを acts_for に、監査ログの actor を呼んだ人に）
create or replace function public.seller_cancel_order_run(p_order uuid, p_reason text, p_shown jsonb)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid    uuid := (select auth.uid());
  v_seller uuid;
  v_was    public.orders;
  v_o      public.orders;
begin
  if char_length(btrim(coalesce(p_reason, ''))) not between 1 and 200 then
    raise exception 'pantia:bad_reason' using errcode = '22023';
  end if;
  if p_shown is not null and jsonb_typeof(p_shown) <> 'object' then
    raise exception 'pantia:bad_request' using errcode = '22023';
  end if;
  -- 本人か、承認済みの店でそのキャラを持っている人の注文だけ（ほかは入金前などと同じく bad_state）。
  -- 出品者（キャラ）が利用停止なら、発送と同じく断る（再点検 #49）
  select o2.seller_id into v_seller from public.orders o2 where o2.id = p_order;
  if v_seller is null or not public.acts_for(v_seller) or not public.seller_active(v_seller) then
    raise exception 'pantia:bad_state';
  end if;
  -- 同じ箱の注文を先に押さえる（箱ごとに一列にする。5回目の再点検 P2）。その出品者の箱だけ。
  -- 順は箱を押さえるほかの関数と同じ created_at・order_no（6回目の再点検 P2）
  perform 1 from public.orders o
  where o.shipment_id = (select o2.shipment_id from public.orders o2 where o2.id = p_order)
    and o.seller_id = v_seller
  order by o.created_at, o.order_no
  for update;
  -- 取り消す前の行（料金が同じ箱の注文へ移ったかを、取り消したあとの行と比べて文にする）
  select * into v_was from public.orders
  where id = p_order and seller_id = v_seller and status in ('paid', 'preparing')
  for update;
  -- 見つからない（入金前など）ときは、ここで止める。鍵を取らずに先へ進むと、すき間で入金された行を
  -- 次の update が取り消し、v_was が空のまま「移りました」の一言が抜ける（#41 の点検 P2）
  if not found then
    raise exception 'pantia:bad_state';
  end if;
  perform set_config('pantia.cancel_move', '', true);
  update public.orders
  set status = 'cancelled', cancelled_at = now(), cancel_reason = btrim(p_reason), needs_refund = true
  where id = p_order and seller_id = v_seller and status in ('paid', 'preparing')
  returning * into v_o;
  if not found then
    raise exception 'pantia:bad_state';
  end if;
  -- 確認で見せた額と、実際に動いた額を照らす（違えば止めて今の額を返す）
  perform public.cancel_shown_check(p_shown, v_o.total);
  update public.listings set sales_count = greatest(sales_count - 1, 0),
         status = case when status = 'sold'
                        and not exists (select 1 from public.listing_manual_sold m where m.listing_id = v_o.listing_id)
                       then 'private' else status end
  where id = v_o.listing_id;
  update public.profiles set purchase_count = greatest(purchase_count - 1, 0) where id = v_o.buyer_id;
  perform public.notify(v_o.buyer_id, 'order', '注文がキャンセルされました',
    '注文 #' || v_o.order_no || ' は出品者の都合でキャンセルされました。' || public.refund_notice(v_was, v_o) || '。',
    '/orders/' || v_o.id::text);
  perform public.post_system_message(v_o.seller_id, v_o.buyer_id, 'system',
    '注文 #' || v_o.order_no || ' は出品者の都合でキャンセルされました（' || public.refund_notice(v_was, v_o) || '）', v_o.id, v_o.listing_id);
  perform public.audit(coalesce(v_uid, v_o.seller_id), 'order.seller_cancel', 'order', v_o.id::text,
    jsonb_build_object('order_no', v_o.order_no, 'reason', left(btrim(p_reason), 200), 'seller', v_o.seller_id)
      || case when coalesce(v_uid, v_o.seller_id) <> v_o.seller_id then jsonb_build_object('via_shop', true) else '{}'::jsonb end);
end;
$$;
revoke all on function public.seller_cancel_order_run(uuid, text, jsonb) from public, anon, authenticated;

-- 出品者の手数料・率・入金額（0035 の 13 のまま。本人か、店のキャラの注文だけ）
create or replace function public.seller_order_money(p_ids uuid[])
returns table (id uuid, fee_rate numeric, fee integer, seller_net integer, seller_charge integer)
language sql
stable
security definer
set search_path = ''
as $$
  select o.id, o.fee_rate, o.fee, o.seller_net, o.seller_charge
  from public.orders o
  where o.seller_id in (select public.acting_ids())
    and o.id = any ((coalesce(p_ids, '{}'::uuid[]))[1:500]);
$$;
revoke all on function public.seller_order_money(uuid[]) from public, anon;
grant execute on function public.seller_order_money(uuid[]) to authenticated;

-- -----------------------------------------------------------------------------
-- 4. 手数料の率（0034 の 3。店そのものか、承認済みの店のキャラなら店の率）
--   呼ぶのは create_checkout・listing_quote・出品の trigger・admin_set_shop（どれも中から）と service_role だけ
-- -----------------------------------------------------------------------------
create or replace function public.seller_fee_rate(p_seller uuid)
returns numeric
language sql
stable
set search_path = ''
as $$
  select case when coalesce((select p.is_shop from public.profiles p where p.id = p_seller), false)
                   or exists (select 1 from public.shop_casts c where c.cast_id = p_seller and public.shop_ok(c.shop_id))
              then s.shop_fee_rate else s.fee_rate end
  from public.site_settings s
  where s.id;
$$;
revoke all on function public.seller_fee_rate(uuid) from public, anon, authenticated;
grant execute on function public.seller_fee_rate(uuid) to service_role;

-- -----------------------------------------------------------------------------
-- 5. 売上と入金
-- -----------------------------------------------------------------------------
-- 台帳の種類に「キャラの残高を店へまとめた」（shop_sweep）を足す（今の種類はそのまま）
alter table public.ledger_entries drop constraint ledger_entries_kind_check;
alter table public.ledger_entries add constraint ledger_entries_kind_check
  check (kind in ('sale', 'payout', 'payout_reversal', 'refund_clawback', 'adjustment', 'shop_sweep'));

-- キャラ別の売上と残高（承認済みの店の本人だけ）。売上の数え方は seller_stats（0035）と同じ
--   売上 = 小計 ＋ 出品者が受け取る送料（代理配送の送料のうち運営の分は入れない）。支払い済みで取り消していない注文
create or replace function public.shop_sales()
returns table (cast_id uuid, nickname text, avatar_path text, balance bigint, sales_month bigint, net_month bigint, count_month bigint,
               sales_total bigint, net_total bigint, count_total bigint, open_orders bigint)
language plpgsql
stable
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_uid   uuid := (select auth.uid());
  v_tz    text := 'Asia/Tokyo';
  v_month timestamptz := date_trunc('month', now() at time zone v_tz) at time zone v_tz;
begin
  if v_uid is null or not public.shop_ok(v_uid) then
    raise exception 'pantia:not_allowed' using errcode = '42501';
  end if;
  return query
  with mine as (
    select o.seller_id as sid, o.status as st, o.paid_at as at, o.seller_net as net,
           o.subtotal + case when o.shipping_fee_to = 'operator' then 0 else o.shipping_fee - o.shipping_fee_operator end as amt
    from public.orders o
    join public.shop_casts sc on sc.cast_id = o.seller_id
    where sc.shop_id = v_uid and o.paid_at is not null and o.status <> 'cancelled'
  )
  select sc.cast_id, p.nickname, p.avatar_path,
         (select coalesce(sum(e.amount), 0) from public.ledger_entries e where e.user_id = sc.cast_id)::bigint,
         (select coalesce(sum(m.amt), 0) from mine m where m.sid = sc.cast_id and m.at >= v_month)::bigint,
         (select coalesce(sum(m.net), 0) from mine m where m.sid = sc.cast_id and m.at >= v_month)::bigint,
         (select count(*) from mine m where m.sid = sc.cast_id and m.at >= v_month)::bigint,
         (select coalesce(sum(m.amt), 0) from mine m where m.sid = sc.cast_id)::bigint,
         (select coalesce(sum(m.net), 0) from mine m where m.sid = sc.cast_id)::bigint,
         (select count(*) from mine m where m.sid = sc.cast_id)::bigint,
         (select count(*) from mine m where m.sid = sc.cast_id and m.st in ('paid', 'preparing'))::bigint
  from public.shop_casts sc
  join public.profiles p on p.id = sc.cast_id
  where sc.shop_id = v_uid
  order by sc.created_at, sc.cast_id;
end;
$$;
revoke all on function public.shop_sales() from public, anon;
grant execute on function public.shop_sales() to authenticated;

-- 一括の申請の、申請の時の店名と振込先の名義（運営の画面で口座の名義と照らす。今の shops の行は申し込み直しで替わるため）。
-- 個人の申請は null。画面の利用者には列を渡さない（payouts の列の GRANT に足さない）
alter table public.payouts add column if not exists shop_name text;
alter table public.payouts add column if not exists shop_payee_name text;

-- 一括の入金: キャラの残高を店の台帳へまとめ（shop_sweep。出と入の2行）、店の口座へ申請する
--   決まりは request_payout（0004）と同じ（口座あり・申請中は1件まで・最低額以上・振込手数料より多い・残高以内・同じ店の申請を1本ずつ）。
--   本人確認の代わりに、店の承認（shop_ok）を見る（店舗は運営が審査する。キャラの確認は店舗が行う）。
--   まとめたあとの店の残高で確かめる。断るとき（例外）は、まとめた行も戻る。まとめた行は申請（payout_id）に結ぶ。
--   差し戻し（admin_payout_reject）の額は店の残高に戻る（キャラへは戻さない）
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
              left('キャラの売上をまとめた（' || coalesce((select p.nickname from public.profiles p where p.id = v_cast.cast_id), '') || '）', 100));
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

-- 振込申請（0004 のまま。店のキャラと承認済みの店は使えない＝店の一括の入金だけ。店がここで申請すると、キャラのマイナスの残高を飛ばせるため）
create or replace function public.request_payout(p_amount integer)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid     uuid := (select auth.uid());
  v_set     public.site_settings;
  v_bank    public.bank_accounts;
  v_balance integer;
  v_id      uuid;
begin
  if v_uid is null or not exists (
    select 1 from public.profiles p
    where p.id = v_uid and p.role = 'seller' and p.status = 'active' and p.kyc_status = 'approved'
  ) or exists (select 1 from public.shop_casts c where c.cast_id = v_uid) or public.shop_ok(v_uid) then
    raise exception 'pantia:not_allowed' using errcode = '42501';
  end if;
  -- 同じ人の申請を1本ずつ通す（残高の二重引きを止める）
  perform pg_advisory_xact_lock(hashtext('pantia.payout:' || v_uid::text));
  select * into v_set from public.site_settings where id;
  select * into v_bank from public.bank_accounts where user_id = v_uid;
  if not found then
    raise exception 'pantia:no_bank';
  end if;
  if exists (select 1 from public.payouts where user_id = v_uid and status = 'requested') then
    raise exception 'pantia:payout_open';
  end if;
  select coalesce(sum(amount), 0) into v_balance from public.ledger_entries where user_id = v_uid;
  if p_amount is null or p_amount < v_set.min_payout or p_amount <= v_set.payout_fee then
    raise exception 'pantia:below_min';
  end if;
  if p_amount > v_balance then
    raise exception 'pantia:over_balance';
  end if;
  insert into public.payouts (user_id, amount, fee, net, bank_name, branch_name, account_type, account_number, account_last4, holder_kana)
  values (v_uid, p_amount, v_set.payout_fee, p_amount - v_set.payout_fee, v_bank.bank_name, v_bank.branch_name,
          v_bank.account_type, v_bank.account_number, right(v_bank.account_number, 4), v_bank.holder_kana)
  returning id into v_id;
  insert into public.ledger_entries (user_id, kind, amount, payout_id, note)
  values (v_uid, 'payout', -p_amount, v_id, left('振込申請（' || v_bank.bank_name || '）', 100));
  perform public.audit(v_uid, 'payout.request', 'payout', v_id::text, jsonb_build_object('amount', p_amount));
  return v_id;
end;
$$;
revoke all on function public.request_payout(integer) from public, anon;
grant execute on function public.request_payout(integer) to authenticated;

-- -----------------------------------------------------------------------------
-- 6. 店は自分のキャラの商品をカート・お気に入りに入れない（0003 の方針の、自分の出品の印を acting_ids に）
-- -----------------------------------------------------------------------------
drop policy favorites_own_insert on public.favorites;
create policy favorites_own_insert on public.favorites for insert to authenticated
  with check (
    user_id = (select auth.uid())
    -- 下の exists は呼んだ人の RLS で読む＝見えない出品には付けられない
    and exists (select 1 from public.listings l where l.id = listing_id and l.status = 'published'
                and l.seller_id not in (select public.acting_ids()))
  );

drop policy cart_own_insert on public.cart_items;
create policy cart_own_insert on public.cart_items for insert to authenticated
  with check (
    user_id = (select auth.uid())
    and exists (select 1 from public.listings l where l.id = listing_id and l.status = 'published'
                and l.seller_id not in (select public.acting_ids()))
  );

-- -----------------------------------------------------------------------------
-- 7. つぶやきのコメントを消す（0005 の方針の、つぶやいた人の印を acting_ids に）
-- -----------------------------------------------------------------------------
drop policy post_comments_delete on public.post_comments;
create policy post_comments_delete on public.post_comments for delete to authenticated
  using (
    author_id = (select auth.uid())
    or exists (select 1 from public.posts p where p.id = post_id and p.author_id in (select public.acting_ids()))
  );

-- -----------------------------------------------------------------------------
-- 8. 店舗プランの申込みを運営へ知らせる（0039 の enqueue_admin_mail。申込み・申し込み直しのたびに1通）
--   本文に書くのは、申込みの日時と管理画面のリンクだけ（店名・代表者・住所・電話・メール・名義は書かない）。
--   積むのに失敗しても、申込みは止めない（警告だけ残す）。運営が直接作った店（承認済みで入る）では積まない
-- -----------------------------------------------------------------------------
create or replace function public.shops_admin_mail()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.status = 'pending' and (tg_op = 'INSERT' or old.status is distinct from 'pending') then
    begin
      perform public.enqueue_admin_mail(
        'shop',
        '店舗プランの申込みが届きました',
        '店舗プランの申込みが届きました。管理画面で申込みの内容を確かめて、承認か却下をしてください。' || E'\n'
          || '申込みの日時: ' || to_char(new.applied_at at time zone 'Asia/Tokyo', 'YYYY/MM/DD HH24:MI'),
        '/admin/shops/' || new.user_id::text,
        'shop:' || new.user_id::text || ':' || to_char(clock_timestamp() at time zone 'UTC', 'YYYYMMDDHH24MISSUS'));
    exception when others then
      raise warning 'pantia: 運営あての知らせを積めませんでした（店舗の申込み %）: %', new.user_id, sqlerrm;
    end;
  end if;
  return null;
end;
$$;
revoke all on function public.shops_admin_mail() from public, anon, authenticated, service_role;

drop trigger if exists shops_admin_mail on public.shops;
create trigger shops_admin_mail
  after insert or update of status on public.shops
  for each row execute function public.shops_admin_mail();

-- -----------------------------------------------------------------------------
-- 9. 店のキャラとのメッセージ（チャット）。店はキャラとして会話を読み、返事をする（社長の決め: 第2段で一緒に作る）
--    ・会話の出品者の側の印（threads.seller_id = auth.uid()）を acting_ids に替える。購入者の側は auth.uid() のまま（店とキャラは購入者にならない）
--    ・送った人（messages.sender_id）はキャラ。打った店舗のユーザーは監査ログ shop.message_send に残す（本文は残さない）
--    ・キャラあてのお知らせ（ベル）は店が読める（notifications の RLS も acting_ids）。既読もキャラの側に付く
--    ・取り消した店・退会した店のキャラとは、誰も読めないので、購入者からも送れない（unavailable）
--    ・運営の見守り（通報・保留・禁止の言葉・運営が見られる範囲＝通報か保留のある物だけ）は今までどおり
--    ・店がキャラとしてブロックするのは扱わない（ブロックは本人の印のまま。店は通報とミュートで扱う）
-- -----------------------------------------------------------------------------
-- 前の版（第2段の案A）の止めが入っていたら外す
drop trigger if exists messages_shop_cast on public.messages;
drop function if exists public.messages_shop_cast();

-- 会話と、会話のメッセージを読める人（0005 の方針の、出品者の側の印を acting_ids に）
drop policy threads_party_read on public.threads;
create policy threads_party_read on public.threads for select to authenticated
  using (seller_id in (select public.acting_ids()) or buyer_id = (select auth.uid()));

drop policy messages_party_read on public.messages;
create policy messages_party_read on public.messages for select to authenticated
  using (
    exists (select 1 from public.threads t
            where t.id = thread_id and (t.seller_id in (select public.acting_ids()) or t.buyer_id = (select auth.uid())))
    and (status = 'visible' or (status = 'held' and sender_id in (select public.acting_ids())))
  );

-- 送る（0023 の send_message。この会話での自分の側 v_me を「購入者なら本人、出品者なら本人か店のキャラ」にした。
-- 本人確認は v_me（キャラは店舗の確認の記録で approved）、同意は打った人（auth.uid()）を見る。ほかは 0023 と同じ）
create or replace function public.send_message(p_thread uuid, p_body text, p_image_paths text[] default '{}', p_listing uuid default null)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid     uuid := (select auth.uid());
  v_t       public.threads;
  v_me      uuid;
  v_body    text := btrim(replace(coalesce(p_body, ''), E'\r', ''));
  v_paths   text[] := coalesce(p_image_paths, '{}');
  v_kind    text;
  v_status  text;
  v_other   uuid;
  v_id      uuid;
  v_preview text;
  v_link    text;
  v_word    text;
begin
  select * into v_t from public.threads where id = p_thread and (buyer_id = v_uid or public.acts_for(seller_id));
  if not found then
    raise exception 'pantia:unavailable';
  end if;
  v_me := case when v_t.buyer_id = v_uid then v_uid else v_t.seller_id end;
  if not public.is_verified(v_me) then
    raise exception 'pantia:kyc_required' using errcode = '42501';
  end if;
  if not exists (select 1 from public.message_consents c where c.user_id = v_uid and c.version >= 2) then
    raise exception 'pantia:message_consent_required' using errcode = '42501';
  end if;
  v_other := case when v_t.seller_id = v_me then v_t.buyer_id else v_t.seller_id end;
  if public.blocked_between(v_t.seller_id, v_t.buyer_id)
     or not exists (select 1 from public.profiles p where p.id = v_other and p.status = 'active') then
    raise exception 'pantia:unavailable';
  end if;
  -- 店のキャラで、店が使えない（取り消し・退会）なら、誰もこの会話を読めないので送らない
  if exists (select 1 from public.shop_casts c where c.cast_id = v_t.seller_id and not public.shop_ok(c.shop_id)) then
    raise exception 'pantia:unavailable';
  end if;
  -- 出品者が受付を止めていて、取引も無いなら、購入者からは送れない
  if v_me = v_t.buyer_id
     and not exists (select 1 from public.profiles p where p.id = v_t.seller_id and p.accept_messages)
     and not exists (select 1 from public.orders o where o.seller_id = v_t.seller_id and o.buyer_id = v_uid and o.status <> 'pending') then
    raise exception 'pantia:messages_closed';
  end if;
  if char_length(v_body) > 1000 or translate(v_body, E'\n', '') ~ '[[:cntrl:]]' or cardinality(v_paths) > 4
     or not public.paths_ok(v_paths, p_thread, 4)
     or (cardinality(v_paths) > 0 and p_listing is not null)
     or (v_body = '' and cardinality(v_paths) = 0 and p_listing is null) then
    raise exception 'pantia:bad_message' using errcode = '22023';
  end if;
  -- 商品の紹介は、この会話の出品者（店ならキャラ）が自分の商品だけ
  if p_listing is not null and (v_me <> v_t.seller_id or not exists (
    select 1 from public.listings l where l.id = p_listing and l.seller_id = v_t.seller_id and l.status in ('published', 'sold')
  )) then
    raise exception 'pantia:bad_message' using errcode = '22023';
  end if;
  v_word := public.banned_word_in(v_body);
  if v_word is not null then
    raise exception 'pantia:banned_word' using errcode = '22023', hint = v_word;
  end if;
  v_kind := case when cardinality(v_paths) > 0 then 'image' when p_listing is not null then 'item' else 'text' end;
  v_status := case when public.spam_hold(v_body) then 'held' else 'visible' end;

  insert into public.messages (thread_id, sender_id, kind, body, image_paths, listing_id, status)
  values (p_thread, v_me, v_kind, v_body, v_paths, p_listing, v_status)
  returning id into v_id;

  if v_me = v_t.seller_id then
    update public.threads set seller_last_read_at = now() where id = p_thread;
  else
    update public.threads set buyer_last_read_at = now() where id = p_thread;
  end if;
  -- 店がキャラとして送ったことは、打った店舗のユーザーで残す（本文は残さない）
  if v_me <> v_uid then
    perform public.audit(v_uid, 'shop.message_send', 'message', v_id::text,
      jsonb_build_object('cast_id', v_me, 'thread', p_thread, 'status', v_status));
  end if;
  if v_status = 'held' then
    perform public.audit(null, 'moderation.held', 'message', v_id::text,
      jsonb_build_object('sender', v_me) || case when v_me <> v_uid then jsonb_build_object('actor', v_uid) else '{}'::jsonb end);
    return v_id;
  end if;

  v_preview := case v_kind when 'image' then '📷 画像' when 'item' then '🛍 商品' else '' end
               || case when v_body <> '' then case when v_kind = 'text' then '' else ' ' end || left(v_body, 60) else '' end;
  update public.threads set last_message_at = now(), last_message_preview = left(v_preview, 80) where id = p_thread;

  -- 相手へのお知らせ（未読のお知らせが既にあれば増やさない）。キャラあては店が読む
  v_link := '/messages/' || p_thread::text;
  if exists (
       select 1 from public.profiles p where p.id = v_other and p.notify_message
     )
     and not (case when v_other = v_t.seller_id then v_t.seller_muted else v_t.buyer_muted end)
     and not exists (
       select 1 from public.notifications n where n.user_id = v_other and n.kind = 'message' and n.link = v_link and n.read_at is null
     ) then
    perform public.notify(v_other, 'message',
      public.san((select p.public_name from public.profiles p where p.id = v_me)) || 'からメッセージ',
      left(v_preview, 100), v_link);
  end if;
  return v_id;
end;
$$;
revoke all on function public.send_message(uuid, text, text[], uuid) from public, anon;
grant execute on function public.send_message(uuid, text, text[], uuid) to authenticated;

-- 既読にする（0005。自分の側＝購入者なら本人、出品者なら本人か店のキャラ。お知らせもその側の物）
create or replace function public.mark_thread_read(p_thread uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_t   public.threads;
  v_me  uuid;
begin
  select * into v_t from public.threads where id = p_thread and (buyer_id = v_uid or public.acts_for(seller_id));
  if not found then
    return;
  end if;
  if v_t.buyer_id = v_uid then
    v_me := v_uid;
    update public.threads set buyer_last_read_at = now() where id = p_thread;
  else
    v_me := v_t.seller_id;
    update public.threads set seller_last_read_at = now() where id = p_thread;
  end if;
  update public.notifications set read_at = now()
  where user_id = v_me and kind = 'message' and link = '/messages/' || p_thread::text and read_at is null;
end;
$$;
revoke all on function public.mark_thread_read(uuid) from public, anon;
grant execute on function public.mark_thread_read(uuid) to authenticated;

-- この会話の通知を止める／戻す（0005。自分の側の印）
create or replace function public.set_thread_muted(p_thread uuid, p_muted boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
begin
  update public.threads
  set buyer_muted  = case when buyer_id = v_uid then coalesce(p_muted, false) else buyer_muted end,
      seller_muted = case when buyer_id <> v_uid then coalesce(p_muted, false) else seller_muted end
  where id = p_thread and (buyer_id = v_uid or public.acts_for(seller_id));
end;
$$;
revoke all on function public.set_thread_muted(uuid, boolean) from public, anon;
grant execute on function public.set_thread_muted(uuid, boolean) to authenticated;

-- 相手のメッセージに ♥ を付ける／外す（0005。自分の側の物には付けない）
create or replace function public.toggle_message_heart(p_message uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_new boolean;
begin
  update public.messages m set hearted = not m.hearted
  from public.threads t
  where m.id = p_message and t.id = m.thread_id and (t.buyer_id = v_uid or public.acts_for(t.seller_id))
    and m.sender_id is distinct from (case when t.buyer_id = v_uid then v_uid else t.seller_id end)
    and m.status = 'visible' and m.kind in ('text', 'image', 'item', 'shipping')
  returning m.hearted into v_new;
  if not found then
    raise exception 'pantia:unavailable';
  end if;
  return v_new;
end;
$$;
revoke all on function public.toggle_message_heart(uuid) from public, anon;
grant execute on function public.toggle_message_heart(uuid) to authenticated;

-- 交渉中の札（0015。売手＝本人か店のキャラ）
create or replace function public.set_thread_negotiating(p_thread uuid, p_on boolean)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_new boolean;
begin
  if p_on is null then
    raise exception 'pantia:bad_request' using errcode = '22023';
  end if;
  update public.threads set negotiating = p_on
  where id = p_thread and public.acts_for(seller_id)
  returning negotiating into v_new;
  if not found then
    raise exception 'pantia:forbidden' using errcode = '42501';
  end if;
  return v_new;
end;
$$;
revoke all on function public.set_thread_negotiating(uuid, boolean) from public, anon, authenticated;
grant execute on function public.set_thread_negotiating(uuid, boolean) to authenticated;

-- 会話の一覧（0015。戻りの形と引数が変わるので作り直す）。as_id はこの会話での自分の側、as_name は店がキャラとして持つ会話のキャラの呼び名
-- （自分の会話なら null）。未読・ミュート・相手の既読は自分の側で見る。RLS のまま読む（invoker）。
-- p_as を渡すと、その出品者（本人か店のキャラ。acts_for）の側の会話だけに絞ってから200件で切る（店の「キャラで絞る」。
-- 店全体の新しい200件で、そのキャラの会話が切れないように）。acts_for でない id なら0件。引数なしは今までどおり（my_unread_messages も）
drop function public.my_threads();
create function public.my_threads(p_as uuid default null)
returns table (
  thread_id uuid, other_id uuid, other_name text, other_avatar text, other_role text, other_last_seen timestamptz,
  other_verified boolean, last_message_at timestamptz, preview text, unread integer, muted boolean, other_read_at timestamptz,
  negotiating boolean, as_id uuid, as_name text
)
language sql
stable
set search_path = ''
as $$
  select t.id,
         o.id,
         coalesce(o.public_name, '退会したユーザー'),
         o.avatar_path,
         o.role,
         o.last_seen_at,
         coalesce(o.kyc_status = 'approved', false),
         t.last_message_at,
         t.last_message_preview,
         (select count(*)::integer from public.messages m
          where m.thread_id = t.id and m.status = 'visible' and m.sender_id is distinct from s.me
            and m.created_at > coalesce(case when s.as_buyer then t.buyer_last_read_at else t.seller_last_read_at end, '-infinity'::timestamptz)),
         case when s.as_buyer then t.buyer_muted else t.seller_muted end,
         case when s.as_buyer then t.seller_last_read_at else t.buyer_last_read_at end,
         t.negotiating,
         s.me,
         case when s.me <> (select auth.uid()) then coalesce(a.public_name, 'キャラ') end
  from public.threads t
  cross join lateral (
    select t.buyer_id = (select auth.uid()) as as_buyer,
           case when t.buyer_id = (select auth.uid()) then t.buyer_id else t.seller_id end as me
  ) s
  left join public.profiles o on o.id = case when s.as_buyer then t.seller_id else t.buyer_id end
  left join public.profiles a on a.id = s.me and s.me <> (select auth.uid())
  where (t.seller_id in (select public.acting_ids()) or t.buyer_id = (select auth.uid()))
    and (p_as is null or (t.seller_id = p_as and public.acts_for(p_as)))
  order by t.last_message_at desc
  limit 200;
$$;
revoke all on function public.my_threads(uuid) from public, anon;
grant execute on function public.my_threads(uuid) to authenticated;

-- 店がキャラとして、注文のある購入者との会話を開く（open_thread の出品者の側と同じ決まり。会話が無ければ作る）
create or replace function public.shop_open_thread(p_cast uuid, p_buyer uuid)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_id  uuid;
begin
  if p_cast is null or p_buyer is null or p_cast = v_uid or not public.acts_for(p_cast) then
    raise exception 'pantia:not_allowed' using errcode = '42501';
  end if;
  if not public.is_verified(p_cast) then
    raise exception 'pantia:kyc_required' using errcode = '42501';
  end if;
  if not exists (select 1 from public.profiles p where p.id = p_buyer and p.status = 'active' and p.role = 'buyer')
     or public.blocked_between(p_cast, p_buyer) then
    raise exception 'pantia:unavailable';
  end if;
  select id into v_id from public.threads where seller_id = p_cast and buyer_id = p_buyer;
  if v_id is not null then
    return v_id;
  end if;
  if not exists (select 1 from public.orders o where o.seller_id = p_cast and o.buyer_id = p_buyer and o.status <> 'pending') then
    raise exception 'pantia:unavailable';
  end if;
  return public.ensure_thread(p_cast, p_buyer);
end;
$$;
revoke all on function public.shop_open_thread(uuid, uuid) from public, anon;
grant execute on function public.shop_open_thread(uuid, uuid) to authenticated;

-- 通報（0006 の file_report。メッセージは、店のキャラの会話の物も店から通報できる。自分（店ならキャラも）の物は通報しない。ほかは 0006 と同じ）
create or replace function public.file_report(p_type text, p_target uuid, p_reason text, p_detail text)
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid   uuid := (select auth.uid());
  v_owner uuid;
  v_no    bigint;
begin
  if not exists (select 1 from public.profiles p where p.id = v_uid and p.status = 'active') then
    raise exception 'pantia:not_allowed' using errcode = '42501';
  end if;
  if p_reason not in ('spam', 'inappropriate', 'impersonation', 'fraud', 'underage', 'harassment', 'image', 'other')
     or char_length(coalesce(p_detail, '')) > 500
     or (p_reason = 'other' and btrim(coalesce(p_detail, '')) = '') then
    raise exception 'pantia:bad_report' using errcode = '22023';
  end if;
  v_owner := case p_type
    when 'user' then (select p.id from public.profiles p where p.id = p_target and p.status <> 'withdrawn')
    when 'listing' then (select l.seller_id from public.listings l where l.id = p_target and l.status in ('published', 'sold', 'private'))
    when 'post' then (select po.author_id from public.posts po where po.id = p_target and po.status = 'visible')
    when 'comment' then (select c.author_id from public.post_comments c where c.id = p_target and c.status = 'visible')
    when 'message' then (
      select m.sender_id from public.messages m join public.threads t on t.id = m.thread_id
      where m.id = p_target and m.status = 'visible' and (t.buyer_id = v_uid or public.acts_for(t.seller_id)))
    else null end;
  if v_owner is null or public.acts_for(v_owner) then
    raise exception 'pantia:unavailable';
  end if;
  begin
    insert into public.reports (reporter_id, target_type, target_id, target_owner, reason, detail)
    values (v_uid, p_type, p_target, v_owner, p_reason, btrim(replace(coalesce(p_detail, ''), E'\r', '')))
    returning report_no into v_no;
  exception when unique_violation then
    raise exception 'pantia:already_reported';
  end;
  perform public.audit(v_uid, 'report.file', p_type, p_target::text, jsonb_build_object('report_no', v_no, 'reason', p_reason));
  return v_no;
end;
$$;
revoke all on function public.file_report(text, uuid, text, text) from public, anon;
grant execute on function public.file_report(text, uuid, text, text) to authenticated;

-- お知らせ（0002 の方針の本人の印を acting_ids に）。キャラあてのお知らせ（注文・メッセージ）は店が読み、既読にし、消せる
drop policy notifications_own_read on public.notifications;
create policy notifications_own_read on public.notifications for select to authenticated
  using (user_id in (select public.acting_ids()));
drop policy notifications_own_update on public.notifications;
create policy notifications_own_update on public.notifications for update to authenticated
  using (user_id in (select public.acting_ids())) with check (user_id in (select public.acting_ids()));
drop policy notifications_own_delete on public.notifications;
create policy notifications_own_delete on public.notifications for delete to authenticated
  using (user_id in (select public.acting_ids()));

-- フォロー（0003 の方針）。店は自分のキャラをフォローできない（自分の印を acting_ids に）
drop policy follows_insert on public.follows;
create policy follows_insert on public.follows for insert to authenticated
  with check (
    follower_id = (select auth.uid())
    and seller_id not in (select public.acting_ids())
    and public.seller_is_public(seller_id)
    and not public.is_blocked_with(seller_id)
    and exists (select 1 from public.profiles me where me.id = (select auth.uid()) and me.status = 'active')
  );

-- お知らせのメール（0037 の 10。キャラあては、使える店（shop_ok）の店舗のアカウントのメールへだけ送る。
-- 取り消した店・退会した店には送らず、キャラのダミーのアドレスにも送らない。ほかは 0037 と同じ）
create or replace function public.claim_mail_batch(p_limit integer default 50)
returns table (notification_id uuid, user_id uuid, email text, kind text, title text, body text, link text)
language sql
security definer
set search_path = ''
as $$
  with s as (
    select coalesce((select st.mail_order from public.site_settings st where st.id), true) as mail_order,
           coalesce((select st.mail_kyc from public.site_settings st where st.id), true) as mail_kyc,
           coalesce((select st.mail_payout from public.site_settings st where st.id), true) as mail_payout
  ), picked as (
    select n.id
    from public.notifications n
    where n.mailed_at is null
      and n.kind in ('order', 'kyc', 'payout')
      and n.created_at > now() - interval '3 days'
    order by n.created_at
    limit least(greatest(coalesce(p_limit, 50), 1), 200)
    for update skip locked
  ), marked as (
    update public.notifications n
    set mailed_at = now()
    from picked
    where n.id = picked.id
    returning n.id, n.user_id, n.kind, n.title, n.body, n.link
  )
  select m.id, m.user_id, coalesce(su.email, u.email)::text, m.kind, m.title, m.body, m.link
  from marked m
  join public.profiles p on p.id = m.user_id
  join auth.users u on u.id = m.user_id
  left join public.shop_casts c on c.cast_id = m.user_id
  left join auth.users su on su.id = c.shop_id and public.shop_ok(c.shop_id)
  cross join s
  where p.status <> 'withdrawn'
    and (c.cast_id is null or su.id is not null)
    and coalesce(su.email, u.email) is not null
    and coalesce(su.email, u.email) <> ''
    and case m.kind
          when 'order' then s.mail_order and p.notify_order
          when 'kyc' then s.mail_kyc
          when 'payout' then s.mail_payout
          else false
        end;
$$;
revoke all on function public.claim_mail_batch(integer) from public, anon, authenticated;
grant execute on function public.claim_mail_batch(integer) to service_role;

-- -----------------------------------------------------------------------------
-- 10. 店の退会とロール（再点検 #49）
-- -----------------------------------------------------------------------------
-- 退会の中身（0038 の withdraw_internal のまま。店なら、持っているキャラの取引中の注文と残高も見る。
-- 運営の強制の退会（p_force）は、今までどおり残高だけを飛ばす。取引中の注文は飛ばさない）
create or replace function public.withdraw_internal(p_user uuid, p_actor uuid, p_reason text, p_force boolean)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_p       public.profiles;
  v_avatars text[];
  v_listing text[];
  v_post    text[];
  v_videos  text[];
  v_kyc     text[];
begin
  select * into v_p from public.profiles where id = p_user for update;
  if not found or v_p.status = 'withdrawn' then
    raise exception 'pantia:bad_state';
  end if;
  -- 店なら、持っているキャラの注文と残高も見る（退会すると店はキャラの発送・入金を扱えなくなるため。再点検 #49）
  if exists (select 1 from public.orders o
             where (o.seller_id = p_user or o.buyer_id = p_user
                    or o.seller_id in (select c.cast_id from public.shop_casts c where c.shop_id = p_user))
               and o.status in ('pending', 'paid', 'preparing', 'shipped')) then
    raise exception 'pantia:open_orders';
  end if;
  if exists (select 1 from public.payouts p where p.user_id = p_user and p.status = 'requested') then
    raise exception 'pantia:payout_open';
  end if;
  if not p_force and exists (
    select 1 from public.ledger_entries e
    where e.user_id = p_user or e.user_id in (select c.cast_id from public.shop_casts c where c.shop_id = p_user)
    group by e.user_id
    having sum(e.amount) <> 0
  ) then
    raise exception 'pantia:balance_left';
  end if;

  v_avatars := array_remove(array[v_p.avatar_path, v_p.cover_path], null) || coalesce(v_p.photo_paths, '{}');
  select coalesce(array_agg(x), '{}') into v_listing
  from public.listings l, unnest(l.image_paths) x where l.seller_id = p_user and l.sales_count = 0;
  select coalesce(array_agg(x), '{}') into v_post
  from public.posts po, unnest(po.image_paths) x where po.author_id = p_user;
  -- 0038: 動画の最初のコマの絵（post-images）と、動画（post-videos）も消す対象に入れる
  v_post := v_post || coalesce((select array_agg(po.video_poster_path) from public.posts po where po.author_id = p_user and po.video_poster_path is not null), '{}');
  select coalesce(array_agg(po.video_path), '{}') into v_videos
  from public.posts po where po.author_id = p_user and po.video_path is not null;
  select coalesce(array_agg(x), '{}') into v_kyc
  from public.kyc_applications k, unnest(k.document_paths) x where k.user_id = p_user;
  update public.kyc_applications
  set status = 'rejected', reject_reason = '退会', resubmit_allowed = false, decided_at = now(), decided_by = p_actor
  where user_id = p_user and status in ('pending', 'reviewing');
  update public.kyc_applications set document_paths = '{}', documents_purged_at = coalesce(documents_purged_at, now())
  where user_id = p_user and (cardinality(document_paths) > 0 or documents_purged_at is null);

  update public.listings set status = 'deleted' where seller_id = p_user and status <> 'deleted';
  update public.listings set image_paths = '{}' where seller_id = p_user and sales_count = 0;
  delete from public.posts where author_id = p_user;
  delete from public.post_comments where author_id = p_user;
  delete from public.post_likes where user_id = p_user;
  delete from public.follows where follower_id = p_user or seller_id = p_user;
  delete from public.favorites where user_id = p_user;
  delete from public.cart_items where user_id = p_user;
  delete from public.saved_addresses where user_id = p_user;
  delete from public.bank_accounts where user_id = p_user;
  delete from public.blocks where blocker_id = p_user or blocked_id = p_user;
  delete from public.notifications where user_id = p_user;
  update public.profiles
  set status = 'withdrawn', nickname = '退会したユーザー', bio = '', avatar_path = null, cover_path = null, photo_paths = '{}',
      occupation = null, age = null, height_cm = null, body_type = null, supported_options = '{}', ng_note = '',
      accept_messages = false, notify_order = false, notify_message = false, notify_follow = false, notify_news = false,
      notify_new_post = false, notify_new_listing = false
  where id = p_user;
  insert into public.user_sanctions (user_id, kind, reason, admin_id) values (p_user, 'withdraw', left(coalesce(p_reason, ''), 500), p_actor);
  perform public.audit(coalesce(p_actor, p_user), 'user.withdraw', 'user', p_user::text,
    jsonb_build_object('by_admin', p_actor is not null, 'reason', left(coalesce(p_reason, ''), 200)));
  return jsonb_build_object('purge_paths', jsonb_build_object(
    'avatars', to_jsonb(v_avatars), 'listing-images', to_jsonb(v_listing), 'post-images', to_jsonb(v_post), 'post-videos', to_jsonb(v_videos),
    'kyc-documents', to_jsonb(v_kyc)));
end;
$$;
revoke all on function public.withdraw_internal(uuid, uuid, text, boolean) from public, anon, authenticated;

-- 出品者をやめられるか（0006 の seller_can_leave。承認済みの店は購入者へロールを替えられない：
-- 替えると、店はキャラの注文・入金の画面を使えなくなるため。替えたいときは運営が店を取り消してから）
create or replace function public.seller_can_leave(p_user uuid)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select case
    when exists (select 1 from public.shops s where s.user_id = p_user and s.status = 'approved') then 'shop_role'
    when exists (select 1 from public.orders o where o.seller_id = p_user and o.status in ('pending', 'paid', 'preparing', 'shipped')) then 'open_orders'
    when exists (select 1 from public.payouts p where p.user_id = p_user and p.status = 'requested') then 'payout_open'
    when coalesce((select sum(e.amount) from public.ledger_entries e where e.user_id = p_user), 0) <> 0 then 'balance_left'
    else null end;
$$;
revoke all on function public.seller_can_leave(uuid) from public, anon, authenticated;
