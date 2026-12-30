-- 0045 reactions — SNS のような「通知」（フォロー・つぶやきのいいね・商品のお気に入り。2026-12-30）
--
-- 先方の依頼:「フォローやいいねされたら『通知』はサイト内でできて欲しい。メールにはこなくていい。サイト内のお知らせには入れず、
-- わかりやすくどこかに表示されるように。全キャラ管理画面、店舗管理画面」
--
--   1. 表 reactions を足す（お知らせ notifications とは別。だれが・だれに・何に）。同じ人の同じ物は1行だけ
--      （付けたり外したりをくり返しても増えない。取り消されたら、未読の行だけ消す）
--   2. follows・post_likes・favorites の trigger で行を作る。通知の失敗で、いいねやフォローを失敗させない
--   3. フォローのお知らせ（notifications の kind = 'follow'）を作るのをやめる（follows_count）。前の行は消さず、写しを reactions に入れる
--   4. 読む・既読にする関数: 本人と店（own_ids。0043 が先に要る）の my_reactions*、運営のキャラの admin_reactions*（店のキャストの分は出さない）
--   5. ブロック・退会・出品の削除で、その分の通知を消す。保存期間はお知らせと同じ（cleanup_retention）
--
-- 相手の id（actor_id）は画面の利用者に見せない（今までも、だれがいいねしたかの id は出品者に見せていない）。表は直に読めず、関数が
-- 公開名（購入者は K***さん）だけを返す。メールは送らない（claim_mail_batch は order・kyc・payout だけで、この表は見ない）。
-- profiles.notify_follow は使わなくなった（列は残す）。

-- -----------------------------------------------------------------------------
-- 1. 表
-- -----------------------------------------------------------------------------
create table if not exists public.reactions (
  id         uuid primary key default gen_random_uuid(),
  -- 通知を受け取る出品者（ふつうの売手・店のキャスト・運営のキャラ）
  owner_id   uuid not null references public.profiles (id) on delete cascade,
  -- した人。前のフォローのお知らせの写しで、もうフォローを外した人の分だけ null（note に前の文を残す）
  actor_id   uuid references public.profiles (id) on delete cascade,
  kind       text not null check (kind in ('follow', 'post_like', 'favorite')),
  post_id    uuid references public.posts (id) on delete cascade,
  listing_id uuid references public.listings (id) on delete cascade,
  note       text not null default '' check (char_length(note) <= 300),
  -- 前のお知らせの写しなら、その行の id（流し直しても二重に入れない）
  legacy_id  uuid unique,
  read_at    timestamptz,
  created_at timestamptz not null default now(),
  constraint reactions_target check (
    (kind = 'follow' and post_id is null and listing_id is null)
    or (kind = 'post_like' and post_id is not null and listing_id is null)
    or (kind = 'favorite' and listing_id is not null and post_id is null)
  ),
  constraint reactions_actor check (actor_id is not null or legacy_id is not null)
);
-- 同じ人の同じ物は1行。actor_id が先頭なので、退会・ブロックで「その人の分」を消すときにも使う
create unique index if not exists reactions_once_idx on public.reactions (actor_id, owner_id, kind, post_id, listing_id) nulls not distinct
  where actor_id is not null;
create index if not exists reactions_owner_idx on public.reactions (owner_id, created_at desc);
create index if not exists reactions_unread_idx on public.reactions (owner_id) where read_at is null;
-- つぶやき・出品を消したときの後始末（外部キー）用
create index if not exists reactions_post_idx on public.reactions (post_id) where post_id is not null;
create index if not exists reactions_listing_idx on public.reactions (listing_id) where listing_id is not null;

-- 画面の利用者は直に読めず、書けない（下の関数だけ。RLS の方針も作らない＝0件）
alter table public.reactions enable row level security;
revoke all on public.reactions from public, anon, authenticated;
revoke all on public.reactions from service_role;

