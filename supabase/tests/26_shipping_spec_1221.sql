-- 26 配送仕様書 1221（0035）: 4通りの決済額・販売者への入金・まとめて送る・選べる配送方法・箱の料金を移すとき
-- 先方の配送仕様書（2026-12-21 改訂。商品代金 4,000円・1個口の例）:
--   決済額  着払い 4,000／レターパックライト 4,430／代理配送＋着払い 4,600／代理配送＋ライト 5,460（4,000＋600＋430×2）
--   入金額  手数料は商品代金だけ。足すのは販売者が使うライト1枚分（430）だけ
--           10% の例: 3,600／4,030／3,600／4,030（送料を払ったあとはどれも 3,600）。15% の例: 3,400／3,830
--   同梱    4,000円×2点を代理配送＋ライト → 購入者 9,460・入金 8,000−800＋430＝7,630
-- 親が決めた作り（2026-12-21）: レターパックプラスは選べない。郵便局留めはライトだけ。クール便は代理配送・郵便局留めと一緒に選べない。
--   「代理配送のみ」の商品は代理配送に決まる。送料のうち運営の分（430）は orders.shipping_fee_operator。
--   画面に出した送料（"ship_fee"）が DB の額と違えば止める。送らない前の画面は、代理配送で送料のかかる箱だけ止める
-- 手数料の率は、作業役 C の seller_fee_rate が入るまで全体の率（site_settings.fee_rate）で試す
create function pg_temp.co2(p_buyer uuid, p_items jsonb, p_addr jsonb default null, p_method text default 'mock') returns text language sql as $f$
  select pg_temp.val(null, 'service_role', format('select public.create_checkout(%L, %L::jsonb, %L, %L::jsonb)::text',
    p_buyer, p_items, p_method, coalesce(p_addr, pg_temp.addr())));
$f$;
-- 買う物1つ。p_fee は画面に出した箱の送料（null なら送らない = 前の画面）
create function pg_temp.it(p_listing uuid, p_ship text, p_fee integer default null, p_opts jsonb default '{}'::jsonb) returns jsonb language sql as $f$
  select jsonb_build_object('listing_id', p_listing, 'options', p_opts)
         || case when p_ship is null then '{}'::jsonb else jsonb_build_object('ship', p_ship) end
         || case when p_fee is null then '{}'::jsonb else jsonb_build_object('ship_fee', p_fee) end;
$f$;
-- 代理配送で買う物1つ
create function pg_temp.an(p_listing uuid, p_ship text, p_fee integer default null) returns jsonb language sql as $f$
  select pg_temp.it(p_listing, p_ship, p_fee, '{"anonymous":true}'::jsonb);
$f$;
create function pg_temp.po() returns jsonb language sql as $f$
  select jsonb_build_object('delivery', 'post_office', 'post_office', '試験郵便局', 'name', '試験 花子',
    'postal', '1600023', 'prefecture', '東京都', 'address1', '新宿区試験町9-9-9', 'address2', '', 'phone', '');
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
create function pg_temp.money(p_order uuid) returns text language sql as $f$
  select format('anon %s ship %s op %s total %s fee %s net %s %s %s', o.anonymous_fee, o.shipping_fee, o.shipping_fee_operator,
                o.total, o.fee, o.seller_net, o.anonymous, o.status)
  from public.orders o where o.id = p_order;
$f$;
-- 1件の注文の額が期待どおりか（代理配送料・送料・運営の分・合計・手数料・売上）
create function pg_temp.is_money(p_order uuid, p_anon integer, p_ship integer, p_op integer, p_total integer, p_fee integer, p_net integer)
returns boolean language sql as $f$
  select o.anonymous_fee = p_anon and o.shipping_fee = p_ship and o.shipping_fee_operator = p_op and o.total = p_total
         and o.fee = p_fee and o.seller_net = p_net
  from public.orders o where o.id = p_order;
$f$;
-- 新しい買い手（支払い待ちは1人3件までなので、購入ごとに別の人にする）
create function pg_temp.nb() returns uuid language sql as $f$
  select pg_temp.mkuser('かう' || substr(md5(random()::text), 1, 6), 'buyer');
