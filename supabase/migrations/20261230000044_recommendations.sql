-- 0044 「おすすめ」を順位の固定から切り離し、公開のランキングから件数と固定の印を外す（先方の依頼 2026-12-30）
--
-- 先方の声: 「週間ランキングに販売数が載ってる、それは表示させない」「ランキングで『オススメ』と表示されることと、
--   ランキングの順位の手動操作は機能を別にしたい。おススメは運営が管理画面から選んで、順位で決まるものではない」
--   ・weekly_ranking_rows（0027 の weekly_ranking の中身のまま。順位・件数・固定の印つき）: service_role（管理画面）と、下の関数だけが使う
--     1つだけ変える: 女の子の条件を seller_is_public にそろえる（使えない店のキャストは、女の子の一覧・商品と同じく出さない）
--   ・weekly_ranking（公開）: 並びは同じ。返す項目を名指しで選び、件数（n・sales_count・score）と固定の印（pinned）を返さない。
--     代わりに recommended（運営がおすすめに選んだか）を足す。順位の固定とは関係しない
--   ・表 recommendations: 運営が選んだおすすめ。種類（sellers=女の子・listings=商品）と相手。読めるのは service_role だけで、書けるのは関数だけ
--   ・admin_recommend / admin_unrecommend（管理者だけ。service_role から呼ぶ）。記録 recommendation.add / recommendation.remove
--   ・今の固定（ranking_pins）は変えない。おすすめにも写さない（運営が選び直す）

-- -----------------------------------------------------------------------------
-- 1. おすすめの表
-- -----------------------------------------------------------------------------
create table if not exists public.recommendations (
  kind       text not null check (kind in ('sellers', 'listings')),
  -- 女の子なら profiles.id、商品なら listings.id（2つの表を指すので外部キーは付けない。出せない相手はランキングに出ないので札も出ない）
  target_id  uuid not null,
  created_by uuid not null references public.profiles (id),
  created_at timestamptz not null default now(),
  primary key (kind, target_id)
);
create index if not exists recommendations_created_by_idx on public.recommendations (created_by);
alter table public.recommendations enable row level security;
revoke all on public.recommendations from anon, authenticated;
revoke insert, update, delete, truncate on public.recommendations from service_role;

-- -----------------------------------------------------------------------------
-- 2. 順位・件数・固定の印つきの並び（管理画面と weekly_ranking だけが使う）
-- -----------------------------------------------------------------------------
create or replace function public.weekly_ranking_rows(p_kind text default 'sellers', p_limit integer default 20)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_limit integer := least(greatest(coalesce(p_limit, 20), 1), 50);
  v_since timestamptz := now() - interval '7 days';
begin
  if p_kind = 'listings' then
    return (
      with cand as (
        -- 点数はこの7日の分だけ（売れた数×3＋付いたお気に入り）。同点はこれまでのお気に入りの数で並べる（0006 のまま）
        select l.id, l.title, l.price, l.category, l.image_paths[1] as image_path, l.like_count, l.seller_id,
               s.public_name as seller_name, l.status,
               coalesce(wo.n, 0) * 3 + coalesce(wf.n, 0) as score
        from public.listings l
        join public.profiles s on s.id = l.seller_id
        left join (
          select o.listing_id, count(*) as n from public.orders o
          where o.paid_at >= v_since and o.status <> 'cancelled' and o.listing_id is not null
          group by o.listing_id
        ) wo on wo.listing_id = l.id
        left join (
          select f.listing_id, count(*) as n from public.favorites f where f.created_at >= v_since group by f.listing_id
        ) wf on wf.listing_id = l.id
        where l.status in ('published', 'sold') and not l.followers_only and public.seller_is_public(l.seller_id)
          and not public.is_blocked_with(l.seller_id)
      ),
      pins as (
        select rp.position as slot, c.id
        from public.ranking_pins rp
        join cand c on c.id = rp.target_id
        where rp.kind = 'listings'
      ),
      auto as (
        select c.id, row_number() over (order by c.score desc, c.like_count desc, c.id) as k
        from cand c
        where c.id not in (select p.id from pins p)
      ),
      free as (
        select g.slot, row_number() over (order by g.slot) as k
        from generate_series(1, greatest(v_limit, 10)) as g(slot)
        where g.slot not in (select p.slot from pins p)
      ),
      merged as (
        select p.slot, p.id, true as pinned from pins p
        union all
        select f.slot, a.id, false from free f join auto a on a.k = f.k
      )
      select coalesce(jsonb_agg(to_jsonb(c) || jsonb_build_object('pinned', m.pinned) order by m.slot), '[]'::jsonb)
      from (select * from merged order by slot limit v_limit) m
      join cand c on c.id = m.id
    );
  end if;
  return (
    with cand as (
      select p.id, p.public_name, p.avatar_path, p.age, p.occupation, p.sales_count, p.follower_count, p.last_seen_at,
             case when p.rating_count > 0 then round(p.rating_sum::numeric / p.rating_count, 1) else 0 end as rating,
             p.rating_count,
             (select count(*) from public.orders o where o.seller_id = p.id and o.paid_at >= v_since and o.status <> 'cancelled') as n
      from public.profiles p
      where public.seller_is_public(p.id) and not public.is_blocked_with(p.id)
    ),
    pins as (
      select rp.position as slot, c.id
      from public.ranking_pins rp
      join cand c on c.id = rp.target_id
      where rp.kind = 'sellers'
    ),
    auto as (
      select c.id, row_number() over (order by c.n desc, c.rating desc, c.sales_count desc, c.id) as k
      from cand c
      where c.id not in (select p.id from pins p)
    ),
    free as (
      select g.slot, row_number() over (order by g.slot) as k
      from generate_series(1, greatest(v_limit, 10)) as g(slot)
      where g.slot not in (select p.slot from pins p)
    ),
    merged as (
      select p.slot, p.id, true as pinned from pins p
      union all
      select f.slot, a.id, false from free f join auto a on a.k = f.k
    )
    select coalesce(jsonb_agg(to_jsonb(c) || jsonb_build_object('pinned', m.pinned) order by m.slot), '[]'::jsonb)
    from (select * from merged order by slot limit v_limit) m
    join cand c on c.id = m.id
  );
