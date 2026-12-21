-- 0036 代理配送の到着と再発送（先方の配送仕様書 2026-12-21「05 画面ごとの表示と発送の手順」の運営・代理配送）
--   代理配送（今のコードでは orders.anonymous。画面の呼び名は「代理配送」）の流れ:
--     1. 出品者は運営の転送先へ送り、追跡番号を登録する（ship_order・ship_shipment。今までどおり。注文は shipped）
--     2. 運営が「到着」を登録し、注文と中身を照らし合わせる（照合のメモ）          … admin_proxy_arrived（ここで作る）
--     3. 運営が購入者の指定先（自宅か郵便局留め）へ運営の名義で「再発送」し、追跡番号を購入者に知らせる … admin_proxy_reship（ここで作る）
--     4. 購入者の受け取りの連絡か、再発送から設定の日数（郵便局留めは14日）で取引完了
--
-- ▼個人情報（28 §P1）
--   ・再発送の追跡番号から、購入者の届け先の地域が分かることがある。照合のメモも運営の控え。
--     orders に列を足すと出品者が行ごと読める（orders_party_read）ので、別の表 proxy_reships に置く。
--   ・proxy_reships は購入者本人だけが読める（RLS）。列の許可は時刻・配送会社・追跡番号・移行前の印だけで、
--     照合のメモと登録した管理者は購入者にも見せない。出品者・ログインなしは読めない。書くのは下の関数だけ（service_role も直に書けない）。
--   ・再発送の宛先は、運営が管理画面で「宛先を表示」を押したときだけ admin_proxy_address で読む（代理配送の注文・発送済みの間だけ。
--     見るたびに order.proxy_address_view を記録。キャラの口座の admin_character_bank と同じ形）。
--   ・再発送のお知らせは購入者だけ（取引のチャットは出品者も見るので書かない）。注文のメールは今までどおり題とリンクだけ（追跡番号は画面で見る）。
--
-- ▼同じ箱（orders.shipment_id。0030）
--   出品者は箱をまとめて送るので、到着と再発送も箱でまとめる（追跡番号は1つ）。箱のうち、その時点で条件に合う注文だけにかける
--   （到着は「出品者が発送済みで、同じ荷物（配送会社・追跡番号が同じ）で、まだ到着でない」注文。
--    出品者が箱の注文を別々の荷物で送ったときは、届いた荷物の注文だけを到着にする。再発送は「到着済みで、まだ再発送でない」注文）。
--   取り消した注文（cancelled）は、到着・再発送・お知らせの注文番号のどれにも入らない。
--   2人の管理者が同じ箱を同時に操作してもデッドロックにならないよう、箱の注文を ship_shipment と同じ順で先にすべて押さえる。
--
-- ▼自動の取引完了・受け取りの連絡（auto_complete_orders・complete_order を作り直す。中身は 0031・0004 の写しで、そこだけ替えた）
--   ・代理配送の注文は、再発送の前は自動でも受け取りの連絡でも完了しない。日数は再発送の時刻から数える（郵便局留めの14日も同じ）。
--   ・この migration より前に発送済み（shipped）だった代理配送の注文は、再発送の記録が無いまま止まらないよう、
--     legacy の印の行を入れ、今までどおり（出品者の発送から数える・受け取りの連絡もできる）にする。
--   ・運営に着いたあとの再発送の期限は決めない（仕様書 07 で「要確認」）。
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. proxy_reships: 代理配送の注文ごとの到着・再発送の記録
-- -----------------------------------------------------------------------------
create table public.proxy_reships (
  order_id     uuid primary key references public.orders (id) on delete cascade,
  -- RLS で購入者本人だけに見せるための写し（注文の buyer_id と同じ）
  buyer_id     uuid not null references public.profiles (id),
  shipment_id  uuid not null,
  -- 0036 より前に発送済みだった代理配送の注文。自動の取引完了・受け取りの連絡は今までどおり（出品者の発送から数える）
  legacy       boolean not null default false,
  arrived_at   timestamptz,
  arrived_by   uuid references public.profiles (id) on delete set null,
  -- 照合のメモ（運営の控え。住所・氏名・電話は書かない。画面にも出す）
  check_note   text not null default '' constraint proxy_reships_note_check
                 check (char_length(check_note) <= 500 and check_note !~ '[\x01-\x09\x0b-\x1f\x7f]'),
  carrier      text constraint proxy_reships_carrier_check check (carrier in ('yamato', 'sagawa', 'japanpost', 'other')),
  tracking_no  text constraint proxy_reships_tracking_check check (tracking_no ~ '^[0-9A-Z-]{4,30}$'),
  reshipped_at timestamptz,
  reshipped_by uuid references public.profiles (id) on delete set null,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  constraint proxy_reships_order_check check (
    reshipped_at is null or (arrived_at is not null and carrier is not null and tracking_no is not null))
);
create index proxy_reships_shipment_idx on public.proxy_reships (shipment_id);
create index proxy_reships_buyer_idx on public.proxy_reships (buyer_id);
create trigger proxy_reships_touch before update on public.proxy_reships for each row execute function public.touch_updated_at();

