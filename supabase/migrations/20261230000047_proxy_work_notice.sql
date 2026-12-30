-- 0047 代理配送の作業の知らせと、終わったときの出品者への知らせ（先方の依頼 2026-12-30）
--   1. 運営あてのメール（0039 の enqueue_admin_mail。宛先は site_settings.admin_mail_to）を2回積む:
--        proxy_request … 代理配送の注文の支払いが済んだとき（依頼が入った）
--        proxy_arrive  … 出品者が運営の送り先へ発送したとき（作業が始まる）
--      書くのは注文番号・商品名・出品者と購入者のニックネーム・出品者の荷物の配送会社と追跡番号まで。
--      購入者の氏名・住所・電話は書かない（管理画面の「宛先を表示」で見る。見た記録が残る）。
--      利用者が決める文字（商品名・ニックネーム）の . : / @ は全角にする（メールの中で押せるリンクにしない。0039・0043 と同じ）。
--      積むのに失敗しても、支払い・発送は止めない（警告だけ残す）。種類ごとに1時間に1通にまとまるのは 0039 のまま
--   2. admin_proxy_reship: 中身は 0036 のまま、出品者へのお知らせを足した（追跡番号・お届け先は書かない）
--   3. admin_proxy_orders: 中身は 0036 のまま、「出品者の発送待ち」（requested）の絞り込みと、出品者の荷物の配送会社・追跡番号を足した
--   4. admin_proxy_counts: 管理画面のメニューとベルの件数だけを返す（どの画面でも読むので、一覧は作らない）
--   消す操作は無い。流し直しても同じ形になる
-- =============================================================================

create or replace function public.orders_proxy_admin_mail()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_seller text;
  v_buyer  text;
  v_what   text;
begin
  if not new.anonymous or new.status is not distinct from old.status or new.status not in ('paid', 'shipped') then
    return null;
  end if;
  begin
    select p.nickname into v_seller from public.profiles p where p.id = new.seller_id;
    select p.nickname into v_buyer from public.profiles p where p.id = new.buyer_id;
    v_what := '注文: #' || new.order_no::text || E'\n'
      || '商品: ' || translate(regexp_replace(left(new.title, 100), '[[:cntrl:]]', ' ', 'g'), '.:/@', '．：／＠') || E'\n'
      || '出品者（発送元）: ' || translate(coalesce(v_seller, '退会したユーザー'), '.:/@', '．：／＠') || E'\n'
      || '購入者（お届け先）: ' || translate(coalesce(v_buyer, '退会したユーザー'), '.:/@', '．：／＠') || ' さん';
    if new.status = 'paid' then
      perform public.enqueue_admin_mail('proxy_request', '代理配送の依頼が入りました',
        '代理配送の注文の支払いが済みました。出品者が運営の送り先へ発送したら、もう一度お知らせします。' || E'\n' || v_what,
        '/admin/orders/' || new.id::text, 'proxy_request:' || new.id::text);
    else
      perform public.enqueue_admin_mail('proxy_arrive', '代理配送の作業が発生しました',
        '出品者が運営の送り先へ商品を発送しました。届いたら管理画面で到着を登録し、購入者へ送ったら「発送を完了」を押してください。お届け先の住所も管理画面で見られます。'
          || E'\n' || v_what || E'\n'
          || '出品者の荷物: ' || case new.carrier when 'yamato' then 'ヤマト運輸' when 'sagawa' then '佐川急便'
                                                  when 'japanpost' then '日本郵便' else 'その他' end
          || coalesce(' 追跡番号 ' || new.tracking_no, '（追跡番号は店舗で管理）'),
        '/admin/orders/' || new.id::text, 'proxy_arrive:' || new.id::text);
    end if;
  exception when others then
    raise warning 'pantia: 運営あての知らせを積めませんでした（代理配送 %）: %', new.id, sqlerrm;
  end;
  return null;
end;
$$;
revoke all on function public.orders_proxy_admin_mail() from public, anon, authenticated, service_role;

create or replace trigger orders_proxy_admin_mail
  after update of status on public.orders
  for each row execute function public.orders_proxy_admin_mail();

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
  -- 出品者にも、終わったことだけを知らせる（追跡番号・お届け先は書かない。届け先の地域が分かるため）
  if v_o.seller_id is not null then
    perform public.notify(v_o.seller_id, 'order', '運営が購入者へ発送しました（代理配送）',
      '注文 ' || (select string_agg('#' || x::text, '・' order by x) from unnest(v_nos) x)
        || ' を、運営から購入者へ発送しました。購入者の受け取りの連絡か、決まった日数がたつと取引が完了します。',
      '/orders/' || p_order::text);
  end if;
  return jsonb_build_object('count', v_n, 'order_nos', to_jsonb(v_nos), 'tracking_no', v_tracking);
end;
$$;
revoke all on function public.admin_proxy_reship(uuid, uuid, text, text) from public, anon, authenticated;
grant execute on function public.admin_proxy_reship(uuid, uuid, text, text) to service_role;