end;
$$;
revoke all on function public.weekly_ranking_rows(text, integer) from public, anon, authenticated;
grant execute on function public.weekly_ranking_rows(text, integer) to service_role;

-- -----------------------------------------------------------------------------
-- 3. 公開の週間ランキング（誰でも呼べる。返す項目は名指しで選び、中の件数や固定の印が後から混ざらないようにする）
-- -----------------------------------------------------------------------------
create or replace function public.weekly_ranking(p_kind text default 'sellers', p_limit integer default 20)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(jsonb_agg(
    case when p_kind = 'listings' then
      jsonb_build_object(
        'id', t.x -> 'id', 'title', t.x -> 'title', 'price', t.x -> 'price', 'category', t.x -> 'category',
        'image_path', t.x -> 'image_path', 'like_count', t.x -> 'like_count', 'seller_id', t.x -> 'seller_id',
        'seller_name', t.x -> 'seller_name', 'status', t.x -> 'status', 'recommended', r.target_id is not null)
    else
      jsonb_build_object(
        'id', t.x -> 'id', 'public_name', t.x -> 'public_name', 'avatar_path', t.x -> 'avatar_path', 'age', t.x -> 'age',
        'occupation', t.x -> 'occupation', 'follower_count', t.x -> 'follower_count', 'last_seen_at', t.x -> 'last_seen_at',
        'rating', t.x -> 'rating', 'rating_count', t.x -> 'rating_count', 'recommended', r.target_id is not null)
    end order by t.ord), '[]'::jsonb)
  from jsonb_array_elements(public.weekly_ranking_rows(p_kind, p_limit)) with ordinality as t(x, ord)
  left join public.recommendations r
    on r.kind = case when p_kind = 'listings' then 'listings' else 'sellers' end and r.target_id = (t.x ->> 'id')::uuid;
$$;
revoke all on function public.weekly_ranking(text, integer) from public;
grant execute on function public.weekly_ranking(text, integer) to anon, authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 4. おすすめに選ぶ・外す（管理者だけ。service_role から呼ぶ）
-- -----------------------------------------------------------------------------
create or replace function public.admin_recommend(p_admin uuid, p_kind text, p_target uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public.assert_admin(p_admin);
  if p_kind is null or p_kind not in ('sellers', 'listings') or p_target is null then
    raise exception 'pantia:bad_request' using errcode = '22023';
  end if;
  if p_kind = 'sellers' then
    if not exists (select 1 from public.profiles p where p.id = p_target and p.role = 'seller') then
      raise exception 'pantia:not_found';
    end if;
    if not public.seller_is_public(p_target) then
      raise exception 'pantia:bad_state';
    end if;
  else
    if not exists (select 1 from public.listings l where l.id = p_target and l.status <> 'deleted') then
      raise exception 'pantia:not_found';
    end if;
    if not exists (select 1 from public.listings l where l.id = p_target and l.status in ('published', 'sold') and not l.followers_only
                     and public.seller_is_public(l.seller_id)) then
      raise exception 'pantia:bad_state';
    end if;
  end if;
  -- もう選んである相手は、そのまま（二重に押しても記録を増やさない）
  insert into public.recommendations (kind, target_id, created_by) values (p_kind, p_target, p_admin)
  on conflict (kind, target_id) do nothing;
  if found then
    perform public.audit(p_admin, 'recommendation.add', 'recommendation', p_kind || ':' || p_target::text,
      jsonb_build_object('kind', p_kind, 'target', p_target));
  end if;
end;
$$;
revoke all on function public.admin_recommend(uuid, text, uuid) from public, anon, authenticated;
grant execute on function public.admin_recommend(uuid, text, uuid) to service_role;

create or replace function public.admin_unrecommend(p_admin uuid, p_kind text, p_target uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public.assert_admin(p_admin);
  if p_kind is null or p_kind not in ('sellers', 'listings') or p_target is null then
    raise exception 'pantia:bad_request' using errcode = '22023';
  end if;
  delete from public.recommendations r where r.kind = p_kind and r.target_id = p_target;
  if found then
    perform public.audit(p_admin, 'recommendation.remove', 'recommendation', p_kind || ':' || p_target::text,
      jsonb_build_object('kind', p_kind, 'target', p_target));
  end if;
end;
$$;
revoke all on function public.admin_unrecommend(uuid, text, uuid) from public, anon, authenticated;
grant execute on function public.admin_unrecommend(uuid, text, uuid) to service_role;
