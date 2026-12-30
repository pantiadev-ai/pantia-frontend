-- 31 店舗プランの第2段（0040）
-- 第1段（0037）で止めていた店のキャラの公開を始め、注文・売上・入金を店舗で扱えるようにする。
-- 決まり:
--   ・止めを外す（shop_cast_held は使えない店のキャラだけ true。承認済みの店のキャラは人前に出す。止めの trigger と式は残す）
--   ・店はキャラの注文を読み、発送の準備・発送・取り消しができる（acts_for）。よその店・ほかの人はできない
--     お届け先は今の出品者と同じ範囲（代理配送でない・支払い済み〜発送済み）だけ。代理配送の注文では見えない
--     店が操作したことは監査ログに actor＝店舗のユーザーで残す（shop.order_prepare・shop.order_ship・order.seller_cancel）
--   ・キャラの手数料は店の率（seller_fee_rate。承認済みの店のキャラだけ。取り消した店のキャラは個人の率）
--   ・キャラ別の売上と残高（shop_sales）。一括の入金（shop_request_payout）: キャラの残高を店の台帳へまとめ（shop_sweep）、
--     店の口座へ申請する。キャラは自分では申請できない
--   ・店は自分のキャラの商品をカート・お気に入りに入れられない（買えない）
--   ・店はキャラのつぶやきに付いたコメントを消せる
--   ・店舗プランの申込みが届いたら、運営あてに知らせを1通積む（個人情報は書かない）
--   ・店のキャラとのメッセージ: 店はキャラとして会話を読み、返事をする（送った人はキャラ・打った人は監査ログ）。キャラあてのお知らせも読める。
--     よその店・ふつうの出品者・審査中の店・取り消した店は読めず送れない。購入者の側は今までどおり。店は自分のキャラをフォローできない。
--     キャラあてのメールは使える店のアドレスへだけ
--   ・再点検（#49）: 承認済みの店は request_payout を使えない（一括の申請だけ）。一括の申請には、申請の時の店名と名義を残す。
--     店は、キャラの取引中の注文・残高があると退会できない。承認済みの店は購入者へロールを替えられない。
--     利用停止のキャラの注文は店も取り消せない。取り消した店・退会した店のキャラのプロフィールは人前に出さない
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
create function pg_temp.mkcast(p_shop uuid, p_nick text default 'きゃら') returns uuid language plpgsql as $f$
declare v uuid := pg_temp.mkcast_user(p_shop, p_nick); r text;
begin
  r := pg_temp.run(null, 'service_role', format('select public.shop_create_cast(%L, %L, %L::date, %L, %L)', p_shop, v,
         ((now() at time zone 'Asia/Tokyo')::date)::text, 'in_person_id', ''));
  if r <> 'ok' then raise exception 'キャラを作れません: %', r; end if;
  return v;
end $f$;
create function pg_temp.ins_listing(p_seller uuid, p_status text default 'published') returns text language sql as $f$
  select format('insert into public.listings (seller_id, title, description, category, worn_days, price, image_paths, status) values (%L, %L, %L, %L, 2, 3000, array[%L], %L) returning id',
    p_seller, 'キャラの商品', '説明です', 'panty', p_seller::text || '/' || gen_random_uuid()::text || '.webp', p_status);
$f$;
-- 店がキャラとして出品する（3,000円・公開。失敗なら例外）
create function pg_temp.cast_listing(p_shop uuid, p_cast uuid) returns uuid language plpgsql as $f$
declare v text := pg_temp.val(p_shop, 'authenticated', pg_temp.ins_listing(p_cast));
begin
  if v like 'ERR %' then raise exception 'キャラの出品を作れません: %', v; end if;
  return v::uuid;
end $f$;
create function pg_temp.co2(p_buyer uuid, p_items jsonb) returns text language sql as $f$
  select pg_temp.val(null, 'service_role', format('select public.create_checkout(%L, %L::jsonb, %L, %L::jsonb)::text',
    p_buyer, p_items, 'mock', pg_temp.addr()));
$f$;
create function pg_temp.it(p_listing uuid, p_ship text, p_fee integer, p_opts jsonb default '{}'::jsonb) returns jsonb language sql as $f$
  select jsonb_build_object('listing_id', p_listing, 'options', p_opts, 'ship', p_ship, 'ship_fee', p_fee);
$f$;
create function pg_temp.pay(p_group uuid) returns text language sql as $f$
  select pg_temp.val(null, 'service_role', format('select public.mark_group_paid(%L, %L, %s)', p_group, 'mock:' || p_group::text,
    (select sum(total) from public.orders where group_id = p_group)));
$f$;
-- 新しい買い手（支払い待ちは1人3件までなので、購入ごとに別の人にする）
create function pg_temp.nb() returns uuid language sql as $f$
  select pg_temp.mkuser('かう' || substr(md5(random()::text), 1, 6), 'buyer');
$f$;
-- 1件を買って入金まで済ませ、注文の id を返す（失敗なら例外）
create function pg_temp.buy(p_listing uuid, p_anon boolean default false) returns uuid language plpgsql as $f$
declare r text; o uuid; p text;
begin
  r := pg_temp.co2(pg_temp.nb(), jsonb_build_array(pg_temp.it(p_listing, 'letterpack_light', case when p_anon then 860 else 430 end,
         case when p_anon then '{"anonymous":true}'::jsonb else '{}'::jsonb end)));
  if r like 'ERR %' then raise exception '買えません: %', r; end if;
  o := (r::jsonb -> 'order_ids' ->> 0)::uuid;
  p := pg_temp.pay((r::jsonb ->> 'group_id')::uuid);
  if p like 'ERR %' then raise exception '入金できません: %', p; end if;
  return o;
end $f$;
-- 取り消しの確認で見せる額（同じ箱の注文が無いので、何も移らない・全額返金）
create function pg_temp.shown(p_order uuid) returns text language sql as $f$
  select jsonb_build_object('shipping', 0, 'anonymous', 0, 'seller_charge', 0, 'clawed', 0, 'waived', 0,
    'refund', (select o.total from public.orders o where o.id = p_order), 'to', null, 'charges', '[]'::jsonb, 'claws', '[]'::jsonb)::text;
$f$;
create function pg_temp.bal(p_user uuid) returns text language sql as $f$
  select coalesce(sum(amount), 0)::text from public.ledger_entries where user_id = p_user;
$f$;

