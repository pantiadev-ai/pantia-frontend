-- 29 つぶやきの動画と、管理画面からキャラとしてつぶやく（0038）
-- 決まり: 動画は確かめを通って post-videos にある物だけ・パスは <投稿者の id>/<uuid>.(mp4|mov)・写真とは一緒にしない・
--         poster は動画があるときだけ・箱は 50MB と3つの形式・画面から storage に直接は書けない。
--         管理画面からはキャラだけを選んでつぶやけて、監査ログに管理者が残る。消すのもキャラのつぶやきだけ。
--         使われなくなった置き場の物を、1日より古い物だけ拾う。
create function pg_temp.vpath(p_owner uuid, p_ext text default 'mp4') returns text language sql as $f$
  select p_owner::text || '/' || gen_random_uuid()::text || '.' || p_ext;
$f$;
-- 置き場に物を置いた形にする（確かめを通った動画は post-videos にある）
create function pg_temp.stored(p_bucket text, p_name text, p_age interval default '0'::interval) returns void language sql as $f$
  insert into storage.objects (bucket_id, name, created_at) values (p_bucket, p_name, now() - p_age);
$f$;
create function pg_temp.mkpost(p_admin uuid, p_author uuid, p_body text, p_images text[] default '{}', p_video text default null, p_poster text default null, p_listing uuid default null) returns text language sql as $f$
  select format('select public.admin_create_character_post(%L, %L, %L, %L::text[], %L, %L, %L)::text', p_admin, p_author, p_body, p_images, p_video, p_poster, p_listing);
$f$;
create function pg_temp.rmpost(p_admin uuid, p_post uuid, p_reason text default '') returns text language sql as $f$
  select format('select public.admin_delete_character_post(%L, %L, %L)::text', p_admin, p_post, p_reason);
$f$;

do $t$
declare
  adm uuid; s1 uuid; s2 uuid; c1 uuid; c2 uuid;
  v1 text; v2 text; v3 text; v4 text; vin text; pst text; pst2 text; pst3 text; img text; img2 text;
  p1 uuid; p2 uuid; cp uuid; cp2 uuid; cp3 uuid; cp4 uuid; cp5 uuid; cp6 uuid; lst uuid; lst2 uuid;
  res text; j jsonb;
  w1 uuid; w2 uuid; wv1 text; wv2 text; wp1 text; wp2 text; xv1 text; xv2 text; xp text; xi text; xc text;
  o_in_old text; o_in_new text; o_vid_used text; o_vid_old text; o_vid_new text; o_img_used text; o_img_poster text; o_img_old text;
  rv text; ri text; ru text; rs2 text;