create or replace function public.admin_proxy_orders(p_admin uuid, p_state text, p_page integer)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_size  constant integer := 20;
  v_state text := case when p_state in ('requested', 'waiting', 'arrived', 'reshipped') then p_state else 'waiting' end;
  v_off   integer := (least(greatest(coalesce(p_page, 1), 1), 10000) - 1) * 20;
  v_rows  jsonb;
  v_count jsonb;
begin
  perform public.assert_admin(p_admin);
  with base as (
    select o.id, o.order_no, o.title, o.buyer_id, o.seller_id, o.status, o.delivery, o.shipment_id, o.shipped_at,
           r.legacy, r.arrived_at, r.reshipped_at, r.carrier, r.tracking_no,
           case when o.status in ('paid', 'preparing') then 'requested'
                when o.status = 'shipped' and r.arrived_at is null then 'waiting'
                when o.status = 'shipped' and r.arrived_at is not null and r.reshipped_at is null then 'arrived'
                when r.reshipped_at is not null and o.status <> 'cancelled' then 'reshipped' end as state
    from public.orders o
    left join public.proxy_reships r on r.order_id = o.id
    where o.anonymous and o.status in ('paid', 'preparing', 'shipped', 'completed')
  )
  select jsonb_build_object(
           'requested', count(*) filter (where state = 'requested'),
           'waiting', count(*) filter (where state = 'waiting'),
           'arrived', count(*) filter (where state = 'arrived'),
           'reshipped', count(*) filter (where state = 'reshipped'))
  into v_count
  from base;

  with base as (
    select o.id, o.order_no, o.title, o.buyer_id, o.seller_id, o.status, o.delivery, o.shipment_id, o.shipped_at,
           o.paid_at, o.carrier as seller_carrier, o.tracking_no as seller_tracking,
           coalesce(r.legacy, false) as legacy, r.arrived_at, r.reshipped_at, r.carrier, r.tracking_no,
           case when o.status in ('paid', 'preparing') then 'requested'
                when o.status = 'shipped' and r.arrived_at is null then 'waiting'
                when o.status = 'shipped' and r.arrived_at is not null and r.reshipped_at is null then 'arrived'
                when r.reshipped_at is not null and o.status <> 'cancelled' then 'reshipped' end as state
    from public.orders o
    left join public.proxy_reships r on r.order_id = o.id
    where o.anonymous and o.status in ('paid', 'preparing', 'shipped', 'completed')
  ), picked as (
    select b.* from base b
    where b.state = v_state
    order by case when v_state = 'requested' then b.paid_at when v_state = 'waiting' then b.shipped_at when v_state = 'arrived' then b.arrived_at end asc nulls last,
             case when v_state = 'reshipped' then b.reshipped_at end desc nulls last,
             b.order_no
    limit v_size offset v_off
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', p.id, 'order_no', p.order_no, 'title', p.title, 'buyer_id', p.buyer_id, 'seller_id', p.seller_id,
           'status', p.status, 'delivery', p.delivery, 'shipped_at', p.shipped_at, 'legacy', p.legacy,
           'arrived_at', p.arrived_at, 'reshipped_at', p.reshipped_at, 'carrier', p.carrier, 'tracking_no', p.tracking_no,
           'paid_at', p.paid_at, 'seller_carrier', p.seller_carrier, 'seller_tracking', p.seller_tracking,
           -- 同じ箱のほかの注文の番号（取り消しは除く）
           'box_nos', (select coalesce(jsonb_agg(o2.order_no order by o2.order_no), '[]'::jsonb) from public.orders o2
                       where o2.shipment_id = p.shipment_id and o2.id <> p.id and o2.status <> 'cancelled'))
         order by case when v_state = 'requested' then p.paid_at when v_state = 'waiting' then p.shipped_at when v_state = 'arrived' then p.arrived_at end asc nulls last,
                  case when v_state = 'reshipped' then p.reshipped_at end desc nulls last,
                  p.order_no), '[]'::jsonb)
  into v_rows
  from picked p;
  return jsonb_build_object('state', v_state, 'counts', v_count, 'rows', v_rows, 'page_size', v_size);
end;
$$;
revoke all on function public.admin_proxy_orders(uuid, text, integer) from public, anon, authenticated;
grant execute on function public.admin_proxy_orders(uuid, text, integer) to service_role;

create or replace function public.admin_proxy_counts(p_admin uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform public.assert_admin(p_admin);
  return (
    select jsonb_build_object(
      'requested', count(*) filter (where o.status in ('paid', 'preparing')),
      'waiting', count(*) filter (where o.status = 'shipped' and r.arrived_at is null),
      'arrived', count(*) filter (where o.status = 'shipped' and r.arrived_at is not null and r.reshipped_at is null))
    from public.orders o
    left join public.proxy_reships r on r.order_id = o.id
    where o.anonymous and o.status in ('paid', 'preparing', 'shipped'));
end;
$$;
revoke all on function public.admin_proxy_counts(uuid) from public, anon, authenticated;
grant execute on function public.admin_proxy_counts(uuid) to service_role;