alter table public.proxy_reships enable row level security;
revoke all on public.proxy_reships from anon, authenticated;
-- 書くのは下の関数（security definer）だけ。管理画面は service_role で読むだけ
revoke insert, update, delete, truncate on public.proxy_reships from service_role;
grant select on public.proxy_reships to service_role;
-- 購入者に許す列（照合のメモ・登録した管理者は許さない）
grant select (order_id, buyer_id, legacy, arrived_at, carrier, tracking_no, reshipped_at) on public.proxy_reships to authenticated;
create policy proxy_reships_buyer_read on public.proxy_reships for select to authenticated
  using (buyer_id = (select auth.uid()));

-- 移行前に発送済みの代理配送の注文は、今までどおり（上の ▼自動の取引完了）
insert into public.proxy_reships (order_id, buyer_id, shipment_id, legacy)
select o.id, o.buyer_id, o.shipment_id, true
from public.orders o
where o.anonymous and o.status = 'shipped'
on conflict (order_id) do nothing;

-- -----------------------------------------------------------------------------
-- 2. 管理者: 到着を登録する（照合のメモ）。出品者が発送済みの代理配送の注文だけ。
--    同じ箱で、同じ荷物（配送会社・追跡番号が同じ）の発送済みの注文をまとめて。
--    出品者が箱の注文を別々の荷物で送ったときは、届いた荷物の注文だけを到着にする（届いていない方は未着のまま）
--    押さえる順: 箱の注文をすべて ship_shipment と同じ順（作った時刻・注文番号）で先に押さえる（2人の管理者が同じ箱を
--    同時に操作してもデッドロックにしない）。状態はそのあとで確かめる
-- -----------------------------------------------------------------------------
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
-- 3. 管理者: 再発送を登録する（配送会社・追跡番号）。到着のあとだけ。同じ箱の到着済みの注文をまとめて（追跡番号は1つ）。
--    購入者にお知らせ（追跡番号つき）。チャットには書かない（出品者も見る）
--    押さえる順は到着と同じ（箱の注文をすべて先に。そのあとで状態を確かめる）
-- -----------------------------------------------------------------------------
create or replace function public.admin_proxy_reship(p_admin uuid, p_order uuid, p_carrier text, p_tracking text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_tracking text := upper(btrim(coalesce(p_tracking, '')));
  v_carrier  text;
  v_o        public.orders;
  v_r        public.proxy_reships;
  v_row      record;
  v_nos      bigint[] := '{}';
  v_n        integer := 0;
begin
  perform public.assert_admin(p_admin);
  if p_carrier is null or p_carrier not in ('yamato', 'sagawa', 'japanpost', 'other') or v_tracking !~ '^[0-9A-Z-]{4,30}$' then
    raise exception 'pantia:bad_tracking' using errcode = '22023';
  end if;
  v_carrier := case p_carrier when 'yamato' then 'ヤマト運輸' when 'sagawa' then '佐川急便'
                              when 'japanpost' then '日本郵便' else 'その他' end;
  select * into v_o from public.orders o where o.id = p_order;
  if not found then
    raise exception 'pantia:not_proxy' using errcode = '22023';
  end if;
  perform 1 from public.orders o where o.shipment_id = v_o.shipment_id order by o.created_at, o.order_no for update;
  select * into v_o from public.orders o where o.id = p_order;
  if not v_o.anonymous then
    raise exception 'pantia:not_proxy' using errcode = '22023';
  end if;
  if v_o.status <> 'shipped' then
    raise exception 'pantia:bad_state';
  end if;
  select * into v_r from public.proxy_reships r where r.order_id = p_order for update;
  if not found or v_r.arrived_at is null then
    raise exception 'pantia:not_arrived';
  end if;
  if v_r.reshipped_at is not null then
    raise exception 'pantia:bad_state';
  end if;
  for v_row in
    select o.id, o.order_no from public.orders o
    join public.proxy_reships r on r.order_id = o.id
    where o.shipment_id = v_o.shipment_id and o.anonymous and o.status = 'shipped'
      and r.arrived_at is not null and r.reshipped_at is null
    order by o.order_no
    for update of r
  loop
    update public.proxy_reships
    set carrier = p_carrier, tracking_no = v_tracking, reshipped_at = now(), reshipped_by = p_admin
    where order_id = v_row.id;
    perform public.audit(p_admin, 'order.proxy_reshipped', 'order', v_row.id::text,
      jsonb_build_object('order_no', v_row.order_no, 'carrier', p_carrier, 'tracking_no', v_tracking));
    v_nos := v_nos || v_row.order_no;
    v_n := v_n + 1;
  end loop;
  perform public.notify(v_o.buyer_id, 'order', '運営から商品を発送しました',
    '注文 ' || (select string_agg('#' || x::text, '・' order by x) from unnest(v_nos) x)
      || ' を、運営からお届け先へ発送しました。' || v_carrier || ' 追跡番号：' || v_tracking,
    '/orders/' || p_order::text);
  return jsonb_build_object('count', v_n, 'order_nos', to_jsonb(v_nos), 'tracking_no', v_tracking);
end;
$$;
revoke all on function public.admin_proxy_reship(uuid, uuid, text, text) from public, anon, authenticated;
grant execute on function public.admin_proxy_reship(uuid, uuid, text, text) to service_role;

-- -----------------------------------------------------------------------------
-- 4. 管理者: 再発送の宛先を読む（代理配送の注文・出品者が発送済みの間だけ。見るたびに記録）
--    お届け先は取引の終わりから90日で消える（cleanup_retention）。無ければ null
-- -----------------------------------------------------------------------------
create or replace function public.admin_proxy_address(p_admin uuid, p_order uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_o     public.orders;
  v_a     public.order_addresses;
  v_found boolean;
begin
  perform public.assert_admin(p_admin);
  select * into v_o from public.orders o where o.id = p_order;
  if not found or not v_o.anonymous then
    raise exception 'pantia:not_proxy' using errcode = '22023';
  end if;
  if v_o.status <> 'shipped' then
    raise exception 'pantia:bad_state';
  end if;
  select * into v_a from public.order_addresses a where a.order_id = p_order;
  v_found := found;
  perform public.audit(p_admin, 'order.proxy_address_view', 'order', p_order::text,
    jsonb_build_object('order_no', v_o.order_no, 'found', v_found));
  if not v_found then
    return null;
  end if;
  return jsonb_build_object(
    'delivery', v_a.delivery, 'post_office', v_a.post_office, 'name', v_a.name, 'postal', v_a.postal,
    'prefecture', v_a.prefecture, 'address1', v_a.address1, 'address2', v_a.address2, 'phone', v_a.phone);
end;
$$;
revoke all on function public.admin_proxy_address(uuid, uuid) from public, anon, authenticated;
grant execute on function public.admin_proxy_address(uuid, uuid) to service_role;

-- -----------------------------------------------------------------------------
-- 5. 管理者: 代理配送の注文の一覧（記録しない）。p_state:
--      waiting   … 運営に未着（出品者が発送済み・到着の登録なし。移行前の注文も入る）。発送の古い順
--      arrived   … 到着済み・未発送。到着の古い順
--      reshipped … 再発送済み（取り消しは除く）。再発送の新しい順
--    1ページ20件。件数は3つとも返す。宛先は返さない
-- -----------------------------------------------------------------------------
create or replace function public.admin_proxy_orders(p_admin uuid, p_state text, p_page integer)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_size  constant integer := 20;
  v_state text := case when p_state in ('waiting', 'arrived', 'reshipped') then p_state else 'waiting' end;
  v_off   integer := (least(greatest(coalesce(p_page, 1), 1), 10000) - 1) * 20;
  v_rows  jsonb;
  v_count jsonb;
begin
  perform public.assert_admin(p_admin);
  with base as (
    select o.id, o.order_no, o.title, o.buyer_id, o.seller_id, o.status, o.delivery, o.shipment_id, o.shipped_at,
           r.legacy, r.arrived_at, r.reshipped_at, r.carrier, r.tracking_no,
           case when o.status = 'shipped' and r.arrived_at is null then 'waiting'
                when o.status = 'shipped' and r.arrived_at is not null and r.reshipped_at is null then 'arrived'
                when r.reshipped_at is not null and o.status <> 'cancelled' then 'reshipped' end as state
    from public.orders o
    left join public.proxy_reships r on r.order_id = o.id
    where o.anonymous and o.status in ('shipped', 'completed')
  )
  select jsonb_build_object(
           'waiting', count(*) filter (where state = 'waiting'),
           'arrived', count(*) filter (where state = 'arrived'),
           'reshipped', count(*) filter (where state = 'reshipped'))
  into v_count
  from base;

  with base as (
    select o.id, o.order_no, o.title, o.buyer_id, o.seller_id, o.status, o.delivery, o.shipment_id, o.shipped_at,
           coalesce(r.legacy, false) as legacy, r.arrived_at, r.reshipped_at, r.carrier, r.tracking_no,
           case when o.status = 'shipped' and r.arrived_at is null then 'waiting'
                when o.status = 'shipped' and r.arrived_at is not null and r.reshipped_at is null then 'arrived'
                when r.reshipped_at is not null and o.status <> 'cancelled' then 'reshipped' end as state
    from public.orders o
    left join public.proxy_reships r on r.order_id = o.id
    where o.anonymous and o.status in ('shipped', 'completed')
  ), picked as (
    select b.* from base b
    where b.state = v_state
    order by case when v_state = 'waiting' then b.shipped_at when v_state = 'arrived' then b.arrived_at end asc nulls last,
             case when v_state = 'reshipped' then b.reshipped_at end desc nulls last,
             b.order_no
    limit v_size offset v_off
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', p.id, 'order_no', p.order_no, 'title', p.title, 'buyer_id', p.buyer_id, 'seller_id', p.seller_id,
           'status', p.status, 'delivery', p.delivery, 'shipped_at', p.shipped_at, 'legacy', p.legacy,
           'arrived_at', p.arrived_at, 'reshipped_at', p.reshipped_at, 'carrier', p.carrier, 'tracking_no', p.tracking_no,
           -- 同じ箱のほかの注文の番号（取り消しは除く）
           'box_nos', (select coalesce(jsonb_agg(o2.order_no order by o2.order_no), '[]'::jsonb) from public.orders o2
                       where o2.shipment_id = p.shipment_id and o2.id <> p.id and o2.status <> 'cancelled'))
         order by case when v_state = 'waiting' then p.shipped_at when v_state = 'arrived' then p.arrived_at end asc nulls last,
                  case when v_state = 'reshipped' then p.reshipped_at end desc nulls last,
                  p.order_no), '[]'::jsonb)
  into v_rows
  from picked p;
  return jsonb_build_object('state', v_state, 'counts', v_count, 'rows', v_rows, 'page_size', v_size);