begin
  adm := pg_temp.mkuser('運営', 'buyer');
  insert into public.admin_users (user_id) values (adm);
  s1 := pg_temp.mkuser('みさき', 'seller');
  s2 := pg_temp.mkuser('ほのか', 'seller');
  c1 := pg_temp.mkuser('キャラ1', 'seller');
  c2 := pg_temp.mkuser('止めたキャラ', 'seller');
  insert into public.character_accounts (user_id, note, marked_by) values (c1, 'E2E', adm), (c2, 'E2E', adm);
  update public.profiles set status = 'suspended' where id = c2;

  v1 := pg_temp.vpath(s1, 'mp4');
  v2 := pg_temp.vpath(s1, 'mov');
  v3 := pg_temp.vpath(c1, 'mov');
  v4 := pg_temp.vpath(c1, 'mp4');
  pst3 := c1::text || '/' || gen_random_uuid()::text || '.webp';
  img2 := c1::text || '/' || gen_random_uuid()::text || '.webp';
  vin := pg_temp.vpath(s1, 'mp4');
  pst := s1::text || '/' || gen_random_uuid()::text || '.webp';
  pst2 := s2::text || '/' || gen_random_uuid()::text || '.webp';
  img := s1::text || '/' || gen_random_uuid()::text || '.webp';
  perform pg_temp.stored('post-videos', v1);
  perform pg_temp.stored('post-videos', v2);
  perform pg_temp.stored('post-videos', v3);
  perform pg_temp.stored('post-videos', v4);
  perform pg_temp.stored('post-videos-incoming', vin);
  -- 写真と最初のコマの絵も、置き場にある物だけ付けられる（X02）
  perform pg_temp.stored('post-images', pst);
  perform pg_temp.stored('post-images', pst2);
  perform pg_temp.stored('post-images', pst3);
  perform pg_temp.stored('post-images', img);
  perform pg_temp.stored('post-images', img2);

  -- V01 箱の設定 -------------------------------------------------------------------
  perform pg_temp.eq('V01 post-videos は公開・50MB・2つの形式（MP4・MOV）', null, 'postgres',
    $q$select public::text || '/' || file_size_limit || '/' || array_to_string(allowed_mime_types, ',') from storage.buckets where id = 'post-videos'$q$,
    'true/52428800/video/mp4,video/quicktime');
  perform pg_temp.eq('V01b post-videos-incoming は非公開・50MB・2つの形式（MP4・MOV）', null, 'postgres',
    $q$select public::text || '/' || file_size_limit || '/' || array_to_string(allowed_mime_types, ',') from storage.buckets where id = 'post-videos-incoming'$q$,
    'false/52428800/video/mp4,video/quicktime');
  perform pg_temp.ng('V01c 画面の利用者は post-videos に直接は書けない（方針が無い）', s1, 'authenticated',
    format('insert into storage.objects (bucket_id, name) values (%L, %L)', 'post-videos', pg_temp.vpath(s1)), 'row-level security');
  perform pg_temp.ng('V01d 画面の利用者は incoming にも直接は書けない', s1, 'authenticated',
    format('insert into storage.objects (bucket_id, name) values (%L, %L)', 'post-videos-incoming', pg_temp.vpath(s1)), 'row-level security');
  perform pg_temp.eq('V01e 画面の利用者には incoming の一覧が見えない', s1, 'authenticated',
    format('select count(*)::text from storage.objects where bucket_id = %L', 'post-videos-incoming'), '0');

  -- V02 出品者の動画つきのつぶやき ---------------------------------------------------
  perform pg_temp.ok('V02 確かめを通った自分の動画（mp4）と poster でつぶやける', s1, 'authenticated',
    format('insert into public.posts (body, video_path, video_poster_path) values (%L, %L, %L)', '動画です', v1, pst));
  p1 := (select id from public.posts where author_id = s1 and video_path = v1);
  perform pg_temp.chk('V02b 動画と poster が入る', p1 is not null);
  perform pg_temp.eq('V02c 他人からも動画のパスが読める（公開のつぶやき）', s2, 'authenticated',
    format('select video_path || %L || video_poster_path from public.posts where id = %L', '|', p1), v1 || '|' || pst);
  perform pg_temp.ng('V02d 確かめの前（incoming にしか無い）動画は付けられない', s1, 'authenticated',
    format('insert into public.posts (body, video_path) values (%L, %L)', '未確認', vin), 'pantia:bad_request');
  perform pg_temp.ng('V02e どこにも無い動画は付けられない', s1, 'authenticated',
    format('insert into public.posts (body, video_path) values (%L, %L)', '無い', pg_temp.vpath(s1)), 'pantia:bad_request');
  perform pg_temp.ng('V02f 他人のフォルダの動画は付けられない', s2, 'authenticated',
    format('insert into public.posts (body, video_path) values (%L, %L)', '他人の', v2), 'posts_video_path_ok');
  perform pg_temp.ng('V02g 動画の拡張子は mp4・mov だけ（avi）', s1, 'authenticated',
    format('insert into public.posts (body, video_path) values (%L, %L)', 'avi', pg_temp.vpath(s1, 'avi')), 'posts_video_path_ok');
  perform pg_temp.ng('V02i WebM は受けない（拡張子の決まりで断る）', s1, 'authenticated',
    format('insert into public.posts (body, video_path) values (%L, %L)', 'webm', pg_temp.vpath(s1, 'webm')), 'posts_video_path_ok');
  perform pg_temp.ng('V02h フォルダの外を指すパスは断る', s1, 'authenticated',
    format('insert into public.posts (body, video_path) values (%L, %L)', '上へ', s1::text || '/../' || gen_random_uuid()::text || '.mp4'), 'posts_video_path_ok');
  perform pg_temp.ng('V02i 写真と動画は一緒に付けない', s1, 'authenticated',
    format('insert into public.posts (body, image_paths, video_path) values (%L, array[%L], %L)', '両方', img, v2), 'posts_video_alone');
  perform pg_temp.ng('V02j poster だけは付けない', s1, 'authenticated',
    format('insert into public.posts (body, video_poster_path) values (%L, %L)', '絵だけ', pst), 'posts_video_poster_ok');
  perform pg_temp.ng('V02k 他人のフォルダの poster は付けない', s1, 'authenticated',
    format('insert into public.posts (body, video_path, video_poster_path) values (%L, %L, %L)', '他人の絵', v2, pst2), 'posts_video_poster_ok');
  perform pg_temp.ng('V02l poster は webp だけ', s1, 'authenticated',
    format('insert into public.posts (body, video_path, video_poster_path) values (%L, %L, %L)', 'png', v2, s1::text || '/' || gen_random_uuid()::text || '.png'), 'posts_video_poster_ok');
  perform pg_temp.ng('V02m 購入者は動画つきでもつぶやけない（今の RLS のまま）', null, 'anon',
    format('insert into public.posts (body, video_path) values (%L, %L)', '匿名', v2), 'permission denied');

  -- V03 編集 ------------------------------------------------------------------------
  update public.posts set edited_at = null where id = p1;
  perform pg_temp.ok('V03 自分の動画を別の確かめ済みの動画（mov）に替えられる', s1, 'authenticated',
    format('update public.posts set video_path = %L, video_poster_path = null where id = %L', v2, p1));
  perform pg_temp.eq('V03b 動画を替えると「編集済み」になる', null, 'postgres',
    format('select (video_path = %L and video_poster_path is null and edited_at is not null)::text from public.posts where id = %L', v2, p1), 'true');
  perform pg_temp.ng('V03c 確かめの前の動画には替えられない', s1, 'authenticated',
    format('update public.posts set video_path = %L where id = %L', vin, p1), 'pantia:bad_request');
  perform pg_temp.ok('V03d 動画を外せる', s1, 'authenticated',
    format('update public.posts set video_path = null where id = %L', p1));
  perform pg_temp.eq('V03e 他人は動画を書き換えられない（RLS で0行）', s2, 'authenticated',
    format('with u as (update public.posts set video_path = null where id = %L returning 1) select count(*)::text from u', p1), '0');

  -- V04 確かめの関数 ------------------------------------------------------------------
  perform pg_temp.ng('V04 確かめの関数は匿名から呼べない', null, 'anon', format('select public.post_video_stored(%L)::text', v1), 'permission denied');
  perform pg_temp.ng('V04b 管理の関数は匿名から呼べない', null, 'anon', pg_temp.mkpost(adm, c1, 'x'), 'permission denied');
  perform pg_temp.ng('V04c 管理の関数は画面（ログイン中の管理者）から呼べない', adm, 'authenticated', pg_temp.mkpost(adm, c1, 'x'), 'permission denied');
  perform pg_temp.ng('V04d 消す関数は画面から呼べない', adm, 'authenticated', pg_temp.rmpost(adm, p1), 'permission denied');
  perform pg_temp.ng('V04e 置き場の掃除の関数は画面から呼べない', adm, 'authenticated', 'select public.post_media_orphans(10)::text', 'permission denied');

  -- A01 管理画面からキャラとしてつぶやく -----------------------------------------------
  perform pg_temp.ng('A01 管理者でない id は断る', null, 'service_role', pg_temp.mkpost(s1, c1, 'x'), 'not_admin');
  perform pg_temp.ng('A01b キャラでない（本物の）売手の名前ではつぶやけない', null, 'service_role', pg_temp.mkpost(adm, s1, '本物の売手'), 'pantia:bad_state');
  perform pg_temp.ng('A01c 停止中のキャラではつぶやけない', null, 'service_role', pg_temp.mkpost(adm, c2, '止めた'), 'pantia:bad_state');
  lst := pg_temp.listing(c1);
  lst2 := pg_temp.listing(s1);
  perform pg_temp.ng('A01d ほかの売手の商品は紐づけられない', null, 'service_role', pg_temp.mkpost(adm, c1, '他人の商品', p_listing => lst2), 'pantia:bad_request');
  perform pg_temp.ng('A01e 確かめの前の動画は付けられない', null, 'service_role',
    pg_temp.mkpost(adm, c1, '未確認', p_video => pg_temp.vpath(c1, 'mov')), 'pantia:bad_request');
  perform pg_temp.ng('A01f 本文の決まり（140字まで）は同じ', null, 'service_role', pg_temp.mkpost(adm, c1, repeat('あ', 141)), 'check constraint');
  res := pg_temp.val(null, 'service_role', pg_temp.mkpost(adm, c1, E'キャラの #新作 動画', p_video => v3, p_listing => lst));
  perform pg_temp.chk('A01g キャラの名前でつぶやける（動画・商品つき）', res !~ '^ERR', res);
  cp := case when res ~ '^ERR' then null else res::uuid end;
  perform pg_temp.eq('A01h 投稿者はキャラ・公開・タグとカテゴリは本文と商品から', null, 'postgres',
    format('select (author_id = %L)::text || %L || status || %L || array_to_string(tags, %L) || %L || coalesce(category, %L) || %L || (video_path = %L)::text from public.posts where id = %L',
      c1, '/', '/', ',', '/', '-', '/', v3, cp),
    'true/visible/新作/panty/true');
  perform pg_temp.eq('A01i 監査ログに投稿した管理者が残る', null, 'postgres',
    format('select (actor_id = %L)::text || %L || (detail ->> %L) || %L || (detail ->> %L) from public.audit_logs where action = %L and target_id = %L',
      adm, '/', 'author_id', '/', 'video', 'post.character_create', cp::text),
    'true/' || c1::text || '/true');
  perform pg_temp.eq('A01j ほかの人にも公開のつぶやきとして見える', s2, 'authenticated',
    format('select count(*)::text from public.posts where id = %L', cp), '1');
  res := pg_temp.val(null, 'service_role', pg_temp.mkpost(adm, c1, '写真だけ', p_images => array[img2]));
  perform pg_temp.chk('A01k 写真だけのつぶやきもできる', res !~ '^ERR', res);
  cp2 := case when res ~ '^ERR' then null else res::uuid end;
  res := pg_temp.val(null, 'service_role', pg_temp.mkpost(adm, c1, '動画と絵', p_video => v4, p_poster => pst3));
  perform pg_temp.chk('A01l 動画と最初のコマの絵でつぶやける', res !~ '^ERR', res);
  cp6 := case when res ~ '^ERR' then null else res::uuid end;

  -- D01 管理画面から消す -------------------------------------------------------------
  perform pg_temp.ng('D01 管理者でない id は断る', null, 'service_role', pg_temp.rmpost(s1, cp), 'not_admin');
  perform pg_temp.ok('D01b （下ごしらえ）本物の売手のつぶやき', s1, 'authenticated',
    format('insert into public.posts (body) values (%L)', '本物の売手の投稿'));
  p2 := (select id from public.posts where author_id = s1 and body = '本物の売手の投稿');
  perform pg_temp.ng('D01c 本物の売手のつぶやきは、ここからは消せない（非表示はモデレーション）', null, 'service_role', pg_temp.rmpost(adm, p2), 'pantia:bad_state');
  perform pg_temp.ng('D01d 理由は200字まで', null, 'service_role', pg_temp.rmpost(adm, cp, repeat('あ', 201)), 'pantia:bad_request');
  perform pg_temp.ng('D01e 無いつぶやきは not_found', null, 'service_role', pg_temp.rmpost(adm, gen_random_uuid()), 'pantia:not_found');
  -- 同じ動画・写真を、ほかのつぶやきも使っている（送り直しで2つできた、など）
  res := pg_temp.val(null, 'service_role', pg_temp.mkpost(adm, c1, '同じ動画', p_video => v3));
  cp3 := case when res ~ '^ERR' then null else res::uuid end;
  res := pg_temp.val(null, 'service_role', pg_temp.mkpost(adm, c1, '同じ写真', p_images => array[img2]));
  cp4 := case when res ~ '^ERR' then null else res::uuid end;
  res := pg_temp.val(null, 'service_role', pg_temp.mkpost(adm, c1, '絵を写真に', p_images => array[pst3]));
  cp5 := case when res ~ '^ERR' then null else res::uuid end;
  perform pg_temp.chk('D01x （下ごしらえ）同じパスを使うつぶやき', cp3 is not null and cp4 is not null and cp5 is not null, res);
  res := pg_temp.val(null, 'service_role', pg_temp.rmpost(adm, cp, 'テストの片づけ'));
  j := case when res ~ '^ERR' then '{}'::jsonb else res::jsonb end;
  perform pg_temp.chk('D01f ほかのつぶやきが使っている動画は、Storage から消すパスに入れない', res !~ '^ERR' and j -> 'video' = 'null'::jsonb and j -> 'images' = '[]'::jsonb, res);
  res := pg_temp.val(null, 'service_role', pg_temp.rmpost(adm, cp3));
  j := case when res ~ '^ERR' then '{}'::jsonb else res::jsonb end;
  perform pg_temp.chk('D02 最後の1つを消すと、動画のパスが返る', j ->> 'video' = v3, res);
  res := pg_temp.val(null, 'service_role', pg_temp.rmpost(adm, cp2));
  j := case when res ~ '^ERR' then '{}'::jsonb else res::jsonb end;
  perform pg_temp.chk('D02b ほかのつぶやきが使っている写真は返さない', res !~ '^ERR' and j -> 'images' = '[]'::jsonb, res);
  res := pg_temp.val(null, 'service_role', pg_temp.rmpost(adm, cp4));
  j := case when res ~ '^ERR' then '{}'::jsonb else res::jsonb end;
  perform pg_temp.chk('D02c 最後の1つを消すと、写真のパスが返る', j -> 'images' = jsonb_build_array(img2), res);
  res := pg_temp.val(null, 'service_role', pg_temp.rmpost(adm, cp6));
  j := case when res ~ '^ERR' then '{}'::jsonb else res::jsonb end;
  perform pg_temp.chk('D02d ほかのつぶやきが写真として使っている poster は返さない', res !~ '^ERR' and j -> 'poster' = 'null'::jsonb and j ->> 'video' = v4, res);
  res := pg_temp.val(null, 'service_role', pg_temp.rmpost(adm, cp5));
  j := case when res ~ '^ERR' then '{}'::jsonb else res::jsonb end;
  perform pg_temp.chk('D02e 写真として使っていた最後の1つを消すと、そのパスが返る', j -> 'images' = jsonb_build_array(pst3), res);
  perform pg_temp.eq('D01g 行が消え、監査ログに理由と管理者が残る', null, 'postgres',
    format('select (select count(*) from public.posts where id = %L)::text || %L || (select (actor_id = %L)::text || %L || (detail ->> %L) from public.audit_logs where action = %L and target_id = %L)',
      cp, '/', adm, '/', 'reason', 'post.character_delete', cp::text),
    '0/true/テストの片づけ');

  -- O01 使われなくなった置き場の物 ------------------------------------------------------
  o_in_old := pg_temp.vpath(s1);   perform pg_temp.stored('post-videos-incoming', o_in_old, '2 days');
  o_in_new := pg_temp.vpath(s1);   perform pg_temp.stored('post-videos-incoming', o_in_new);
  o_vid_used := pg_temp.vpath(s1); perform pg_temp.stored('post-videos', o_vid_used);
  o_vid_old := pg_temp.vpath(s1);  perform pg_temp.stored('post-videos', o_vid_old, '2 days');
  o_vid_new := pg_temp.vpath(s1);  perform pg_temp.stored('post-videos', o_vid_new);
  o_img_used := s1::text || '/' || gen_random_uuid()::text || '.webp';   perform pg_temp.stored('post-images', o_img_used);
  o_img_poster := s1::text || '/' || gen_random_uuid()::text || '.webp'; perform pg_temp.stored('post-images', o_img_poster);
  o_img_old := s1::text || '/' || gen_random_uuid()::text || '.webp';    perform pg_temp.stored('post-images', o_img_old, '2 days');
  perform pg_temp.ok('O01 （下ごしらえ）使っている動画と poster', s1, 'authenticated',
    format('insert into public.posts (body, video_path, video_poster_path) values (%L, %L, %L)', '使用中', o_vid_used, o_img_poster));
  perform pg_temp.ok('O01a （下ごしらえ）使っている写真', s1, 'authenticated',
    format('insert into public.posts (body, image_paths) values (%L, array[%L])', '写真', o_img_used));
  -- 付けたあとで古くなった形（上げてから20時間を超えた物は、新しくは付けられない。X01）
  update storage.objects set created_at = now() - interval '2 days'
  where bucket_id in ('post-videos', 'post-images') and name in (o_vid_used, o_img_used, o_img_poster);
  j := pg_temp.val(null, 'service_role', 'select public.post_media_orphans(1000)::text')::jsonb;
  perform pg_temp.chk('O01b incoming は1日より古い物だけ拾う', j -> 'post-videos-incoming' ? o_in_old and not (j -> 'post-videos-incoming' ? o_in_new), j::text);
  perform pg_temp.chk('O01c 動画は、使っていない古い物だけ拾う',
    j -> 'post-videos' ? o_vid_old and not (j -> 'post-videos' ? o_vid_used) and not (j -> 'post-videos' ? o_vid_new) and not (j -> 'post-videos' ? v1), j::text);
  perform pg_temp.chk('O01d 写真は、写真にも poster にも使っていない古い物だけ拾う',
    j -> 'post-images' ? o_img_old and not (j -> 'post-images' ? o_img_used) and not (j -> 'post-images' ? o_img_poster), j::text);

  -- X01 上げてから20時間を超えた動画・絵・写真は、新しくは付けられない（掃除は1日より古くて使われていない物を拾う。拾ってから消すまでの間に付けて、消されないように）
  xv1 := pg_temp.vpath(s1); perform pg_temp.stored('post-videos', xv1, '21 hours');
  xv2 := pg_temp.vpath(s1); perform pg_temp.stored('post-videos', xv2);
  xp := s1::text || '/' || gen_random_uuid()::text || '.webp'; perform pg_temp.stored('post-images', xp, '21 hours');
  xi := s1::text || '/' || gen_random_uuid()::text || '.webp'; perform pg_temp.stored('post-images', xi, '21 hours');
  perform pg_temp.ng('X01 上げてから20時間を超えた動画は付けられない', s1, 'authenticated',
    format('insert into public.posts (body, video_path) values (%L, %L)', '古い動画', xv1), 'media_expired');
  perform pg_temp.ng('X01b 20時間を超えた最初のコマの絵は付けられない', s1, 'authenticated',
    format('insert into public.posts (body, video_path, video_poster_path) values (%L, %L, %L)', '古い絵', xv2, xp), 'media_expired');
  perform pg_temp.ng('X01c 20時間を超えた写真は付けられない', s1, 'authenticated',
    format('insert into public.posts (body, image_paths) values (%L, array[%L])', '古い写真', xi), 'media_expired');
  xc := pg_temp.vpath(c1); perform pg_temp.stored('post-videos', xc, '21 hours');
  perform pg_temp.ng('X01d 管理画面からキャラとしてつぶやくときも同じ', null, 'service_role', pg_temp.mkpost(adm, c1, '古い', p_video => xc), 'media_expired');
  perform pg_temp.ok('X01e 新しい動画は付けられる', s1, 'authenticated',
    format('insert into public.posts (body, video_path) values (%L, %L)', '新しい動画', xv2));
  perform pg_temp.ok('X01f 付けてある動画が古くなっても、本文は直せる', s1, 'authenticated',
    format('update public.posts set body = %L where video_path = %L', '直した', o_vid_used));

  -- X02 置き場に無い写真・絵（掃除で消えた、など）は付けられない（PR #47 の点検・Codex 3回目の 3）
  perform pg_temp.ng('X02 置き場に無い写真は付けられない', s1, 'authenticated',
    format('insert into public.posts (body, image_paths) values (%L, array[%L])', '無い写真', s1::text || '/' || gen_random_uuid()::text || '.webp'), 'media_expired');
  perform pg_temp.ng('X02b 置き場に無い最初のコマの絵は付けられない', s1, 'authenticated',
    format('insert into public.posts (body, video_path, video_poster_path) values (%L, %L, %L)', '無い絵', xv2, s1::text || '/' || gen_random_uuid()::text || '.webp'), 'media_expired');
  perform pg_temp.ng('X02c 管理画面からも同じ', null, 'service_role',
    pg_temp.mkpost(adm, c1, '無い写真', p_images => array[c1::text || '/' || gen_random_uuid()::text || '.webp']), 'media_expired');

  -- R01 消すと決めた物（消す予定の印）は、新しく付けられない（PR #47 の点検・Codex 3回目の 6）。
  --     使っていないかを確かめてから置き場から消すまでの間に、同じパスで投稿し直されて、新しい投稿の物が消えないように
  rv := pg_temp.vpath(s1); perform pg_temp.stored('post-videos', rv);
  ru := pg_temp.vpath(s1); perform pg_temp.stored('post-videos', ru);
  ri := s1::text || '/' || gen_random_uuid()::text || '.webp'; perform pg_temp.stored('post-images', ri);
  rs2 := pg_temp.vpath(s2); perform pg_temp.stored('post-videos', rs2);
  perform pg_temp.ok('R01 （下ごしらえ）使っている動画', s1, 'authenticated',
    format('insert into public.posts (body, video_path) values (%L, %L)', '使っている', ru));
  res := pg_temp.val(null, 'service_role', format('select public.post_media_retire(%L, %L::text[], %L::text[])::text', s1, array[rv, ru, rs2], array[ri]));
  j := case when res ~ '^ERR' then '{}'::jsonb else res::jsonb end;
  perform pg_temp.chk('R01a 消してよい物（どのつぶやきも使っていない・本人のフォルダ）だけを返す',
    j -> 'post-videos' = jsonb_build_array(rv) and j -> 'post-images' = jsonb_build_array(ri), res);
  perform pg_temp.ng('R01b 消すと決めた動画は、新しく付けられない', s1, 'authenticated',
    format('insert into public.posts (body, video_path) values (%L, %L)', '付け直し', rv), 'media_expired');
  perform pg_temp.ng('R01c 消すと決めた写真も同じ', s1, 'authenticated',
    format('insert into public.posts (body, image_paths) values (%L, array[%L])', '付け直し', ri), 'media_expired');
  perform pg_temp.ok('R01d 使っている動画のつぶやきは、そのまま本文を直せる', s1, 'authenticated',
    format('update public.posts set body = %L where video_path = %L', '直した', ru));
  perform pg_temp.ok('R01e 他人のフォルダのパスには印を付けない（他人は付けられる）', s2, 'authenticated',
    format('insert into public.posts (body, video_path) values (%L, %L)', '他人の動画', rs2));
  perform pg_temp.ng('R01f 画面の利用者は印を付けられない', s1, 'authenticated',
    format('select public.post_media_retire(%L, %L::text[], %L::text[])', s1, array[ru], array[]::text[]), 'permission denied');
  perform pg_temp.ng('R01g 画面の利用者は印の表を読めない', s1, 'authenticated', 'select count(*) from public.post_media_retired', 'permission denied');
  perform pg_temp.ng('R02 管理画面で消したつぶやきの動画も、新しく付けられない', null, 'service_role',
    pg_temp.mkpost(adm, c1, '付け直し', p_video => v3), 'media_expired');

  -- W01 退会（本人の退会と、運営の強制退会）で、動画と最初のコマの絵も置き場から消す対象に入る ----------------------
  w1 := pg_temp.mkuser('退会する人', 'seller');
  w2 := pg_temp.mkuser('強制退会の人', 'seller');
  wv1 := pg_temp.vpath(w1, 'mov');  perform pg_temp.stored('post-videos', wv1);
  wv2 := pg_temp.vpath(w2, 'mp4');  perform pg_temp.stored('post-videos', wv2);
  wp1 := w1::text || '/' || gen_random_uuid()::text || '.webp';  perform pg_temp.stored('post-images', wp1);
  wp2 := w2::text || '/' || gen_random_uuid()::text || '.webp';  perform pg_temp.stored('post-images', wp2);
  perform pg_temp.ok('W01 （下ごしらえ）動画つきのつぶやき', w1, 'authenticated',
    format('insert into public.posts (body, video_path, video_poster_path) values (%L, %L, %L)', '退会の前', wv1, wp1));
  perform pg_temp.ok('W01x （下ごしらえ）動画つきのつぶやき（強制退会の人）', w2, 'authenticated',
    format('insert into public.posts (body, video_path, video_poster_path) values (%L, %L, %L)', '強制退会の前', wv2, wp2));
  res := pg_temp.val(null, 'service_role', format('select public.withdraw_account(%L, %L)::text', w1, '試験'));
  j := case when res ~ '^ERR' then '{}'::jsonb else res::jsonb end;
  perform pg_temp.chk('W01a 退会すると、動画が post-videos の消す対象に入る', j -> 'purge_paths' -> 'post-videos' = jsonb_build_array(wv1), res);
  perform pg_temp.chk('W01b 最初のコマの絵も post-images の消す対象に入る', coalesce(j -> 'purge_paths' -> 'post-images' ? wp1, false), res);
  update public.profiles set status = 'suspended' where id = w2;
  res := pg_temp.val(null, 'service_role', format('select public.admin_withdraw_user(%L, %L, %L)::text', adm, w2, '試験の強制退会'));
  j := case when res ~ '^ERR' then '{}'::jsonb else res::jsonb end;
  perform pg_temp.chk('W01c 強制退会でも、動画と最初のコマの絵が消す対象に入る',
    j -> 'purge_paths' -> 'post-videos' = jsonb_build_array(wv2) and coalesce(j -> 'purge_paths' -> 'post-images' ? wp2, false), res);
  perform pg_temp.ng('W01d 退会の中の関数は、画面の利用者からは呼べない（権限は前のまま）', s1, 'authenticated',
    format('select public.withdraw_internal(%L, null, %L, false)', s1, ''), 'permission denied');
end $t$;
