-- =============================================================================
-- 0038 post video admin — つぶやきの動画と、管理画面からキャラとしてつぶやく
-- -----------------------------------------------------------------------------
-- 決まり
--   ・動画は1つのつぶやきに1本まで。写真とは一緒に付けない（写真4枚まで か 動画1本）。
--   ・置き場は2つ。ブラウザは post-videos-incoming（非公開）へ、サーバーが作った署名つきの URL で直接上げる
--     （Vercel の関数は 4.5MB までしか受けられないので、写真のようにサーバーを通せない）。
--     サーバーが箱を読み直して、位置情報などのメタデータが無く、形式と長さが決まりどおりなのを確かめてから、
--     post-videos（公開）へ移す。だめなら incoming から消して断る（lib/post-video-server.ts）。
--   ・storage.objects には方針（policy）を足さない。画面の利用者は、どちらの箱も一覧も書き込みもできない（0007 と同じ）。
--     署名つきの URL はサーバーが決めた1つのパスにだけ書ける（他人のパスには書けない）。
--   ・パスは <投稿者の id>/<uuid>.(mp4|mov)。最初のコマの絵（poster）は post-images の <投稿者の id>/<uuid>.webp（写真と同じ作り直し）。
--   ・つぶやきに付けられる動画は、確かめを通って post-videos にある物だけ（posts_video_guard）。
--   ・大きさは 50MB（52428800）まで、形式は video/mp4・video/quicktime（WebM は受けない）。箱の設定でも止める
--     （アプリの lib/video-meta.ts の VIDEO_MAX_BYTES・VIDEO_MIME と同じ値。postcheck 46）。
--   ・管理画面からは、運営のキャラ（character_accounts）を選んで、そのキャラとしてつぶやく（admin_create_character_post）。
--     本物の売手の名前ではつぶやけない。監査ログに、投稿した管理者を残す。消すのも管理画面から（admin_delete_character_post）。
--   ・つぶやきの RLS（posts_insert_own など）は書き換えない（店舗の作業 0037 の持ち物）。列の権限と trigger だけを足す。
--   ・使われなくなった動画・poster・写真は、毎日の cleanup が post_media_orphans で拾って Storage から消す
--     （やめた投稿・直接上げて確かめなかった物）。消せるのは1日より古い物だけ（書いている途中の物は消さない）。
--   ・退会（本人の退会と運営の強制退会）では、動画と poster も purge_paths に入れて、その場で消す（withdraw_internal。6）。
--   ・新しく付ける動画・poster・写真は、置いてから 20 時間以内の物だけ（post_media_fresh）。掃除が「拾ってから消す」までの間に
--     古い下書きで投稿すると、保存できた物が消えるため（掃除は1日より古い物だけを拾うので、4 時間の余裕がある）。
--   ・新しく付ける物は置き場にある物だけ。外した・消したつぶやきの物には消す予定の印を付け、印のある物は付けられない
--     （post_media_retired・post_media_retire。照らしてから置き場から消すまでの間に、同じパスで付け直されないように。3b）。
-- =============================================================================

-- 1. 列 ---------------------------------------------------------------------------
alter table public.posts
  add column video_path text,
  add column video_poster_path text;

alter table public.posts
  add constraint posts_video_path_ok check (
    video_path is null
    or video_path ~ ('^' || author_id::text || '/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(mp4|mov)$')),
  add constraint posts_video_poster_ok check (
    video_poster_path is null
    or (video_path is not null
        and video_poster_path ~ ('^' || author_id::text || '/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.webp$'))),
  add constraint posts_video_alone check (video_path is null or cardinality(image_paths) = 0);

create index posts_video_idx on public.posts (video_path) where video_path is not null;
create index posts_video_poster_idx on public.posts (video_poster_path) where video_poster_path is not null;

-- 本人が書ける列に足す（今の body・image_paths・listing_id と同じ。だれが書けるかは今の RLS のまま）
grant insert (video_path, video_poster_path) on public.posts to authenticated;
grant update (video_path, video_poster_path) on public.posts to authenticated;

-- 2. 箱 ---------------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values
  ('post-videos',          'post-videos',          true,  52428800, array['video/mp4', 'video/quicktime']),
  ('post-videos-incoming', 'post-videos-incoming', false, 52428800, array['video/mp4', 'video/quicktime'])
on conflict (id) do update
set public = excluded.public, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