end;
$$;
revoke all on function public.admin_proxy_orders(uuid, text, integer) from public, anon, authenticated;
grant execute on function public.admin_proxy_orders(uuid, text, integer) to service_role;

-- -----------------------------------------------------------------------------
-- 6. 自動の取引完了（cron。service_role だけ）。中身は 0031 のまま、代理配送の所だけ替えた:
--    代理配送の注文（移行前の印が無い物）は、再発送の前は選ばない。日数は再発送の時刻から数える
-- -----------------------------------------------------------------------------
create or replace function public.auto_complete_orders()
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_days integer;
  v_po   integer;
  v_id   uuid;
  v_n    integer := 0;
begin
  select auto_complete_days into v_days from public.site_settings where id;
  v_po := greatest(v_days, public.post_office_auto_complete_days());
  for v_id in
    select o.id from public.orders o
    left join public.proxy_reships r on r.order_id = o.id
    where o.status = 'shipped'
      -- 代理配送は再発送のあと（移行前の注文は今までどおり）
      and (not o.anonymous or coalesce(r.legacy, false) or r.reshipped_at is not null)
      and (case when o.anonymous and not coalesce(r.legacy, false) then r.reshipped_at else o.shipped_at end)
          < now() - make_interval(days => case when o.delivery = 'post_office' then v_po else v_days end)
    order by o.shipped_at
    limit 500
  loop
    perform public.finish_order(v_id, true);
    v_n := v_n + 1;
  end loop;
  return v_n;
end;
$$;
revoke all on function public.auto_complete_orders() from public, anon, authenticated;
grant execute on function public.auto_complete_orders() to service_role;

-- -----------------------------------------------------------------------------
-- 7. 購入者: 受け取った（取引完了）。中身は 0004 のまま、代理配送の所だけ替えた:
--    代理配送の注文は、運営からの再発送の前は受け取りの連絡ができない（移行前の注文は今までどおり）
-- -----------------------------------------------------------------------------
create or replace function public.complete_order(p_order uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not exists (
    select 1 from public.orders o
    where o.id = p_order and o.buyer_id = (select auth.uid()) and o.status = 'shipped'
  ) then
    raise exception 'pantia:bad_state';
  end if;
  if exists (
    select 1 from public.orders o
    left join public.proxy_reships r on r.order_id = o.id
    where o.id = p_order and o.anonymous and not coalesce(r.legacy, false) and r.reshipped_at is null
  ) then
    raise exception 'pantia:not_reshipped';
  end if;
  perform public.finish_order(p_order, false);
end;
$$;
revoke all on function public.complete_order(uuid) from public, anon;
grant execute on function public.complete_order(uuid) to authenticated;
