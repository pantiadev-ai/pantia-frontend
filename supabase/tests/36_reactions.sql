-- 36 通知（0045）: フォロー・つぶやきのいいね・商品のお気に入り
-- 決まり:
--   ・された出品者に1件入る。同じ人の付け外しで増えない。取り消されたら未読の分だけ消える（読んだ分は残り、付け直しても増えない）
--   ・同じつぶやき・同じ商品の分は1行にまとまる。フォローは1人1行。購入者の名前は伏せ字・id は返さない
--   ・お知らせ（notifications）にフォローは入らず、メールの列にも乗らない
--   ・読めるのは本人と、承認済みの自分の店のキャスト。よその店・取り消した店・他人・匿名は0件か断る。表は直に読めない・書けない
--   ・運営は運営のキャラの分だけ（管理者でなければ断る・利用者の権限では呼べない・店のキャストは出ない）
--   ・ブロック・退会・出品の削除で消える。通知の失敗でいいねが失敗しない
create function pg_temp.n(p_owner uuid, p_where text default 'true') returns text language plpgsql as $f$
declare v text;
begin
  execute format('select count(*)::text from public.reactions r where r.owner_id = %L and (%s)', p_owner, p_where) into v;
  return v;
end $f$;
create function pg_temp.mkcast(p_shop uuid, p_nick text) returns uuid language plpgsql as $f$
declare v uuid := gen_random_uuid();
begin
  insert into auth.users (instance_id, id, aud, role, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
  values ('00000000-0000-0000-0000-000000000000', v, 'authenticated', 'authenticated', 'cast-' || v::text || '@cast.test.invalid', '', now(),
          jsonb_build_object('provider', 'email', 'providers', jsonb_build_array('email'), 'pantia_shop', p_shop::text),
          jsonb_build_object('nickname', p_nick, 'role', 'seller', 'age', '22'), now(), now());
  update public.profiles set kyc_status = 'approved' where id = v;
  insert into public.shop_casts (cast_id, shop_id, checked_on, check_method, checked_by)
  values (v, p_shop, current_date, 'in_person_id', p_shop);
  return v;
end $f$;
create function pg_temp.mkshop(p_user uuid, p_status text) returns void language plpgsql as $f$
begin
  insert into public.shops (user_id, name, rep_name, address, phone, email, payee_name, status, created_via)
  values (p_user, 'テスト店', '代表 太郎', '東京都千代田区1-1', '0312345678', 'shop@example.test', 'テストテン', 'pending', 'apply');
  if p_status = 'approved' then
    update public.shops set status = 'approved', decided_at = now(), decided_by = p_user where user_id = p_user;
    update public.profiles set is_shop = true where id = p_user;
  end if;
end $f$;

-- 二段階認証まで済んだログイン（aal2）で値を読む
create function pg_temp.aal2(p_uid uuid, p_sql text) returns text language plpgsql as $f$
declare v text; m text;
begin
  perform set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', 'authenticated', 'aal', 'aal2')::text, true);
  set local role authenticated;
  execute p_sql into v;
  reset role;
  return v;
exception when others then
  get stacked diagnostics m = message_text;
  return 'ERR ' || m;
end $f$;

do $t$
declare
  s1 uuid := pg_temp.mkuser('さくら', 'seller');
  s2 uuid := pg_temp.mkuser('もも', 'seller');
  b1 uuid := pg_temp.mkuser('Ken', 'buyer');
  b2 uuid := pg_temp.mkuser('Taro', 'buyer');
  b3 uuid := pg_temp.mkuser('Jiro', 'buyer');
  adm uuid := pg_temp.mkuser('うんえい', 'buyer');
  sh uuid := pg_temp.mkuser('店', 'seller');
  sx uuid := pg_temp.mkuser('よその店', 'seller');
  sp uuid := pg_temp.mkuser('取り消した店', 'seller');
  ch uuid := pg_temp.mkuser('運営キャラ', 'seller');
  c1 uuid; c2 uuid; cp uuid;
  p1 uuid; pc uuid; pk uuid; l1 uuid; l2 uuid;
  v text;
begin
  insert into public.admin_users (user_id) values (adm);
  perform pg_temp.mkshop(sh, 'approved');
  perform pg_temp.mkshop(sx, 'approved');
  perform pg_temp.mkshop(sp, 'approved');
  c1 := pg_temp.mkcast(sh, 'きゃすと1');
  c2 := pg_temp.mkcast(sh, 'きゃすと2');
  cp := pg_temp.mkcast(sp, '取り消した店のきゃすと');
  update public.shops set status = 'revoked' where user_id = sp;
  insert into public.character_accounts (user_id, note, marked_by) values (ch, '', adm);
  insert into public.posts (author_id, body) values (s1, 'つぶやき1') returning id into p1;
  insert into public.posts (author_id, body) values (c1, 'キャストのつぶやき') returning id into pc;
  insert into public.posts (author_id, body) values (ch, 'キャラのつぶやき') returning id into pk;
  l1 := pg_temp.listing(s1);
  l2 := pg_temp.listing(s1);

  -- 入る・増えない
  perform pg_temp.ok('A01 フォローできる', b1, 'authenticated', format('insert into public.follows (seller_id) values (%L)', s1));
  perform pg_temp.chk('A02 フォローの通知が1件', pg_temp.n(s1, 'kind = ''follow'' and actor_id = ' || quote_literal(b1)) = '1', pg_temp.n(s1));
  perform pg_temp.eq('A03 お知らせには入らない', null, 'postgres', format('select count(*)::text from public.notifications where user_id = %L', s1), '0');
  perform pg_temp.eq('A04 フォロワー数は今までどおり', null, 'postgres', format('select follower_count::text from public.profiles where id = %L', s1), '1');
  perform pg_temp.ok('A05 いいねできる', b1, 'authenticated', format('insert into public.post_likes (post_id) values (%L)', p1));
  perform pg_temp.ok('A06 お気に入りに入れる', b1, 'authenticated', format('insert into public.favorites (listing_id) values (%L)', l1));
  perform pg_temp.chk('A07 3件になる', pg_temp.n(s1) = '3', pg_temp.n(s1));
  for i in 1..3 loop
    perform pg_temp.run(b1, 'authenticated', format('delete from public.post_likes where post_id = %L', p1));
    if i = 1 then perform pg_temp.chk('A08 取り消すと未読の通知は消える', pg_temp.n(s1, 'kind = ''post_like''') = '0', pg_temp.n(s1)); end if;
    perform pg_temp.run(b1, 'authenticated', format('insert into public.post_likes (post_id) values (%L)', p1));
  end loop;
  perform pg_temp.chk('A09 付け外しをくり返しても1件', pg_temp.n(s1, 'kind = ''post_like''') = '1', pg_temp.n(s1));
  perform pg_temp.run(s1, 'authenticated', format('insert into public.post_likes (post_id) values (%L)', p1));
  perform pg_temp.chk('A10 自分のいいねは通知しない', pg_temp.n(s1, 'kind = ''post_like''') = '1', pg_temp.n(s1));

  -- まとめる・名前
  perform pg_temp.run(b2, 'authenticated', format('insert into public.post_likes (post_id) values (%L)', p1));
  perform pg_temp.run(b3, 'authenticated', format('insert into public.post_likes (post_id) values (%L)', p1));
  perform pg_temp.run(b2, 'authenticated', format('insert into public.follows (seller_id) values (%L)', s1));
  update public.reactions set created_at = now() + interval '1 minute' where actor_id = b2 and kind = 'post_like';
  perform pg_temp.eq('B01 同じつぶやきは1行にまとまり、名前は伏せ字', s1, 'authenticated',
    'select count(*) || ''/'' || min(actor_name) || ''/'' || min(people) || ''/'' || min(unread) || ''/'' || min(subject) from public.my_reactions() where kind = ''post_like''', '1/T***さん/3/3/つぶやき1');
  perform pg_temp.eq('B02 フォローは1人1行', s1, 'authenticated', 'select count(*)::text from public.my_reactions() where kind = ''follow''', '2');
  perform pg_temp.eq('B03 いちばん新しい物が先頭', s1, 'authenticated', 'select kind from public.my_reactions(null, 1, 0)', 'post_like');
  perform pg_temp.eq('B04 購入者の id は返さない', s1, 'authenticated', 'select count(actor_seller)::text from public.my_reactions()', '0');
  perform pg_temp.run(s2, 'authenticated', format('insert into public.follows (seller_id) values (%L)', s1));
  perform pg_temp.eq('B05 出品者がフォローしたら、名前とプロフィールの id が出る', s1, 'authenticated',
    'select actor_name || ''/'' || actor_seller::text from public.my_reactions() where actor_seller is not null', 'もも/' || s2::text);
  update public.profiles set status = 'suspended' where id = s2;
  perform pg_temp.eq('B05b 停止中の出品者は、名前もプロフィールの id も出さない', s1, 'authenticated',
    'select count(*)::text from public.my_reactions() where actor_seller is not null or actor_name = ''もも''', '0');
  update public.profiles set status = 'active' where id = s2;
  perform pg_temp.eq('B06 未読の数', s1, 'authenticated', 'select sum(unread)::text from public.my_reactions_unread()', '7');

  -- 権限
  perform pg_temp.ng('C01 表は直に読めない', s1, 'authenticated', 'select count(*)::text from public.reactions', 'permission denied');
  perform pg_temp.ng('C01b サーバーの権限でも表は直に読めない', null, 'service_role', 'select count(*)::text from public.reactions', 'permission denied');
  perform pg_temp.ng('C02 表に直に書けない', s1, 'authenticated', format('insert into public.reactions (owner_id, actor_id, kind) values (%L, %L, ''follow'')', s2, s1), 'permission denied');
  perform pg_temp.eq('C03 他人には出ない', s2, 'authenticated', 'select count(*)::text from public.my_reactions()', '0');
  perform pg_temp.eq('C04 他人の id で絞っても0件', s2, 'authenticated', format('select count(*)::text from public.my_reactions(%L)', s1), '0');
  perform pg_temp.eq('C05 他人の分は既読にできない', s2, 'authenticated', format('select public.my_reactions_mark_read(%L, now() + interval ''1 day'')::text', s1), '0');
  perform pg_temp.ng('C06 匿名は読めない', null, 'anon', 'select count(*)::text from public.my_reactions()', 'permission denied');
  perform pg_temp.ng('C07 匿名は数も読めない', null, 'anon', 'select count(*)::text from public.my_reactions_unread()', 'permission denied');
  perform pg_temp.ng('C08 中の関数は呼べない（だれの分でも読めるため）', s1, 'authenticated', format('select count(*)::text from public.reactions_grouped(array[%L]::uuid[], 20, 0)', s2), 'permission denied');
  perform pg_temp.ng('C09 通知を作る関数は呼べない', s1, 'authenticated', format('select public.reaction_add(%L, %L, ''follow'', null, null)', s2, s1), 'permission denied');
  perform pg_temp.ng('C10 管理の関数は管理者のログインでも直には呼べない（二段階認証の前を含む）', adm, 'authenticated', format('select count(*)::text from public.admin_reactions(%L)', adm), 'permission denied');
  perform pg_temp.ng('C11 管理の既読も直には呼べない', adm, 'authenticated', format('select public.admin_reactions_mark_read(%L, null, now())', adm), 'permission denied');

  -- 既読
  perform pg_temp.eq('D01 時刻より前だけ既読になる（後から届いた分は残る）', s1, 'authenticated', 'select public.my_reactions_mark_read(null, now())::text', '6');
  perform pg_temp.eq('D02 残りは1件', s1, 'authenticated', 'select sum(unread)::text from public.my_reactions_unread()', '1');
  perform pg_temp.run(b1, 'authenticated', format('delete from public.post_likes where post_id = %L', p1));
  perform pg_temp.run(b1, 'authenticated', format('insert into public.post_likes (post_id) values (%L)', p1));
  perform pg_temp.eq('D03 読んだあとの付け直しは、新しい通知にならない', s1, 'authenticated', 'select sum(unread)::text from public.my_reactions_unread()', '1');

  -- 店舗
  perform pg_temp.run(b1, 'authenticated', format('insert into public.post_likes (post_id) values (%L)', pc));
  perform pg_temp.run(b1, 'authenticated', format('insert into public.follows (seller_id) values (%L)', c2));
  perform pg_temp.eq('E01 店はキャスト全員の分を読める', sh, 'authenticated', 'select string_agg(owner_name, '','' order by owner_name) from public.my_reactions()', 'きゃすと1,きゃすと2');
  perform pg_temp.eq('E02 キャストで絞れる', sh, 'authenticated', format('select string_agg(owner_name, '','') from public.my_reactions(%L)', c2), 'きゃすと2');
  perform pg_temp.eq('E03 よその店には出ない', sx, 'authenticated', format('select count(*)::text from public.my_reactions(%L)', c1), '0');
  perform pg_temp.run(null, 'postgres', format('insert into public.follows (follower_id, seller_id) values (%L, %L)', b1, cp));
  perform pg_temp.eq('E04 取り消した店には出ない', sp, 'authenticated', 'select count(*)::text from public.my_reactions()', '0');
  perform pg_temp.eq('E05 キャストごとの未読', sh, 'authenticated', format('select unread::text from public.my_reactions_unread() where owner_id = %L', c2), '1');
  perform pg_temp.eq('E06 店はキャストの分を既読にできる', sh, 'authenticated', format('select public.my_reactions_mark_read(%L, now())::text', c2), '1');
  perform pg_temp.chk('E07 ほかのキャストの分は未読のまま', pg_temp.n(c1, 'read_at is null') = '1', pg_temp.n(c1));
  insert into public.post_likes (user_id, post_id) values (sh, pc);
  perform pg_temp.chk('E08 店が自分のキャストに付けた分は通知しない', pg_temp.n(c1) = '1', pg_temp.n(c1));

  -- 運営のキャラ
  perform pg_temp.run(b1, 'authenticated', format('insert into public.post_likes (post_id) values (%L)', pk));
  insert into public.character_accounts (user_id, note, marked_by) values (c1, '', adm);
  perform pg_temp.eq('F01 運営はキャラの分だけ（店のキャストは印があっても出ない）', null, 'service_role',
    format('select string_agg(owner_name, '','') from public.admin_reactions(%L, null, 100) where owner_id in (%L, %L, %L, %L)', adm, ch, c1, c2, s1), '運営キャラ');
  perform pg_temp.eq('F02 キャラの未読', null, 'service_role', format('select unread::text from public.admin_reactions_unread(%L) where owner_id = %L', adm, ch), '1');
  perform pg_temp.eq('F03 キャラでない人で絞っても0件', null, 'service_role', format('select count(*)::text from public.admin_reactions(%L, %L)', adm, s1), '0');
  perform pg_temp.ng('F04 管理者でない人の名前では読めない', null, 'service_role', format('select count(*)::text from public.admin_reactions(%L)', s1), '');
  -- 管理者本人の通知（/reactions）には、キャラとして操作できるログイン（0043 の acting_ids）でも、キャラの分を混ぜない
  v := pg_temp.aal2(adm, format('select (%L in (select public.acting_ids()))::text', ch));
  perform pg_temp.chk('F07 （前提）二段階認証済みの管理者は、このキャラとして操作できる', v = 'true', v);
  v := pg_temp.aal2(adm, 'select count(*)::text from public.my_reactions()');
  perform pg_temp.chk('F08 管理者本人の一覧にキャラの分は混ざらない', v = '0', v);
  v := pg_temp.aal2(adm, format('select count(*)::text from public.my_reactions(%L)', ch));
  perform pg_temp.chk('F09 キャラで絞っても出ない', v = '0', v);
  v := pg_temp.aal2(adm, 'select count(*)::text from public.my_reactions_unread()');
  perform pg_temp.chk('F10 未読の数にも入らない', v = '0', v);
  v := pg_temp.aal2(adm, format('select (public.my_reactions_mark_read(null, now()) + public.my_reactions_mark_read(%L, now()))::text', ch));
  perform pg_temp.chk('F11 本人の既読で、キャラの分は既読にならない', v = '0' and pg_temp.n(ch, 'read_at is null') = '1', v);
  perform pg_temp.eq('F05 キャストの分は管理画面から既読にできない', null, 'service_role', format('select public.admin_reactions_mark_read(%L, %L, now())::text', adm, c1), '0');
  perform pg_temp.eq('F06 キャラの分を既読にできる', null, 'service_role', format('select public.admin_reactions_mark_read(%L, %L, now())::text', adm, ch), '1');

  -- ブロック・削除・退会
  perform pg_temp.ok('G01 出品者がブロックする', s1, 'authenticated', format('insert into public.blocks (blocked_id) values (%L)', b2));
  perform pg_temp.chk('G02 ブロックした相手の分は消える（読んだ分も）', pg_temp.n(s1, 'actor_id = ' || quote_literal(b2)) = '0', pg_temp.n(s1));
  insert into public.favorites (user_id, listing_id) values (b2, l2);
  perform pg_temp.chk('G03 ブロック中の相手の分は入らない', pg_temp.n(s1, 'actor_id = ' || quote_literal(b2)) = '0', pg_temp.n(s1));
  perform pg_temp.ok('G04 店がブロックする', sh, 'authenticated', format('insert into public.blocks (blocked_id) values (%L)', b1));
  perform pg_temp.chk('G05 店がブロックした相手は、キャストの分も消える', pg_temp.n(c1) || pg_temp.n(c2) = '00', pg_temp.n(c1) || pg_temp.n(c2));
  insert into public.follows (follower_id, seller_id) values (b1, c1);
  perform pg_temp.chk('G06 店がブロックした相手の分は、キャストに入らない', pg_temp.n(c1) = '0', pg_temp.n(c1));
  update public.listings set status = 'deleted' where id = l1;
  perform pg_temp.chk('G07 削除した出品の分は消える', pg_temp.n(s1, 'kind = ''favorite''') = '0', pg_temp.n(s1));
  delete from public.posts where id = p1;
  perform pg_temp.chk('G08 消したつぶやきの分は消える', pg_temp.n(s1, 'kind = ''post_like''') = '0', pg_temp.n(s1));
  update public.profiles set status = 'withdrawn' where id = s2;
  perform pg_temp.chk('G09 退会した人の分は消える', pg_temp.n(s1, 'actor_id = ' || quote_literal(s2)) = '0', pg_temp.n(s1));
  update public.profiles set status = 'withdrawn' where id = s1;
  perform pg_temp.chk('G10 退会した人あては消える', pg_temp.n(s1) = '0', pg_temp.n(s1));

  -- 保存期間
  insert into public.reactions (owner_id, actor_id, kind, post_id, created_at, read_at) values
    (ch, b2, 'post_like', pk, now() - interval '100 days', now() - interval '99 days'),
    (ch, b3, 'post_like', pk, now() - interval '100 days', null);
  perform pg_temp.run(null, 'service_role', 'select public.cleanup_retention()');
  perform pg_temp.chk('H01 読んだ分は90日で消え、未読は残る',
    pg_temp.n(ch, 'actor_id = ' || quote_literal(b2)) || pg_temp.n(ch, 'actor_id = ' || quote_literal(b3)) = '01', pg_temp.n(ch));

  -- 通知が作れなくても、いいねは通る
  alter table public.reactions add constraint zz_fail check (kind <> 'favorite') not valid;
  l2 := pg_temp.listing(ch);
  perform pg_temp.ok('I01 通知が失敗しても、お気に入りは入る', b3, 'authenticated', format('insert into public.favorites (listing_id) values (%L)', l2));
  perform pg_temp.eq('I02 お気に入りの数も増える', null, 'postgres', format('select like_count::text from public.listings where id = %L', l2), '1');
end $t$;