$f$;
create function pg_temp.fee_month(p_admin uuid) returns integer language sql as $f$
  select (pg_temp.val(null, 'service_role', format('select public.admin_dashboard(%L) ->> %L', p_admin, 'fee_month')))::integer;
$f$;

do $t$
declare
  adm uuid; s1 uuid; s2 uuid; b1 uuid; b2 uuid; b3 uuid; b4 uuid; b5 uuid; b6 uuid;
  l1 uuid; l2 uuid; l3 uuid; l4 uuid; l5 uuid; l6 uuid; l7 uuid; l8 uuid; l9 uuid; l10 uuid; l11 uuid; l12 uuid;
  l13 uuid; l14 uuid; l15 uuid; l16 uuid; l17 uuid; l18 uuid; l19 uuid;
  lc uuid; lca uuid; lonly uuid; lold uuid;
  r text; g uuid; oa uuid; ob uuid; v_sum integer; v_before integer; v_after integer; v_got text; m text;
begin
  -- 仕様書の例の値にする（試験の終わりに全部取り消される）
  update public.site_settings set anonymous_fee = 600, fee_rate = 0.10 where id;
  adm := pg_temp.mkuser('運営', 'buyer');
  insert into public.admin_users (user_id) values (adm);
  s1 := pg_temp.mkuser('みさき', 'seller');
  s2 := pg_temp.mkuser('ゆい', 'seller');
  b1 := pg_temp.mkuser('たろう', 'buyer');
  b2 := pg_temp.mkuser('じろう', 'buyer');
  b3 := pg_temp.mkuser('さぶろう', 'buyer');
  b4 := pg_temp.mkuser('しろう', 'buyer');
  b5 := pg_temp.mkuser('ごろう', 'buyer');
  b6 := pg_temp.mkuser('ろくろう', 'buyer');
  l1 := pg_temp.listing(s1, 'published', 'price = 4000'); l2 := pg_temp.listing(s1, 'published', 'price = 4000');
  l3 := pg_temp.listing(s1, 'published', 'price = 4000'); l4 := pg_temp.listing(s1, 'published', 'price = 4000');
  l5 := pg_temp.listing(s1, 'published', 'price = 4000'); l6 := pg_temp.listing(s1, 'published', 'price = 4000');
  l7 := pg_temp.listing(s1, 'published', 'price = 4000'); l8 := pg_temp.listing(s1, 'published', 'price = 4000');
  l9 := pg_temp.listing(s1, 'published', 'price = 4000'); l10 := pg_temp.listing(s1, 'published', 'price = 4000');
  l11 := pg_temp.listing(s1, 'published', 'price = 4000'); l12 := pg_temp.listing(s1, 'published', 'price = 4000');
  l13 := pg_temp.listing(s2, 'published', 'price = 4000'); l14 := pg_temp.listing(s1, 'published', 'price = 4000');
  l15 := pg_temp.listing(s1, 'published', 'price = 4000'); l16 := pg_temp.listing(s1, 'published', 'price = 4000');
  l17 := pg_temp.listing(s1, 'published', 'price = 4000'); l18 := pg_temp.listing(s1, 'published', 'price = 4000');
  l19 := pg_temp.listing(s1, 'published', 'price = 4000');
  lc := pg_temp.listing(s1, 'published', 'price = 4000, cool_shipping = true');
  -- 前の決まりで「匿名配送対応」を付けたクール便の商品（anonymous_ok は書き換えずに残っている）
  lca := pg_temp.listing(s1, 'published', 'price = 4000, cool_shipping = true, anonymous_ok = true');
  lonly := pg_temp.listing(s1, 'published', 'price = 4000');
  -- 前の決まりで「匿名配送対応」を付けていない商品（代理配送を選べるようになる）
  lold := pg_temp.listing(s2, 'published', 'price = 4000, anonymous_ok = false');

  -- 部品の値（画面の lib/shipping.ts と同じ。postcheck 43）---------------------------------------------------
  perform pg_temp.chk('S01 箱の送料: ライトは直接 430・代理配送 860（2枚）。着払いは 0',
    public.ship_box_fee('letterpack_light', false) = 430 and public.ship_box_fee('letterpack_light', true) = 860
      and public.ship_box_fee('yupack_cod', false) = 0 and public.ship_box_fee('yamato_cod', true) = 0, '');
  perform pg_temp.chk('S02 送料のうち運営の分: 代理配送のライトだけ 430',
    public.ship_operator_fee('letterpack_light', true) = 430 and public.ship_operator_fee('letterpack_light', false) = 0
      and public.ship_operator_fee('yupack_cod', true) = 0, '');
  perform pg_temp.chk('S03 レターパックプラスは新しい購入で選べない（古い注文の額 600 は残す）',
    not public.ship_method_offered('letterpack_plus') and public.ship_method_fee('letterpack_plus') = 600
      and not public.ship_method_allowed('letterpack_plus', false, false, false)
      and not public.ship_method_allowed('letterpack_plus', true, false, false)
      and not public.ship_method_allowed('letterpack_plus', false, true, false), '');
  perform pg_temp.chk('S04 代理配送の着払いを選べる（0030 の「匿名配送は着払いなし」をやめた）',
    public.ship_method_allowed('yupack_cod', false, true, false) and public.ship_method_allowed('yamato_cod', false, true, false)
      and public.ship_method_allowed('letterpack_light', false, true, false), '');
  perform pg_temp.chk('S05 郵便局留めはライトだけ（直接・代理配送）。着払いは選べない',
    public.ship_method_allowed('letterpack_light', true, false, false) and public.ship_method_allowed('letterpack_light', true, true, false)
      and not public.ship_method_allowed('yupack_cod', true, false, false) and not public.ship_method_allowed('yupack_cod', true, true, false)
      and not public.ship_method_allowed('yamato_cod', true, true, false), '');
  perform pg_temp.chk('S06 クール便の箱はクール ヤマトだけ。代理配送・郵便局留めとは一緒に選べない',
    public.ship_method_allowed('yamato_cool_cod', false, false, true) and not public.ship_method_allowed('yamato_cool_cod', false, true, true)
      and not public.ship_method_allowed('yamato_cool_cod', true, false, true) and not public.ship_method_allowed('letterpack_light', false, false, true)
      and not public.ship_method_allowed(null, false, true, true) and not public.ship_method_allowed('yamato_cool_cod', false, false, false), '');

  -- 01 購入者が払う金額（4通り）・02 販売者への入金（10%）------------------------------------------------------
  r := pg_temp.co2(pg_temp.nb(), jsonb_build_array(pg_temp.it(l1, 'yupack_cod', 0)));
  perform pg_temp.chk('P01 着払い: 決済額 4,000・入金 3,600（手数料 400）',
    r not like 'ERR %' and (r::jsonb ->> 'total')::integer = 4000 and pg_temp.is_money(pg_temp.oid(r, 0), 0, 0, 0, 4000, 400, 3600),
    r || ' ' || coalesce(pg_temp.money(pg_temp.oid(r, 0)), ''));
  r := pg_temp.co2(pg_temp.nb(), jsonb_build_array(pg_temp.it(l2, 'letterpack_light', 430)));
  perform pg_temp.chk('P02 レターパックライト: 決済額 4,430・入金 4,030（ライト1枚分 430 を足す。送料に手数料はかけない）',
    r not like 'ERR %' and (r::jsonb ->> 'total')::integer = 4430 and pg_temp.is_money(pg_temp.oid(r, 0), 0, 430, 0, 4430, 400, 4030),
    r || ' ' || coalesce(pg_temp.money(pg_temp.oid(r, 0)), ''));
  r := pg_temp.co2(pg_temp.nb(), jsonb_build_array(pg_temp.an(l3, 'yupack_cod', 0)));
  perform pg_temp.chk('P03 代理配送＋着払い: 決済額 4,600（代理配送料 600）・入金 3,600（出品者は運営へ着払いで送る）',
    r not like 'ERR %' and (r::jsonb ->> 'total')::integer = 4600 and pg_temp.is_money(pg_temp.oid(r, 0), 600, 0, 0, 4600, 400, 3600)
      and (select o.anonymous and o.ship_method = 'yupack_cod' from public.orders o where o.id = pg_temp.oid(r, 0)),
    r || ' ' || coalesce(pg_temp.money(pg_temp.oid(r, 0)), ''));
  r := pg_temp.co2(pg_temp.nb(), jsonb_build_array(pg_temp.an(l4, 'letterpack_light', 860)));
  perform pg_temp.chk('P04 代理配送＋ライト: 決済額 5,460（4,000＋600＋430×2）・送料 860 のうち運営の分 430・入金 4,030',
    r not like 'ERR %' and (r::jsonb ->> 'total')::integer = 5460 and pg_temp.is_money(pg_temp.oid(r, 0), 600, 860, 430, 5460, 400, 4030),
    r || ' ' || coalesce(pg_temp.money(pg_temp.oid(r, 0)), ''));
  perform pg_temp.chk('P05 4通りとも、送料を払ったあとの出品者の手取りは 3,600（入金 − 出品者の分の送料）',
    (select bool_and(o.seller_net - (o.shipping_fee - o.shipping_fee_operator) = 3600) from public.orders o
     where o.listing_id in (l1, l2, l3, l4)), '');
  -- 運営の受け取り（手数料 ＋ 代理配送料 ＋ 送料の運営の分）と出品者の売上（小計 ＋ 出品者の分の送料）
  v_before := pg_temp.fee_month(adm);
  perform pg_temp.chk('P06 下ごしらえ（代理配送＋ライトの入金）', pg_temp.pay(pg_temp.gid(r)) = 'paid', '');
  v_after := pg_temp.fee_month(adm);
  perform pg_temp.chk('P06b 運営の今月の受け取りは 手数料 400 ＋ 代理配送料 600 ＋ 再発送の送料 430',
    v_after - v_before = 400 + 600 + 430, format('before %s after %s', v_before, v_after));
  v_got := pg_temp.val(s1, 'authenticated', 'select public.seller_stats(''month'') ->> ''sales_month''');
  perform pg_temp.chk('P06c 出品者の売上に、運営の分の送料と代理配送料は入らない（小計 ＋ 出品者の分の送料）',
    v_got::integer = 4000 + 430, v_got);
  perform pg_temp.chk('P06d 出品者は送料のうち運営の分を読めるが、書き換えられない',
    pg_temp.val(s1, 'authenticated', format('select shipping_fee_operator::text from public.orders where id = %L', pg_temp.oid(r, 0))) = '430'
      and pg_temp.run(s1, 'authenticated', format('update public.orders set shipping_fee_operator = 0 where id = %L', pg_temp.oid(r, 0))) like 'ERR %permission denied%', '');

  -- 02 個人（15%）の例 ---------------------------------------------------------------------------------
  update public.site_settings set fee_rate = 0.15 where id;
  r := pg_temp.co2(pg_temp.nb(), jsonb_build_array(pg_temp.it(l5, 'yupack_cod', 0)));
  perform pg_temp.chk('P07 15% の着払い: 手数料 600・入金 3,400', pg_temp.is_money(pg_temp.oid(r, 0), 0, 0, 0, 4000, 600, 3400),
    r || ' ' || coalesce(pg_temp.money(pg_temp.oid(r, 0)), ''));
  r := pg_temp.co2(pg_temp.nb(), jsonb_build_array(pg_temp.it(l6, 'letterpack_light', 430)));
  perform pg_temp.chk('P07b 15% のライト: 入金 3,830', pg_temp.is_money(pg_temp.oid(r, 0), 0, 430, 0, 4430, 600, 3830),
    r || ' ' || coalesce(pg_temp.money(pg_temp.oid(r, 0)), ''));
  r := pg_temp.co2(pg_temp.nb(), jsonb_build_array(pg_temp.an(l7, 'letterpack_light', 860)));
  perform pg_temp.chk('P07c 15% の代理配送＋ライト: 入金 3,830（足すのは出品者の分の 430 だけ）',
    pg_temp.is_money(pg_temp.oid(r, 0), 600, 860, 430, 5460, 600, 3830), r || ' ' || coalesce(pg_temp.money(pg_temp.oid(r, 0)), ''));
  update public.site_settings set fee_rate = 0.10 where id;

  -- 06 まとめて送る（同じ出品者・同じ配送条件は1個口）-------------------------------------------------------------
  r := pg_temp.co2(pg_temp.nb(), jsonb_build_array(pg_temp.an(l8, 'letterpack_light', 860), pg_temp.an(l9, 'letterpack_light', 860)));
  g := pg_temp.gid(r); oa := pg_temp.oid(r, 0); ob := pg_temp.oid(r, 1);
  perform pg_temp.chk('B01 4,000円×2点を代理配送＋ライトで同梱: 購入者は 9,460（8,000＋600＋860）',
    r not like 'ERR %' and (r::jsonb ->> 'total')::integer = 9460, r);
  perform pg_temp.chk('B01b 送料・運営の分・代理配送料は箱の最初の注文にだけ付く',
    pg_temp.is_money(oa, 600, 860, 430, 5460, 400, 4030) and pg_temp.is_money(ob, 0, 0, 0, 4000, 400, 3600)
      and (select count(distinct o.shipment_id) = 1 from public.orders o where o.group_id = g),
    pg_temp.money(oa) || ' / ' || pg_temp.money(ob));
  perform pg_temp.chk('B01c 店舗への入金は 8,000−800＋430＝7,630',
    (select sum(o.seller_net) from public.orders o where o.group_id = g) = 7630, '');
  perform pg_temp.chk('B01d 入金が合う', pg_temp.pay(g) = 'paid', '');
  r := pg_temp.co2(pg_temp.nb(), jsonb_build_array(pg_temp.an(l10, 'letterpack_light', 860), pg_temp.an(l13, 'letterpack_light', 860),
                                         pg_temp.it(l11, 'letterpack_light', 430)));
  perform pg_temp.chk('B02 出品者が違えば別送（個口ごと）。同じ出品者でも直接配送と代理配送は別の箱',
    r not like 'ERR %' and (r::jsonb ->> 'total')::integer = 3 * 4000 + 2 * 600 + 2 * 860 + 430
      and (select count(distinct o.shipment_id) = 3 from public.orders o where o.group_id = pg_temp.gid(r)), r);

  -- 画面に出した送料（ship_fee）--------------------------------------------------------------------------------
  perform pg_temp.chk('F01 画面の送料が DB の額と違えば止める（代理配送のライトを 430 と見せていた）',
    pg_temp.co2(pg_temp.nb(), jsonb_build_array(pg_temp.an(l12, 'letterpack_light', 430))) like 'ERR pantia:ship_fee_changed%', '');
  perform pg_temp.chk('F02 送料を送らない前の画面: 代理配送のライトは止める（860 を見せていない）',
    pg_temp.co2(pg_temp.nb(), jsonb_build_array(pg_temp.an(l12, 'letterpack_light'))) like 'ERR pantia:bad_ship%', '');
  r := pg_temp.co2(pg_temp.nb(), jsonb_build_array(pg_temp.it(l12, 'letterpack_light')));
  perform pg_temp.chk('F03 送料を送らない前の画面: 直接のライトは今までどおり 430 で通る',
    r not like 'ERR %' and pg_temp.is_money(pg_temp.oid(r, 0), 0, 430, 0, 4430, 400, 4030), r);
  perform pg_temp.chk('F04 送料が数でなければ止める',
    pg_temp.co2(pg_temp.nb(), jsonb_build_array(jsonb_build_object('listing_id', l14, 'options', '{}'::jsonb, 'ship', 'letterpack_light', 'ship_fee', '430')))
      like 'ERR pantia:bad_ship%'
    and pg_temp.co2(pg_temp.nb(), jsonb_build_array(pg_temp.it(l14, 'letterpack_light', -430))) like 'ERR pantia:bad_ship%', '');
  perform pg_temp.chk('F05 同じ箱の物で送料の見せ方が違えば止める',
    pg_temp.co2(pg_temp.nb(), jsonb_build_array(pg_temp.it(l14, 'letterpack_light', 430), pg_temp.it(l15, 'letterpack_light', 0))) like 'ERR pantia:bad_ship%', '');

  -- レターパックプラスを断る ------------------------------------------------------------------------------------
  perform pg_temp.chk('X01 レターパックプラス（自宅・直接）は選べない',
    pg_temp.co2(pg_temp.nb(), jsonb_build_array(pg_temp.it(l14, 'letterpack_plus', 600))) like 'ERR pantia:bad_ship%'
      and pg_temp.co2(pg_temp.nb(), jsonb_build_array(pg_temp.it(l14, 'letterpack_plus'))) like 'ERR pantia:bad_ship%', '');
  perform pg_temp.chk('X02 レターパックプラス（郵便局留め・代理配送）も選べない',
    pg_temp.co2(pg_temp.nb(), jsonb_build_array(pg_temp.it(l14, 'letterpack_plus', 600)), pg_temp.po()) like 'ERR pantia:bad_ship%'
      and pg_temp.co2(pg_temp.nb(), jsonb_build_array(pg_temp.an(l14, 'letterpack_plus', 1200))) like 'ERR pantia:bad_ship%', '');
  perform pg_temp.chk('X03 断った呼び出しでは注文を作らない', not exists (select 1 from public.orders where listing_id = l14), '');

  -- 郵便局留め ----------------------------------------------------------------------------------------------
  perform pg_temp.chk('Y01 郵便局留めで着払いは選べない（直接・代理配送）',
    pg_temp.co2(pg_temp.nb(), jsonb_build_array(pg_temp.it(l14, 'yupack_cod', 0)), pg_temp.po()) like 'ERR pantia:bad_ship%'
      and pg_temp.co2(pg_temp.nb(), jsonb_build_array(pg_temp.an(l14, 'yupack_cod', 0)), pg_temp.po()) like 'ERR pantia:bad_ship%'
      and pg_temp.co2(pg_temp.nb(), jsonb_build_array(pg_temp.an(l14, 'yamato_cod', 0)), pg_temp.po()) like 'ERR pantia:bad_ship%', '');
  r := pg_temp.co2(pg_temp.nb(), jsonb_build_array(pg_temp.an(l14, 'letterpack_light', 860)), pg_temp.po());
  perform pg_temp.chk('Y02 郵便局留めで代理配送＋ライトを選べる（5,460）',
    r not like 'ERR %' and pg_temp.is_money(pg_temp.oid(r, 0), 600, 860, 430, 5460, 400, 4030)
      and (select o.delivery = 'post_office' from public.orders o where o.id = pg_temp.oid(r, 0)), r);
  r := pg_temp.co2(pg_temp.nb(), jsonb_build_array(pg_temp.it(l15, 'letterpack_light', 430)), pg_temp.po());
  perform pg_temp.chk('Y03 郵便局留めで直接のライトを選べる（4,430）',
    r not like 'ERR %' and pg_temp.is_money(pg_temp.oid(r, 0), 0, 430, 0, 4430, 400, 4030), r);

  -- クール便 -------------------------------------------------------------------------------------------------
  r := pg_temp.co2(pg_temp.nb(), jsonb_build_array(pg_temp.it(lc, 'yamato_cool_cod', 0)));
  perform pg_temp.chk('C01 クール便の商品はクール ヤマト宅急便（着払い）で買える', r not like 'ERR %', r);
  perform pg_temp.chk('C02 クール便の商品は代理配送にできない（前に匿名配送対応を付けた商品も）',
    pg_temp.co2(pg_temp.nb(), jsonb_build_array(pg_temp.an(lca, 'yamato_cool_cod', 0))) like 'ERR pantia:bad_options%'
      and pg_temp.val(b6, 'authenticated', format('select public.quote_listing(%L, %L::jsonb)::text', lca, '{"anonymous":true}')) like 'ERR pantia:bad_options%', '');
  perform pg_temp.chk('C03 クール便の商品はライト・郵便局留めで買えない',
    pg_temp.co2(pg_temp.nb(), jsonb_build_array(pg_temp.it(lca, 'letterpack_light', 430))) like 'ERR pantia:bad_ship%'
      and pg_temp.co2(pg_temp.nb(), jsonb_build_array(pg_temp.it(lca, 'yamato_cool_cod', 0)), pg_temp.po()) like 'ERR pantia:bad_ship%', '');
  perform pg_temp.ng('C04 出品者はクール便の商品を「代理配送のみ」にできない', s1, 'authenticated',
    format('update public.listings set anonymous_only = true where id = %L', lc), 'listings_anonymous_only_cool');

  -- 代理配送を選べる商品・「代理配送のみ」---------------------------------------------------------------------------
  r := pg_temp.co2(pg_temp.nb(), jsonb_build_array(pg_temp.an(lold, 'yamato_cod', 0)));
  perform pg_temp.chk('A01 前に匿名配送対応を付けていない商品も、代理配送を選べる（購入者の希望に合わせる）',
    r not like 'ERR %' and (select o.anonymous and o.anonymous_fee = 600 from public.orders o where o.id = pg_temp.oid(r, 0)), r);
  perform pg_temp.ok('A02 出品者は自分の商品を「代理配送のみ」にできる', s1, 'authenticated',
    format('update public.listings set anonymous_only = true where id = %L', lonly));
  perform pg_temp.chk('A03 「代理配送のみ」の商品の見積もりは、代理配送を選ばなくても代理配送（代理配送料つき）',
    pg_temp.val(b6, 'authenticated', format('select (public.quote_listing(%L, %L::jsonb) ->> %L)', lonly, '{}', 'anonymous')) = 'true'
      and pg_temp.val(b6, 'authenticated', format('select (public.quote_listing(%L, %L::jsonb) ->> %L)', lonly, '{"anonymous":false}', 'total')) = '4600', '');
  perform pg_temp.chk('A04 「代理配送のみ」の商品は直接配送の箱にならない（直接のライトの送料 430 を見せた呼び出しは止まる）',
    pg_temp.co2(pg_temp.nb(), jsonb_build_array(pg_temp.it(lonly, 'letterpack_light', 430))) like 'ERR pantia:ship_fee_changed%', '');
  r := pg_temp.co2(pg_temp.nb(), jsonb_build_array(pg_temp.it(lonly, 'yupack_cod', 0, '{"anonymous":false}'::jsonb)));
  perform pg_temp.chk('A05 「代理配送のみ」の商品を代理配送を外して送っても、代理配送の注文になる（代理配送＋着払い 4,600）',
    r not like 'ERR %' and (select o.anonymous and o.anonymous_fee = 600 and o.total = 4600 from public.orders o where o.id = pg_temp.oid(r, 0)), r);
  perform pg_temp.chk('A06 「代理配送のみ」の列は出品者が書ける（列の権限）',
    has_column_privilege('authenticated', 'public.listings', 'anonymous_only', 'UPDATE')
      and has_column_privilege('authenticated', 'public.listings', 'anonymous_only', 'INSERT'), '');

  -- 取り消しで箱の料金を移す（送料の運営の分も一緒に）--------------------------------------------------------------------
  r := pg_temp.co2(b1, jsonb_build_array(pg_temp.an(l16, 'letterpack_light', 860), pg_temp.an(l17, 'letterpack_light', 860)));
  g := pg_temp.gid(r); oa := pg_temp.oid(r, 0); ob := pg_temp.oid(r, 1);
  perform pg_temp.chk('M01 下ごしらえ（代理配送＋ライトの2点・入金）', pg_temp.pay(g) = 'paid', r);
  select sum(total) into v_sum from public.orders where group_id = g;
  v_before := pg_temp.fee_month(adm);
  perform pg_temp.ok('M02 出品者が料金の付いた注文を取り消す', s1, 'authenticated', format('select public.seller_cancel_order(%L, %L)', oa, '在庫の都合'));
  perform pg_temp.chk('M02b 取り消した注文は商品の分だけ返金（送料・運営の分・代理配送料は移る）',
    pg_temp.is_money(oa, 0, 0, 0, 4000, 400, 3600), pg_temp.money(oa));
  perform pg_temp.chk('M02c 残りの注文に送料 860（運営の分 430）と代理配送料 600 が移る。入金は 4,030',
    pg_temp.is_money(ob, 600, 860, 430, 5460, 400, 4030), pg_temp.money(ob));
  perform pg_temp.chk('M02d 購入全体の額は変わらない', (select sum(total) from public.orders where group_id = g) = v_sum, '');
  perform pg_temp.chk('M02e 監査ログに送料の運営の分も残す',
    exists (select 1 from public.audit_logs a where a.action = 'order.shipping_moved' and a.target_id = oa::text
              and (a.detail ->> 'shipping_fee')::integer = 860 and (a.detail ->> 'shipping_fee_operator')::integer = 430), '');
  v_after := pg_temp.fee_month(adm);
  perform pg_temp.chk('M02f 運営の受け取りは取り消した注文の手数料の分だけ減る（代理配送料と運営の分の送料は残る）',
    v_before - v_after = 400, format('before %s after %s', v_before, v_after));
  perform pg_temp.chk('M02g 購入者への知らせは実際の返金額と「代理配送料」の名前',
    exists (select 1 from public.notifications n where n.user_id = b1 and n.link = '/orders/' || oa::text
              and n.body like '%¥4,000 を返金します。送料・代理配送料は、同じ箱で届くほかの注文に移りました%'), '');
  perform pg_temp.ok('M03 残りも取り消す', s1, 'authenticated', format('select public.seller_cancel_order(%L, %L)', ob, '在庫の都合'));
  perform pg_temp.chk('M03b 箱の全部を取り消したら、最後の注文が料金ごと返金になる（返金の合計は払った額）',
    pg_temp.is_money(ob, 600, 860, 430, 5460, 400, 4030)
      and (select sum(o.total) from public.orders o where o.group_id = g and o.needs_refund) = v_sum, pg_temp.money(ob));

  -- 遅れた入金で箱の料金を移す（運営の分も一緒に）------------------------------------------------------------------------
  r := pg_temp.co2(b2, jsonb_build_array(pg_temp.an(l18, 'letterpack_light', 860), pg_temp.an(l19, 'letterpack_light', 860)));
  g := pg_temp.gid(r); oa := pg_temp.oid(r, 0); ob := pg_temp.oid(r, 1);
  select sum(total) into v_sum from public.orders where group_id = g;
  perform pg_temp.eq('L01 運営が入金前の注文（料金の付いた方）を取り消す', null, 'service_role',
    format('select (public.admin_cancel_order(%L, %L, %L) ->> %L)', adm, oa, '試験の取り消し', 'needs_refund'), 'false');
  perform pg_temp.chk('L01b 入金前の取り消しでは移さない', pg_temp.is_money(oa, 600, 860, 430, 5460, 400, 4030), pg_temp.money(oa));
  perform pg_temp.chk('L02 全額の入金で、取り消し済みの注文は返金・残りは支払い済み', pg_temp.pay(g) = 'refund_needed', '');
  perform pg_temp.chk('L02b 返金になる注文から、支払い済みの注文へ送料（運営の分も）と代理配送料を移す',
    pg_temp.is_money(oa, 0, 0, 0, 4000, 400, 3600) and pg_temp.is_money(ob, 600, 860, 430, 5460, 400, 4030)
      and (select o.status = 'paid' from public.orders o where o.id = ob),
    pg_temp.money(oa) || ' / ' || pg_temp.money(ob));
  perform pg_temp.chk('L02c 購入全体の額（入金の額）は変わらない', (select sum(total) from public.orders where group_id = g) = v_sum, '');

  -- 表の決まり ---------------------------------------------------------------------------------------------
  begin
    update public.orders set shipping_fee_operator = shipping_fee + 1 where id = ob;
    m := 'ok';
  exception when check_violation then m := 'check';
  end;
  perform pg_temp.chk('T01 送料の運営の分は送料を超えられない', m = 'check', m);
  begin
    update public.orders set shipping_fee_operator = 0 where id = ob;
    m := 'ok';
  exception when check_violation then m := 'check';
  end;
  perform pg_temp.chk('T02 運営の分だけを書き換えると、売上の決まりで止まる', m = 'check', m);
  perform pg_temp.chk('T03 部品は画面から呼べない',
    pg_temp.val(b1, 'authenticated', 'select public.ship_box_fee(''letterpack_light'', true)::text') like 'ERR %permission denied%'
      and pg_temp.val(b1, 'authenticated', 'select public.ship_operator_fee(''letterpack_light'', true)::text') like 'ERR %permission denied%'
      and pg_temp.val(b1, 'authenticated', 'select public.ship_method_offered(''letterpack_light'')::text') like 'ERR %permission denied%', '');
  perform pg_temp.chk('T04 新しい購入の注文は、運営の分が出品者の分を超えない（送料が付くなら出品者の分 > 0）',
    not exists (select 1 from public.orders o where o.listing_id in (l1, l2, l3, l4, l5, l6, l7, l8, l9, l10, l11, l12, l13, l14, l15, l16, l17, l18, l19, lc, lonly, lold)
                  and o.shipping_fee > 0 and o.shipping_fee - o.shipping_fee_operator <= 0), '');
end $t$;