-- -----------------------------------------------------------------------------
-- 2. 行を作る・取り消す
-- -----------------------------------------------------------------------------
-- 1件入れる（trigger からだけ）。失敗しても例外を外へ出さない（いいね・フォローのほうは必ず通す）
create or replace function public.reaction_add(p_owner uuid, p_actor uuid, p_kind text, p_post uuid, p_listing uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_shop uuid;
begin
  if p_owner is null or p_actor is null or p_owner = p_actor then
    return;
  end if;
  -- 店のキャストなら、店が自分で付けた分と、店がブロックしている相手の分も入れない
  select c.shop_id into v_shop from public.shop_casts c where c.cast_id = p_owner;
  if p_actor = v_shop or public.blocked_between(p_owner, p_actor) or (v_shop is not null and public.blocked_between(v_shop, p_actor)) then
    return;
  end if;
  insert into public.reactions (owner_id, actor_id, kind, post_id, listing_id)
  values (p_owner, p_actor, p_kind, p_post, p_listing)
  on conflict do nothing;
exception when others then
  raise warning 'reaction_add failed: %', sqlstate;
end;
$$;
revoke all on function public.reaction_add(uuid, uuid, text, uuid, uuid) from public, anon, authenticated;

-- 取り消された分の、未読の行だけを消す（読んだ行は残し、付け直しても新しい通知にしない）
create or replace function public.reaction_undo(p_actor uuid, p_kind text, p_owner uuid, p_post uuid, p_listing uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  delete from public.reactions r
  where r.actor_id = p_actor and r.kind = p_kind and r.read_at is null
    and (p_owner is null or r.owner_id = p_owner)
    and r.post_id is not distinct from p_post and r.listing_id is not distinct from p_listing;
exception when others then
  raise warning 'reaction_undo failed: %', sqlstate;
end;
$$;
revoke all on function public.reaction_undo(uuid, text, uuid, uuid, uuid) from public, anon, authenticated;

create or replace function public.follows_reaction()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    perform public.reaction_add(new.seller_id, new.follower_id, 'follow', null, null);
  else
    perform public.reaction_undo(old.follower_id, 'follow', old.seller_id, null, null);
  end if;
  return null;
end;
$$;
revoke all on function public.follows_reaction() from public, anon, authenticated;
drop trigger if exists follows_reaction on public.follows;
create trigger follows_reaction after insert or delete on public.follows for each row execute function public.follows_reaction();

create or replace function public.post_likes_reaction()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    perform public.reaction_add((select p.author_id from public.posts p where p.id = new.post_id), new.user_id, 'post_like', new.post_id, null);
  else
    perform public.reaction_undo(old.user_id, 'post_like', null, old.post_id, null);
  end if;
  return null;
end;
$$;
revoke all on function public.post_likes_reaction() from public, anon, authenticated;
drop trigger if exists post_likes_reaction on public.post_likes;
create trigger post_likes_reaction after insert or delete on public.post_likes for each row execute function public.post_likes_reaction();

create or replace function public.favorites_reaction()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    perform public.reaction_add((select l.seller_id from public.listings l where l.id = new.listing_id), new.user_id, 'favorite', null, new.listing_id);
  else
    perform public.reaction_undo(old.user_id, 'favorite', null, null, old.listing_id);
  end if;
  return null;
end;
$$;
revoke all on function public.favorites_reaction() from public, anon, authenticated;
drop trigger if exists favorites_reaction on public.favorites;
create trigger favorites_reaction after insert or delete on public.favorites for each row execute function public.favorites_reaction();

-- -----------------------------------------------------------------------------
-- 3. フォローのお知らせをやめ、前の分を写す
-- -----------------------------------------------------------------------------
-- 0003 の版から、お知らせ（notify）だけを外した
create or replace function public.follows_count()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    update public.profiles set follower_count = follower_count + 1 where id = new.seller_id;
    update public.profiles set following_count = following_count + 1 where id = new.follower_id;
    return new;
  else
    update public.profiles set follower_count = greatest(follower_count - 1, 0) where id = old.seller_id;
    update public.profiles set following_count = greatest(following_count - 1, 0) where id = old.follower_id;
    return old;
  end if;
end;
$$;
revoke all on function public.follows_count() from public, anon, authenticated;

-- 前のフォローのお知らせ。お知らせとフォローは同じ取引で入った（時刻が同じ）ので、時刻で相手を引ける。
-- もうフォローを外した人の分は相手が分からないので、前の文（K***さんが…）をそのまま残す
insert into public.reactions (owner_id, actor_id, kind, note, legacy_id, read_at, created_at)
select n.user_id, f.follower_id, 'follow', case when f.follower_id is null then n.body else '' end, n.id, n.read_at, n.created_at
from public.notifications n
left join lateral (
  select x.follower_id from public.follows x
  where x.seller_id = n.user_id and x.created_at = n.created_at
  limit 1
) f on true
where n.kind = 'follow'
on conflict do nothing;

-- -----------------------------------------------------------------------------
-- 4. 読む・既読にする
-- -----------------------------------------------------------------------------
-- 同じつぶやき・同じ商品の分を1行にまとめて、新しい順に返す（フォローは1人1行）。中から呼ぶだけ
--   actor_seller は、した人が公開中の出品者のときだけ（プロフィールへのリンク用。購入者の id は返さない）
create or replace function public.reactions_grouped(p_owners uuid[], p_limit integer, p_offset integer)
returns table (kind text, owner_id uuid, owner_name text, post_id uuid, listing_id uuid, subject text,
               actor_name text, actor_seller uuid, people integer, unread integer, note text, latest_at timestamptz)
language sql
stable
security definer
set search_path = ''
as $$
  with g as (
    select r.kind, r.owner_id, r.post_id, r.listing_id,
           (array_agg(r.actor_id order by r.created_at desc, r.id))[1] as actor_id,
           count(*)::integer as people,
           (count(*) filter (where r.read_at is null))::integer as unread,
           max(r.note) as note,
           max(r.created_at) as latest_at,
           (array_agg(r.id order by r.created_at desc, r.id))[1] as id
    from public.reactions r
    where r.owner_id = any (p_owners)
    group by r.kind, r.owner_id, r.post_id, r.listing_id, case when r.kind = 'follow' then r.id end
    order by max(r.created_at) desc, 10
    limit least(greatest(coalesce(p_limit, 20), 1), 100) offset greatest(coalesce(p_offset, 0), 0)
  )
  select g.kind, g.owner_id, o.nickname, g.post_id, g.listing_id,
         left(coalesce(po.body, l.title, ''), 60),
         -- 停止中・退会・公開していない出品者の名前は出さない（画面では「退会したユーザー」）
         case when a.status = 'active' and (a.role <> 'seller' or public.seller_is_public(a.id)) then a.public_name end,
         case when a.role = 'seller' and public.seller_is_public(a.id) then a.id end,
         g.people, g.unread, g.note, g.latest_at
  from g
  join public.profiles o on o.id = g.owner_id
  left join public.profiles a on a.id = g.actor_id
  left join public.posts po on po.id = g.post_id
  left join public.listings l on l.id = g.listing_id
  order by g.latest_at desc, g.id;
$$;
revoke all on function public.reactions_grouped(uuid[], integer, integer) from public, anon, authenticated;

-- 本人と、承認済みの店ならそのキャストの分（own_ids。お知らせの RLS と同じ範囲。acting_ids だと、管理者の画面に運営のキャラ全員の分が混ざる）。p_owner で1人に絞る（扱えない人なら0件）
create or replace function public.my_reactions(p_owner uuid default null, p_limit integer default 20, p_offset integer default 0)
returns table (kind text, owner_id uuid, owner_name text, post_id uuid, listing_id uuid, subject text,
               actor_name text, actor_seller uuid, people integer, unread integer, note text, latest_at timestamptz)
language sql
stable
security definer
set search_path = ''
as $$
  select * from public.reactions_grouped(array(select a from public.own_ids() a where p_owner is null or a = p_owner), p_limit, p_offset);
$$;
revoke all on function public.my_reactions(uuid, integer, integer) from public, anon;
grant execute on function public.my_reactions(uuid, integer, integer) to authenticated;

-- 未読の数（受け取った人ごと。0件の人は返さない）
create or replace function public.my_reactions_unread()
returns table (owner_id uuid, unread integer)
language sql
stable
security definer
set search_path = ''
as $$
  select r.owner_id, count(*)::integer from public.reactions r
  where r.read_at is null and r.owner_id in (select public.own_ids())
  group by r.owner_id;
$$;
revoke all on function public.my_reactions_unread() from public, anon;
grant execute on function public.my_reactions_unread() to authenticated;

-- 開いた画面の分を既読にする。p_before は画面のいちばん新しい行の時刻（開いたあとに届いた分は未読のまま残す）
create or replace function public.my_reactions_mark_read(p_owner uuid, p_before timestamptz)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_n integer;
begin
  update public.reactions r set read_at = now()
  where r.read_at is null and r.created_at <= p_before
    and r.owner_id in (select public.own_ids()) and (p_owner is null or r.owner_id = p_owner);
  get diagnostics v_n = row_count;
  return v_n;
end;
$$;
revoke all on function public.my_reactions_mark_read(uuid, timestamptz) from public, anon;
grant execute on function public.my_reactions_mark_read(uuid, timestamptz) to authenticated;

-- 運営のキャラ（店のキャストは店が見るので入れない）。中から呼ぶだけ
create or replace function public.reaction_character_ids(p_owner uuid)
returns setof uuid
language sql
stable
security definer
set search_path = ''
as $$
  select ch.user_id from public.character_accounts ch
  where (p_owner is null or ch.user_id = p_owner)
    and not exists (select 1 from public.shop_casts c where c.cast_id = ch.user_id);
$$;
revoke all on function public.reaction_character_ids(uuid) from public, anon, authenticated;

-- 管理画面から（サーバーが管理者・二段階認証を確かめたあと、service_role で呼ぶ）
create or replace function public.admin_reactions(p_admin uuid, p_owner uuid default null, p_limit integer default 20, p_offset integer default 0)
returns table (kind text, owner_id uuid, owner_name text, post_id uuid, listing_id uuid, subject text,
               actor_name text, actor_seller uuid, people integer, unread integer, note text, latest_at timestamptz)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform public.assert_admin(p_admin);
  return query select * from public.reactions_grouped(array(select public.reaction_character_ids(p_owner)), p_limit, p_offset);
end;
$$;
revoke all on function public.admin_reactions(uuid, uuid, integer, integer) from public, anon, authenticated;
grant execute on function public.admin_reactions(uuid, uuid, integer, integer) to service_role;

create or replace function public.admin_reactions_unread(p_admin uuid)
returns table (owner_id uuid, unread integer)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform public.assert_admin(p_admin);
  return query
    select r.owner_id, count(*)::integer from public.reactions r
    where r.read_at is null and r.owner_id in (select public.reaction_character_ids(null))
    group by r.owner_id;
end;
$$;
revoke all on function public.admin_reactions_unread(uuid) from public, anon, authenticated;
grant execute on function public.admin_reactions_unread(uuid) to service_role;

create or replace function public.admin_reactions_mark_read(p_admin uuid, p_owner uuid, p_before timestamptz)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_n integer;
begin
  perform public.assert_admin(p_admin);
  update public.reactions r set read_at = now()
  where r.read_at is null and r.created_at <= p_before
    and r.owner_id in (select public.reaction_character_ids(p_owner));
  get diagnostics v_n = row_count;
  return v_n;
end;
$$;
revoke all on function public.admin_reactions_mark_read(uuid, uuid, timestamptz) from public, anon, authenticated;
grant execute on function public.admin_reactions_mark_read(uuid, uuid, timestamptz) to service_role;

-- -----------------------------------------------------------------------------
-- 5. 後始末
-- -----------------------------------------------------------------------------
-- ブロックしたら、2人の間の通知を消す（店がブロックしたら、その店のキャストあての分も）
create or replace function public.blocks_reactions()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  delete from public.reactions r
  where (r.actor_id = new.blocked_id
         and (r.owner_id = new.blocker_id or r.owner_id in (select c.cast_id from public.shop_casts c where c.shop_id = new.blocker_id)))
     or (r.actor_id = new.blocker_id
         and (r.owner_id = new.blocked_id or r.owner_id in (select c.cast_id from public.shop_casts c where c.shop_id = new.blocked_id)));
  return null;
end;
$$;
revoke all on function public.blocks_reactions() from public, anon, authenticated;
drop trigger if exists blocks_reactions on public.blocks;
create trigger blocks_reactions after insert on public.blocks for each row execute function public.blocks_reactions();

-- 退会した人あて・退会した人がした分を消す（お知らせは withdraw_internal が消す。行は profiles に残るので外部キーでは消えない）
create or replace function public.profiles_withdrawn_reactions()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  delete from public.reactions r where r.owner_id = new.id or r.actor_id = new.id;
  return null;
end;
$$;
revoke all on function public.profiles_withdrawn_reactions() from public, anon, authenticated;
drop trigger if exists profiles_withdrawn_reactions on public.profiles;
create trigger profiles_withdrawn_reactions after update of status on public.profiles for each row
  when (new.status = 'withdrawn' and old.status is distinct from new.status) execute function public.profiles_withdrawn_reactions();

-- 出品を削除したら（行は残り、開けなくなる）、その出品の分を消す
create or replace function public.listings_deleted_reactions()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  delete from public.reactions r where r.listing_id = new.id;
  return null;
end;
$$;
revoke all on function public.listings_deleted_reactions() from public, anon, authenticated;
drop trigger if exists listings_deleted_reactions on public.listings;
create trigger listings_deleted_reactions after update of status on public.listings for each row
  when (new.status = 'deleted' and old.status is distinct from new.status) execute function public.listings_deleted_reactions();

-- 保存期間: お知らせと同じ（読んだ物は90日・未読も1年）。0006 の版に reactions の2行を足した
create or replace function public.cleanup_retention()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_addr  integer;
  v_notif integer;
  v_rate  integer;
  v_mail  integer;
  v_pay   integer;
  v_audit integer;
  v_cart  integer;
  v_react integer;
begin
  delete from public.order_addresses a using public.orders o
  where o.id = a.order_id and o.status in ('completed', 'cancelled')
    and coalesce(o.completed_at, o.cancelled_at) < now() - interval '90 days' and not o.needs_refund;
  get diagnostics v_addr = row_count;
  delete from public.notifications where (read_at is not null and created_at < now() - interval '90 days') or created_at < now() - interval '1 year';
  get diagnostics v_notif = row_count;
  delete from public.rate_limit_hits where expires_at < now() - interval '1 day';
  get diagnostics v_rate = row_count;
  delete from public.mail_outbox where created_at < now() - interval '180 days';
  get diagnostics v_mail = row_count;
  delete from public.payment_events where received_at < now() - interval '400 days';
  get diagnostics v_pay = row_count;
  delete from public.audit_logs where created_at < now() - interval '2 years';
  get diagnostics v_audit = row_count;
  delete from public.cart_items where added_at < now() - interval '90 days';
  get diagnostics v_cart = row_count;
  delete from public.reactions where (read_at is not null and created_at < now() - interval '90 days') or created_at < now() - interval '1 year';
  get diagnostics v_react = row_count;
  return jsonb_build_object(
    'order_addresses', v_addr, 'notifications', v_notif, 'rate_limit_hits', v_rate, 'mail_outbox', v_mail,
    'payment_events', v_pay, 'audit_logs', v_audit, 'cart_items', v_cart, 'reactions', v_react,
    'kyc_purge', (
      select coalesce(jsonb_agg(jsonb_build_object('app_id', k.id, 'paths', to_jsonb(k.document_paths))), '[]'::jsonb)
      from (
        select id, document_paths from public.kyc_applications
        where status in ('approved', 'rejected') and documents_purged_at is null and decided_at < now() - interval '7 days'
        order by decided_at limit 100
      ) k
    )
  );
end;
$$;
revoke all on function public.cleanup_retention() from public, anon, authenticated;
grant execute on function public.cleanup_retention() to service_role;
