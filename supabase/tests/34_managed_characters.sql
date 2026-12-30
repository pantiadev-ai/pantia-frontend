-- 34 管理者が、自分のアカウント1つで複数のキャラを登録・管理する（0043）
-- 決まり:
--   ・operated_character_ids: 管理者の名簿にいて・利用中で・二段階認証まで済んだログイン（aal2）のときだけ、利用中のキャラを返す
--     店のキャストと店舗のアカウント・止めたキャラ・ふつうの出品者は入らない
--   ・acting_ids・acts_for に足す＝キャラの出品・つぶやき・プロフィール・注文・会話を、店がキャストを扱うのと同じ道で扱える
--   ・管理者自身のお知らせ・会話の一覧・未読・カート・お気に入り・フォローは今までどおり（own_ids）
--   ・振込の申請は通さない
--   ・メールアドレスの無いキャラ（managed）は、作ってすぐ・未ログイン・その管理者の印がある物だけ。メッセージの受付は ON。印は外せない
--   ・managed あてのメールは運営あての知らせへ。メールつきのキャラ・店のキャスト・ふつうの人は今までどおり
--   ・記録は actor＝管理者・character.…（店は shop.… のまま）
create function pg_temp.aal(p text) returns void language sql as $f$ select set_config('test.aal', p, true); $f$;
create or replace function pg_temp.run(p_uid uuid, p_role text, p_sql text) returns text language plpgsql as $f$
declare m text;
begin
  perform set_config('request.jwt.claims', coalesce(json_build_object('sub', p_uid, 'role', p_role, 'aal', coalesce(nullif(current_setting('test.aal', true), ''), 'aal1'))::text, ''), true);
  execute format('set local role %I', p_role);
  execute p_sql;
  execute 'reset role';
  return 'ok';
exception when others then
  get stacked diagnostics m = message_text;
  return 'ERR ' || m;
end $f$;
create or replace function pg_temp.val(p_uid uuid, p_role text, p_sql text) returns text language plpgsql as $f$
declare m text; v text;
begin
  perform set_config('request.jwt.claims', coalesce(json_build_object('sub', p_uid, 'role', p_role, 'aal', coalesce(nullif(current_setting('test.aal', true), ''), 'aal1'))::text, ''), true);
  execute format('set local role %I', p_role);
  execute p_sql into v;
  execute 'reset role';
  return v;
exception when others then
  get stacked diagnostics m = message_text;
  return 'ERR ' || m;
