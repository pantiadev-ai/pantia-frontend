-- 28 店舗プラン（0037）
-- 先方の資料（2026-12-21）: 店舗は1つのアカウントで複数のキャラ（出品者）を持ち、スタッフが代わりに出品・投稿する。
-- 決まり:
--   ・店舗の登録は承認制。申込み shop_apply → 運営が admin_approve_shop（is_shop を立てる）／admin_reject_shop。取り消しは admin_revoke_shop
--     運営が直接作って承認済みにする道 admin_create_shop もある（作ったばかりのアカウントだけ）
--   ・キャラの数の上限は店舗ごと（既定 5・1〜20）。変えるのは admin_set_shop_limit だけ。上限を超えるキャラは DB で止める
--   ・キャラはログインしない。サーバーが作った auth ユーザー（app_metadata.pantia_shop に店の id）を shop_create_cast（service_role）で結ぶ
--     確認の記録（確認した日・方法・確かめた店舗のユーザー）を残し、KYC を approved にする（kyc.shop_confirm）
--   ・「本人か、その店舗か」は acting_ids() / acts_for()。承認済みで is_shop・利用中の店だけ
--   ・listings・posts・profiles の本人の RLS と delete_my_listing を acting_ids に置き換えた
--   ・取り消した店のキャラは公開されない（seller_is_public）
--   ・キャラ宛てのお知らせのメールは店舗のメールへ（claim_mail_batch）
--   ・店舗がキャラとして書いた物は、監査ログ shop.* に actor＝店舗で残る
create function pg_temp.apply(p_phone text default '0312345678') returns text language sql as $f$
  select format('select public.shop_apply(%L, %L, %L, %L, %L, %L)', 'テスト店', '代表 太郎', '東京都千代田区1-1', p_phone, 'shop@example.test', 'テストテン');
$f$;
create function pg_temp.adm_sql(p_fn text, variadic p_args text[]) returns text language sql as $f$
  select format('select public.%s(%s)', p_fn, array_to_string(array(select quote_nullable(a) from unnest(p_args) a), ', '));
