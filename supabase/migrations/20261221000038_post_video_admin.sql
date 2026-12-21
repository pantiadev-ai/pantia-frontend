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
--   ・パスは <投稿者の id>/<uuid>.(mp4|mov|webm)。最初のコマの絵（poster）は post-images の <投稿者の id>/<uuid>.webp（写真と同じ作り直し）。
--   ・つぶやきに付けられる動画は、確かめを通って post-videos にある物だけ（posts_video_guard）。
--   ・大きさは 50MB（52428800）まで、形式は video/mp4・video/quicktime・video/webm。箱の設定でも止める
--     （アプリの lib/video-meta.ts の VIDEO_MAX_BYTES・VIDEO_MIME と同じ値。postcheck 46）。
--   ・管理画面からは、運営のキャラ（character_accounts）を選んで、そのキャラとしてつぶやく（admin_create_character_post）。
--     本物の売手の名前ではつぶやけない。監査ログに、投稿した管理者を残す。消すのも管理画面から（admin_delete_character_post）。
--   ・つぶやきの RLS（posts_insert_own など）は書き換えない（店舗の作業 0037 の持ち物）。列の権限と trigger だけを足す。
--   ・使われなくなった動画・poster・写真は、毎日の cleanup が post_media_orphans で拾って Storage から消す
--     （退会・やめた投稿・直接上げて確かめなかった物）。消せるのは1日より古い物だけ（書いている途中の物は消さない）。
-- =============================================================================

-- 1. 列 ---------------------------------------------------------------------------
alter table public.posts
  add column video_path text,
  add column video_poster_path text;

alter table public.posts
  add constraint posts_video_path_ok check (
    video_path is null
    or video_path ~ ('^' || author_id::text || '/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(mp4|mov|webm)$')),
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
  ('post-videos',          'post-videos',          true,  52428800, array['video/mp4', 'video/quicktime', 'video/webm']),
  ('post-videos-incoming', 'post-videos-incoming', false, 52428800, array['video/mp4', 'video/quicktime', 'video/webm'])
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

-- 動画を付ける・替えるときは、確かめを通った物だけ。利用者が動画を替えたら「編集済み」にする
-- （is_end_user を使うので security definer にしない。posts_guard のあとに走る）
create or replace function public.posts_video_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  -- 形の違うパスは check（posts_video_path_ok）が断る。ここでは形の合うパスだけ、置き場にあるかを見る
  if new.video_path is not null
     and (tg_op = 'INSERT' or new.video_path is distinct from old.video_path)
     and new.video_path ~ ('^' || new.author_id::text || '/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(mp4|mov|webm)$')
     and not public.post_video_stored(new.video_path) then
    raise exception 'pantia:bad_request' using errcode = '22023';
  end if;
  if tg_op = 'UPDATE' and public.is_end_user()
     and (new.video_path is distinct from old.video_path or new.video_poster_path is distinct from old.video_poster_path) then
    new.edited_at := now();
  end if;
  return new;
end;
$$;
revoke all on function public.posts_video_guard() from public;
create trigger posts_video_guard before insert or update of video_path, video_poster_path on public.posts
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
  -- パスは作者のフォルダにしか置けない（paths_ok・posts_video_path_ok・posts_video_poster_ok）ので、照らすのは作者のつぶやきだけ
  return jsonb_build_object(
    'images', coalesce((
      select jsonb_agg(x) from unnest(v_p.image_paths) x
      where not exists (select 1 from public.posts p
                        where p.author_id = v_p.author_id and (x = any (p.image_paths) or p.video_poster_path = x))), '[]'::jsonb),
    'video', case when v_p.video_path is not null
                   and not exists (select 1 from public.posts p where p.author_id = v_p.author_id and p.video_path = v_p.video_path)
                  then v_p.video_path end,
    'poster', case when v_p.video_poster_path is not null
                    and not exists (select 1 from public.posts p
                                    where p.author_id = v_p.author_id
                                      and (p.video_poster_path = v_p.video_poster_path or v_p.video_poster_path = any (p.image_paths)))
                   then v_p.video_poster_path end);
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
