-- 37 店舗の発送の連絡（追跡番号なし）・店舗の登録の項目・キャストのメッセージの受付（0046）
-- 決まり（2026-12-30 先方の依頼）:
--   ・追跡番号なしで発送を連絡できるのは、承認済みの店舗が自分の店のキャストの注文を発送するときだけ（tracking_no は null）
--     ふつうの出品者・運営のキャラ・店舗のアカウント自身の注文・よその店・取り消した店は、今までどおり断る。形の違う番号は店舗でも断る
--   ・代理配送の到着は、追跡番号が無ければ「一緒に発送を連絡した物」だけをまとめる（別々の荷物を取り違えない）
--   ・店舗の登録に代表者名・振込先の名義は要らない（新しい店は空文字）。申し込み直しが空なら、前の値を残す
--   ・キャストのメッセージの受付は、作ったときに ON
create function pg_temp.apply(p_rep text default '', p_payee text default '') returns text language sql as $f$
  select format('select public.shop_apply(%L, %L, %L, %L, %L, %L)', 'テスト店', p_rep, '東京都千代田区1-1', '0312345678', 'shop@example.test', p_payee);
$f$;
create function pg_temp.adm_sql(p_fn text, variadic p_args text[]) returns text language sql as $f$
  select format('select public.%s(%s)', p_fn, array_to_string(array(select quote_nullable(a) from unnest(p_args) a), ', '));
$f$;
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
  if r <> 'ok' then raise exception 'キャストを作れません: %', r; end if;
  return v;
end $f$;
create function pg_temp.ins_listing(p_seller uuid, p_status text default 'published') returns text language sql as $f$
  select format('insert into public.listings (seller_id, title, description, category, worn_days, price, image_paths, status) values (%L, %L, %L, %L, 2, 3000, array[%L], %L) returning id',
    p_seller, 'キャストの商品', '説明です', 'panty', p_seller::text || '/' || gen_random_uuid()::text || '.webp', p_status);
$f$;
create function pg_temp.co2(p_buyer uuid, p_items jsonb, p_addr jsonb default null) returns text language sql as $f$
  select pg_temp.val(null, 'service_role', format('select public.create_checkout(%L, %L::jsonb, %L, %L::jsonb)::text',
    p_buyer, p_items, 'mock', coalesce(p_addr, pg_temp.addr())));
$f$;
create function pg_temp.an(p_listing uuid) returns jsonb language sql as $f$
  select jsonb_build_object('listing_id', p_listing, 'options', '{"anonymous":true}'::jsonb, 'ship', 'letterpack_light', 'ship_fee', 860);
$f$;
create function pg_temp.it(p_listing uuid) returns jsonb language sql as $f$
  select jsonb_build_object('listing_id', p_listing, 'options', '{}'::jsonb, 'ship', 'letterpack_light', 'ship_fee', 430);
$f$;
create function pg_temp.pay(p_group uuid) returns text language sql as $f$
  select pg_temp.val(null, 'service_role', format('select public.mark_group_paid(%L, %L, %s)', p_group, 'mock:' || p_group::text,
    (select sum(total) from public.orders where group_id = p_group)));
$f$;
create function pg_temp.oid(r text, i integer) returns uuid language sql as $f$
  select (r::jsonb -> 'order_ids' ->> i)::uuid;
$f$;
create function pg_temp.gid(r text) returns uuid language sql as $f$
  select (r::jsonb ->> 'group_id')::uuid;
$f$;
create function pg_temp.arr(p_admin uuid, p_order uuid, p_note text default '') returns text language sql as $f$
  select pg_temp.val(null, 'service_role', format('select public.admin_proxy_arrived(%L, %L, %L)::text', p_admin, p_order, p_note));
