-- 0031 送料を入れた集計と、郵便局留めの自動の取引完了（0030 の続き。2026-12-20）
--
-- ・出品者のダッシュボード（seller_stats）: 売上を「小計 ＋ 出品者が受け取る送料」にする。
--   手数料後（seller_net）は送料を含むので、小計のままだと手数料後が売上より大きく出ていた（点検の指摘）
-- ・管理のダッシュボード（admin_dashboard）: 手数料収入（fee_month）に、送料の行き先が運営（'operator'）の送料を足す。
--   送料の行き先（public.shipping_fee_to）を替えたときに、集計も付いてくるようにする
-- ・自動の取引完了（auto_complete_orders）: 郵便局留めの注文は発送から public.post_office_auto_complete_days()（14日）。
--   設定の日数のほうが長ければ設定の日数。自宅などの注文は今までどおり設定の日数（社長の答え 2026-12-20）
-- 関数の中身は 0004・0006 のまま、上の所だけ替えた（引数・権限も同じ）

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
    where o.status = 'shipped'
      and o.shipped_at < now() - make_interval(days => case when o.delivery = 'post_office' then v_po else v_days end)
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

create or replace function public.admin_dashboard(p_admin uuid, p_months integer default 6)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_tz     text := 'Asia/Tokyo';
  v_month  timestamptz := date_trunc('month', now() at time zone v_tz) at time zone v_tz;
  v_prev   timestamptz := (date_trunc('month', now() at time zone v_tz) - interval '1 month') at time zone v_tz;
  v_months integer := least(greatest(coalesce(p_months, 6), 1), 24);
  v_out    jsonb;
begin
  perform public.assert_admin(p_admin);
  with paid as (
    select o.* from public.orders o where o.paid_at is not null and o.status <> 'cancelled'
  )
  select jsonb_build_object(
    'sales_month',       (select coalesce(sum(total), 0) from paid where paid_at >= v_month),
    'sales_prev',        (select coalesce(sum(total), 0) from paid where paid_at >= v_prev and paid_at < v_month),
    -- 運営の受け取り = 手数料 ＋ 匿名配送 ＋ 送料の行き先が運営の送料（0031。'seller_fee' の送料の手数料は fee に入っている）
    'fee_month',         (select coalesce(sum(fee + anonymous_fee + case when shipping_fee_to = 'operator' then shipping_fee else 0 end), 0)
                          from paid where paid_at >= v_month),
    'trades_month',      (select count(*) from paid where paid_at >= v_month),
    'trades_prev',       (select count(*) from paid where paid_at >= v_prev and paid_at < v_month),
    'trades_total',      (select count(*) from paid),
    'users_total',       (select count(*) from public.profiles where status <> 'withdrawn'),
    'users_month',       (select count(*) from public.profiles where created_at >= v_month),
    'sellers_month',     (select count(*) from public.profiles where created_at >= v_month and role = 'seller'),
    'buyers_month',      (select count(*) from public.profiles where created_at >= v_month and role = 'buyer'),
    'rating_avg',        (select round(avg(rating)::numeric, 2) from public.reviews where status = 'visible'),
    'reviews_total',     (select count(*) from public.reviews where status = 'visible'),
    'kyc_open',          (select count(*) from public.kyc_applications where status in ('pending', 'reviewing')),
    'reports_open',      (select count(*) from public.reports where status in ('open', 'reviewing')),
    'role_requests_open',(select count(*) from public.role_change_requests where status = 'pending'),
    'held_open',         (select (select count(*) from public.messages where status = 'held')
                               + (select count(*) from public.posts where status = 'held')
                               + (select count(*) from public.post_comments where status = 'held')),
    'refunds_open',      (select count(*) from public.orders where needs_refund),
    'payouts_open_sum',  (select coalesce(sum(amount), 0) from public.payouts where status = 'requested'),
    'payouts_open_n',    (select count(*) from public.payouts where status = 'requested'),
    'payouts_paid_sum',  (select coalesce(sum(amount), 0) from public.payouts where status = 'paid' and decided_at >= v_month),
    'payouts_paid_n',    (select count(*) from public.payouts where status = 'paid' and decided_at >= v_month),
    'monthly', (
      select coalesce(jsonb_agg(jsonb_build_object('month', to_char(m, 'YYYY-MM'), 'sales', coalesce(s.amount, 0)) order by m), '[]'::jsonb)
      from generate_series(date_trunc('month', now() at time zone v_tz) - make_interval(months => v_months - 1),
                           date_trunc('month', now() at time zone v_tz), interval '1 month') m
      left join (
        select date_trunc('month', paid_at at time zone v_tz) as mm, sum(total) as amount from paid group by 1
      ) s on s.mm = m
    ),
    'categories', (
      select coalesce(jsonb_agg(jsonb_build_object('category', category, 'n', n, 'amount', amount) order by n desc), '[]'::jsonb)
      from (select category, count(*) as n, sum(total) as amount from paid where paid_at >= v_month group by category) c
    ),
    'new_users_week', (
      select coalesce(jsonb_agg(jsonb_build_object('day', to_char(d, 'YYYY-MM-DD'), 'n', coalesce(u.n, 0)) order by d), '[]'::jsonb)
      from generate_series((now() at time zone v_tz)::date - 6, (now() at time zone v_tz)::date, interval '1 day') d
      left join (
        select (created_at at time zone v_tz)::date as dd, count(*) as n from public.profiles
        where created_at >= now() - interval '8 days' group by 1
      ) u on u.dd = d::date
    ),
    'moderation_month', jsonb_build_object(
      'held',      (select count(*) from public.audit_logs where action = 'moderation.held' and created_at >= v_month),
      'approved',  (select count(*) from public.audit_logs where action = 'moderation.approve' and created_at >= v_month),
      'hidden',    (select count(*) from public.audit_logs where action in ('moderation.hide', 'listing.hidden', 'listing.deleted') and created_at >= v_month),
      'suspended', (select count(*) from public.audit_logs where action = 'user.suspend' and created_at >= v_month)
    )
  ) into v_out;
  return v_out;