do $t$
declare
  adm uuid; app1 uuid; other uuid; solo uuid; pend uuid; newu uuid; direct uuid; b1 uuid;
  c1 uuid; c2 uuid; oc1 uuid;
  l1 uuid; l2 uuid; l3 uuid; l4 uuid; l5 uuid; lo uuid; ls uuid; ls2 uuid;
  o1 uuid; o2 uuid; o3 uuid; o4 uuid; o5 uuid; os uuid; os2 uuid; pid uuid; p1 text; cm text; v text; bb uuid; th uuid;
  m1 text; m2 text; m3 text; th2 uuid; em text;
  ks uuid; kc uuid; ok1 uuid; ws uuid; wc uuid; ws2 uuid; wc2 uuid; c3 uuid;
begin
  -- 率・振込の額を決めておく（試験の終わりに全部取り消される）
  update public.site_settings set fee_rate = 0.15, shop_fee_rate = 0.10, min_payout = 1000, payout_fee = 200, mail_order = true where id;
  adm := pg_temp.mkuser('運営', 'buyer');
  insert into public.admin_users (user_id) values (adm);
  app1 := pg_temp.mkuser('みせいち', 'buyer', 'unsubmitted');
  other := pg_temp.mkuser('よそのみせ', 'seller', 'unsubmitted');
  pend := pg_temp.mkuser('しんさちゅう', 'seller', 'unsubmitted');
  solo := pg_temp.mkuser('こじん', 'seller');
  b1 := pg_temp.mkuser('かう', 'buyer');
  perform pg_temp.run(app1, 'authenticated', pg_temp.apply());
  perform pg_temp.run(other, 'authenticated', pg_temp.apply());
  perform pg_temp.run(pend, 'authenticated', pg_temp.apply());
  perform pg_temp.run(null, 'service_role', pg_temp.adm_sql('admin_approve_shop', adm::text, app1::text));
  perform pg_temp.run(null, 'service_role', pg_temp.adm_sql('admin_approve_shop', adm::text, other::text));
  c1 := pg_temp.mkcast(app1, 'きゃらいち');
  c2 := pg_temp.mkcast(app1, 'きゃらに');
  oc1 := pg_temp.mkcast(other, 'よそのきゃら');

  -- 止めを外した ---------------------------------------------------------------------------
  perform pg_temp.eq('S01 店のキャラは止めの対象でない', null, 'postgres', format('select public.shop_cast_held(%L)::text', c1), 'false');
  v := pg_temp.val(app1, 'authenticated', pg_temp.ins_listing(c1));
  perform pg_temp.chk('S01b 店はキャラの出品を公開で作れる', v not like 'ERR%', v);
  l1 := case when v like 'ERR%' then null else v::uuid end;
  perform pg_temp.eq('S01c キャラのページを公開する', null, 'anon', format('select public.seller_is_public(%L)::text', c1), 'true');
  perform pg_temp.eq('S01d 匿名もキャラのプロフィールの行を読める（公開の一覧・検索）', null, 'anon', format('select count(*)::text from public.profiles where id = %L', c1), '1');
  perform pg_temp.eq('S01e キャラの商品は公開の一覧に出る', null, 'anon', format('select count(*)::text from public.listings where id = %L', l1), '1');
  p1 := pg_temp.val(app1, 'authenticated', format('insert into public.posts (author_id, body) values (%L, %L) returning id', c1, 'はじめまして'));
  perform pg_temp.chk('S01f 店はキャラとしてつぶやける', p1 not like 'ERR%', p1);
  perform pg_temp.ok('S01g ほかの人はキャラの商品をカートに入れられる', b1, 'authenticated', format('insert into public.cart_items (listing_id) values (%L)', l1));
  perform pg_temp.ok('S01h お気に入りにも付けられる', b1, 'authenticated', format('insert into public.favorites (listing_id) values (%L)', l1));

  -- 店は自分のキャラの商品を買えない ---------------------------------------------------------------
  perform pg_temp.ng('S02 店は自分のキャラの商品をカートに入れられない', app1, 'authenticated', format('insert into public.cart_items (listing_id) values (%L)', l1), 'row-level security');
  perform pg_temp.ng('S02b お気に入りにも付けられない', app1, 'authenticated', format('insert into public.favorites (listing_id) values (%L)', l1), 'row-level security');
  perform pg_temp.ok('S02c よその店はふつうにお気に入りに付けられる', other, 'authenticated', format('insert into public.favorites (listing_id) values (%L)', l1));
  perform pg_temp.chk('S02d 店は買えない（購入者のアカウントでない）',
    pg_temp.co2(app1, jsonb_build_array(pg_temp.it(l1, 'letterpack_light', 430))) like 'ERR %not_allowed%', '');

  -- 手数料の率 -------------------------------------------------------------------------------
  perform pg_temp.eq('S03 キャラの率は店の率（10%）', null, 'service_role', format('select (public.seller_fee_rate(%L) = 0.10)::text', c1), 'true');
  perform pg_temp.eq('S03b 店そのものも店の率', null, 'service_role', format('select (public.seller_fee_rate(%L) = 0.10)::text', app1), 'true');
  perform pg_temp.eq('S03c 個人は個人の率（15%）', null, 'service_role', format('select (public.seller_fee_rate(%L) = 0.15)::text', solo), 'true');
  perform pg_temp.ng('S03d 画面からは率の関数を呼べない', app1, 'authenticated', format('select public.seller_fee_rate(%L)', c1), 'permission denied');
  o1 := pg_temp.buy(l1);
  perform pg_temp.eq('S03e キャラの注文は店の率で、手数料 300・入金 3,130（3,000円・ライト）', null, 'postgres',
    format('select (fee_rate = 0.10)::text || %L || fee || %L || seller_net from public.orders where id = %L', '/', '/', o1), 'true/300/3130');

  -- 注文を読む -------------------------------------------------------------------------------
  perform pg_temp.eq('S04 店はキャラの注文を読める', app1, 'authenticated', format('select count(*)::text from public.orders where id = %L', o1), '1');
  perform pg_temp.eq('S04b よその店は読めない', other, 'authenticated', format('select count(*)::text from public.orders where id = %L', o1), '0');
  perform pg_temp.eq('S04c ほかの出品者は読めない', solo, 'authenticated', format('select count(*)::text from public.orders where id = %L', o1), '0');
  perform pg_temp.eq('S04d 店はキャラの注文のお届け先を読める（代理配送でない・支払い済み）', app1, 'authenticated',
    format('select count(*)::text from public.order_addresses where order_id = %L', o1), '1');
  perform pg_temp.eq('S04e よその店はお届け先を読めない', other, 'authenticated', format('select count(*)::text from public.order_addresses where order_id = %L', o1), '0');
  perform pg_temp.eq('S04f 店はキャラの注文の入金額を読める（seller_order_money）', app1, 'authenticated',
    format('select (fee_rate = 0.10)::text || %L || seller_net from public.seller_order_money(array[%L]::uuid[])', '/', o1), 'true/3130');
  perform pg_temp.eq('S04g よその店は0行', other, 'authenticated', format('select count(*)::text from public.seller_order_money(array[%L]::uuid[])', o1), '0');

  -- 代理配送の注文では、お届け先を見せない
  l2 := pg_temp.cast_listing(app1, c1);
  o2 := pg_temp.buy(l2, true);
  perform pg_temp.eq('S05 店は代理配送の注文のお届け先を読めない', app1, 'authenticated', format('select count(*)::text from public.order_addresses where order_id = %L', o2), '0');
  perform pg_temp.eq('S05b 注文そのものは読める', app1, 'authenticated', format('select count(*)::text from public.orders where id = %L and anonymous', o2), '1');

  -- 発送 -------------------------------------------------------------------------------
  perform pg_temp.ng('S06 よその店はキャラの注文の発送の準備をできない', other, 'authenticated', format('select public.prepare_shipment(%L)', o1), 'bad_state');
  perform pg_temp.ng('S06b ほかの出品者もできない', solo, 'authenticated', format('select public.prepare_order(%L)', o1), 'bad_state');
  perform pg_temp.ok('S06c 店はキャラの注文の発送の準備をできる', app1, 'authenticated', format('select public.prepare_shipment(%L)', o1));
  perform pg_temp.eq('S06d 準備中になる', null, 'postgres', format('select status from public.orders where id = %L', o1), 'preparing');
  perform pg_temp.ng('S06e よその店は発送できない', other, 'authenticated', format('select public.ship_shipment(%L, %L, %L)', o1, 'japanpost', 'AB1234567'), 'bad_state');
  perform pg_temp.ng('S06f ship_order でもできない', other, 'authenticated', format('select public.ship_order(%L, %L, %L)', o1, 'japanpost', 'AB1234567'), 'bad_state');
  perform pg_temp.ok('S06g 店はキャラの注文を発送できる', app1, 'authenticated', format('select public.ship_shipment(%L, %L, %L)', o1, 'japanpost', 'AB1234567'));
  perform pg_temp.eq('S06h 発送済みになる', null, 'postgres', format('select status from public.orders where id = %L', o1), 'shipped');
  perform pg_temp.eq('S06i 監査ログ shop.order_prepare・shop.order_ship（actor は店・出品者はキャラ）', null, 'postgres',
    format('select count(*)::text from public.audit_logs where actor_id = %L and target_id = %L and action in (%L, %L) and detail ->> %L = %L',
      app1, o1::text, 'shop.order_prepare', 'shop.order_ship', 'seller', c1::text), '2');
  l3 := pg_temp.cast_listing(app1, c1);
  o3 := pg_temp.buy(l3);
  perform pg_temp.ok('S07 店は prepare_order でもキャラの注文を準備にできる', app1, 'authenticated', format('select public.prepare_order(%L)', o3));
  perform pg_temp.ok('S07b ship_order でも発送できる', app1, 'authenticated', format('select public.ship_order(%L, %L, %L)', o3, 'yamato', '1234-5678'));
  ls := pg_temp.listing(solo);
  os := pg_temp.buy(ls);
  perform pg_temp.ok('S07c 個人は今までどおり自分の注文を発送できる', solo, 'authenticated', format('select public.ship_order(%L, %L, %L)', os, 'japanpost', 'CD1234567'));
  perform pg_temp.eq('S07d 個人の発送では shop.* を残さない', null, 'postgres',
    format('select count(*)::text from public.audit_logs where actor_id = %L and action like %L', solo, 'shop.order%'), '0');

  -- 取り消し -------------------------------------------------------------------------------
  l4 := pg_temp.cast_listing(app1, c1);
  o4 := pg_temp.buy(l4);
  perform pg_temp.ng('S08 よその店はキャラの注文を取り消せない', other, 'authenticated',
    format('select public.seller_cancel_order_shown(%L, %L, %L::jsonb)', o4, '在庫切れ', pg_temp.shown(o4)), 'bad_state');
  perform pg_temp.ok('S08b 店はキャラの注文を取り消せる', app1, 'authenticated',
    format('select public.seller_cancel_order_shown(%L, %L, %L::jsonb)', o4, '在庫切れ', pg_temp.shown(o4)));
  perform pg_temp.eq('S08c 監査ログ order.seller_cancel の actor は店・出品者はキャラ・店の印', null, 'postgres',
    format('select (actor_id = %L)::text || %L || (detail ->> %L) || %L || (detail ->> %L) from public.audit_logs where action = %L and target_id = %L',
      app1, '/', 'seller', '/', 'via_shop', 'order.seller_cancel', o4::text),
    'true/' || c1::text || '/true');
  ls2 := pg_temp.listing(solo);
  os2 := pg_temp.buy(ls2);
  perform pg_temp.ok('S08d 個人は今までどおり取り消せる', solo, 'authenticated',
    format('select public.seller_cancel_order_shown(%L, %L, %L::jsonb)', os2, '在庫切れ', pg_temp.shown(os2)));
  perform pg_temp.eq('S08e 個人の取り消しの actor は本人・店の印は無い', null, 'postgres',
    format('select (actor_id = %L)::text || %L || coalesce(detail ->> %L, %L) from public.audit_logs where action = %L and target_id = %L',
      solo, '/', 'via_shop', 'なし', 'order.seller_cancel', os2::text), 'true/なし');

  -- 受け取り・売上 ---------------------------------------------------------------------------
  perform pg_temp.ok('S09 購入者が受け取る', (select buyer_id from public.orders where id = o1), 'authenticated', format('select public.complete_order(%L)', o1));
  perform pg_temp.ok('S09b もう1件も', (select buyer_id from public.orders where id = o3), 'authenticated', format('select public.complete_order(%L)', o3));
  perform pg_temp.eq('S09c 売上はキャラの台帳に入る', null, 'postgres', format('select %s', quote_literal(pg_temp.bal(c1))), '6260');
  l5 := pg_temp.cast_listing(app1, c2);
  o5 := pg_temp.buy(l5);
  perform pg_temp.run(app1, 'authenticated', format('select public.ship_order(%L, %L, %L)', o5, 'japanpost', 'EF1234567'));
  perform pg_temp.run((select buyer_id from public.orders where id = o5), 'authenticated', format('select public.complete_order(%L)', o5));
  perform pg_temp.eq('S09d 2人目のキャラの台帳', null, 'postgres', format('select %s', quote_literal(pg_temp.bal(c2))), '3130');

  perform pg_temp.eq('S10 店はキャラ別の売上を読める（自分の店の2人）', app1, 'authenticated', 'select count(*)::text from public.shop_sales()', '2');
  perform pg_temp.eq('S10b 残高・注文の数（取り消しは数えない）・対応中', app1, 'authenticated',
    format('select balance || %L || count_total || %L || open_orders || %L || nickname from public.shop_sales() where cast_id = %L', '/', '/', '/', c1), '6260/3/1/きゃらいち');
  perform pg_temp.eq('S10c 売上の額（小計＋出品者の分の送料。代理配送の運営の分は入れない）', app1, 'authenticated',
    format('select sales_total::text from public.shop_sales() where cast_id = %L', c1), '10290');
  perform pg_temp.eq('S10d よその店からは見えない', other, 'authenticated', format('select count(*)::text from public.shop_sales() where cast_id = %L', c1), '0');
  perform pg_temp.ng('S10e 店でない人は読めない', solo, 'authenticated', 'select count(*) from public.shop_sales()', 'not_allowed');
  perform pg_temp.ng('S10f 審査中の店も読めない', pend, 'authenticated', 'select count(*) from public.shop_sales()', 'not_allowed');

  -- 一括の入金 ---------------------------------------------------------------------------
  perform pg_temp.ng('S11 口座が無ければ申請できない', app1, 'authenticated', 'select public.shop_request_payout(5000)', 'no_bank');
  perform pg_temp.ok('S11b 店は振込先の口座を登録できる', app1, 'authenticated',
    format('insert into public.bank_accounts (bank_name, branch_name, account_type, account_number, holder_kana) values (%L, %L, %L, %L, %L)',
      'テスト銀行', '本店', 'ordinary', '1234567', 'テストテン'));
  perform pg_temp.ng('S11c キャラの合計（9,390）より多くは申請できない', app1, 'authenticated', 'select public.shop_request_payout(9391)', 'over_balance');
  perform pg_temp.ng('S11d 最低額より少ないと申請できない', app1, 'authenticated', 'select public.shop_request_payout(999)', 'below_min');
  perform pg_temp.eq('S11e 断ったときはキャラの残高はそのまま', null, 'postgres', format('select %s', quote_literal(pg_temp.bal(c1) || '/' || pg_temp.bal(c2) || '/' || pg_temp.bal(app1))), '6260/3130/0');
  v := pg_temp.val(app1, 'authenticated', 'select public.shop_request_payout(9000)::text');
  perform pg_temp.chk('S11f 店はキャラの売上をまとめて申請できる', v not like 'ERR%', v);
  pid := case when v like 'ERR%' then null else v::uuid end;
  perform pg_temp.eq('S11g キャラの残高は 0・店の台帳は残りの 390', null, 'postgres',
    format('select %s', quote_literal(pg_temp.bal(c1) || '/' || pg_temp.bal(c2) || '/' || pg_temp.bal(app1))), '0/0/390');
  perform pg_temp.eq('S11h 申請は店の名前で、額・手数料・振込額', null, 'postgres',
    format('select (user_id = %L)::text || %L || amount || %L || fee || %L || net from public.payouts where id = %L', app1, '/', '/', '/', pid), 'true/9000/200/8800');
  perform pg_temp.eq('S11i まとめた行は shop_sweep で、申請に結ぶ（2人ぶん×出と入）', null, 'postgres',
    format('select count(*)::text || %L || sum(amount) from public.ledger_entries where kind = %L and payout_id = %L', '/', 'shop_sweep', pid), '4/0');
  perform pg_temp.eq('S11j 監査ログ payout.request（店舗の印・まとめた額）', null, 'postgres',
    format('select (detail ->> %L) || %L || (detail ->> %L) from public.audit_logs where action = %L and target_id = %L', 'shop', '/', 'swept', 'payout.request', pid::text), 'true/9390');
  perform pg_temp.ng('S11k 申請中はもう一度は申請できない', app1, 'authenticated', 'select public.shop_request_payout(1000)', 'payout_open');
  perform pg_temp.ng('S11l 店でない人は使えない', solo, 'authenticated', 'select public.shop_request_payout(1000)', 'not_allowed');
  perform pg_temp.ng('S11m 審査中の店は使えない', pend, 'authenticated', 'select public.shop_request_payout(1000)', 'not_allowed');
  perform pg_temp.ng('S11n キャラとしては request_payout を使えない', c1, 'authenticated', 'select public.request_payout(1000)', 'not_allowed');
  perform pg_temp.ng('S11o 匿名は使えない', null, 'anon', 'select public.shop_request_payout(1000)', 'permission denied');
  perform pg_temp.eq('S11p 店は自分の申請を読める', app1, 'authenticated', format('select count(*)::text from public.payouts where id = %L', pid), '1');
  perform pg_temp.eq('S11q よその店は読めない', other, 'authenticated', format('select count(*)::text from public.payouts where id = %L', pid), '0');
  perform pg_temp.ok('S11r 運営が差し戻す', null, 'service_role', pg_temp.adm_sql('admin_payout_reject', adm::text, pid::text, '口座の名義が違います'));
  perform pg_temp.eq('S11s 差し戻した額は店の残高に戻る', null, 'postgres', format('select %s', quote_literal(pg_temp.bal(app1))), '9390');
  perform pg_temp.ok('S11t 店の残高だけでも申請し直せる', app1, 'authenticated', 'select public.shop_request_payout(9390)');
  perform pg_temp.eq('S11u 申し直すと残高は 0', null, 'postgres', format('select %s', quote_literal(pg_temp.bal(app1))), '0');

  -- コメント -------------------------------------------------------------------------------
  cm := pg_temp.val(b1, 'authenticated', format('insert into public.post_comments (post_id, body) values (%L, %L) returning id', p1, 'すてきです'));
  perform pg_temp.chk('S12 購入者はキャラのつぶやきにコメントできる', cm not like 'ERR%', cm);
  perform pg_temp.eq('S12b よその店はそのコメントを消せない', other, 'authenticated',
    format('with d as (delete from public.post_comments where id::text = %L returning 1) select count(*)::text from d', cm), '0');
  perform pg_temp.eq('S12c 店はキャラのつぶやきのコメントを消せる', app1, 'authenticated',
    format('with d as (delete from public.post_comments where id::text = %L returning 1) select count(*)::text from d', cm), '1');

  -- 申込みの知らせ ---------------------------------------------------------------------------
  newu := pg_temp.mkuser('あたらしいみせ', 'seller', 'unsubmitted');
  perform pg_temp.ok('S13 申し込む', newu, 'authenticated', pg_temp.apply());
  perform pg_temp.eq('S13b 運営あての知らせを1通積む（種類 shop・管理画面のリンク）', null, 'postgres',
    format('select count(*)::text from public.admin_mail_queue where kind = %L and link = %L', 'shop', '/admin/shops/' || newu::text), '1');
  perform pg_temp.eq('S13c 件名・本文に店名・代表者・住所・電話・メール・名義を書かない', null, 'postgres',
    format('select count(*)::text from public.admin_mail_queue where kind = %L and link = %L and (subject || body) ~ %L',
      'shop', '/admin/shops/' || newu::text, 'テスト店|代表 太郎|千代田区|0312345678|shop@example|テストテン'), '0');
  perform pg_temp.run(null, 'service_role', pg_temp.adm_sql('admin_reject_shop', adm::text, newu::text, '書類が足りません'));
  perform pg_temp.eq('S13d 却下では積まない', null, 'postgres',
    format('select count(*)::text from public.admin_mail_queue where kind = %L and link = %L', 'shop', '/admin/shops/' || newu::text), '1');
  perform pg_temp.ok('S13e 申し込み直す', newu, 'authenticated', pg_temp.apply());
  perform pg_temp.eq('S13f 申し込み直すと、もう1通', null, 'postgres',
    format('select count(*)::text from public.admin_mail_queue where kind = %L and link = %L', 'shop', '/admin/shops/' || newu::text), '2');
  direct := pg_temp.mkuser('ちょくせつ', 'seller', 'unsubmitted');
  perform pg_temp.ok('S13g 運営が直接作る', null, 'service_role',
    format('select public.admin_create_shop(%L, %L, %L::jsonb, 10)', adm, direct, '{"name":"運営テスト店","rep_name":"代表","address":"東京都","phone":"0312345678","email":"a@b.cd","payee_name":"テスト"}'));
  perform pg_temp.eq('S13h 運営が直接作った店では積まない', null, 'postgres',
    format('select count(*)::text from public.admin_mail_queue where kind = %L and link = %L', 'shop', '/admin/shops/' || direct::text), '0');

  -- 店のキャラとのメッセージ（社長の決め: 第2段で一緒に作る。店はキャラとして会話を読み、返事をする）-------------------
  bb := (select buyer_id from public.orders where id = o1);
  th := (select id from public.threads where seller_id = c1 and buyer_id = bb);
  perform pg_temp.chk('S15 キャラの注文の発送の知らせは、購入者との会話に届く',
    exists (select 1 from public.messages where thread_id = th and kind = 'shipping'), coalesce(th::text, 'no thread'));
  update public.message_consents set version = 2 where user_id in (bb, b1, app1, other, solo);
  m1 := pg_temp.val(bb, 'authenticated', format('select public.send_message(%L, %L)::text', th, 'こんにちは'));
  perform pg_temp.chk('S15b 購入者はキャラへ送れる（今までどおり）', m1 not like 'ERR%', m1);
  perform pg_temp.eq('S15c 店はキャラの会話を読める', app1, 'authenticated', format('select count(*)::text from public.threads where id = %L', th), '1');
  perform pg_temp.eq('S15d 店はキャラあてのメッセージを読める', app1, 'authenticated',
    format('select count(*)::text from public.messages where thread_id = %L and kind = %L', th, 'text'), '1');
  perform pg_temp.eq('S15e キャラあてのお知らせ（ベル）は店から見える', app1, 'authenticated',
    format('select count(*)::text from public.notifications where user_id = %L and kind = %L and link = %L', c1, 'message', '/messages/' || th::text), '1');
  perform pg_temp.eq('S15f 店の会話の一覧に、キャラの id と呼び名つきで出る（未読あり）', app1, 'authenticated',
    format('select as_id::text || %L || (as_name = (select public_name from public.profiles where id = %L))::text || %L || other_id::text || %L || (unread >= 1)::text from public.my_threads() where thread_id = %L',
      '/', c1, '/', '/', th), c1::text || '/true/' || bb::text || '/true');
  perform pg_temp.eq('S15g 店の未読のバッジにも入る', app1, 'authenticated', 'select (public.my_unread_messages() >= 1)::text', 'true');
  -- キャラで絞った一覧は DB の側で絞る（店の会話が多くても、そのキャラの会話が切れて消えない）。読めないキャラなら0件
  -- 数は決め打ちにしない（c1 の商品は何人もが買っていて、支払いごとに会話ができる）。そのキャラの会話の数と照らす
  perform pg_temp.eq('S15g2 キャラで絞った一覧（p_as）には、そのキャラの会話が全部で、ほかは無い', app1, 'authenticated',
    format('select count(*)::text || %L || bool_and(as_id = %L)::text from public.my_threads(%L)', '/', c1, c1),
    (select count(*) from public.threads where seller_id = c1)::text || '/true');
  perform pg_temp.chk('S15g2b （c1 には会話が2件以上ある＝絞る意味のある数で見ている）', (select count(*) from public.threads where seller_id = c1) >= 2,
    (select count(*) from public.threads where seller_id = c1)::text);
  c3 := pg_temp.mkcast(app1, 'きゃらさん');
  perform pg_temp.eq('S15g3 会話の無い自分のキャラで絞ると0件', app1, 'authenticated', format('select count(*)::text from public.my_threads(%L)', c3), '0');
  perform pg_temp.eq('S15g4 よその店は、そのキャラで絞っても0件', other, 'authenticated', format('select count(*)::text from public.my_threads(%L)', c1), '0');
  perform pg_temp.eq('S15g5 購入者が相手のキャラで絞っても、自分の会話は出さない（出品者の側で絞る物）', bb, 'authenticated', format('select count(*)::text from public.my_threads(%L)', c1), '0');
  perform pg_temp.eq('S15g6 絞らなければ今までどおり（引数なし）', app1, 'authenticated', format('select count(*)::text from public.my_threads() where thread_id = %L', th), '1');
  m2 := pg_temp.val(app1, 'authenticated', format('select public.send_message(%L, %L)::text', th, 'ありがとうございます'));
  perform pg_temp.chk('S15h 店はキャラとして返事ができる', m2 not like 'ERR%', m2);
  if m2 not like 'ERR%' then
    perform pg_temp.eq('S15i 送った人はキャラ・見える', null, 'postgres',
      format('select sender_id::text || %L || status from public.messages where id = %L', '/', m2), c1::text || '/visible');
    perform pg_temp.eq('S15j 監査ログ shop.message_send（打った人は店舗のユーザー・キャラの id。本文は残さない）', null, 'postgres',
      format('select count(*)::text from public.audit_logs where action = %L and actor_id = %L and target_id = %L and detail ->> %L = %L and not detail ? %L',
        'shop.message_send', app1, m2, 'cast_id', c1::text, 'body'), '1');
    perform pg_temp.eq('S15k 購入者はキャラの返事を読める（今までどおり）', bb, 'authenticated', format('select count(*)::text from public.messages where id = %L', m2), '1');
    perform pg_temp.eq('S15l 購入者へのお知らせは、キャラの呼び名から', null, 'postgres',
      format('select (title = public.san((select public_name from public.profiles where id = %L)) || %L)::text from public.notifications where user_id = %L and kind = %L and link = %L order by created_at desc limit 1',
        c1, 'からメッセージ', bb, 'message', '/messages/' || th::text), 'true');
    perform pg_temp.ng('S15m 店は自分のキャラのメッセージにはハートを付けられない', app1, 'authenticated', format('select public.toggle_message_heart(%L)', m2), 'unavailable');
  end if;
  perform pg_temp.eq('S15n 購入者の一覧は今までどおり（自分の側は本人・キャラの名前は無し）', bb, 'authenticated',
    format('select as_id::text || %L || coalesce(as_name, %L) || %L || other_id::text from public.my_threads() where thread_id = %L', '/', '-', '/', th),
    bb::text || '/-/' || c1::text);
  perform pg_temp.ok('S15o 店がキャラの会話を既読にする', app1, 'authenticated', format('select public.mark_thread_read(%L)', th));
  perform pg_temp.eq('S15p キャラあてのお知らせが既読になり、一覧の未読は0', app1, 'authenticated',
    format('select (select count(*) from public.notifications where user_id = %L and kind = %L and read_at is null)::text || %L || (select unread from public.my_threads() where thread_id = %L)::text',
      c1, 'message', '/', th), '0/0');
  perform pg_temp.eq('S15q 既読はキャラ（出品者）の側に付く', null, 'postgres',
    format('select (seller_last_read_at is not null)::text from public.threads where id = %L', th), 'true');
  perform pg_temp.ok('S15r 店は購入者のメッセージにハートを付けられる', app1, 'authenticated', format('select public.toggle_message_heart(%L)', m1));
  perform pg_temp.ok('S15s 店はキャラの会話のお知らせを止められる', app1, 'authenticated', format('select public.set_thread_muted(%L, true)', th));
  perform pg_temp.eq('S15t 止めたのはキャラ（出品者）の側', null, 'postgres',
    format('select seller_muted::text || %L || buyer_muted::text from public.threads where id = %L', '/', th), 'true/false');
  perform pg_temp.ok('S15u 店はキャラの会話に交渉中の札を付けられる', app1, 'authenticated', format('select public.set_thread_negotiating(%L, true)', th));
  perform pg_temp.ok('S15v 店は購入者のメッセージを通報できる', app1, 'authenticated',
    format('select public.file_report(%L, %L, %L, %L)', 'message', m1, 'spam', ''));
  perform pg_temp.eq('S15w 通報した人は店舗のユーザー', null, 'postgres',
    format('select reporter_id::text from public.reports where target_type = %L and target_id = %L', 'message', m1), app1::text);
  perform pg_temp.ng('S15x 店は自分のキャラを通報できない', app1, 'authenticated',
    format('select public.file_report(%L, %L, %L, %L)', 'user', c1, 'spam', ''), 'unavailable');
  -- 運営の見守りは今までどおり（スパムの疑いは止める。送った側（店とキャラ）にだけ見え、購入者には届かない）
  m3 := pg_temp.val(app1, 'authenticated', format('select public.send_message(%L, %L)::text', th, 'くわしくは https://example.com で'));
  perform pg_temp.chk('S15y 店が送ったスパムの疑いの物も止める', m3 not like 'ERR%' and exists (select 1 from public.messages where id::text = m3 and status = 'held'), m3);
  perform pg_temp.eq('S15z 止めた物は店から見え、購入者には見えない', null, 'postgres',
    format('select %L || %L || %L', pg_temp.val(app1, 'authenticated', format('select count(*)::text from public.messages where id::text = %L', m3)), '/',
      pg_temp.val(bb, 'authenticated', format('select count(*)::text from public.messages where id::text = %L', m3))), '1/0');
  perform pg_temp.eq('S15za 止めた記録は、送った人＝キャラ・打った人＝店舗', null, 'postgres',
    format('select count(*)::text from public.audit_logs where action = %L and target_id = %L and detail ->> %L = %L and detail ->> %L = %L',
      'moderation.held', m3, 'sender', c1::text, 'actor', app1::text), '1');
  -- よその店・ふつうの出品者は、キャラの会話を読めない・送れない・札を替えられない
  perform pg_temp.eq('S15zb よその店はキャラの会話を読めない', other, 'authenticated',
    format('select (select count(*) from public.threads where id = %L)::text || %L || (select count(*) from public.messages where thread_id = %L)::text', th, '/', th), '0/0');
  perform pg_temp.ng('S15zc よその店はキャラの会話に送れない', other, 'authenticated', format('select public.send_message(%L, %L)', th, 'こんにちは'), 'unavailable');
  perform pg_temp.ng('S15zd よその店は交渉中の札を替えられない', other, 'authenticated', format('select public.set_thread_negotiating(%L, false)', th), 'forbidden');
  perform pg_temp.ng('S15ze よその店はハートを付けられない', other, 'authenticated', format('select public.toggle_message_heart(%L)', m1), 'unavailable');
  perform pg_temp.eq('S15zf よその店はキャラあてのお知らせを読めない', other, 'authenticated',
    format('select count(*)::text from public.notifications where user_id = %L', c1), '0');
  perform pg_temp.eq('S15zg ふつうの出品者もキャラの会話を読めない', solo, 'authenticated', format('select count(*)::text from public.threads where id = %L', th), '0');
  perform pg_temp.ng('S15zh ふつうの出品者も送れない', solo, 'authenticated', format('select public.send_message(%L, %L)', th, 'こんにちは'), 'unavailable');
  perform pg_temp.eq('S15zi 審査中の店も読めない', pend, 'authenticated', format('select count(*)::text from public.threads where id = %L', th), '0');
  perform pg_temp.eq('S15zj 店はふつうの出品者の会話を読めない', app1, 'authenticated',
    format('select count(*)::text from public.threads where seller_id = %L', solo), '0');
  -- 会話を開く（購入者は今までどおり open_thread。受付はキャラのプロフィールで店が替える）
  perform pg_temp.ok('S15zj2 店はキャストの受付を止められる（既定は ON。0046）', app1, 'authenticated', format('update public.profiles set accept_messages = false where id = %L', c2));
  perform pg_temp.ng('S15zk キャラが受付を止めていて取引も無ければ、購入者は新しく開けない', b1, 'authenticated', format('select public.open_thread(%L)', c2), 'messages_closed');
  perform pg_temp.ok('S15zl 店はキャラのメッセージの受付を替えられる', app1, 'authenticated', format('update public.profiles set accept_messages = true where id = %L', c2));
  perform pg_temp.ok('S15zm 受付を始めたキャラとは、購入者が会話を開ける', b1, 'authenticated', format('select public.open_thread(%L)', c2));
  perform pg_temp.eq('S15zn よその店はキャラの受付を替えられない（行が見つからない）', other, 'authenticated',
    format('with u as (update public.profiles set accept_messages = false where id = %L returning 1) select count(*)::text from u', c2), '0');
  perform pg_temp.eq('S15zo 店はキャラとして、注文のある購入者との会話を開ける（ある会話を返す）', app1, 'authenticated',
    format('select public.shop_open_thread(%L, %L)::text', c1, bb), th::text);
  perform pg_temp.ng('S15zp 注文の無い購入者とは、店から会話を始めない', app1, 'authenticated', format('select public.shop_open_thread(%L, %L)', c1, pg_temp.nb()), 'unavailable');
  perform pg_temp.ng('S15zq よその店のキャラとしては開けない', app1, 'authenticated', format('select public.shop_open_thread(%L, %L)', oc1, bb), 'not_allowed');
  perform pg_temp.ng('S15zr ふつうの出品者は使えない', solo, 'authenticated', format('select public.shop_open_thread(%L, %L)', c1, bb), 'not_allowed');
  -- 個人の出品者とは今までどおり
  perform pg_temp.ok('S15zs 個人の出品者とは今までどおり会話を開ける', b1, 'authenticated', format('select public.open_thread(%L)', solo));
  th2 := (select id from public.threads where seller_id = solo and buyer_id = b1);
  perform pg_temp.ok('S15zt 個人の出品者へは今までどおり送れる', b1, 'authenticated', format('select public.send_message(%L, %L)', th2, 'こんにちは'));
  perform pg_temp.eq('S15zu 個人の出品者は今までどおり読める（自分の側は本人）', solo, 'authenticated',
    format('select as_id::text || %L || coalesce(as_name, %L) || %L || unread::text from public.my_threads() where thread_id = %L', '/', '-', '/', th2), solo::text || '/-/1');
  -- フォロー: 店は自分のキャラをフォローできない（よその店・購入者はできる）
  perform pg_temp.ng('S15zv 店は自分のキャラをフォローできない', app1, 'authenticated', format('insert into public.follows (seller_id) values (%L)', c1), 'row-level security');
  perform pg_temp.ok('S15zw よその店はフォローできる', other, 'authenticated', format('insert into public.follows (seller_id) values (%L)', c1));
  -- キャラあてのお知らせのメールは、店舗のアカウントのアドレスへ
  em := (select email from auth.users where id = app1);
  update public.notifications set mailed_at = now() where mailed_at is null;
  perform public.notify(c1, 'order', '試験の注文', '本文', '/orders');
  perform pg_temp.eq('S15zx キャラあてのお知らせのメールは、店舗のアドレスへ', null, 'service_role',
    format('select count(*)::text from public.claim_mail_batch(200) where user_id = %L and email = %L and title = %L', c1, em, '試験の注文'), '1');

  -- 再点検（#49）: 一括の申請・退会・ロールの変更・利用停止のキャラ -----------------------------------------------------
  perform pg_temp.eq('S16 一括の申請に、申請の時の店名と振込先の名義を残す', null, 'postgres',
    format('select shop_name || %L || shop_payee_name from public.payouts where id = %L', '/', pid), 'テスト店/テストテン');
  -- 本人確認済みの店も、request_payout で店の残高だけを申請できない（キャラのマイナスを飛ばさない）
  ks := pg_temp.mkuser('かくにんずみのみせ', 'seller');
  perform pg_temp.run(ks, 'authenticated', pg_temp.apply());
  perform pg_temp.run(null, 'service_role', pg_temp.adm_sql('admin_approve_shop', adm::text, ks::text));
  kc := pg_temp.mkcast(ks, 'かくにんきゃら');
  insert into public.ledger_entries (user_id, kind, amount, note) values (ks, 'adjustment', 10000, '試験'), (kc, 'adjustment', -3000, '試験');
  perform pg_temp.run(ks, 'authenticated',
    format('insert into public.bank_accounts (bank_name, branch_name, account_type, account_number, holder_kana) values (%L, %L, %L, %L, %L)',
      'テスト銀行', '本店', 'ordinary', '7654321', 'テストテン'));
  perform pg_temp.ng('S16b 本人確認済みの承認済みの店も request_payout は使えない（一括の申請だけ）', ks, 'authenticated', 'select public.request_payout(10000)', 'not_allowed');
  perform pg_temp.eq('S16c 断ったので申請は無い', null, 'postgres', format('select count(*)::text from public.payouts where user_id = %L', ks), '0');
  perform pg_temp.ng('S16d 一括の申請は、キャラのマイナスを引いた 7,000 より多くは申請できない', ks, 'authenticated', 'select public.shop_request_payout(7001)', 'over_balance');
  -- 利用停止のキャラの注文は、店も取り消せない（発送と同じ）
  ok1 := pg_temp.buy(pg_temp.cast_listing(ks, kc));
  update public.profiles set status = 'suspended' where id = kc;
  perform pg_temp.ng('S16e 利用停止のキャラの注文は、店も取り消せない', ks, 'authenticated',
    format('select public.seller_cancel_order_shown(%L, %L, %L::jsonb)', ok1, '在庫切れ', pg_temp.shown(ok1)), 'bad_state');
  perform pg_temp.eq('S16f 注文はそのまま', null, 'postgres', format('select status from public.orders where id = %L', ok1), 'paid');
  update public.profiles set status = 'active' where id = kc;
  perform pg_temp.ok('S16g 利用中に戻れば取り消せる', ks, 'authenticated',
    format('select public.seller_cancel_order_shown(%L, %L, %L::jsonb)', ok1, '在庫切れ', pg_temp.shown(ok1)));
  -- 承認済みの店は、購入者へロールを替えられない（キャラの注文と入金を扱えなくなるため）
  perform pg_temp.ng('S16h 承認済みの店は、購入者へのロールの変更を申し込めない', other, 'authenticated',
    format('select public.request_role_change(%L)', '購入だけにしたい'), 'shop_role');
  perform pg_temp.eq('S16i 申込みは残らない', null, 'postgres', format('select count(*)::text from public.role_change_requests where user_id = %L', other), '0');
  -- 店は、キャラの取引中の注文・残高があると退会できない
  ws := pg_temp.mkuser('たいかいのみせ', 'seller', 'unsubmitted');
  perform pg_temp.run(ws, 'authenticated', pg_temp.apply());
  perform pg_temp.run(null, 'service_role', pg_temp.adm_sql('admin_approve_shop', adm::text, ws::text));
  wc := pg_temp.mkcast(ws, 'たいかいきゃら');
  perform pg_temp.buy(pg_temp.cast_listing(ws, wc));
  perform pg_temp.ng('S16j 店は、キャラの取引中の注文があると退会できない', null, 'postgres',
    format('select public.withdraw_internal(%L, null, %L, false)::text', ws, '試験'), 'open_orders');
  perform pg_temp.ng('S16k 運営の強制の退会でも同じ', null, 'postgres',
    format('select public.withdraw_internal(%L, %L, %L, true)::text', ws, adm, '試験'), 'open_orders');
  ws2 := pg_temp.mkuser('たいかいのみせに', 'seller', 'unsubmitted');
  perform pg_temp.run(ws2, 'authenticated', pg_temp.apply());
  perform pg_temp.run(null, 'service_role', pg_temp.adm_sql('admin_approve_shop', adm::text, ws2::text));
  wc2 := pg_temp.mkcast(ws2, 'たいかいきゃらに');
  insert into public.ledger_entries (user_id, kind, amount, note) values (wc2, 'adjustment', 500, '試験');
  perform pg_temp.ng('S16l 店は、キャラに売上の残高があると退会できない', null, 'postgres',
    format('select public.withdraw_internal(%L, null, %L, false)::text', ws2, '試験'), 'balance_left');
  perform pg_temp.eq('S16m 退会の前は、キャラのプロフィールは人前に出る', null, 'anon', format('select count(*)::text from public.profiles where id = %L', wc2), '1');
  perform pg_temp.ok('S16n 運営の強制の退会なら退会できる（残高は運営が扱う）', null, 'postgres',
    format('select public.withdraw_internal(%L, %L, %L, true)::text', ws2, adm, '試験'));
  perform pg_temp.eq('S16o 退会した店のキャラのプロフィールは、匿名にも購入者にも出さない', null, 'postgres',
    format('select %L || %L || %L', pg_temp.val(null, 'anon', format('select count(*)::text from public.profiles where id = %L', wc2)), '/',
      pg_temp.val(b1, 'authenticated', format('select count(*)::text from public.profiles where id = %L', wc2))), '0/0');

  -- 取り消した店 ---------------------------------------------------------------------------
  perform pg_temp.ok('S14 運営が店を取り消す', null, 'service_role', pg_temp.adm_sql('admin_revoke_shop', adm::text, app1::text, '規約違反'));
  perform pg_temp.eq('S14b 取り消した店はキャラの注文を読めない', app1, 'authenticated', format('select count(*)::text from public.orders where id = %L', o2), '0');
  perform pg_temp.ng('S14c 発送の準備もできない', app1, 'authenticated', format('select public.prepare_order(%L)', o2), 'bad_state');
  perform pg_temp.ng('S14d 取り消しもできない', app1, 'authenticated',
    format('select public.seller_cancel_order_shown(%L, %L, %L::jsonb)', o2, '在庫切れ', pg_temp.shown(o2)), 'bad_state');
  perform pg_temp.ng('S14e 一括の入金も使えない', app1, 'authenticated', 'select public.shop_request_payout(1000)', 'not_allowed');
  perform pg_temp.eq('S14f 取り消した店のキャラの率は個人の率', null, 'service_role', format('select (public.seller_fee_rate(%L) = 0.15)::text', c1), 'true');
  perform pg_temp.eq('S14g よその店のキャラは今までどおり店の率', null, 'service_role', format('select (public.seller_fee_rate(%L) = 0.10)::text', oc1), 'true');
  -- 取り消した店は、キャラの会話・お知らせを読めず、送れない。購入者からも送れない（誰も読めないので）。メールも送らない
  perform pg_temp.eq('S14h 取り消した店はキャラの会話を読めない', app1, 'authenticated',
    format('select (select count(*) from public.threads where id = %L)::text || %L || (select count(*) from public.messages where thread_id = %L)::text', th, '/', th), '0/0');
  perform pg_temp.ng('S14i 取り消した店はキャラとして送れない', app1, 'authenticated', format('select public.send_message(%L, %L)', th, 'こんにちは'), 'unavailable');
  perform pg_temp.ng('S14j 購入者からも送れない（誰も読めない）', bb, 'authenticated', format('select public.send_message(%L, %L)', th, 'こんにちは'), 'unavailable');
  perform pg_temp.eq('S14k 取り消した店はキャラあてのお知らせを読めない', app1, 'authenticated',
    format('select count(*)::text from public.notifications where user_id = %L', c1), '0');
  perform pg_temp.ng('S14l 取り消した店は会話を開けない', app1, 'authenticated', format('select public.shop_open_thread(%L, %L)', c1, bb), 'not_allowed');
  update public.notifications set mailed_at = now() where mailed_at is null;
  perform public.notify(c1, 'order', '試験の注文その2', '本文', '/orders');
  perform public.notify(oc1, 'order', '試験の注文その3', '本文', '/orders');
  perform pg_temp.eq('S14m 取り消した店のキャラあてには、店にもキャラのアドレスにもメールを送らない', null, 'service_role',
    format('select count(*)::text from public.claim_mail_batch(200) where user_id = %L', c1), '0');
  update public.notifications set mailed_at = null where user_id = oc1 and title = '試験の注文その3';
  perform pg_temp.eq('S14n よその店のキャラあては今までどおり店のアドレスへ', null, 'service_role',
    format('select count(*)::text from public.claim_mail_batch(200) where user_id = %L and email = %L', oc1, (select email from auth.users where id = other)), '1');
  -- 取り消した店のキャラのプロフィールは人前に出さない（seller_is_public と同じ。よその店のキャラは今までどおり）
  perform pg_temp.eq('S14o 取り消した店のキャラのプロフィールは匿名に見えない', null, 'anon', format('select count(*)::text from public.profiles where id = %L', c1), '0');
  perform pg_temp.eq('S14p 購入者にも見えない', b1, 'authenticated', format('select count(*)::text from public.profiles where id = %L', c1), '0');
  perform pg_temp.eq('S14q 取り消した店のキャラは止めの対象（出品・つぶやき・カートを断る）', null, 'postgres', format('select public.shop_cast_held(%L)::text', c1), 'true');
  perform pg_temp.eq('S14r よその店のキャラは今までどおり見える', null, 'anon', format('select count(*)::text from public.profiles where id = %L', oc1), '1');
  perform pg_temp.eq('S14s 個人の出品者も今までどおり', null, 'anon', format('select count(*)::text from public.profiles where id = %L', solo), '1');
end $t$;