$f$;
create function pg_temp.rs(p_admin uuid, p_order uuid, p_carrier text default 'japanpost', p_tracking text default 'RS-0001') returns text language sql as $f$
  select pg_temp.val(null, 'service_role', format('select public.admin_proxy_reship(%L, %L, %L, %L)::text', p_admin, p_order, p_carrier, p_tracking));
$f$;
-- 商品を1つ公開して id を返す
create function pg_temp.pub(p_as uuid, p_seller uuid) returns uuid language plpgsql as $f$
declare v text := pg_temp.val(p_as, 'authenticated', pg_temp.ins_listing(p_seller));
begin
  if v like 'ERR %' then raise exception '出品できません: %', v; end if;
  return v::uuid;
end $f$;
-- 買って入金まで済ませ、注文の id を返す（同じ回の物は1つの箱）
create function pg_temp.buy(p_items jsonb) returns uuid[] language plpgsql as $f$
declare r text; p text;
begin
  r := pg_temp.co2(pg_temp.mkuser('かう' || substr(md5(random()::text), 1, 6), 'buyer'), p_items);
  if r like 'ERR %' then raise exception '買えません: %', r; end if;
  p := pg_temp.pay(pg_temp.gid(r));
  if p <> 'paid' then raise exception '入金できません: %', p; end if;
  return array(select x::uuid from jsonb_array_elements_text(r::jsonb -> 'order_ids') with ordinality t(x, n) order by n);
end $f$;
create function pg_temp.ship(p_order uuid, p_tracking text default '', p_carrier text default 'japanpost') returns text language sql as $f$
  select format('select public.ship_order(%L, %L, %L)', p_order, p_carrier, p_tracking);
$f$;
create function pg_temp.shipbox(p_order uuid, p_tracking text default '') returns text language sql as $f$
  select format('select public.ship_shipment(%L, %L, %L)::text', p_order, 'japanpost', p_tracking);
$f$;
create function pg_temp.st(p_order uuid) returns text language sql as $f$
  select status || '/' || coalesce(carrier, '-') || '/' || coalesce(tracking_no, 'null') from public.orders where id = p_order;
$f$;
-- その注文の、発送のシステムメッセージ
create function pg_temp.msg(p_order uuid) returns text language sql as $f$
  select string_agg(m.body, '|') from public.messages m where m.order_id = p_order and m.body like '発送完了しました%';
$f$;

do $t$
declare
  adm uuid; shop uuid; other uuid; solo uuid; chara uuid; direct uuid;
  c1 uuid; oc uuid; o uuid; o2 uuid; b uuid[]; v text;