end;
$$;
revoke all on function public.admin_dashboard(uuid, integer) from public, anon, authenticated;
grant execute on function public.admin_dashboard(uuid, integer) to service_role;

create or replace function public.seller_stats(p_period text default 'month')
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid   uuid := (select auth.uid());
  v_tz    text := 'Asia/Tokyo';
  v_month timestamptz := date_trunc('month', now() at time zone v_tz) at time zone v_tz;
  v_prev  timestamptz := (date_trunc('month', now() at time zone v_tz) - interval '1 month') at time zone v_tz;
  v_unit  text := case when p_period in ('week', 'month', 'year') then p_period else 'month' end;
  v_out   jsonb;
begin
  if v_uid is null or not exists (select 1 from public.profiles where id = v_uid and role = 'seller') then
    raise exception 'pantia:not_allowed' using errcode = '42501';
  end if;
  -- 売上 = 小計 ＋ 出品者が受け取る送料（0031。手数料後の seller_net が売上より大きく出ないように）
  with mine as (
    select o.*, o.subtotal + case when o.shipping_fee_to = 'operator' then 0 else o.shipping_fee end as sales
    from public.orders o where o.seller_id = v_uid and o.paid_at is not null and o.status <> 'cancelled'
  )
  select jsonb_build_object(
    'sales_month',     (select coalesce(sum(sales), 0) from mine where paid_at >= v_month),
    'net_month',       (select coalesce(sum(seller_net), 0) from mine where paid_at >= v_month),
    'sales_prev',      (select coalesce(sum(sales), 0) from mine where paid_at >= v_prev and paid_at < v_month),
    'count_month',     (select count(*) from mine where paid_at >= v_month),
    'count_prev',      (select count(*) from mine where paid_at >= v_prev and paid_at < v_month),
    'sales_total',     (select coalesce(sum(sales), 0) from mine),
    'count_total',     (select count(*) from mine),
    'published',       (select count(*) from public.listings where seller_id = v_uid and status = 'published'),
    'published_same_day', (select count(*) from public.listings where seller_id = v_uid and status = 'published' and same_day),
    'listings_total',  (select count(*) from public.listings where seller_id = v_uid and status <> 'deleted'),
    'open_orders',     (select count(*) from public.orders where seller_id = v_uid and status in ('paid', 'preparing')),
    'series', (
      select coalesce(jsonb_agg(jsonb_build_object('label', lbl, 'sales', coalesce(s.amount, 0)) order by b), '[]'::jsonb)
      from (
        select b, case v_unit when 'week' then to_char(b, 'MM/DD') when 'month' then to_char(b, 'YYYY-MM') else to_char(b, 'YYYY') end as lbl
        from generate_series(
          case v_unit when 'week' then (now() at time zone v_tz)::date - 6
                      when 'month' then date_trunc('month', now() at time zone v_tz) - interval '6 months'
                      else date_trunc('year', now() at time zone v_tz) - interval '2 years' end,
          case v_unit when 'week' then (now() at time zone v_tz)::date::timestamp
                      when 'month' then date_trunc('month', now() at time zone v_tz)
                      else date_trunc('year', now() at time zone v_tz) end,
          case v_unit when 'week' then interval '1 day' when 'month' then interval '1 month' else interval '1 year' end
        ) b
      ) g
      left join (
        select date_trunc(case v_unit when 'week' then 'day' else v_unit end, paid_at at time zone v_tz) as bb, sum(sales) as amount
        from mine group by 1
      ) s on s.bb = g.b
    )
  ) into v_out;
  return v_out;
end;
$$;
revoke all on function public.seller_stats(text) from public, anon;
grant execute on function public.seller_stats(text) to authenticated;
