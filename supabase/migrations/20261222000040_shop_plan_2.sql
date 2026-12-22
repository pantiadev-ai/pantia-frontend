-- 0040 shop plan 2 — 店舗プランの第2段（店のキャラの公開を始め、注文・売上・入金を店舗で扱う。2026-12-22）
--
-- 第1段（0037）で作った店舗とキャラの上に、次を足す:
--   1. 止めを外す: shop_cast_held を false にする（0037 の 3b。trigger と式は残すので、また止めるときはここを true の式に戻す）
--   2. 注文の RLS: 出品者の読み（orders_party_read）とお届け先（order_addresses_seller）を acting_ids に。
--      お届け先は今の出品者と同じ範囲（代理配送でない・支払い済み〜発送済み）。代理配送の注文では店にも見せない
--   3. 注文の操作: prepare_order・ship_order・prepare_shipment・ship_shipment・seller_cancel_order_run・seller_order_money を
--      acts_for に（中身は 0004・0030・0035 のまま、出品者の確かめだけ替えた）。呼んだ人が利用中か、に加えて出品者（キャラ）が利用中かも見る。
--      店が操作したときは監査ログに actor＝店舗のユーザーで残す（shop.order_prepare・shop.order_ship。取り消しは order.seller_cancel の actor を
--      呼んだ人にし、detail に出品者を残す）
--   4. 手数料の率: seller_fee_rate（0034）を作り直し、承認済みの店のキャラにも店の率を返す（引数と返り値は同じ）
--   5. 売上と入金: shop_sales（キャラ別の売上と残高）・shop_request_payout（キャラの残高を店の台帳へまとめて、店の口座へ申請）。
--      台帳の種類に shop_sweep を足す。キャラは自分では request_payout を使えない
--   6. 店は自分のキャラの商品をカート・お気に入りに入れられない（cart_own_insert・favorites_own_insert）
--   7. 店はキャラのつぶやきに付いたコメントを消せる（post_comments_delete）
--   8. 店舗プランの申込みが届いたら、運営あてに知らせを1通積む（0039 の enqueue_admin_mail。個人情報は書かない）
--   9. 店のキャラとのメッセージ（チャット）は第2段では扱わない。会話と関数は auth.uid() のままで、店はキャラあての会話を読めないので、
--      購入者がキャラへ送る・キャラとの会話を開くのを DB で断る（pantia:shop_cast_messages）。発送などの知らせ（system・shipping）は今までどおり届く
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
  select false;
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
  -- 本人か、承認済みの店でそのキャラを持っている人の注文だけ（ほかは入金前などと同じく bad_state）
  select o2.seller_id into v_seller from public.orders o2 where o2.id = p_order;
  if v_seller is null or not public.acts_for(v_seller) then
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
begin
  if v_uid is null or not public.shop_ok(v_uid)
     or not exists (select 1 from public.profiles p where p.id = v_uid and p.role = 'seller' and p.status = 'active') then
    raise exception 'pantia:not_allowed' using errcode = '42501';
  end if;
  -- 同じ店の申請を1本ずつ通す（request_payout と同じ鍵）
  perform pg_advisory_xact_lock(hashtext('pantia.payout:' || v_uid::text));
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
  insert into public.payouts (id, user_id, amount, fee, net, bank_name, branch_name, account_type, account_number, account_last4, holder_kana)
  values (v_id, v_uid, p_amount, v_set.payout_fee, p_amount - v_set.payout_fee, v_bank.bank_name, v_bank.branch_name,
          v_bank.account_type, v_bank.account_number, right(v_bank.account_number, 4), v_bank.holder_kana);
  insert into public.ledger_entries (user_id, kind, amount, payout_id, note)
  values (v_uid, 'payout', -p_amount, v_id, left('振込申請（' || v_bank.bank_name || '）', 100));
  perform public.audit(v_uid, 'payout.request', 'payout', v_id::text,
    jsonb_build_object('amount', p_amount, 'shop', true, 'swept', v_sum, 'casts', v_n));
  return v_id;
end;
$$;
revoke all on function public.shop_request_payout(integer) from public, anon;
grant execute on function public.shop_request_payout(integer) to authenticated;

-- 振込申請（0004 のまま。店のキャラは自分では申請しない＝店の一括の入金だけ）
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
  ) or exists (select 1 from public.shop_casts c where c.cast_id = v_uid) then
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
-- 9. 店のキャラとのメッセージは、第2段では扱わない
--    threads・messages の RLS と関数（0005・0012・0023）は auth.uid() の当事者だけを見るので、店はキャラあての会話を読めず返事もできない。
--    届かない会話を作らないように、購入者からキャラへの送信（text・image・item）を trigger で断り、open_thread も断る。
--    発送などの知らせ（post_system_message の system・shipping）は今までどおり届く。店舗への連絡は、店舗の特定商取引法の表記から
-- -----------------------------------------------------------------------------
create or replace function public.messages_shop_cast()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.kind in ('text', 'image', 'item') and exists (
    select 1 from public.threads t
    join public.shop_casts c on c.cast_id in (t.seller_id, t.buyer_id)
    where t.id = new.thread_id
  ) then
    raise exception 'pantia:shop_cast_messages';
  end if;
  return new;
end;
$$;
revoke all on function public.messages_shop_cast() from public, anon, authenticated, service_role;

drop trigger if exists messages_shop_cast on public.messages;
create trigger messages_shop_cast
  before insert on public.messages
  for each row execute function public.messages_shop_cast();

-- 0005 の open_thread。購入者が店のキャラとの会話を開くのを断る1行だけ足した（ほかは同じ）
create or replace function public.open_thread(p_other uuid)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid  uuid := (select auth.uid());
  v_me   public.profiles;
  v_them public.profiles;
  v_id   uuid;
  v_deal boolean;
begin
  select * into v_me from public.profiles where id = v_uid;
  if not found or v_me.status <> 'active' or v_me.kyc_status <> 'approved' then
    raise exception 'pantia:kyc_required' using errcode = '42501';
  end if;
  select * into v_them from public.profiles where id = p_other;
  if not found or v_them.status <> 'active' or v_them.role = v_me.role or public.blocked_between(v_uid, p_other) then
    raise exception 'pantia:unavailable';
  end if;
  if exists (select 1 from public.shop_casts c where c.cast_id in (p_other, v_uid)) then
    raise exception 'pantia:shop_cast_messages';
  end if;
  if v_me.role = 'buyer' then
    select id into v_id from public.threads where seller_id = p_other and buyer_id = v_uid;
    if v_id is not null then
      return v_id;
    end if;
    v_deal := exists (select 1 from public.orders o where o.seller_id = p_other and o.buyer_id = v_uid and o.status <> 'pending');
    if not public.seller_is_public(p_other) or (not v_them.accept_messages and not v_deal) then
      raise exception 'pantia:messages_closed';
    end if;
    return public.ensure_thread(p_other, v_uid);
  end if;
  select id into v_id from public.threads where seller_id = v_uid and buyer_id = p_other;
  if v_id is not null then
    return v_id;
  end if;
  if not exists (select 1 from public.orders o where o.seller_id = v_uid and o.buyer_id = p_other and o.status <> 'pending') then
    raise exception 'pantia:unavailable';
  end if;
  return public.ensure_thread(v_uid, p_other);
end;
$$;
revoke all on function public.open_thread(uuid) from public, anon;
grant execute on function public.open_thread(uuid) to authenticated;