begin
  update public.site_settings set mail_order = true where id;
  adm := pg_temp.mkuser('運営', 'buyer');
  insert into public.admin_users (user_id) values (adm);
  shop := pg_temp.mkuser('みせいち', 'seller');
  other := pg_temp.mkuser('よそのみせ', 'seller');
  solo := pg_temp.mkuser('こじん', 'seller');
  chara := pg_temp.mkuser('うんえいきゃら', 'seller');
  insert into public.character_accounts (user_id, note, marked_by) values (chara, '', adm);

  -- 店舗の登録 -----------------------------------------------------------------------------
  perform pg_temp.ok('E01 代表者名と名義が空でも申し込める', shop, 'authenticated', pg_temp.apply());
  perform pg_temp.eq('E01b 空文字で残る', null, 'postgres', format('select rep_name || %L || payee_name from public.shops where user_id = %L', '/', shop), '/');
  perform pg_temp.ok('E01c 値を入れた申込み（古い画面）も通る', other, 'authenticated', pg_temp.apply('代表 太郎', 'テストテン'));
  perform pg_temp.ng('E01d 店名は今までどおり必須', solo, 'authenticated',
    format('select public.shop_apply(%L, %L, %L, %L, %L, %L)', '', '', '東京都', '0312345678', 'a@example.test', ''), 'bad_request');
  perform pg_temp.ng('E01e 長すぎる代表者名は断る', solo, 'authenticated', pg_temp.apply(repeat('あ', 41)), 'bad_request');
  perform pg_temp.run(null, 'service_role', pg_temp.adm_sql('admin_reject_shop', adm::text, other::text, '試験'));
  perform pg_temp.ok('E02 却下のあと、空で申し込み直せる', other, 'authenticated', pg_temp.apply());
  perform pg_temp.eq('E02b 前に入れた代表者名と名義は消えない', null, 'postgres',
    format('select rep_name || %L || payee_name from public.shops where user_id = %L', '/', other), '代表 太郎/テストテン');
  perform pg_temp.ok('E03 承認する', null, 'service_role', pg_temp.adm_sql('admin_approve_shop', adm::text, shop::text));
  perform pg_temp.ok('E03b 承認する（よその店）', null, 'service_role', pg_temp.adm_sql('admin_approve_shop', adm::text, other::text));
  perform pg_temp.eq('E03c 承認のお知らせは「キャスト」', null, 'postgres',
    format('select body from public.notifications where user_id = %L and title like %L', shop, '%承認されました'), '店舗の管理画面から、キャストを登録できます。');
  direct := pg_temp.mkuser('ちょくせつ', 'seller', 'unsubmitted');
  perform pg_temp.ok('E04 運営は、代表者名と名義なしで店を作れる', null, 'service_role',
    format('select public.admin_create_shop(%L, %L, %L::jsonb, 5)', adm, direct,
      '{"name":"直の店","address":"東京都港区1-1","phone":"0300000000","email":"d@example.test"}'));
  perform pg_temp.eq('E04b 空文字で残る', null, 'postgres', format('select rep_name || %L || payee_name || %L || status from public.shops where user_id = %L', '/', '/', direct), '//approved');
  perform pg_temp.ok('E04c 運営はあとから代表者名を入れられる', null, 'service_role',
    format('select public.admin_update_shop(%L, %L, %L::jsonb)', adm, direct, '{"rep_name":"代表 花子"}'));
  perform pg_temp.eq('E04d ほかの値は変わらない', null, 'postgres', format('select rep_name || %L || payee_name || %L || name from public.shops where user_id = %L', '/', '/', direct), '代表 花子//直の店');

  -- キャストのメッセージの受付 -----------------------------------------------------------------
  c1 := pg_temp.mkcast(shop, 'きゃすといち');
  oc := pg_temp.mkcast(other, 'よそのきゃすと');
  perform pg_temp.eq('E05 キャストは作ったときからメッセージを受け付ける', null, 'postgres', format('select accept_messages::text from public.profiles where id = %L', c1), 'true');

  -- 発送の連絡（追跡番号なし） -------------------------------------------------------------------
  o := (pg_temp.buy(jsonb_build_array(pg_temp.it(pg_temp.pub(shop, c1)))))[1];
  perform pg_temp.ng('E06 よその店は、追跡番号なしで発送できない', other, 'authenticated', pg_temp.ship(o), 'bad_tracking');
  perform pg_temp.ng('E06b よその店は、追跡番号を入れても発送できない', other, 'authenticated', pg_temp.ship(o, 'ABCD-1234'), 'bad_state');
  perform pg_temp.ng('E06c ふつうの出品者も、人の注文は発送できない', solo, 'authenticated', pg_temp.ship(o), 'bad_tracking');
  perform pg_temp.ng('E06d 匿名は使えない', null, 'anon', pg_temp.ship(o), 'permission denied');
  perform pg_temp.ng('E06e 形の違う番号は店舗でも断る', shop, 'authenticated', pg_temp.ship(o, 'ab'), 'bad_tracking');
  perform pg_temp.ng('E06f 配送会社が無ければ店舗でも断る', shop, 'authenticated', format('select public.ship_order(%L, null, %L)', o, ''), 'bad_tracking');
  perform pg_temp.ng('E06g 追跡番号なしの判定の関数は画面から呼べない', shop, 'authenticated', format('select public.ship_tracking_optional(%L)', c1), 'permission denied');
  perform pg_temp.ok('E07 店舗は、自分のキャストの注文を追跡番号なしで発送できる', shop, 'authenticated', pg_temp.ship(o));
  perform pg_temp.eq('E07b 追跡番号は null', null, 'postgres', format('select pg_temp.st(%L)', o), 'shipped/japanpost/null');
  v := pg_temp.msg(o);
  perform pg_temp.chk('E07c 購入者へのメッセージに空の「追跡番号：」が出ない', v like '%日本郵便　追跡番号は出品した店舗が管理しています%' and position('追跡番号：' in v) = 0, v);
  perform pg_temp.eq('E07d 購入者にお知らせが届く', null, 'postgres',
    format('select count(*)::text from public.notifications n join public.orders o on o.buyer_id = n.user_id where o.id = %L and n.title = %L', o, '商品が発送されました'), '1');
  perform pg_temp.eq('E07e 店舗の操作の記録が残る', null, 'postgres',
    format('select count(*)::text from public.audit_logs where action = %L and actor_id = %L and target_id = %L', 'shop.order_ship', shop, o::text), '1');

  o := (pg_temp.buy(jsonb_build_array(pg_temp.it(pg_temp.pub(shop, c1)))))[1];
  perform pg_temp.ok('E08 店舗が追跡番号を入れたら、今までどおり残る', shop, 'authenticated', pg_temp.ship(o, 'shop-0001'));
  perform pg_temp.eq('E08b 大文字で残る', null, 'postgres', format('select pg_temp.st(%L)', o), 'shipped/japanpost/SHOP-0001');
  perform pg_temp.chk('E08c メッセージに追跡番号が出る', pg_temp.msg(o) like '%追跡番号：SHOP-0001%', pg_temp.msg(o));

  -- 箱でまとめて
  b := pg_temp.buy(jsonb_build_array(pg_temp.it(pg_temp.pub(shop, c1)), pg_temp.it(pg_temp.pub(shop, c1))));
  perform pg_temp.ng('E09 よその店は、箱も追跡番号なしで発送できない', other, 'authenticated', pg_temp.shipbox(b[1]), 'bad_tracking');
  perform pg_temp.eq('E09b 店舗は、箱の2件をまとめて追跡番号なしで発送できる', shop, 'authenticated', pg_temp.shipbox(b[1]), '2');
  perform pg_temp.eq('E09c 2件とも発送済み・追跡番号は null', null, 'postgres', format('select pg_temp.st(%L) || %L || pg_temp.st(%L)', b[1], ' ', b[2]), 'shipped/japanpost/null shipped/japanpost/null');

  -- ふつうの出品者・運営のキャラ・店舗のアカウント自身の注文は、追跡番号が要る
  b := pg_temp.buy(jsonb_build_array(pg_temp.it(pg_temp.pub(solo, solo))));
  perform pg_temp.ng('E10 ふつうの出品者は追跡番号が要る', solo, 'authenticated', pg_temp.ship(b[1]), 'bad_tracking');
  perform pg_temp.ng('E10b 箱でも要る', solo, 'authenticated', pg_temp.shipbox(b[1]), 'bad_tracking');
  perform pg_temp.ok('E10c 入れれば発送できる', solo, 'authenticated', pg_temp.ship(b[1], 'SOLO-0001'));
  b := pg_temp.buy(jsonb_build_array(pg_temp.it(pg_temp.pub(chara, chara))));
  perform pg_temp.ng('E11 運営のキャラは追跡番号が要る', chara, 'authenticated', pg_temp.ship(b[1]), 'bad_tracking');
  b := pg_temp.buy(jsonb_build_array(pg_temp.it(pg_temp.pub(shop, shop))));
  perform pg_temp.ng('E12 店舗のアカウント自身の注文（キャストの物でない）は追跡番号が要る', shop, 'authenticated', pg_temp.ship(b[1]), 'bad_tracking');

  -- 代理配送: 別々に連絡した荷物は、1つずつ到着にする ------------------------------------------------------
  b := pg_temp.buy(jsonb_build_array(pg_temp.an(pg_temp.pub(shop, c1)), pg_temp.an(pg_temp.pub(shop, c1))));
  perform pg_temp.ok('E13 代理配送の1件目を追跡番号なしで発送', shop, 'authenticated', pg_temp.ship(b[1]));
  v := pg_temp.msg(b[1]);
  perform pg_temp.chk('E13b メッセージは代理配送の案内だけ（店舗へ聞く案内と、空の番号は出さない）',
    v like '%日本郵便　代理配送のため%' and position('店舗が管理' in v) = 0 and position('追跡番号：' in v) = 0, v);
  perform pg_temp.ok('E13c 2件目を別に発送', shop, 'authenticated', pg_temp.ship(b[2]));
  -- 試験は1つのトランザクションなので now() が同じ。別の時に連絡した形にする
  update public.orders set shipped_at = shipped_at + interval '1 minute' where id = b[2];
  v := pg_temp.arr(adm, b[1]);
  perform pg_temp.chk('E13d 別々に発送した荷物は、届いた方だけ到着になる',
    v not like 'ERR %' and (v::jsonb ->> 'count') = '1' and not exists (select 1 from public.proxy_reships p where p.order_id = b[2] and p.arrived_at is not null), v);
  v := pg_temp.rs(adm, b[1], 'yamato', 'RS-0001');
  perform pg_temp.chk('E13e 到着した方だけ再発送できる', v not like 'ERR %' and (v::jsonb ->> 'count') = '1', v);
  v := pg_temp.rs(adm, b[2], 'yamato', 'RS-0002');
  perform pg_temp.chk('E13f 未着の方はまだ再発送できない', v like 'ERR %not_arrived%', v);
  v := pg_temp.arr(adm, b[2]);
  perform pg_temp.chk('E13g 2つ目もあとから到着を登録できる', v not like 'ERR %' and (v::jsonb ->> 'count') = '1', v);
  v := pg_temp.rs(adm, b[2], 'yamato', 'RS-0002');
  perform pg_temp.chk('E13h 2つ目も再発送できる', v not like 'ERR %' and (v::jsonb ->> 'count') = '1', v);

  -- まとめて連絡した荷物は、1つの荷物として到着・再発送できる
  b := pg_temp.buy(jsonb_build_array(pg_temp.an(pg_temp.pub(shop, c1)), pg_temp.an(pg_temp.pub(shop, c1))));
  perform pg_temp.eq('E14 代理配送の箱をまとめて追跡番号なしで発送', shop, 'authenticated', pg_temp.shipbox(b[1]), '2');
  v := pg_temp.arr(adm, b[2]);
  perform pg_temp.chk('E14b まとめて到着になる', v not like 'ERR %' and (v::jsonb ->> 'count') = '2', v);
  v := pg_temp.rs(adm, b[1], 'yamato', 'RS-0003');
  perform pg_temp.chk('E14c まとめて再発送できる', v not like 'ERR %' and (v::jsonb ->> 'count') = '2', v);

  -- 取り消した店 -----------------------------------------------------------------------------
  b := pg_temp.buy(jsonb_build_array(pg_temp.it(pg_temp.pub(other, oc))));
  perform pg_temp.run(null, 'service_role', pg_temp.adm_sql('admin_revoke_shop', adm::text, other::text, '試験'));
  perform pg_temp.ng('E15 取り消した店は、追跡番号なしで発送できない', other, 'authenticated', pg_temp.ship(b[1]), 'bad_tracking');
  perform pg_temp.eq('E15b 注文は入金済みのまま', null, 'postgres', format('select status from public.orders where id = %L', b[1]), 'paid');
end $t$;