$f$;
-- サーバーが作るキャラのアカウント（作ったばかり・未ログイン・app_metadata に店の id）
create function pg_temp.mkcast_user(p_shop uuid, p_nick text default 'きゃら') returns uuid language plpgsql as $f$
declare v uuid := gen_random_uuid();
begin
  insert into auth.users (instance_id, id, aud, role, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
  values ('00000000-0000-0000-0000-000000000000', v, 'authenticated', 'authenticated', 'cast-' || v::text || '@cast.test.invalid', '', now(),
          jsonb_build_object('provider', 'email', 'providers', jsonb_build_array('email'), 'pantia_shop', coalesce(p_shop::text, '')),
          jsonb_build_object('nickname', p_nick, 'role', 'seller', 'age', '22'), now(), now());
  return v;
end $f$;
create function pg_temp.mkcast_sql(p_shop uuid, p_user uuid, p_on text default null, p_method text default 'in_person_id', p_note text default '') returns text language sql as $f$
  select format('select public.shop_create_cast(%L, %L, %L::date, %L, %L)', p_shop, p_user,
                coalesce(p_on, ((now() at time zone 'Asia/Tokyo')::date)::text), p_method, p_note);
$f$;
-- キャラを作り切る（失敗なら例外）
create function pg_temp.mkcast(p_shop uuid) returns uuid language plpgsql as $f$
declare v uuid := pg_temp.mkcast_user(p_shop); r text;
begin
  r := pg_temp.run(null, 'service_role', pg_temp.mkcast_sql(p_shop, v));
  if r <> 'ok' then raise exception 'キャラを作れません: %', r; end if;
  return v;
end $f$;
create function pg_temp.ins_listing(p_seller uuid, p_status text default 'published') returns text language sql as $f$
  select format('insert into public.listings (seller_id, title, description, category, worn_days, price, image_paths, status) values (%L, %L, %L, %L, 2, 3000, array[%L], %L) returning id',
    p_seller, 'キャラの商品', '説明です', 'panty', p_seller::text || '/' || gen_random_uuid()::text || '.webp', p_status);
$f$;

do $t$
declare
  adm uuid; app1 uuid; app2 uuid; other uuid; solo uuid; buyer uuid; direct uuid; old_user uuid; chara uuid;
  c1 uuid; c2 uuid; c3 uuid; c6 uuid; oc1 uuid; u uuid;
  l1 uuid; lo uuid; lh uuid; p1 text; i int; v text; r1 uuid; rb uuid; ru uuid; rl uuid; rs uuid; rs2 uuid;
begin
  update public.site_settings set mail_order = true where id;
  adm := pg_temp.mkuser('運営', 'buyer');
  insert into public.admin_users (user_id) values (adm);
  app1 := pg_temp.mkuser('みせいち', 'buyer', 'unsubmitted');
  app2 := pg_temp.mkuser('みせに', 'seller', 'unsubmitted');
  other := pg_temp.mkuser('よそのみせ', 'seller', 'unsubmitted');
  solo := pg_temp.mkuser('こじん', 'seller');
  buyer := pg_temp.mkuser('かう', 'buyer');

  -- 表と権限 ---------------------------------------------------------------------------
  perform pg_temp.eq('P01 上限の既定は 5', null, 'postgres',
    $q$select column_default from information_schema.columns where table_schema = 'public' and table_name = 'shops' and column_name = 'cast_limit'$q$, '5');
  perform pg_temp.ng('P01b 画面の利用者は店の行を直に作れない', app1, 'authenticated',
    format('insert into public.shops (user_id, name, rep_name, address, phone, email, payee_name) values (%L, %L, %L, %L, %L, %L, %L)', app1, 'a', 'b', 'c', '0312345678', 'a@b.cd', 'e'), 'permission denied');
  perform pg_temp.ng('P01c service_role も店の行を直に書けない（関数だけ）', null, 'service_role',
    format('insert into public.shops (user_id, name, rep_name, address, phone, email, payee_name) values (%L, %L, %L, %L, %L, %L, %L)', app1, 'a', 'b', 'c', '0312345678', 'a@b.cd', 'e'), 'permission denied');
  perform pg_temp.ng('P01d service_role もキャラの表を直に書けない', null, 'service_role',
    format('insert into public.shop_casts (cast_id, shop_id, checked_on, check_method, checked_by) values (%L, %L, current_date, %L, %L)', solo, app1, 'other', app1), 'permission denied');
  perform pg_temp.ng('P01e 匿名は申し込めない', null, 'anon', pg_temp.apply(), 'permission denied');

  -- 申込み -------------------------------------------------------------------------------
  perform pg_temp.ng('P02 電話の形が違えば断る', app1, 'authenticated', pg_temp.apply('12345'), 'bad_request');
  perform pg_temp.ok('P02b 購入者でも申し込める', app1, 'authenticated', pg_temp.apply());
  perform pg_temp.eq('P02c 本人の my_shop は審査中・上限5・キャラ0', app1, 'authenticated',
    $q$select status || '/' || cast_limit || '/' || cast_count from public.my_shop()$q$, 'pending/5/0');
  perform pg_temp.ng('P02d 審査中にもう一度は申し込めない', app1, 'authenticated', pg_temp.apply(), 'bad_state');
  perform pg_temp.eq('P02e 申込みの監査ログ shop.apply', null, 'postgres',
    format('select count(*)::text from public.audit_logs where action = %L and actor_id = %L and target_id = %L', 'shop.apply', app1, app1::text), '1');
  perform pg_temp.eq('P02f 申し込んでも is_shop は立たない', null, 'postgres',
    format('select is_shop::text from public.profiles where id = %L', app1), 'false');
  perform pg_temp.ng('P02g 画面の利用者は店の表を直に読めない（本人は my_shop）', buyer, 'authenticated', 'select count(*)::text from public.shops', 'permission denied');
  perform pg_temp.ok('P02h 2つ目の申込み', app2, 'authenticated', pg_temp.apply());
  perform pg_temp.ok('P02i 3つ目の申込み', other, 'authenticated', pg_temp.apply());
  perform pg_temp.ng('P02j 管理者のアカウントは店舗に申し込めない（ほかの管理者にログインのメールを替えられないように）', adm, 'authenticated', pg_temp.apply(), 'bad_state');

  -- 承認の前は店舗の操作ができない ---------------------------------------------------------------
  u := pg_temp.mkcast_user(app1);
  perform pg_temp.ng('P03 承認の前はキャラを作れない', null, 'service_role', pg_temp.mkcast_sql(app1, u), 'shop_not_approved');
  perform pg_temp.ng('P03b 承認の前は特商法の表記を書けない', app1, 'authenticated',
    $q$select public.shop_update_legal('{"legal_returns":"返品不可"}'::jsonb)$q$, 'shop_not_approved');

  -- 承認・却下 ---------------------------------------------------------------------------
  perform pg_temp.ng('P04 管理者でない id は承認できない', null, 'service_role', pg_temp.adm_sql('admin_approve_shop', buyer::text, app1::text), 'not_admin');
  perform pg_temp.ng('P04b 画面からは承認できない', adm, 'authenticated', pg_temp.adm_sql('admin_approve_shop', adm::text, app1::text), 'permission denied');
  perform pg_temp.ok('P04c 管理者は承認できる', null, 'service_role', pg_temp.adm_sql('admin_approve_shop', adm::text, app1::text));
  perform pg_temp.eq('P04d 承認で is_shop が立ち、購入者は出品者になる', null, 'postgres',
    format('select is_shop::text || %L || role from public.profiles where id = %L', '/', app1), 'true/seller');
  perform pg_temp.eq('P04e 監査ログ shop.approve（元の役割）', null, 'postgres',
    format('select detail ->> %L from public.audit_logs where action = %L and actor_id = %L and target_id = %L', 'from_role', 'shop.approve', adm, app1::text), 'buyer');
  perform pg_temp.ng('P04f 承認済みをもう一度は承認しない', null, 'service_role', pg_temp.adm_sql('admin_approve_shop', adm::text, app1::text), 'bad_state');
  perform pg_temp.ng('P04g 自分自身は承認しない', null, 'service_role', pg_temp.adm_sql('admin_approve_shop', adm::text, adm::text), 'bad_request');
  perform pg_temp.ok('P04h 2つ目も承認', null, 'service_role', pg_temp.adm_sql('admin_approve_shop', adm::text, app2::text));
  perform pg_temp.ok('P04i 3つ目も承認', null, 'service_role', pg_temp.adm_sql('admin_approve_shop', adm::text, other::text));
  perform pg_temp.ok('P05 こじんが申し込む', solo, 'authenticated', pg_temp.apply());
  perform pg_temp.ng('P05b 却下の理由が空なら断る', null, 'service_role', pg_temp.adm_sql('admin_reject_shop', adm::text, solo::text, '　'), 'bad_request');
  perform pg_temp.ok('P05c 却下できる', null, 'service_role', pg_temp.adm_sql('admin_reject_shop', adm::text, solo::text, '書類が足りません'));
  perform pg_temp.eq('P05d 却下は rejected・理由が本人に見える', solo, 'authenticated',
    $q$select status || '/' || review_note from public.my_shop()$q$, 'rejected/書類が足りません');
  perform pg_temp.eq('P05e 監査ログ shop.reject', null, 'postgres',
    format('select count(*)::text from public.audit_logs where action = %L and target_id = %L', 'shop.reject', solo::text), '1');
  perform pg_temp.ng('P05f 却下した店は承認できない（申し込み直してから）', null, 'service_role', pg_temp.adm_sql('admin_approve_shop', adm::text, solo::text), 'bad_state');
  perform pg_temp.ok('P05g 却下のあとは申し込み直せる', solo, 'authenticated', pg_temp.apply());
  perform pg_temp.eq('P05h 申し込み直すと審査中に戻る', solo, 'authenticated', $q$select status from public.my_shop()$q$, 'pending');

  -- 本人・店舗は印・上限・状態を書けない -------------------------------------------------------------
  perform pg_temp.ng('P06 店舗は自分の上限を書けない', app1, 'authenticated',
    format('update public.shops set cast_limit = 20 where user_id = %L', app1), 'permission denied');
  perform pg_temp.ng('P06b 店舗は状態を書けない', solo, 'authenticated',
    format('update public.shops set status = %L where user_id = %L', 'approved', solo), 'permission denied');
  perform pg_temp.ng('P06c 店舗は上限の関数を呼べない', app1, 'authenticated', pg_temp.adm_sql('admin_set_shop_limit', app1::text, app1::text, '20'), 'permission denied');
  perform pg_temp.ng('P06d 店舗はキャラを作る関数を直に呼べない', app1, 'authenticated', pg_temp.mkcast_sql(app1, u), 'permission denied');

  -- キャラを作る -------------------------------------------------------------------------------
  perform pg_temp.ng('P07 確認の日が未来なら断る', null, 'service_role',
    pg_temp.mkcast_sql(app1, u, (((now() at time zone 'Asia/Tokyo')::date) + 2)::text), 'bad_request');
  perform pg_temp.ng('P07b 確認の方法が違えば断る', null, 'service_role', pg_temp.mkcast_sql(app1, u, null, 'phone'), 'bad_request');
  perform pg_temp.ng('P07c 「その他」はメモが要る', null, 'service_role', pg_temp.mkcast_sql(app1, u, null, 'other', ' '), 'bad_request');
  perform pg_temp.ng('P07d よその店の印のアカウントは結べない', null, 'service_role', pg_temp.mkcast_sql(app2, u), 'bad_state');
  perform pg_temp.ng('P07e 印の無いアカウント（ふつうの出品者）は結べない', null, 'service_role', pg_temp.mkcast_sql(app1, solo), 'bad_state');
  old_user := pg_temp.mkcast_user(app1);
  update public.profiles set created_at = now() - interval '11 minutes' where id = old_user;
  perform pg_temp.ng('P07f 作って10分を過ぎたアカウントは結べない', null, 'service_role', pg_temp.mkcast_sql(app1, old_user), 'bad_state');
  old_user := pg_temp.mkcast_user(app1);
  update auth.users set last_sign_in_at = now() where id = old_user;
  perform pg_temp.ng('P07g 一度でもログインしたアカウントは結べない', null, 'service_role', pg_temp.mkcast_sql(app1, old_user), 'bad_state');
  chara := pg_temp.mkcast_user(app1);
  insert into public.character_accounts (user_id, note, marked_by, created_via) values (chara, '', adm, 'create');
  perform pg_temp.ng('P07h 運営のキャラ（character_accounts）は店のキャラにできない', null, 'service_role', pg_temp.mkcast_sql(app1, chara), 'bad_state');
  perform pg_temp.ok('P08 承認済みの店は、確認の記録をつけてキャラを作れる', null, 'service_role', pg_temp.mkcast_sql(app1, u, null, 'id_copy', ''));
  c1 := u;
  perform pg_temp.eq('P08b キャラの KYC は approved・メッセージは既定で受け付けない', null, 'postgres',
    format('select kyc_status || %L || accept_messages::text || %L || role from public.profiles where id = %L', '/', '/', c1), 'approved/false/seller');
  perform pg_temp.eq('P08c 確認の記録（方法・確かめた店舗のユーザー・日）', null, 'postgres',
    format('select check_method || %L || (checked_by = %L)::text || %L || (checked_on = (now() at time zone %L)::date)::text from public.shop_casts where cast_id = %L',
      '/', app1, '/', 'Asia/Tokyo', c1), 'id_copy/true/true');
  perform pg_temp.eq('P08d 監査ログ kyc.shop_confirm と shop.cast_create（actor は店舗）', null, 'postgres',
    format('select count(*)::text from public.audit_logs where actor_id = %L and target_id = %L and action in (%L, %L)', app1, c1::text, 'kyc.shop_confirm', 'shop.cast_create'), '2');
  perform pg_temp.ng('P08e 同じアカウントを2回は結べない', null, 'service_role', pg_temp.mkcast_sql(app1, c1), 'bad_state');
  perform pg_temp.ng('P08f 店のキャラは運営のキャラにしない（admin_mark_character）', null, 'service_role', pg_temp.adm_sql('admin_mark_character', adm::text, c1::text, 'x'), 'bad_state');

  -- 上限 -------------------------------------------------------------------------------
  c2 := pg_temp.mkcast(app1); c3 := pg_temp.mkcast(app1); perform pg_temp.mkcast(app1); perform pg_temp.mkcast(app1);
  perform pg_temp.eq('P09 5人目まで作れた', app1, 'authenticated', $q$select cast_count::text from public.my_shop()$q$, '5');
  u := pg_temp.mkcast_user(app1);
  perform pg_temp.ng('P09b 6人目は上限で止まる', null, 'service_role', pg_temp.mkcast_sql(app1, u), 'cast_limit');
  perform pg_temp.ng('P09c 上限は 1〜10（11 は断る）', null, 'service_role', pg_temp.adm_sql('admin_set_shop_limit', adm::text, app1::text, '11'), 'bad_request');
  perform pg_temp.ng('P09d 上限は今の人数より下げない', null, 'service_role', pg_temp.adm_sql('admin_set_shop_limit', adm::text, app1::text, '4'), 'bad_state');
  perform pg_temp.ok('P09e 上限を 10 にできる', null, 'service_role', pg_temp.adm_sql('admin_set_shop_limit', adm::text, app1::text, '10'));
  perform pg_temp.eq('P09f 監査ログ shop.limit（前と後）', null, 'postgres',
    format('select (detail ->> %L) || %L || (detail ->> %L) from public.audit_logs where action = %L and target_id = %L', 'from', '/', 'to', 'shop.limit', app1::text), '5/10');
  perform pg_temp.ok('P09g 上限 10 なら6人目を作れる', null, 'service_role', pg_temp.mkcast_sql(app1, u));
  c6 := u;
  for i in 7..10 loop perform pg_temp.mkcast(app1); end loop;
  perform pg_temp.eq('P09h 10人まで作れた', app1, 'authenticated', $q$select cast_count::text from public.my_shop()$q$, '10');
  u := pg_temp.mkcast_user(app1);
  perform pg_temp.ng('P09i 11人目は止まる', null, 'service_role', pg_temp.mkcast_sql(app1, u), 'cast_limit');
  perform pg_temp.eq('P09j 一覧は自分の店のキャラだけ（10人）', app1, 'authenticated', 'select count(*)::text from public.shop_casts_list()', '10');
  perform pg_temp.eq('P09k ほかの店からは0人', other, 'authenticated', 'select count(*)::text from public.shop_casts_list()', '0');

  -- acts_for ---------------------------------------------------------------------------
  oc1 := pg_temp.mkcast(other);
  perform pg_temp.eq('P10 本人は true', solo, 'authenticated', format('select public.acts_for(%L)::text', solo), 'true');
  perform pg_temp.eq('P10b 自分の店のキャラは true', app1, 'authenticated', format('select public.acts_for(%L)::text', c1), 'true');
  perform pg_temp.eq('P10c よその店のキャラは false', other, 'authenticated', format('select public.acts_for(%L)::text', c1), 'false');
  perform pg_temp.eq('P10d ほかの人は false', solo, 'authenticated', format('select public.acts_for(%L)::text', c1), 'false');
  perform pg_temp.eq('P10e 匿名は false', null, 'anon', format('select public.acts_for(%L)::text', c1), 'false');
  perform pg_temp.eq('P10f キャラから店へは false（逆向きは無い）', c1, 'authenticated', format('select public.acts_for(%L)::text', app1), 'false');
  perform pg_temp.eq('P10g 空は false', app1, 'authenticated', 'select public.acts_for(null)::text', 'false');
  perform pg_temp.eq('P10h よその店は自分のキャラに true', other, 'authenticated', format('select public.acts_for(%L)::text', oc1), 'true');

  -- 止め（第2段まで）: 店のキャラは人前に出さない。出品は下書きだけ・つぶやけない・カートとお気に入りに入らない・公開しない --------
  perform pg_temp.eq('H01 店のキャラは止めの対象', null, 'postgres', format('select public.shop_cast_held(%L)::text', c1), 'true');
  perform pg_temp.eq('H01b 個人の出品者は対象でない', null, 'postgres', format('select public.shop_cast_held(%L)::text', solo), 'false');
  perform pg_temp.ng('H02 店はキャラの出品を公開で作れない', app1, 'authenticated', pg_temp.ins_listing(c1), 'shop_cast_hold');
  v := pg_temp.val(app1, 'authenticated', pg_temp.ins_listing(c1, 'draft'));
  perform pg_temp.chk('H02b 下書きは作れる', v not like 'ERR%', v);
  lh := case when v like 'ERR%' then null else v::uuid end;
  perform pg_temp.ng('H02c 下書きを公開に替えられない', app1, 'authenticated',
    format('update public.listings set status = %L where id = %L', 'published', lh), 'shop_cast_hold');
  perform pg_temp.ng('H02d service_role の直の書き込みでも公開にできない', null, 'service_role',
    format('update public.listings set status = %L where id = %L', 'published', lh), 'shop_cast_hold');
  perform pg_temp.ok('H02e 個人の出品者は今までどおり公開できる', solo, 'authenticated',
    format('insert into public.listings (title, description, category, worn_days, price, image_paths, status) values (%L, %L, %L, 2, 3000, array[%L], %L)',
      '個人の公開', '説明', 'panty', solo::text || '/' || gen_random_uuid()::text || '.webp', 'published'));
  perform pg_temp.eq('H03 キャラのページは公開しない（購入 create_checkout もこれで断る）', null, 'anon', format('select public.seller_is_public(%L)::text', c1), 'false');
  perform pg_temp.eq('H03b 個人の出品者は今までどおり公開', null, 'anon', format('select public.seller_is_public(%L)::text', solo), 'true');
  perform pg_temp.eq('H03c キャラのプロフィールの行は公開の一覧・検索に出ない（匿名は読めない）', null, 'anon', format('select count(*)::text from public.profiles where id = %L', c1), '0');
  perform pg_temp.eq('H03d ほかの利用者も読めない', buyer, 'authenticated', format('select count(*)::text from public.profiles where id = %L', c1), '0');
  perform pg_temp.eq('H03e 店は自分のキャラの行を読める', app1, 'authenticated', format('select count(*)::text from public.profiles where id = %L', c1), '1');
  perform pg_temp.eq('H03f よその店は読めない', other, 'authenticated', format('select count(*)::text from public.profiles where id = %L', c1), '0');
  perform pg_temp.eq('H03g 個人の出品者の行は今までどおり読める', null, 'anon', format('select count(*)::text from public.profiles where id = %L', solo), '1');
  perform pg_temp.ng('H04 店はキャラとしてつぶやけない', app1, 'authenticated',
    format('insert into public.posts (author_id, body) values (%L, %L)', c1, 'まだ'), 'shop_cast_hold');
  perform pg_temp.ng('H04b service_role の直の書き込みでもキャラとしてつぶやけない', null, 'service_role',
    format('insert into public.posts (author_id, body) values (%L, %L)', c1, 'まだ'), 'shop_cast_hold');
  perform pg_temp.ok('H04c 個人は今までどおりつぶやける', solo, 'authenticated', format('insert into public.posts (body) values (%L)', '個人のつぶやき'));
  -- 公開に紛れた物があっても、カート・お気に入りに入らず、公開の一覧に出ない（止めの trigger をこの試験の中だけ外して公開にする）
  alter table public.listings disable trigger listings_shop_hold;
  update public.listings set status = 'published' where id = lh;
  alter table public.listings enable trigger listings_shop_hold;
  perform pg_temp.ng('H05 カートに入れられない', buyer, 'authenticated', format('insert into public.cart_items (listing_id) values (%L)', lh), 'shop_cast_hold');
  perform pg_temp.ng('H05b お気に入りに付けられない', buyer, 'authenticated', format('insert into public.favorites (listing_id) values (%L)', lh), 'shop_cast_hold');
  perform pg_temp.eq('H05c 公開の一覧に出ない', null, 'anon', format('select count(*)::text from public.listings where id = %L', lh), '0');
  perform pg_temp.eq('H05d 店（とスタッフ）は見られる', app1, 'authenticated', format('select count(*)::text from public.listings where id = %L', lh), '1');
  perform pg_temp.ok('H05e 運営は非公開（hidden）にできる', null, 'service_role',
    format('select public.admin_set_listing_status(%L, %L, %L, %L)', adm, lh, 'hidden', '試験'));
  perform pg_temp.ng('H05f 運営の画面からも公開に戻せない', null, 'service_role',
    format('select public.admin_set_listing_status(%L, %L, %L, %L)', adm, lh, 'published', 'x'), 'bad_state');

  -- ここから下は、第2段で止めを外したあとの形を見る（この試験の中だけ止めを外す。試験の終わりに全部取り消される）
  create or replace function public.shop_cast_held(p_user uuid) returns boolean language sql stable security definer set search_path = '' as $f$ select false $f$;

  -- RLS: 出品 ---------------------------------------------------------------------------
  v := pg_temp.val(app1, 'authenticated', pg_temp.ins_listing(c1));
  perform pg_temp.chk('P11 店はキャラとして出品できる（公開）', v not like 'ERR%', v);
  l1 := case when v like 'ERR%' then null else v::uuid end;
  perform pg_temp.eq('P11b 出品者はキャラ', null, 'postgres', format('select (seller_id = %L)::text from public.listings where id = %L', c1, l1), 'true');
  perform pg_temp.ng('P11c よその店のキャラとしては出品できない', other, 'authenticated', pg_temp.ins_listing(c1), 'row-level security');
  perform pg_temp.ng('P11d ふつうの人もキャラとしては出品できない', solo, 'authenticated', pg_temp.ins_listing(c1), 'row-level security');
  perform pg_temp.ok('P11e 個人の出品は今までどおり（seller_id を省いても本人）', solo, 'authenticated',
    format('insert into public.listings (title, description, category, worn_days, price, image_paths, status) values (%L, %L, %L, 2, 3000, array[%L], %L)',
      '個人の商品', '説明', 'panty', solo::text || '/' || gen_random_uuid()::text || '.webp', 'published'));
  perform pg_temp.ng('P11f 写真はキャラのフォルダの物だけ（店のフォルダは断る）', app1, 'authenticated',
    format('insert into public.listings (seller_id, title, description, category, worn_days, price, image_paths, status) values (%L, %L, %L, %L, 2, 3000, array[%L], %L)',
      c1, 't', 'd', 'panty', app1::text || '/' || gen_random_uuid()::text || '.webp', 'draft'), 'check constraint');
  v := pg_temp.val(app1, 'authenticated', pg_temp.ins_listing(c2, 'draft'));
  lo := case when v like 'ERR%' then null else v::uuid end;
  perform pg_temp.eq('P11g 店は自分のキャラの下書きを読める', app1, 'authenticated', format('select count(*)::text from public.listings where id = %L', lo), '1');
  perform pg_temp.eq('P11h よその店はキャラの下書きを読めない', other, 'authenticated', format('select count(*)::text from public.listings where id = %L', lo), '0');
  perform pg_temp.eq('P11i 店はキャラの出品を書き換えられる', app1, 'authenticated',
    format('with u as (update public.listings set title = %L where id = %L returning 1) select count(*)::text from u', '書き換え', l1), '1');
  perform pg_temp.eq('P11j よその店は書き換えられない（0行）', other, 'authenticated',
    format('with u as (update public.listings set title = %L where id = %L returning 1) select count(*)::text from u', 'のっとり', l1), '0');
  perform pg_temp.ng('P11k 出品者を別のキャラへ移せない（列の権限なし）', app1, 'authenticated',
    format('update public.listings set seller_id = %L where id = %L', c2, l1), 'permission denied');
  perform pg_temp.eq('P11l 監査ログ shop.listing_insert（actor は店）', null, 'postgres',
    format('select count(*)::text from public.audit_logs where action = %L and actor_id = %L and target_id = %L', 'shop.listing_insert', app1, l1::text), '1');
  perform pg_temp.eq('P11m 個人の出品では shop.* の記録を作らない', null, 'postgres',
    format('select count(*)::text from public.audit_logs where actor_id = %L and action like %L', solo, 'shop.listing%'), '0');
  perform pg_temp.ng('P11n よその店はキャラの出品を消せない', other, 'authenticated', format('select public.delete_my_listing(%L)', lo), 'not_found');
  perform pg_temp.ok('P11o 店はキャラの出品を消せる', app1, 'authenticated', format('select public.delete_my_listing(%L)', lo));
  perform pg_temp.eq('P11p 消した記録の actor は店', null, 'postgres',
    format('select count(*)::text from public.audit_logs where action = %L and actor_id = %L and target_id = %L', 'listing.delete', app1, lo::text), '1');
  perform pg_temp.ok('P11q 個人は今までどおり自分の出品を消せる', solo, 'authenticated',
    format('select public.delete_my_listing((select id from public.listings where seller_id = %L limit 1))', solo));

  -- 確認の記録の無いキャラは出品できない（KYC が approved でない物は公開できない）
  update public.profiles set kyc_status = 'unsubmitted' where id = c3;
  perform pg_temp.ng('P12 KYC が済んでいないキャラは公開できない', app1, 'authenticated', pg_temp.ins_listing(c3), 'kyc required');
  update public.profiles set kyc_status = 'approved' where id = c3;

  -- RLS: つぶやき ---------------------------------------------------------------------------
  p1 := pg_temp.val(app1, 'authenticated',
    format('insert into public.posts (author_id, body, listing_id) values (%L, %L, %L) returning id', c1, 'キャラのつぶやき', l1));
  perform pg_temp.chk('P13 店はキャラとしてつぶやける（キャラの商品を紐づけて）', p1 not like 'ERR%', p1);
  perform pg_temp.ng('P13b よその店はキャラとしてつぶやけない', other, 'authenticated',
    format('insert into public.posts (author_id, body) values (%L, %L)', c1, 'のっとり'), 'row-level security');
  perform pg_temp.ng('P13c 別のキャラの商品は紐づけられない', app1, 'authenticated',
    format('insert into public.posts (author_id, body, listing_id) values (%L, %L, %L)', c2, 'まちがい', l1), 'row-level security');
  perform pg_temp.eq('P13d よその店はキャラのつぶやきを書き換えられない', other, 'authenticated',
    format('with u as (update public.posts set body = %L where id::text = %L returning 1) select count(*)::text from u', 'のっとり', p1), '0');
  perform pg_temp.eq('P13e よその店はキャラのつぶやきを消せない', other, 'authenticated',
    format('with d as (delete from public.posts where id::text = %L returning 1) select count(*)::text from d', p1), '0');
  perform pg_temp.eq('P13f 店はキャラのつぶやきを書き換えられる', app1, 'authenticated',
    format('with u as (update public.posts set body = %L where id::text = %L returning 1) select count(*)::text from u', '書き換え', p1), '1');
  perform pg_temp.eq('P13g 監査ログ shop.post_insert', null, 'postgres',
    format('select count(*)::text from public.audit_logs where action = %L and actor_id = %L and target_id = %L', 'shop.post_insert', app1, p1), '1');
  perform pg_temp.ok('P13h 個人のつぶやきは今までどおり', solo, 'authenticated', format('insert into public.posts (body) values (%L)', '個人のつぶやき'));
  perform pg_temp.eq('P13i 店はキャラのつぶやきを消せる', app1, 'authenticated',
    format('with d as (delete from public.posts where id::text = %L returning 1) select count(*)::text from d', p1), '1');

  -- RLS: プロフィール ---------------------------------------------------------------------------
  perform pg_temp.eq('P14 店はキャラのプロフィールを書き換えられる', app1, 'authenticated',
    format('with u as (update public.profiles set bio = %L where id = %L returning 1) select count(*)::text from u', 'よろしく', c1), '1');
  perform pg_temp.eq('P14b よその店は書き換えられない', other, 'authenticated',
    format('with u as (update public.profiles set bio = %L where id = %L returning 1) select count(*)::text from u', 'のっとり', c1), '0');
  perform pg_temp.eq('P14c 店はキャラの全部の項目を読める（shop_cast_profile）', app1, 'authenticated',
    format('select bio from public.shop_cast_profile(%L)', c1), 'よろしく');
  perform pg_temp.eq('P14d よその店は読めない', other, 'authenticated',
    format('select count(*)::text from public.shop_cast_profile(%L)', c1), '0');
  perform pg_temp.ng('P14e 店はキャラの KYC を書けない', app1, 'authenticated',
    format('update public.profiles set kyc_status = %L where id = %L', 'approved', c1), 'permission denied');
  perform pg_temp.eq('P14f 監査ログ shop.profile_update', null, 'postgres',
    format('select (count(*) > 0)::text from public.audit_logs where action = %L and actor_id = %L and target_id = %L', 'shop.profile_update', app1, c1::text), 'true');
  perform pg_temp.eq('P14g 個人は今までどおり自分のプロフィールを書ける', solo, 'authenticated',
    format('with u as (update public.profiles set bio = %L where id = %L returning 1) select count(*)::text from u', 'こんにちは', solo), '1');

  -- 特商法 -------------------------------------------------------------------------------
  perform pg_temp.ok('P15 店は特商法の文を書ける', app1, 'authenticated',
    $q$select public.shop_update_legal('{"legal_returns":"商品の性質上、返品はお受けしません","legal_phone_public":false}'::jsonb)$q$);
  perform pg_temp.ng('P15b 知らない項目は断る', app1, 'authenticated', $q$select public.shop_update_legal('{"cast_limit":20}'::jsonb)$q$, 'bad_request');
  perform pg_temp.eq('P15c 匿名でも承認済みの店の表記を読める・電話は出さない', null, 'anon',
    format('select name || %L || coalesce(phone, %L) || %L || legal_returns from public.shop_legal(%L)', '/', '請求', '/', app1), 'テスト店/請求/商品の性質上、返品はお受けしません');
  perform pg_temp.ok('P15d 電話を出す', app1, 'authenticated', $q$select public.shop_update_legal('{"legal_phone_public":true}'::jsonb)$q$);
  perform pg_temp.eq('P15e 出すと電話が見える', null, 'anon', format('select phone from public.shop_legal(%L)', app1), '0312345678');
  perform pg_temp.eq('P15f 審査中の店の表記は出さない', null, 'anon', format('select count(*)::text from public.shop_legal(%L)', solo), '0');
  perform pg_temp.eq('P15g キャラから店がわかる（リンク用）', null, 'anon', format('select (shop_id = %L)::text || %L || shop_name from public.seller_shop(%L)', app1, '/', c1), 'true/テスト店');
  perform pg_temp.eq('P15h 個人の出品者には店が無い', null, 'anon', format('select count(*)::text from public.seller_shop(%L)', solo), '0');

  -- メール -------------------------------------------------------------------------------
  insert into public.notifications (user_id, kind, title, body, link, created_at) values (c1, 'order', '注文が入りました', '', '/mypage', now() - interval '2 days');
  perform pg_temp.eq('P16 キャラ宛てのお知らせのメールは店舗のメールへ', null, 'service_role',
    format('select email from public.claim_mail_batch(200) where user_id = %L', c1), app1::text || '@test.invalid');

  -- 取り消し ---------------------------------------------------------------------------
  perform pg_temp.eq('P17 取り消しの前はキャラが公開', null, 'anon', format('select count(*)::text from public.listings where id = %L', l1), '1');
  perform pg_temp.ng('P17b 取り消しは理由が要る', null, 'service_role', pg_temp.adm_sql('admin_revoke_shop', adm::text, app1::text, ''), 'bad_request');
  perform pg_temp.ok('P17c 管理者は取り消せる', null, 'service_role', pg_temp.adm_sql('admin_revoke_shop', adm::text, app1::text, '規約違反'));
  perform pg_temp.eq('P17d 取り消すと is_shop が外れる', null, 'postgres', format('select is_shop::text from public.profiles where id = %L', app1), 'false');
  perform pg_temp.eq('P17e 取り消した店は acts_for が false', app1, 'authenticated', format('select public.acts_for(%L)::text', c1), 'false');
  perform pg_temp.ng('P17f 取り消した店はキャラとして出品できない', app1, 'authenticated', pg_temp.ins_listing(c1), 'row-level security');
  perform pg_temp.eq('P17g 取り消した店のキャラの商品は公開されない', null, 'anon', format('select count(*)::text from public.listings where id = %L', l1), '0');
  perform pg_temp.eq('P17h キャラのページも出ない（seller_is_public）', null, 'anon', format('select public.seller_is_public(%L)::text', c1), 'false');
  perform pg_temp.eq('P17i 特商法の表記も出さない', null, 'anon', format('select count(*)::text from public.shop_legal(%L)', app1), '0');
  perform pg_temp.eq('P17j 監査ログ shop.revoke', null, 'postgres',
    format('select count(*)::text from public.audit_logs where action = %L and target_id = %L', 'shop.revoke', app1::text), '1');
  perform pg_temp.ok('P17k 取り消した店は承認し直せる', null, 'service_role', pg_temp.adm_sql('admin_approve_shop', adm::text, app1::text));
  perform pg_temp.eq('P17l 承認し直すとキャラが戻る', null, 'anon', format('select public.seller_is_public(%L)::text', c1), 'true');
  perform pg_temp.eq('P17m 運営のキャラ・個人の出品者は今までどおり公開', null, 'anon', format('select public.seller_is_public(%L)::text', solo), 'true');

  -- 運営が直接作る ---------------------------------------------------------------------------
  direct := pg_temp.mkuser('ちょくせつ', 'seller', 'unsubmitted');
  perform pg_temp.ng('P18 直接作るときも情報の形を確かめる', null, 'service_role',
    format('select public.admin_create_shop(%L, %L, %L::jsonb, 10)', adm, direct, '{"name":"","rep_name":"代表","address":"東京都","phone":"0312345678","email":"a@b.cd","payee_name":"テスト"}'), 'bad_request');
  perform pg_temp.ok('P18b 運営は作ったばかりのアカウントを、承認済みの店にできる（上限10）', null, 'service_role',
    format('select public.admin_create_shop(%L, %L, %L::jsonb, 10)', adm, direct, '{"name":"運営テスト店","rep_name":"代表","address":"東京都","phone":"0312345678","email":"a@b.cd","payee_name":"テスト"}'));
  perform pg_temp.eq('P18c 承認済み・上限10・直接', direct, 'authenticated',
    $q$select status || '/' || cast_limit || '/' || created_via from public.my_shop()$q$, 'approved/10/admin');
  perform pg_temp.eq('P18d 監査ログ shop.create・is_shop', null, 'postgres',
    format('select count(*)::text || %L || (select is_shop::text from public.profiles where id = %L) from public.audit_logs where action = %L and actor_id = %L and target_id = %L', '/', direct, 'shop.create', adm, direct::text), '1/true');
  old_user := pg_temp.mkuser('ふるい', 'seller', 'unsubmitted');
  update public.profiles set created_at = now() - interval '11 minutes' where id = old_user;
  perform pg_temp.ng('P18e 古いアカウントは直接は店にできない（申込みの道へ）', null, 'service_role',
    format('select public.admin_create_shop(%L, %L, %L::jsonb, 5)', adm, old_user, '{"name":"a","rep_name":"b","address":"c","phone":"0312345678","email":"a@b.cd","payee_name":"d"}'), 'bad_state');
  perform pg_temp.ok('P18f パスワードのリンクの記録（直接作った・未ログインの店）', null, 'service_role', pg_temp.adm_sql('admin_shop_event', adm::text, direct::text, 'link'));
  perform pg_temp.ng('P18g 申し込んだ店にはリンクを作らない', null, 'service_role', pg_temp.adm_sql('admin_shop_event', adm::text, app1::text, 'link'), 'bad_state');
  update auth.users set last_sign_in_at = now() where id = direct;
  perform pg_temp.ng('P18h ログインしたあとはリンクを作らない', null, 'service_role', pg_temp.adm_sql('admin_shop_event', adm::text, direct::text, 'link'), 'bad_state');
  perform pg_temp.ok('P18i メールの変更の記録', null, 'service_role', pg_temp.adm_sql('admin_shop_event', adm::text, direct::text, 'email'));
  perform pg_temp.eq('P18i2 替える前の記録は shop.email_change_try（替えたとは書かない）', null, 'postgres',
    format('select string_agg(action, %L order by id) from public.audit_logs where action like %L and target_id = %L', ',', 'shop.email%', direct::text), 'shop.email_change_try');
  perform pg_temp.ok('P18i3 替えたあとの記録', null, 'service_role', pg_temp.adm_sql('admin_shop_event', adm::text, direct::text, 'email_done'));
  perform pg_temp.eq('P18i4 替えたあとは shop.email_change', null, 'postgres',
    format('select string_agg(action, %L order by id) from public.audit_logs where action like %L and target_id = %L', ',', 'shop.email%', direct::text), 'shop.email_change_try,shop.email_change');
  perform pg_temp.ng('P18i5 申し込んだ店には替えたあとの記録も残さない', null, 'service_role',
    pg_temp.adm_sql('admin_shop_event', adm::text, app1::text, 'email_done'), 'bad_state');
  perform pg_temp.ng('P18j 知らない種類は断る', null, 'service_role', pg_temp.adm_sql('admin_shop_event', adm::text, direct::text, 'password'), 'bad_request');
  perform pg_temp.ok('P18k 店の情報を直せる', null, 'service_role',
    format('select public.admin_update_shop(%L, %L, %L::jsonb)', adm, direct, '{"name":"新しい店名"}'));
  perform pg_temp.eq('P18l 直した値と記録', null, 'postgres',
    format('select (select name from public.shops where user_id = %L) || %L || count(*)::text from public.audit_logs where action = %L and target_id = %L', direct, '/', 'shop.update', direct::text), '新しい店名/1');
  perform pg_temp.ng('P18m 情報の知らない項目は断る', null, 'service_role',
    format('select public.admin_update_shop(%L, %L, %L::jsonb)', adm, direct, '{"status":"approved"}'), 'bad_request');
  perform pg_temp.ng('P18n 管理者でない id は直接作れない', null, 'service_role',
    format('select public.admin_create_shop(%L, %L, %L::jsonb, 5)', buyer, old_user, '{}'), 'not_admin');
  -- 点検の直し（#48）----------------------------------------------------------------------------
  -- R01 ログインのメールを替えるのは、運営が直接作った店だけ（申し込んだだけの利用者のアカウントに運営が入れないように）
  perform pg_temp.ng('R01 申し込んだ店（created_via=apply）のログインのメールは替えない', null, 'service_role',
    pg_temp.adm_sql('admin_shop_event', adm::text, app1::text, 'email'), 'bad_state');
  perform pg_temp.eq('R01b 断ったときは記録を残さない', null, 'postgres',
    format('select count(*)::text from public.audit_logs where action like %L and target_id = %L', 'shop.email%', app1::text), '0');
  perform pg_temp.ok('R01c 替えられなかった記録を残せる（運営が直接作った店）', null, 'service_role',
    pg_temp.adm_sql('admin_shop_event', adm::text, direct::text, 'email_failed'));
  perform pg_temp.eq('R01d 記録 shop.email_change_failed', null, 'postgres',
    format('select count(*)::text from public.audit_logs where action = %L and target_id = %L', 'shop.email_change_failed', direct::text), '1');
  perform pg_temp.ng('R01e 申し込んだ店には失敗の記録も残さない', null, 'service_role',
    pg_temp.adm_sql('admin_shop_event', adm::text, app1::text, 'email_failed'), 'bad_state');
  -- R02 購入者を店舗に承認するときは、ロールの変更と同じく進行中の注文があれば断る
  rb := pg_temp.mkuser('かってからみせ', 'buyer');
  perform pg_temp.ok('R02 購入者が申し込む', rb, 'authenticated', pg_temp.apply());
  rl := pg_temp.listing(solo);
  v := pg_temp.val(null, 'service_role', format('select public.create_checkout(%L, %L::jsonb, %L, %L::jsonb)::text', rb,
    jsonb_build_array(jsonb_build_object('listing_id', rl, 'options', '{}'::jsonb, 'ship', 'letterpack_light', 'ship_fee', 430)), 'mock', pg_temp.addr()));
  perform pg_temp.chk('R02b 購入者として注文した（支払い待ち）', v not like 'ERR%', v);
  perform pg_temp.ng('R02c 進行中の注文がある購入者は店舗に承認しない', null, 'service_role',
    pg_temp.adm_sql('admin_approve_shop', adm::text, rb::text), 'open_orders');
  perform pg_temp.eq('R02d 断ったときは購入者のまま・審査中のまま', null, 'postgres',
    format('select p.role || %L || s.status from public.profiles p join public.shops s on s.user_id = p.id where p.id = %L', '/', rb), 'buyer/pending');
  -- R03 取り消した店にはキャラを入れない（作っている最中に取り消しが入っても、上限の trigger が店の行を押さえて見直す）
  r1 := pg_temp.mkuser('とりけしみせ', 'seller', 'unsubmitted');
  perform pg_temp.run(r1, 'authenticated', pg_temp.apply());
  perform pg_temp.run(null, 'service_role', pg_temp.adm_sql('admin_approve_shop', adm::text, r1::text));
  ru := pg_temp.mkcast_user(r1);
  perform pg_temp.run(null, 'service_role', pg_temp.adm_sql('admin_revoke_shop', adm::text, r1::text, '規約違反'));
  perform pg_temp.ng('R03 取り消した店のキャラの行は、直に入れても trigger が断る', null, 'postgres',
    format('insert into public.shop_casts (cast_id, shop_id, checked_on, check_method, checked_by) values (%L, %L, current_date, %L, %L)', ru, r1, 'in_person_id', r1),
    'shop_not_approved');
  -- R04 店の印は、承認・取り消し・直接の作成だけが替える（0034 の admin_set_shop は、店の行がある人とキャラには使えない）
  update public.site_settings set fee_rate = 0.15, shop_fee_rate = 0.10 where id;
  perform pg_temp.ng('R04 店舗の印を admin_set_shop で外せない', null, 'service_role',
    format('select public.admin_set_shop(%L, %L, false, 0.10, 0.15)', adm, direct), 'bad_state');
  perform pg_temp.ng('R04b 取り消した店に admin_set_shop で印を付けられない', null, 'service_role',
    format('select public.admin_set_shop(%L, %L, true, 0.15, 0.10)', adm, r1), 'bad_state');
  perform pg_temp.ng('R04c 店のキャラにも使えない', null, 'service_role',
    format('select public.admin_set_shop(%L, %L, true, 0.15, 0.10)', adm, c1), 'bad_state');
  perform pg_temp.ok('R04d 店の行の無い出品者には今までどおり使える', null, 'service_role',
    format('select public.admin_set_shop(%L, %L, true, 0.15, 0.10)', adm, pg_temp.mkuser('ふつうのしゅっぴん', 'seller')));
  -- R05 my_shop は、店が使える状態か（shop_ok）も返す（/shop はこれで分ける）
  perform pg_temp.eq('R05 承認済みの店は使える', direct, 'authenticated', 'select shop_ok::text from public.my_shop()', 'true');
  perform pg_temp.eq('R05b 取り消した店は使えない', r1, 'authenticated', $q$select status || '/' || shop_ok::text from public.my_shop()$q$, 'revoked/false');
  perform pg_temp.eq('R05c 審査中の店は使えない', rb, 'authenticated', 'select shop_ok::text from public.my_shop()', 'false');
  -- R06 上限は 1〜10（直接作るときも）
  perform pg_temp.ng('R06 直接作るときも上限は10まで', null, 'service_role',
    format('select public.admin_create_shop(%L, %L, %L::jsonb, 11)', adm, pg_temp.mkuser('じょうげん', 'seller', 'unsubmitted'),
      '{"name":"運営テスト店","rep_name":"代表","address":"東京都","phone":"0312345678","email":"a@b.cd","payee_name":"テスト"}'), 'bad_request');
  -- R08 0034 で印だけ付けた出品者が申し込み、却下されたら、admin_set_shop で印を外せる（#48 の点検 P1）。付け直しと、審査中・承認済みの店は今までどおり断る
  rs := pg_temp.mkuser('しるしのみせ', 'seller');
  perform pg_temp.run(null, 'service_role', format('select public.admin_set_shop(%L, %L, true, 0.15, 0.10)', adm, rs));
  perform pg_temp.run(rs, 'authenticated', pg_temp.apply());
  perform pg_temp.ng('R08 審査中の店の印は admin_set_shop で外せない', null, 'service_role',
    format('select public.admin_set_shop(%L, %L, false, 0.10, 0.15)', adm, rs), 'bad_state');
  perform pg_temp.ok('R08b 却下する', null, 'service_role', pg_temp.adm_sql('admin_reject_shop', adm::text, rs::text, '書類が足りません'));
  perform pg_temp.eq('R08c 申込みの前からの印は、却下しても変えない', null, 'postgres', format('select is_shop::text from public.profiles where id = %L', rs), 'true');
  perform pg_temp.ok('R08d 却下した人の印は admin_set_shop で外せる', null, 'service_role',
    format('select public.admin_set_shop(%L, %L, false, 0.10, 0.15)', adm, rs));
  perform pg_temp.eq('R08e 外れて、記録 user.shop_off（個人の率）', null, 'postgres',
    format('select (select is_shop::text from public.profiles where id = %L) || %L || count(*)::text from public.audit_logs where action = %L and target_id = %L and actor_id = %L',
      rs, '/', 'user.shop_off', rs::text, adm), 'false/1');
  perform pg_temp.ng('R08f 却下した人に admin_set_shop で印を付け直せない', null, 'service_role',
    format('select public.admin_set_shop(%L, %L, true, 0.15, 0.10)', adm, rs), 'bad_state');
  rs2 := pg_temp.mkuser('しるしのみせに', 'seller');
  perform pg_temp.run(null, 'service_role', format('select public.admin_set_shop(%L, %L, true, 0.15, 0.10)', adm, rs2));
  perform pg_temp.run(rs2, 'authenticated', pg_temp.apply());
  perform pg_temp.run(null, 'service_role', pg_temp.adm_sql('admin_approve_shop', adm::text, rs2::text));
  perform pg_temp.ng('R08g 承認済みの店の印は外せない（取り消しの道へ）', null, 'service_role',
    format('select public.admin_set_shop(%L, %L, false, 0.10, 0.15)', adm, rs2), 'bad_state');
  perform pg_temp.run(null, 'service_role', pg_temp.adm_sql('admin_revoke_shop', adm::text, rs2::text, '規約違反'));
  perform pg_temp.ng('R08h 取り消した店（印は外れている）に付け直せない', null, 'service_role',
    format('select public.admin_set_shop(%L, %L, true, 0.15, 0.10)', adm, rs2), 'bad_state');
  -- R09 注文の作成は、購入者の profile を for key share で読む（承認の for update とぶつけ、承認と注文が並んでも、出品者に替わった人の支払い待ちを残さない。#48 の点検 P2）。
  --   for share だと、入金の確定（mark_group_paid: listings の update → profiles の purchase_count の update）と鍵の順が逆になり、互いを待って止まる（#48 の再点検 P2）
  perform pg_temp.eq('R09 create_checkout は購入者の profile を for key share で読む', null, 'postgres',
    $q$select (pg_get_functiondef('public.create_checkout(uuid,jsonb,text,jsonb)'::regprocedure) ~ 'from public\.profiles where id = p_buyer for key share;')::text$q$, 'true');
  perform pg_temp.eq('R09c for share（purchase_count の update とぶつかる強さ）では読まない', null, 'postgres',
    $q$select (pg_get_functiondef('public.create_checkout(uuid,jsonb,text,jsonb)'::regprocedure) ~ 'p_buyer for share')::text$q$, 'false');
  perform pg_temp.eq('R09b 承認は profile を for update で読んでから注文を数える', null, 'postgres',
    $q$select (pg_get_functiondef('public.admin_approve_shop(uuid,uuid)'::regprocedure) ~ 'from public\.profiles where id = p_shop for update;')::text$q$, 'true');
  -- R07 キャラの auth のユーザーを消しても、年齢・本人確認の記録は消えない（消すこと自体を断る）。最後に置く
  perform pg_temp.ng('R07 キャラのアカウントは消せない（確認の記録を残す）', null, 'postgres',
    format('delete from auth.users where id = %L', c3), 'foreign key');
  perform pg_temp.eq('R07b 記録は残っている', null, 'postgres', format('select count(*)::text from public.shop_casts where cast_id = %L', c3), '1');
end $t$;