end $f$;
-- サーバーが作るアカウント（app_metadata に印）
create function pg_temp.mkraw(p_key text, p_owner uuid, p_nick text) returns uuid language plpgsql as $f$
declare v uuid := gen_random_uuid();
begin
  insert into auth.users (instance_id, id, aud, role, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
  values ('00000000-0000-0000-0000-000000000000', v, 'authenticated', 'authenticated', 'chara-' || v::text || '@test.invalid', '', now(),
          jsonb_build_object('provider', 'email', p_key, p_owner::text), jsonb_build_object('nickname', p_nick, 'role', 'seller', 'age', '22'), now(), now());
  return v;
end $f$;
create function pg_temp.mkmanaged(p_admin uuid, p_nick text) returns uuid language plpgsql as $f$
declare v uuid := pg_temp.mkraw('pantia_character', p_admin, p_nick); r text;
begin
  r := pg_temp.run(null, 'service_role', format('select public.admin_create_managed_character(%L, %L, %L)', p_admin, v, 'めも'));
  if r <> 'ok' then raise exception 'キャラを作れません: %', r; end if;
  return v;
end $f$;
create function pg_temp.ins_listing(p_seller uuid) returns text language sql as $f$
  select format('insert into public.listings (seller_id, title, description, category, worn_days, price, image_paths, status) values (%L, %L, %L, %L, 2, 3000, array[%L], %L) returning id',
    p_seller, 'キャラの商品', '説明です', 'panty', p_seller::text || '/' || gen_random_uuid()::text || '.webp', 'published');
$f$;
create function pg_temp.buy(p_buyer uuid, p_listing uuid) returns uuid language plpgsql as $f$
declare r text; p text;
begin
  r := pg_temp.val(null, 'service_role', format('select public.create_checkout(%L, %L::jsonb, %L, %L::jsonb)::text', p_buyer,
    jsonb_build_array(jsonb_build_object('listing_id', p_listing, 'options', '{}'::jsonb, 'ship', 'letterpack_light', 'ship_fee', 430)), 'mock', pg_temp.addr()));
  if r like 'ERR %' then raise exception '買えません: %', r; end if;
  p := pg_temp.val(null, 'service_role', format('select public.mark_group_paid(%L, %L, %s)', r::jsonb ->> 'group_id', 'mock:' || (r::jsonb ->> 'group_id'),
    (select sum(total) from public.orders where group_id = (r::jsonb ->> 'group_id')::uuid)));
  if p like 'ERR %' then raise exception '入金できません: %', p; end if;
  return (r::jsonb -> 'order_ids' ->> 0)::uuid;
end $f$;

do $t$
declare
  adm uuid; adm2 uuid; off uuid; solo uuid; shop uuid; cast1 uuid; c1 uuid; c2 uuid; cm uuid; stopped uuid; b1 uuid; b2 uuid; raw uuid;
  l1 uuid; l2 uuid; ls uuid; o1 uuid; o2 uuid; th uuid; tha uuid; v text; m1 text; m2 text;
begin
  update public.site_settings set mail_order = true where id;
  adm := pg_temp.mkuser('うんえい', 'buyer');
  adm2 := pg_temp.mkuser('うんえいに', 'buyer');
  off := pg_temp.mkuser('とめたうんえい', 'buyer');
  insert into public.admin_users (user_id) values (adm), (adm2), (off);
  update public.profiles set status = 'suspended' where id = off;
  solo := pg_temp.mkuser('こじん', 'seller');
  b1 := pg_temp.mkuser('かうひと', 'buyer');
  b2 := pg_temp.mkuser('かうひとに', 'buyer');
  update public.message_consents set version = 2 where user_id in (adm, b1, b2, solo);
  -- 店とキャスト
  shop := pg_temp.mkuser('みせ', 'seller', 'unsubmitted');
  perform pg_temp.run(shop, 'authenticated', format('select public.shop_apply(%L, %L, %L, %L, %L, %L)', 'テスト店', '代表 太郎', '東京都千代田区1-1', '0312345678', 'shop@example.test', 'テストテン'));
  perform pg_temp.run(null, 'service_role', format('select public.admin_approve_shop(%L, %L)', adm, shop));
  cast1 := pg_temp.mkraw('pantia_shop', shop, 'きゃすと');
  insert into public.shop_casts (cast_id, shop_id, checked_on, check_method, check_note, checked_by) values (cast1, shop, current_date, 'in_person_id', '', shop);
  update public.profiles set kyc_status = 'approved' where id = cast1;

  -- 作る ------------------------------------------------------------------------------------
  raw := pg_temp.mkraw('pantia_character', adm, 'しるしあり');
  perform pg_temp.ng('C01 管理者でない人の id では作れない', null, 'service_role', format('select public.admin_create_managed_character(%L, %L, %L)', solo, raw, ''), 'not_admin');
  perform pg_temp.ng('C02 画面の利用者は直に呼べない', adm, 'authenticated', format('select public.admin_create_managed_character(%L, %L, %L)', adm, raw, ''), 'permission denied');
  perform pg_temp.ng('C03 ほかの管理者のために作った物では作れない', null, 'service_role', format('select public.admin_create_managed_character(%L, %L, %L)', adm2, raw, ''), 'bad_state');
  perform pg_temp.ng('C04 店のために作った物・ふつうの出品者はキャラにできない', null, 'service_role', format('select public.admin_create_managed_character(%L, %L, %L)', adm, solo, ''), 'bad_state');
  c1 := pg_temp.mkmanaged(adm, 'きゃらいち');
  c2 := pg_temp.mkmanaged(adm2, 'きゃらに');
  perform pg_temp.eq('C05 作ったキャラは本人確認済み・メッセージの受付は ON・managed', null, 'postgres',
    format('select p.kyc_status || %L || p.accept_messages::text || %L || c.created_via from public.profiles p join public.character_accounts c on c.user_id = p.id where p.id = %L', '/', '/', c1), 'approved/true/managed');
  perform pg_temp.eq('C06 作った記録（actor＝管理者）', null, 'postgres',
    format('select count(*)::text from public.audit_logs where actor_id = %L and target_id = %L and action = %L and detail ->> %L = %L', adm, c1, 'user.character_create', 'managed', 'true'), '1');
  perform pg_temp.ng('C07 2回は作れない', null, 'service_role', format('select public.admin_create_managed_character(%L, %L, %L)', adm, c1, ''), 'bad_state');
  perform pg_temp.ng('C08 メールアドレスの無いキャラの印は外せない', null, 'service_role', format('select public.admin_unmark_character(%L, %L)', adm, c1), 'character_managed');
  perform pg_temp.ng('C09 パスワードのリンクも作れない', null, 'service_role', format('select public.admin_character_link_issued(%L, %L)', adm, c1), 'pantia:');
  -- 既存のメールつきのキャラ・止めたキャラ
  cm := pg_temp.mkuser('めーるつき', 'seller');
  perform pg_temp.run(null, 'service_role', format('select public.admin_mark_character(%L, %L, %L)', adm, cm, ''));
  stopped := pg_temp.mkmanaged(adm, 'とめたきゃら');
  update public.profiles set status = 'suspended' where id = stopped;

  -- 誰として操作できるか -----------------------------------------------------------------------
  perform pg_temp.aal('aal2');
  perform pg_temp.eq('P01 二段階認証済みの管理者は、キャラ（ほかの管理者が作った物・メールつきも）として操作できる', adm, 'authenticated',
    format('select (public.acts_for(%L) and public.acts_for(%L) and public.acts_for(%L) and public.acts_for(%L))::text', c1, c2, cm, adm), 'true');
  perform pg_temp.eq('P02 店のキャスト・店舗・ふつうの出品者・購入者・止めたキャラは入らない', adm, 'authenticated',
    format('select (public.acts_for(%L) or public.acts_for(%L) or public.acts_for(%L) or public.acts_for(%L) or public.acts_for(%L))::text', cast1, shop, solo, b1, stopped), 'false');
  perform pg_temp.eq('P03 自分の持ち物（own_ids）は本人だけ', adm, 'authenticated', 'select string_agg(o::text, '','') from public.own_ids() o', adm::text);
  perform pg_temp.eq('P04 止めた管理者は、二段階認証済みでも0件', off, 'authenticated', 'select count(*)::text from public.operated_character_ids()', '0');
  perform pg_temp.aal('aal1');
  perform pg_temp.eq('P05 二段階認証の前の管理者は、本人だけ', adm, 'authenticated', 'select string_agg(o::text, '','') from public.acting_ids() o', adm::text);
  perform pg_temp.eq('P06 プロフィールも読めない', adm, 'authenticated', format('select count(*)::text from public.operated_character_profile(%L)', c1), '0');
  perform pg_temp.ng('P07 二段階認証の前は、キャラとして出品できない', adm, 'authenticated', pg_temp.ins_listing(c1), 'row-level security');
  perform pg_temp.aal('aal2');
  perform pg_temp.eq('P08 店（aal2 でも）・ふつうの出品者・購入者はキャラとして操作できない', null, 'postgres',
    format('select %L || %L || %L', pg_temp.val(shop, 'authenticated', format('select public.acts_for(%L)::text', c1)),
      pg_temp.val(solo, 'authenticated', format('select public.acts_for(%L)::text', c1)), pg_temp.val(b1, 'authenticated', format('select public.acts_for(%L)::text', c1))), 'falsefalsefalse');
  perform pg_temp.eq('P09 店のキャストは今までどおり店だけ', shop, 'authenticated', format('select public.acts_for(%L)::text', cast1), 'true');
  perform pg_temp.ng('P10 匿名は operated_character_ids を呼べない', null, 'anon', 'select public.operated_character_ids()', 'permission denied');
  perform pg_temp.eq('P11 匿名の acting_ids は0件（公開の画面は今までどおり読める）', null, 'anon', 'select count(*)::text from public.acting_ids()', '0');
  delete from public.admin_users where user_id = adm2;
  perform pg_temp.eq('P12 名簿から外した管理者は0件', adm2, 'authenticated', 'select count(*)::text from public.operated_character_ids()', '0');

  -- 出品・つぶやき・プロフィール ----------------------------------------------------------------
  v := pg_temp.val(adm, 'authenticated', pg_temp.ins_listing(c1));
  perform pg_temp.chk('L01 管理者はキャラとして公開で出品できる', v not like 'ERR%', v);
  l1 := v::uuid;
  l2 := pg_temp.val(adm, 'authenticated', pg_temp.ins_listing(c1))::uuid;
  perform pg_temp.eq('L02 記録は character.listing_insert・actor＝管理者', null, 'postgres',
    format('select count(*)::text from public.audit_logs where action = %L and actor_id = %L and target_id = %L and detail ->> %L = %L', 'character.listing_insert', adm, l1, 'cast_id', c1::text), '1');
  perform pg_temp.ok('L03 非公開にできる', adm, 'authenticated', format('update public.listings set status = %L where id = %L', 'private', l2));
  perform pg_temp.eq('L03b 非公開の物も読める', adm, 'authenticated', format('select count(*)::text from public.listings where id = %L', l2), '1');
  perform pg_temp.ok('L04 消せる', adm, 'authenticated', format('select public.delete_my_listing(%L)', l2));
  perform pg_temp.ng('L05 店のキャスト・ふつうの出品者としては出品できない', adm, 'authenticated', pg_temp.ins_listing(cast1), 'row-level security');
  perform pg_temp.ng('L05b （ふつうの出品者）', adm, 'authenticated', pg_temp.ins_listing(solo), 'row-level security');
  v := pg_temp.val(adm, 'authenticated', format('insert into public.posts (author_id, body) values (%L, %L) returning id', c1, 'はじめまして'));
  perform pg_temp.chk('L06 キャラとしてつぶやける', v not like 'ERR%', v);
  perform pg_temp.ok('L07 プロフィールを直せる', adm, 'authenticated', format('update public.profiles set bio = %L where id = %L', 'よろしく', c1));
  perform pg_temp.eq('L08 プロフィールの記録', null, 'postgres', format('select count(*)::text from public.audit_logs where action = %L and actor_id = %L and target_id = %L', 'character.profile_update', adm, c1), '1');
  perform pg_temp.ok('L08b 管理者が自分のアカウントでキャラをフォローする', adm, 'authenticated', format('insert into public.follows (seller_id) values (%L)', c1));
  perform pg_temp.ok('L08c 管理者が自分のアカウントでキャラのつぶやきにいいねする', adm, 'authenticated', format('insert into public.post_likes (post_id) values (%L)', v));
  perform pg_temp.eq('L08d 件数が動いた', null, 'postgres', format('select (select follower_count from public.profiles where id = %L)::text || (select like_count from public.posts where id = %L)::text', c1, v), '11');
  perform pg_temp.eq('L08e 件数が動いただけの更新は、編集の記録に残さない', null, 'postgres',
    format('select count(*)::text from public.audit_logs where actor_id = %L and action in (%L, %L)', adm, 'character.profile_update', 'character.post_update'), '1');
  delete from public.follows where follower_id = adm and seller_id = c1; -- 下の B03 でもう一度フォローする
  perform pg_temp.eq('L09 ふつうの出品者のプロフィールは直せない', adm, 'authenticated',
    format('with u as (update public.profiles set bio = %L where id = %L returning 1) select count(*)::text from u', 'x', solo), '0');
  perform pg_temp.eq('L10 編集の画面が読む行', adm, 'authenticated', format('select bio from public.operated_character_profile(%L)', c1), 'よろしく');
  perform pg_temp.eq('L11 店のキャストの行は読めない', adm, 'authenticated', format('select count(*)::text from public.operated_character_profile(%L)', cast1), '0');

  -- 管理者自身の用事は今までどおり ----------------------------------------------------------------
  perform pg_temp.ok('B01 管理者はキャラの商品をカートに入れられる（試しに買える）', adm, 'authenticated', format('insert into public.cart_items (listing_id) values (%L)', l1));
  perform pg_temp.ok('B02 お気に入り', adm, 'authenticated', format('insert into public.favorites (listing_id) values (%L)', l1));
  perform pg_temp.ok('B03 フォロー', adm, 'authenticated', format('insert into public.follows (seller_id) values (%L)', c1));
  ls := pg_temp.val(shop, 'authenticated', pg_temp.ins_listing(cast1))::uuid;
  perform pg_temp.ng('B04 店は自分のキャストの物をカートに入れられない（今までどおり）', shop, 'authenticated', format('insert into public.cart_items (listing_id) values (%L)', ls), 'row-level security');

  -- 注文 ------------------------------------------------------------------------------------
  update public.notifications set mailed_at = now() where mailed_at is null;
  delete from public.admin_mail_queue;
  o1 := pg_temp.buy(b1, l1);
  perform pg_temp.eq('O01 キャラの注文とお届け先を読める', adm, 'authenticated',
    format('select (select count(*) from public.orders where id = %L)::text || %L || (select count(*) from public.order_addresses where order_id = %L)::text', o1, '/', o1), '1/1');
  perform pg_temp.eq('O02 キャラあてのお知らせは、管理者自身のお知らせに混ざらない', adm, 'authenticated', format('select count(*)::text from public.notifications where user_id = %L', c1), '0');
  perform pg_temp.eq('O02b （キャラあてには積まれている）', null, 'postgres', format('select (count(*) > 0)::text from public.notifications where user_id = %L and kind = %L', c1, 'order'), 'true');
  -- メール: キャラあては運営あての知らせへ
  perform pg_temp.eq('O03 キャラのアドレスには送らない', null, 'service_role', format('select count(*)::text from public.claim_mail_batch(200) where user_id = %L', c1), '0');
  perform pg_temp.eq('O04 運営あての知らせに積む（リンクはキャラの管理）', null, 'postgres',
    format('select (count(*) > 0 and bool_and(body like %L) and bool_and(link = %L))::text from public.admin_mail_queue where kind = %L', '%きゃらいち%', '/admin/characters/' || c1 || '?tab=orders', 'character_notice'), 'true');
  perform pg_temp.eq('O05 もう一度流しても増えない', null, 'postgres',
    format('select (%L = (select count(*)::text from public.admin_mail_queue) and %L = %L)::text', (select count(*)::text from public.admin_mail_queue),
      pg_temp.val(null, 'service_role', 'select count(*)::text from public.claim_mail_batch(200)'), '0'), 'true');
  perform public.notify(cm, 'order', '試験の注文', '本文', '/orders');
  perform public.notify(cast1, 'order', '試験の注文', '本文', '/orders');
  perform public.notify(solo, 'order', '試験の注文', '本文', '/orders');
  perform pg_temp.eq('O06 メールつきのキャラは本人・キャストは店・ふつうの人は本人へ（今までどおり）', null, 'service_role',
    format('select count(*)::text from public.claim_mail_batch(200) where title = %L and email in (%L, %L, %L)', '試験の注文',
      (select email from auth.users where id = cm), (select email from auth.users where id = shop), (select email from auth.users where id = solo)), '3');
  update public.site_settings set mail_order = false where id;
  delete from public.admin_mail_queue;
  perform public.notify(c1, 'order', '止めた知らせ', '本文', '/orders');
  perform pg_temp.run(null, 'service_role', 'select public.claim_mail_batch(200)');
  perform pg_temp.eq('O07 注文のメールを止めているあいだは、運営あてにも積まない', null, 'postgres', 'select count(*)::text from public.admin_mail_queue', '0');

  perform pg_temp.aal('aal1');
  perform pg_temp.ng('O08 二段階認証の前は準備に入れない', adm, 'authenticated', format('select public.prepare_order(%L)', o1), 'pantia:');
  perform pg_temp.eq('O08c 注文も読めない', adm, 'authenticated', format('select count(*)::text from public.orders where id = %L', o1), '0');
  perform pg_temp.aal('aal2');
  perform pg_temp.ok('O09 発送の準備に入れる', adm, 'authenticated', format('select public.prepare_order(%L)', o1));
  perform pg_temp.eq('O10 記録は character.order_prepare（shop.… ではない）', null, 'postgres',
    format('select string_agg(action, %L) from public.audit_logs where actor_id = %L and target_id = %L and action like %L', ',', adm, o1, '%order_prepare'), 'character.order_prepare');
  v := pg_temp.val(adm, 'authenticated', pg_temp.ins_listing(c1));
  o2 := pg_temp.buy(b2, v::uuid);
  perform pg_temp.eq('N01 一覧の数（出品・公開中・対応中の注文・未読）', null, 'service_role',
    format('select listings::text || %L || open_orders::text from public.admin_character_stats(%L, array[%L]::uuid[])', '/', adm, c1), '2/2');
  perform pg_temp.ng('N02 画面の利用者は数を直に読めない', adm, 'authenticated', format('select * from public.admin_character_stats(%L, array[%L]::uuid[])', adm, c1), 'permission denied');
  perform pg_temp.ok('O11 注文を取り消せる', adm, 'authenticated', format('select public.seller_cancel_order_shown(%L, %L, %L::jsonb)', o2, '在庫がありません',
    jsonb_build_object('shipping', 0, 'anonymous', 0, 'seller_charge', 0, 'clawed', 0, 'waived', 0, 'refund', (select total from public.orders where id = o2), 'to', null, 'charges', '[]'::jsonb, 'claws', '[]'::jsonb)));
  perform pg_temp.eq('O12 記録は運営が代わりに（via_admin）', null, 'postgres',
    format('select (detail ? %L)::text || %L || (detail ? %L)::text from public.audit_logs where action = %L and target_id = %L', 'via_admin', '/', 'via_shop', 'order.seller_cancel', o2), 'true/false');

  -- 会話 ------------------------------------------------------------------------------------
  v := pg_temp.val(b1, 'authenticated', format('select public.open_thread(%L)::text', c1));
  th := v::uuid;
  m1 := pg_temp.val(b1, 'authenticated', format('select public.send_message(%L, %L)::text', th, 'こんにちは'));
  perform pg_temp.chk('M01 購入者は、作ったままのキャラへ送れる', m1 not like 'ERR%', m1);
  tha := pg_temp.val(adm, 'authenticated', format('select public.open_thread(%L)::text', c1))::uuid;
  perform pg_temp.eq('M02 管理者自身の会話の一覧は、自分が購入者の物だけ', adm, 'authenticated', 'select string_agg(thread_id::text, '','') from public.my_threads()', tha::text);
  perform pg_temp.eq('M03 未読の印にも混ざらない', adm, 'authenticated', 'select public.my_unread_messages()::text', '0');
  perform pg_temp.eq('M04 キャラで絞ると、そのキャラの会話が出る（名前つき・未読あり）', adm, 'authenticated',
    format('select as_id::text || %L || (as_name is not null)::text || %L || (unread > 0)::text from public.my_threads(%L) where thread_id = %L', '/', '/', c1, th), c1 || '/true/true');
  perform pg_temp.eq('M04b 数の未読も同じ', null, 'service_role', format('select (unread_messages > 0)::text from public.admin_character_stats(%L, array[%L]::uuid[])', adm, c1), 'true');
  perform pg_temp.eq('M05 店のキャスト・ふつうの出品者で絞っても0件', adm, 'authenticated',
    format('select ((select count(*) from public.my_threads(%L)) + (select count(*) from public.my_threads(%L)))::text', cast1, solo), '0');
  m2 := pg_temp.val(adm, 'authenticated', format('select public.send_message(%L, %L)::text', th, 'ありがとうございます'));
  perform pg_temp.chk('M06 キャラとして返事ができる', exists (select 1 from public.messages where id::text = m2 and sender_id = c1), m2);
  perform pg_temp.eq('M07 記録は character.message_send', null, 'postgres',
    format('select count(*)::text from public.audit_logs where action = %L and actor_id = %L and target_id = %L', 'character.message_send', adm, m2), '1');
  perform pg_temp.ok('M08 既読にできる', adm, 'authenticated', format('select public.mark_thread_read(%L)', th));
  perform pg_temp.eq('M08b 既読のあと、その会話の未読は0。一覧の数は会話ごとの未読の合計と同じ', null, 'postgres',
    format('select %L || %L || (%L = %L)::text', pg_temp.val(adm, 'authenticated', format('select unread::text from public.my_threads(%L) where thread_id = %L', c1, th)), '/',
      pg_temp.val(adm, 'authenticated', format('select sum(unread)::text from public.my_threads(%L)', c1)),
      pg_temp.val(null, 'service_role', format('select unread_messages::text from public.admin_character_stats(%L, array[%L]::uuid[])', adm, c1))), '0/true');
  perform pg_temp.eq('M08c 自分の未読の数には、運営のキャラの会話を混ぜない', adm, 'authenticated',
    format('select count(*)::text from public.my_unread_by_owner() where as_id = %L', c1), '0');
  perform pg_temp.aal('aal1');
  perform pg_temp.eq('M09 二段階認証の前は会話を読めない', adm, 'authenticated', format('select count(*)::text from public.threads where id = %L', th), '0');
  perform pg_temp.ng('M10 送れない', adm, 'authenticated', format('select public.send_message(%L, %L)', th, 'x'), 'unavailable');
  perform pg_temp.aal('aal2');
  perform pg_temp.ng('M11 ふつうの出品者は送れない', solo, 'authenticated', format('select public.send_message(%L, %L)', th, 'x'), 'unavailable');
  perform pg_temp.eq('M12 店のキャストの記録は shop.… のまま', null, 'postgres',
    format('select count(*)::text from public.audit_logs where actor_id = %L and action = %L', shop, 'shop.listing_insert'), '1');
  -- 振込
  perform pg_temp.ng('W01 管理者の振込の申請は、キャラの売上に届かない', adm, 'authenticated', 'select public.request_payout(1000)', 'pantia:');
  -- 作り方の印を外すのは、メールつきなら今までどおり
  perform pg_temp.ok('W02 メールつきのキャラの印は外せる', null, 'service_role', format('select public.admin_unmark_character(%L, %L)', adm, cm));
  perform pg_temp.eq('W03 外すと、すぐ操作できなくなる', adm, 'authenticated', format('select public.acts_for(%L)::text', cm), 'false');
  -- 名前の列は必ず入るので、予備の言葉は行を読めないときだけ出る。画面の通り道では作れないため、中身の文で見る
  perform pg_temp.chk('N01 名前を読めないときの言葉は、店の人は「キャスト」・運営の売手は「キャラ」',
    (select prosrc from pg_proc where oid = 'public.my_threads(uuid)'::regprocedure) like '%own_ids()) then ''キャスト'' else ''キャラ'' end%', 'my_threads');
end $t$;
