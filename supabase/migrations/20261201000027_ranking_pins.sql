-- 0027 週間ランキングに運営の固定を足す（先方の声 ㉝ 2026-12-01）
--
-- 先方の声: 「週間ランキングを手動で変更できるようにして欲しい」。社長の決め: 「上に固定＋残りは自動」。
--   ・表 ranking_pins: 種類（sellers=女の子・listings=商品）ごとに、1〜10位のどこに誰（どれ）を置くか。
--     同じ順位には1つ、同じ相手は1か所だけ。読めるのは service_role（管理画面）だけで、書けるのは関数だけ
--   ・weekly_ranking（0006 の集計のまま）: 固定した相手がいま出せる（自動の集計と同じ条件を満たす）なら、その順位に置く。
--     空いた順位は自動の集計の順で埋め、固定した相手は自動の分には出さない（2回出さない）。
--     出せない相手（停止・本人確認が切れた・非公開にした商品など）の固定は飛ばし、その順位も自動で埋める。
--     件数（p_limit）が違っても同じ並びの先頭を返す（トップの数件と /ranking の上位がずれない）。
--     固定は件数に関係なく1〜10位まで見て並べ、最後に先頭の p_limit 件を取る
--     行に pinned（固定か）を足す。画面は固定があるとき「運営のおすすめを含みます」と書く（集計だけに見せない）
--   ・admin_pin_ranking / admin_unpin_ranking（管理者だけ。service_role から呼ぶ）。記録 ranking.pin / ranking.unpin
--   ・固定できるのは、女の子: 売手で、利用中・本人確認済みの人。商品: 公開か売り切れで、フォロワー限定でない物

-- -----------------------------------------------------------------------------
-- 1. 固定の表
-- -----------------------------------------------------------------------------
create table public.ranking_pins (
  kind      text not null check (kind in ('sellers', 'listings')),
  position  smallint not null check (position between 1 and 10),
  -- 女の子なら profiles.id、商品なら listings.id（2つの表を指すので外部キーは付けない。出せない相手は集計で飛ばす）
  target_id uuid not null,
  pinned_by uuid not null references public.profiles (id),
  pinned_at timestamptz not null default now(),
  primary key (kind, position),
  unique (kind, target_id)
);
alter table public.ranking_pins enable row level security;
revoke all on public.ranking_pins from anon, authenticated;
revoke insert, update, delete, truncate on public.ranking_pins from service_role;

-- -----------------------------------------------------------------------------
-- 2. 週間ランキング（固定を置いてから、空いた順位を自動で埋める）
-- -----------------------------------------------------------------------------
create or replace function public.weekly_ranking(p_kind text default 'sellers', p_limit integer default 20)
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
      where p.role = 'seller' and p.status = 'active' and p.kyc_status = 'approved' and not public.is_blocked_with(p.id)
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
revoke all on function public.weekly_ranking(text, integer) from public;
grant execute on function public.weekly_ranking(text, integer) to anon, authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 3. 固定する・外す（管理者だけ。service_role から呼ぶ）
-- -----------------------------------------------------------------------------
create or replace function public.admin_pin_ranking(p_admin uuid, p_kind text, p_position integer, p_target uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public.assert_admin(p_admin);
  if p_kind is null or p_kind not in ('sellers', 'listings') or p_position is null or p_position not between 1 and 10
     or p_target is null then
    raise exception 'pantia:bad_request' using errcode = '22023';
  end if;
  if p_kind = 'sellers' then
    if not exists (select 1 from public.profiles p where p.id = p_target and p.role = 'seller') then
      raise exception 'pantia:not_found';
    end if;
    if not exists (select 1 from public.profiles p where p.id = p_target and p.status = 'active' and p.kyc_status = 'approved') then
      raise exception 'pantia:bad_state';
    end if;
  else
    if not exists (select 1 from public.listings l where l.id = p_target and l.status <> 'deleted') then
      raise exception 'pantia:not_found';
    end if;
    if not exists (select 1 from public.listings l where l.id = p_target and l.status in ('published', 'sold') and not l.followers_only) then
      raise exception 'pantia:bad_state';
    end if;
  end if;
  -- 同じ相手の固定は新しい順位へ移す。同じ順位にいた相手は外す
  delete from public.ranking_pins rp where rp.kind = p_kind and (rp.target_id = p_target or rp.position = p_position);
  insert into public.ranking_pins (kind, position, target_id, pinned_by) values (p_kind, p_position, p_target, p_admin);
  perform public.audit(p_admin, 'ranking.pin', 'ranking', p_kind || ':' || p_position::text,
    jsonb_build_object('kind', p_kind, 'position', p_position, 'target', p_target));
end;
$$;
revoke all on function public.admin_pin_ranking(uuid, text, integer, uuid) from public, anon, authenticated;
grant execute on function public.admin_pin_ranking(uuid, text, integer, uuid) to service_role;

create or replace function public.admin_unpin_ranking(p_admin uuid, p_kind text, p_position integer)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_target uuid;
begin
  perform public.assert_admin(p_admin);
  if p_kind is null or p_kind not in ('sellers', 'listings') or p_position is null or p_position not between 1 and 10 then
    raise exception 'pantia:bad_request' using errcode = '22023';
  end if;
  delete from public.ranking_pins rp where rp.kind = p_kind and rp.position = p_position returning rp.target_id into v_target;
  if v_target is not null then
    perform public.audit(p_admin, 'ranking.unpin', 'ranking', p_kind || ':' || p_position::text,
      jsonb_build_object('kind', p_kind, 'position', p_position, 'target', v_target));
  end if;
end;
$$;
revoke all on function public.admin_unpin_ranking(uuid, text, integer) from public, anon, authenticated;
grant execute on function public.admin_unpin_ranking(uuid, text, integer) to service_role;