-- 3. 確かめを通った動画か（post-videos にあるか）。trigger から呼ぶ。storage を読むので security definer
create or replace function public.post_video_stored(p_path text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select p_path is not null and exists (select 1 from storage.objects o where o.bucket_id = 'post-videos' and o.name = p_path);
$$;
revoke all on function public.post_video_stored(text) from public, anon;
grant execute on function public.post_video_stored(text) to authenticated, service_role;

-- 3b. 消す予定の印（post_media_retired）。使っていないかを確かめてから置き場から消すまでの間に、同じパスで投稿し直されて、
--     新しい投稿の物が消えないようにする。消す側（post_media_retire）は印を付けてから使っているかを照らし、付ける側（posts_video_guard）は
--     印のある物を断る。どちらも同じパスの鍵（advisory lock）を取ってから見るので、同時に走っても、どちらかが先に終わってから次が見る。
--     印が要るのは置き場の物が 20 時間以内のうちだけ（それより古い物は付けられない）なので、1日たった印は消す。
create table public.post_media_retired (
  bucket     text        not null check (bucket in ('post-videos', 'post-images')),
  path       text        not null,
  retired_at timestamptz not null default now(),
  primary key (bucket, path)
);
create index post_media_retired_at_idx on public.post_media_retired (retired_at);
alter table public.post_media_retired enable row level security;
revoke all on table public.post_media_retired from public, anon, authenticated;

-- 新しく付ける物が、置き場にあり、置いてから 20 時間以内で、消す予定の印が無いか。
-- 掃除（1日より古い物）・消す予定の印と同時に走らないよう、パスの鍵を取ってから見る（取引の終わりまで持つ）
create or replace function public.post_media_fresh(p_bucket text, p_path text)
returns boolean
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  if p_bucket is null or p_bucket not in ('post-videos', 'post-images') or p_path is null then
    return false;
  end if;
  perform pg_advisory_xact_lock(hashtextextended('pantia:post-media:' || p_bucket || '/' || p_path, 0));
  return exists (select 1 from storage.objects o
                 where o.bucket_id = p_bucket and o.name = p_path and o.created_at >= now() - interval '20 hours')
     and not exists (select 1 from public.post_media_retired r where r.bucket = p_bucket and r.path = p_path);
end;
$$;
revoke all on function public.post_media_fresh(text, text) from public, anon;
grant execute on function public.post_media_fresh(text, text) to authenticated, service_role;

-- 外した・消したつぶやきの物に、消す予定の印を付け、どのつぶやきも使っていない物（置き場から消してよい物）を返す。
-- パスは p_author のフォルダの物だけ（ほかの人のパスには印を付けない）。戻り値は {"post-videos": [...], "post-images": [...]}
create or replace function public.post_media_retire(p_author uuid, p_videos text[], p_images text[])
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  r        record;
  v_prefix text := p_author::text || '/';
  v_videos text[];
  v_images text[];
begin
  if p_author is null then
    raise exception 'pantia:bad_request' using errcode = '22023';
  end if;
  delete from public.post_media_retired where retired_at < now() - interval '1 day';
  -- 鍵は (箱, パス) の順に取る（付ける側の posts_video_guard と同じ順。待ち合いで止まらないように）
  for r in
    select distinct x.bucket, x.path from (
      select 'post-videos'::text as bucket, v as path from unnest(coalesce(p_videos, '{}'::text[])) v
      union all
      select 'post-images'::text, i from unnest(coalesce(p_images, '{}'::text[])) i
    ) x
    where x.path is not null and starts_with(x.path, v_prefix)
    order by x.bucket, x.path
  loop
    perform pg_advisory_xact_lock(hashtextextended('pantia:post-media:' || r.bucket || '/' || r.path, 0));
    insert into public.post_media_retired (bucket, path) values (r.bucket, r.path)
    on conflict (bucket, path) do update set retired_at = excluded.retired_at;
  end loop;
  -- 鍵を取ったあとで、使っているかを照らす（付ける側が先に鍵を取っていれば、その投稿が入ってから照らす）
  select coalesce(array_agg(distinct v order by v), '{}') into v_videos
  from unnest(coalesce(p_videos, '{}'::text[])) v
  where v is not null and starts_with(v, v_prefix)
    and not exists (select 1 from public.posts p where p.author_id = p_author and p.video_path = v);
  select coalesce(array_agg(distinct i order by i), '{}') into v_images
  from unnest(coalesce(p_images, '{}'::text[])) i
  where i is not null and starts_with(i, v_prefix)
    and not exists (select 1 from public.posts p where p.author_id = p_author and (i = any (p.image_paths) or p.video_poster_path = i));
  return jsonb_build_object('post-videos', to_jsonb(v_videos), 'post-images', to_jsonb(v_images));
end;
$$;
revoke all on function public.post_media_retire(uuid, text[], text[]) from public, anon, authenticated;
grant execute on function public.post_media_retire(uuid, text[], text[]) to service_role;

-- 動画を付ける・替えるときは、確かめを通った物だけ。新しく付ける動画・poster・写真は、置き場にあり、20 時間以内で、
-- 消す予定の印が無い物だけ。利用者が動画を替えたら「編集済み」にする
-- （is_end_user を使うので security definer にしない。posts_guard のあとに走る）
create or replace function public.posts_video_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_shape     text := '^' || new.author_id::text || '/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.';
  v_new_video boolean := new.video_path is not null and (tg_op = 'INSERT' or new.video_path is distinct from old.video_path);
  v_old_imgs  text[] := case when tg_op = 'INSERT' then '{}'::text[] else coalesce(old.image_paths, '{}'::text[]) end;
  r           record;
begin
  -- 形の違うパス（他人のフォルダ・違う拡張子）は check が断る。ここでは形の合うパスだけを見る
  if v_new_video and new.video_path ~ (v_shape || '(mp4|mov)$') and not public.post_video_stored(new.video_path) then
    raise exception 'pantia:bad_request' using errcode = '22023';
  end if;
  -- 新しく付ける物（動画・poster・写真）。順は (箱, パス)（post_media_retire と同じ順で鍵を取る）
  for r in
    select x.bucket, x.path from (
      select 'post-videos'::text as bucket, new.video_path as path
      where v_new_video and new.video_path ~ (v_shape || '(mp4|mov)$')
      union
      select 'post-images'::text, new.video_poster_path
      where new.video_path is not null and new.video_poster_path is not null
        and (tg_op = 'INSERT' or new.video_poster_path is distinct from old.video_poster_path)
        and new.video_poster_path ~ (v_shape || 'webp$')
      union
      select 'post-images'::text, x
      from unnest(coalesce(new.image_paths, '{}'::text[])) x
      where new.video_path is null and x ~ (v_shape || 'webp$') and not (x = any (v_old_imgs))
    ) x
    order by x.bucket, x.path
  loop
    if not public.post_media_fresh(r.bucket, r.path) then
      raise exception 'pantia:media_expired' using errcode = '22023';
    end if;
  end loop;
  if tg_op = 'UPDATE' and public.is_end_user()
     and (new.video_path is distinct from old.video_path or new.video_poster_path is distinct from old.video_poster_path) then
    new.edited_at := now();
  end if;
  return new;
end;
$$;
revoke all on function public.posts_video_guard() from public;
create trigger posts_video_guard before insert or update of video_path, video_poster_path, image_paths on public.posts
  for each row execute function public.posts_video_guard();

-- 4. 管理画面から、キャラとしてつぶやく（管理者だけ）。本文・写真・動画の形は表の check と trigger が確かめる
create or replace function public.admin_create_character_post(
  p_admin uuid, p_author uuid, p_body text, p_image_paths text[], p_video_path text, p_poster_path text, p_listing uuid)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id uuid;
begin
  perform public.assert_admin(p_admin);
  -- 印を外す操作と同時に走っても、印のあるうちにだけ作る。人前に出せないキャラ（停止中など）では作らない
  perform 1 from public.character_accounts c where c.user_id = p_author for share;
  if not found or not public.seller_is_public(p_author) then
    raise exception 'pantia:bad_state';
  end if;
  if p_listing is not null and not exists (
    select 1 from public.listings l
    where l.id = p_listing and l.seller_id = p_author and l.status in ('published', 'private', 'sold')) then
    raise exception 'pantia:bad_request' using errcode = '22023';
  end if;

  insert into public.posts (author_id, body, image_paths, video_path, video_poster_path, listing_id)
  values (p_author, p_body, coalesce(p_image_paths, '{}'), p_video_path, p_poster_path, p_listing)
  returning id into v_id;

  perform public.audit(p_admin, 'post.character_create', 'post', v_id::text,
    jsonb_build_object('author_id', p_author, 'body', left(coalesce(p_body, ''), 60),
                       'images', coalesce(cardinality(p_image_paths), 0), 'video', p_video_path is not null));
  return v_id;
end;
$$;
revoke all on function public.admin_create_character_post(uuid, uuid, text, text[], text, text, uuid) from public, anon, authenticated;
grant execute on function public.admin_create_character_post(uuid, uuid, text, text[], text, text, uuid) to service_role;

-- キャラのつぶやきを消す（管理者だけ）。戻り値は Storage から消すパス {"images": [...], "video": ..., "poster": ...}
create or replace function public.admin_delete_character_post(p_admin uuid, p_post uuid, p_reason text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_p      public.posts;
  v_r      jsonb;
  v_reason text := btrim(regexp_replace(coalesce(p_reason, ''), '[[:cntrl:]]', ' ', 'g'));
begin
  perform public.assert_admin(p_admin);
  if char_length(v_reason) > 200 then
    raise exception 'pantia:bad_request' using errcode = '22023';
  end if;
  select * into v_p from public.posts where id = p_post for update;
  if not found then
    raise exception 'pantia:not_found';
  end if;
  -- 消せるのはキャラのつぶやきだけ（本物の売手の投稿は、モデレーションの非表示で扱う）
  if not exists (select 1 from public.character_accounts c where c.user_id = v_p.author_id) then
    raise exception 'pantia:bad_state';
  end if;
  delete from public.posts where id = p_post;
  perform public.audit(p_admin, 'post.character_delete', 'post', p_post::text,
    jsonb_build_object('author_id', v_p.author_id, 'body', left(v_p.body, 60), 'reason', v_reason,
                       'images', cardinality(v_p.image_paths), 'video', v_p.video_path is not null));
  -- Storage から消すのは、ほかのつぶやきが使っていない物だけ（送り直しで同じ動画・写真のつぶやきが2つある、など）。
  -- 消す予定の印を付けてから照らす（post_media_retire。照らしてから消すまでの間に、同じパスで付け直されないように）
  v_r := public.post_media_retire(v_p.author_id, array[v_p.video_path], v_p.image_paths || array[v_p.video_poster_path]);
  return jsonb_build_object(
    'images', coalesce((select jsonb_agg(x) from jsonb_array_elements_text(v_r -> 'post-images') x where x = any (v_p.image_paths)), '[]'::jsonb),
    'video', case when v_p.video_path is not null and v_r -> 'post-videos' ? v_p.video_path then v_p.video_path end,
    'poster', case when v_p.video_poster_path is not null and v_r -> 'post-images' ? v_p.video_poster_path then v_p.video_poster_path end);
end;
$$;
revoke all on function public.admin_delete_character_post(uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.admin_delete_character_post(uuid, uuid, text) to service_role;

-- 5. 使われなくなった置き場の物（毎日の cleanup。service_role だけ）
--    戻り値: {"post-videos-incoming": [...], "post-videos": [...], "post-images": [...]}（どれも1日より古い物、各 p_limit 件まで）
--    ・incoming は、確かめを通らなかった・途中でやめた物（通った物はすぐ post-videos へ移るので、ここに残らない）
--    ・post-videos は、どのつぶやきの video_path にも無い物
--    ・post-images は、どのつぶやきの image_paths にも video_poster_path にも無い物
create or replace function public.post_media_orphans(p_limit integer)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  -- 使っているパスを先に1回だけまとめて集め（つぶやきの数×写真の数を1回なめる）、置き場の物と照らす（hash の anti join）。
  -- 「画像ごとに全部のつぶやきの配列を探す」形にしない（使っている写真が増えるほど重くなる）
  with lim as (select greatest(least(coalesce(p_limit, 500), 1000), 1) as n),
  used_videos as materialized (
    select distinct p.video_path as name from public.posts p where p.video_path is not null),
  used_images as materialized (
    select x as name from public.posts p, unnest(p.image_paths) x
    union
    select p.video_poster_path from public.posts p where p.video_poster_path is not null)
  select jsonb_build_object(
    'post-videos-incoming', coalesce((
      select jsonb_agg(s.name) from (
        select o.name from storage.objects o
        where o.bucket_id = 'post-videos-incoming' and o.created_at < now() - interval '1 day'
        order by o.created_at limit (select n from lim)) s), '[]'::jsonb),
    'post-videos', coalesce((
      select jsonb_agg(s.name) from (
        select o.name from storage.objects o
        where o.bucket_id = 'post-videos' and o.created_at < now() - interval '1 day'
          and not exists (select 1 from used_videos u where u.name = o.name)
        order by o.created_at limit (select n from lim)) s), '[]'::jsonb),
    'post-images', coalesce((
      select jsonb_agg(s.name) from (
        select o.name from storage.objects o
        where o.bucket_id = 'post-images' and o.created_at < now() - interval '1 day'
          and not exists (select 1 from used_images u where u.name = o.name)
        order by o.created_at limit (select n from lim)) s), '[]'::jsonb));
$$;
revoke all on function public.post_media_orphans(integer) from public, anon, authenticated;
grant execute on function public.post_media_orphans(integer) to service_role;

-- 6. 退会で動画と最初のコマの絵もすぐに消す -----------------------------------------------------------
-- 0014 の withdraw_internal の作り直し。中身は 0014 のまま、動画（post-videos）と poster（post-images）を purge_paths に足す。
-- 消すのはサーバー（lib/actions/account.ts の withdraw と lib/actions/admin.ts の withdrawUser）。権限は前のまま（service_role の関数から呼ぶだけ）。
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
  if exists (select 1 from public.orders o where (o.seller_id = p_user or o.buyer_id = p_user) and o.status in ('pending', 'paid', 'preparing', 'shipped')) then
    raise exception 'pantia:open_orders';
  end if;
  if exists (select 1 from public.payouts p where p.user_id = p_user and p.status = 'requested') then
    raise exception 'pantia:payout_open';
  end if;
  if not p_force and coalesce((select sum(e.amount) from public.ledger_entries e where e.user_id = p_user), 0) <> 0 then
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
