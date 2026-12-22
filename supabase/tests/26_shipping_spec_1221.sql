-- 26 配送仕様書 1221（0035）: 4通りの決済額・販売者への入金・まとめて送る・選べる配送方法・代理配送の負担・箱の料金を移すとき
-- 先方の配送仕様書（2026-12-21 改訂。商品代金 4,000円・1個口の例）:
--   決済額  着払い 4,000／レターパックライト 4,430／代理配送＋着払い 4,600／代理配送＋ライト 5,460（4,000＋600＋430×2）
--   入金額  手数料は商品代金だけ。足すのは販売者が使うライト1枚分（430）だけ
--           店舗 10% の例: 3,600／4,030／3,600／4,030（送料を払ったあとはどれも 3,600）。個人 15% の例: 3,400／3,830
--   同梱    4,000円×2点を代理配送＋ライト → 購入者 9,460・店舗への入金 8,000−800＋430＝7,630
-- 社長の答え（2026-12-21）:
--   ・選べる配送方法はゆうパック着払いとレターパックライトだけ（プラス・ヤマト・クール ヤマトは選べない）。クール便の決まりはやめる
--   ・「代理配送は、出品者が希望するときは出品するときにそれを選択して出品し、負担は出品者側、出品側がつけていない場合は購入者が負担」
--     → 出品者の負担: 購入者は直接配送と同じ額。入金から代理配送料と2枚目のライトを引く（¥4,000・個人 15%・代理＋ライト → 入金 2,800）
--   ・手数料の率は出品者ごと（店舗 10%・個人 15%。0034 の seller_fee_rate）
-- Codex の点検（2026-12-22）: 入金額 0 円の注文の完了と戻し（Z）・画面に出した箱の区分とお支払い合計の照らし合わせ（C）・
--   直接配送の注文に出品者の負担を付けられない（T03b）
-- s1 は店舗（10%）、s2 は個人（15%）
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
-- 購入者が代理配送を選んで買う物1つ
create function pg_temp.an(p_listing uuid, p_ship text, p_fee integer default null) returns jsonb language sql as $f$
  select pg_temp.it(p_listing, p_ship, p_fee, '{"anonymous":true}'::jsonb);
$f$;
-- 画面に出した箱の区分（"none"・"buyer"・"seller"）とお支払い合計を足す（0035。足さなければ前の画面）
create function pg_temp.px(p_item jsonb, p_proxy text, p_total integer) returns jsonb language sql as $f$
  select p_item || jsonb_build_object('proxy', p_proxy, 'shown_total', p_total);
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
  select format('anon %s ship %s op %s chg %s by %s total %s fee %s rate %s net %s %s %s', o.anonymous_fee, o.shipping_fee,
                o.shipping_fee_operator, o.seller_charge, coalesce(o.anonymous_by, '-'), o.total, o.fee, o.fee_rate, o.seller_net,
                o.anonymous, o.status)
  from public.orders o where o.id = p_order;
$f$;
-- 1件の注文の額が期待どおりか（代理配送料・送料・運営の分・合計・手数料・売上。出品者の負担は 0）
create function pg_temp.is_money(p_order uuid, p_anon integer, p_ship integer, p_op integer, p_total integer, p_fee integer, p_net integer)
returns boolean language sql as $f$
  select o.anonymous_fee = p_anon and o.shipping_fee = p_ship and o.shipping_fee_operator = p_op and o.total = p_total
         and o.fee = p_fee and o.seller_net = p_net and o.seller_charge = 0
  from public.orders o where o.id = p_order;
$f$;
-- 出品者の負担の代理配送の注文の額（送料・出品者の負担・合計・手数料・売上。代理配送料と運営の分は 0、負担の印は seller）
create function pg_temp.is_self(p_order uuid, p_ship integer, p_chg integer, p_total integer, p_fee integer, p_net integer)
returns boolean language sql as $f$
  select o.anonymous and o.anonymous_by = 'seller' and o.anonymous_fee = 0 and o.shipping_fee = p_ship and o.shipping_fee_operator = 0
         and o.seller_charge = p_chg and o.total = p_total and o.fee = p_fee and o.seller_net = p_net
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
  adm uuid; s1 uuid; s2 uuid; b1 uuid; b2 uuid; b6 uuid;
  l1 uuid; l2 uuid; l3 uuid; l4 uuid; l5 uuid; l6 uuid; l7 uuid; l8 uuid; l9 uuid; l10 uuid; l11 uuid; l12 uuid;
  l13 uuid; l14 uuid; l15 uuid; l16 uuid; l17 uuid; l18 uuid; l19 uuid;
  lc uuid; lca uuid; lonly uuid; lold uuid;
  d1 uuid; d2 uuid; d3 uuid; d4 uuid; d5 uuid; d6 uuid; d7 uuid; d8 uuid; d9 uuid; d10 uuid; d11 uuid; dlow uuid;
  r text; g uuid; oa uuid; ob uuid; v_sum integer; v_before integer; v_after integer; v_got text; m text;
  x1 uuid; x2 uuid; x3 uuid; x4 uuid; x5 uuid; x6 uuid; x7 uuid; x8 uuid; x9 uuid; z1 uuid; z2 uuid; zb uuid; zb2 uuid; zs integer;
  y1 uuid; y2 uuid; y3 uuid; y4 uuid; y5 uuid; y6 uuid; y7 uuid; y8 uuid; y9 uuid; y10 uuid; oc uuid; v_bal integer;
  y11 uuid; y12 uuid; y13 uuid; v_nb integer; v_na integer;
  y14 uuid; y15 uuid; y16 uuid; y17 uuid; v_det text;
  y18 uuid; y19 uuid; y20 uuid; y21 uuid; y22 uuid; y23 uuid; y24 uuid; od uuid; v_no integer;
  s3 uuid; lq uuid; lq2 uuid; lq4 uuid; lq5 uuid;
begin
  -- 仕様書の例の値にする（試験の終わりに全部取り消される）
  update public.site_settings set anonymous_fee = 600, fee_rate = 0.15, shop_fee_rate = 0.10 where id;
  adm := pg_temp.mkuser('運営', 'buyer');
  insert into public.admin_users (user_id) values (adm);
  s1 := pg_temp.mkuser('みさき', 'seller');
  s2 := pg_temp.mkuser('ゆい', 'seller');
  b1 := pg_temp.mkuser('たろう', 'buyer');
  b2 := pg_temp.mkuser('じろう', 'buyer');
  b6 := pg_temp.mkuser('ろくろう', 'buyer');
  -- s1 を店舗にする（0034。率 10%）
  perform pg_temp.ok('R00 下ごしらえ（s1 を店舗に）', null, 'service_role', format('select public.admin_set_shop(%L, %L, true, %L, %L)', adm, s1,
      (select s.fee_rate from public.site_settings s where s.id), (select s.shop_fee_rate from public.site_settings s where s.id)));
  l1 := pg_temp.listing(s1, 'published', 'price = 4000'); l2 := pg_temp.listing(s1, 'published', 'price = 4000');
  l3 := pg_temp.listing(s1, 'published', 'price = 4000'); l4 := pg_temp.listing(s1, 'published', 'price = 4000');
  l5 := pg_temp.listing(s2, 'published', 'price = 4000'); l6 := pg_temp.listing(s2, 'published', 'price = 4000');
  l7 := pg_temp.listing(s2, 'published', 'price = 4000'); l8 := pg_temp.listing(s1, 'published', 'price = 4000');
  l9 := pg_temp.listing(s1, 'published', 'price = 4000'); l10 := pg_temp.listing(s1, 'published', 'price = 4000');
  l11 := pg_temp.listing(s1, 'published', 'price = 4000'); l12 := pg_temp.listing(s1, 'published', 'price = 4000');
  l13 := pg_temp.listing(s2, 'published', 'price = 4000'); l14 := pg_temp.listing(s1, 'published', 'price = 4000');
  l15 := pg_temp.listing(s1, 'published', 'price = 4000'); l16 := pg_temp.listing(s1, 'published', 'price = 4000');
  l17 := pg_temp.listing(s1, 'published', 'price = 4000'); l18 := pg_temp.listing(s1, 'published', 'price = 4000');
  l19 := pg_temp.listing(s1, 'published', 'price = 4000');
  -- 前の決まりで「クール便で発送」を付けた商品（cool_shipping は書き換えずに残っている。お金と選べる組み合わせでは読まない）
  lc := pg_temp.listing(s1, 'published', 'price = 4000, cool_shipping = true');
  lca := pg_temp.listing(s1, 'published', 'price = 4000, cool_shipping = true, anonymous_ok = true');
  lonly := pg_temp.listing(s1, 'published', 'price = 4000');
  -- 前の決まりで「匿名配送対応」を付けていない商品（代理配送を選べるようになる）
  lold := pg_temp.listing(s2, 'published', 'price = 4000, anonymous_ok = false');
  -- 出品者が「代理配送で送る」を選んだ商品（s2 = 個人 15%）
  d1 := pg_temp.listing(s2, 'published', 'price = 4000, anonymous_only = true');
  d2 := pg_temp.listing(s2, 'published', 'price = 4000, anonymous_only = true');
  d3 := pg_temp.listing(s2, 'published', 'price = 4000, anonymous_only = true');
  d4 := pg_temp.listing(s2, 'published', 'price = 3000');
  d5 := pg_temp.listing(s2, 'published', 'price = 4000, anonymous_only = true');
  d6 := pg_temp.listing(s2, 'published', 'price = 4000, anonymous_only = true');
  d7 := pg_temp.listing(s2, 'published', 'price = 3000, anonymous_only = true');
  d8 := pg_temp.listing(s2, 'published', 'price = 4000, anonymous_only = true');
  d9 := pg_temp.listing(s2, 'published', 'price = 500');
  d10 := pg_temp.listing(s2, 'published', 'price = 4000, anonymous_only = true');
  d11 := pg_temp.listing(s2, 'published', 'price = 3000, anonymous_only = true');
  dlow := pg_temp.listing(s2, 'published', 'price = 700');

  -- 部品の値（画面の lib/shipping.ts と同じ。postcheck 43）---------------------------------------------------
  perform pg_temp.chk('S01 箱の送料: ライトは直接 430・購入者の負担の代理配送 860（2枚）・出品者の負担 430。着払いは 0',
    public.ship_box_fee('letterpack_light', false, null) = 430 and public.ship_box_fee('letterpack_light', true, 'buyer') = 860
      and public.ship_box_fee('letterpack_light', true, 'seller') = 430
      and public.ship_box_fee('yupack_cod', false, null) = 0 and public.ship_box_fee('yupack_cod', true, 'buyer') = 0, '');
  perform pg_temp.chk('S02 送料のうち運営の分: 購入者の負担の代理配送のライトだけ 430。出品者の負担: 代理配送料 ＋ ライトの2枚目',
    public.ship_operator_fee('letterpack_light', true, 'buyer') = 430 and public.ship_operator_fee('letterpack_light', false, null) = 0
      and public.ship_operator_fee('letterpack_light', true, 'seller') = 0 and public.ship_operator_fee('yupack_cod', true, 'buyer') = 0
      and public.ship_seller_charge('letterpack_light', true, 'seller', 600) = 1030
      and public.ship_seller_charge('yupack_cod', true, 'seller', 600) = 600
      and public.ship_seller_charge('letterpack_light', true, 'buyer', 600) = 0, '');
  perform pg_temp.chk('S03 レターパックプラス・ヤマト・クール ヤマトは新しい購入で選べない（古い注文の額は残す）',
    not public.ship_method_offered('letterpack_plus') and public.ship_method_fee('letterpack_plus') = 600
      and not public.ship_method_offered('yamato_cod') and not public.ship_method_offered('yamato_cool_cod')
      and not public.ship_method_allowed('letterpack_plus', false, false, false)
      and not public.ship_method_allowed('yamato_cod', false, false, false)
      and not public.ship_method_allowed('yamato_cool_cod', false, false, true), '');
  perform pg_temp.chk('S04 代理配送の着払いを選べる（0030 の「匿名配送は着払いなし」をやめた）',
    public.ship_method_allowed('yupack_cod', false, true, false) and public.ship_method_allowed('letterpack_light', false, true, false), '');
  perform pg_temp.chk('S05 郵便局留めはライトだけ（直接・代理配送）。着払いは選べない',
    public.ship_method_allowed('letterpack_light', true, false, false) and public.ship_method_allowed('letterpack_light', true, true, false)
      and not public.ship_method_allowed('yupack_cod', true, false, false) and not public.ship_method_allowed('yupack_cod', true, true, false), '');
  perform pg_temp.chk('S06 クール便の印は読まない（クール便の箱でも、ゆうパック着払い・ライト・代理配送・郵便局留めを選べる）',
    public.ship_method_allowed('yupack_cod', false, false, true) and public.ship_method_allowed('letterpack_light', false, true, true)
      and public.ship_method_allowed('letterpack_light', true, true, true), '');
  perform pg_temp.chk('S07 出品者の負担で売上が 0 以上になる値段か（値段 − 手数料 − 代理配送料 ≥ 0）',
    public.proxy_price_ok(706, 0.15, 600) and not public.proxy_price_ok(705, 0.15, 600)
      and public.proxy_price_ok(667, 0.10, 600) and not public.proxy_price_ok(666, 0.10, 600), '');

  -- 01 購入者が払う金額（4通り）・02 販売者への入金（店舗 10%）--------------------------------------------------
  r := pg_temp.co2(pg_temp.nb(), jsonb_build_array(pg_temp.it(l1, 'yupack_cod', 0)));
  perform pg_temp.chk('P01 着払い: 決済額 4,000・入金 3,600（店舗の手数料 400）',
    r not like 'ERR %' and (r::jsonb ->> 'total')::integer = 4000 and pg_temp.is_money(pg_temp.oid(r, 0), 0, 0, 0, 4000, 400, 3600)
      and (select o.fee_rate = 0.10 and o.anonymous_by is null from public.orders o where o.id = pg_temp.oid(r, 0)),
    r || ' ' || coalesce(pg_temp.money(pg_temp.oid(r, 0)), ''));
  r := pg_temp.co2(pg_temp.nb(), jsonb_build_array(pg_temp.it(l2, 'letterpack_light', 430)));
  perform pg_temp.chk('P02 レターパックライト: 決済額 4,430・入金 4,030（ライト1枚分 430 を足す。送料に手数料はかけない）',
    r not like 'ERR %' and (r::jsonb ->> 'total')::integer = 4430 and pg_temp.is_money(pg_temp.oid(r, 0), 0, 430, 0, 4430, 400, 4030),
    r || ' ' || coalesce(pg_temp.money(pg_temp.oid(r, 0)), ''));
  r := pg_temp.co2(pg_temp.nb(), jsonb_build_array(pg_temp.an(l3, 'yupack_cod', 0)));
  perform pg_temp.chk('P03 代理配送＋着払い（購入者の負担）: 決済額 4,600（代理配送料 600）・入金 3,600',
    r not like 'ERR %' and (r::jsonb ->> 'total')::integer = 4600 and pg_temp.is_money(pg_temp.oid(r, 0), 600, 0, 0, 4600, 400, 3600)
      and (select o.anonymous and o.anonymous_by = 'buyer' and o.ship_method = 'yupack_cod' from public.orders o where o.id = pg_temp.oid(r, 0)),
    r || ' ' || coalesce(pg_temp.money(pg_temp.oid(r, 0)), ''));
  r := pg_temp.co2(pg_temp.nb(), jsonb_build_array(pg_temp.an(l4, 'letterpack_light', 860)));
  perform pg_temp.chk('P04 代理配送＋ライト（購入者の負担）: 決済額 5,460（4,000＋600＋430×2）・送料 860 のうち運営の分 430・入金 4,030',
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
  -- 出品者の負担は、500 円の注文に移すと 個人 425・店舗 450 になり率が分かるので、表からは読ませない（3回目の再点検 P2。seller_order_money で読む）
  perform pg_temp.chk('P06d 出品者は送料のうち運営の分・負担の印を表から読み、出品者の負担は seller_order_money で読む。どれも書き換えられない',
    pg_temp.val(s1, 'authenticated', format('select shipping_fee_operator::text || anonymous_by from public.orders where id = %L', pg_temp.oid(r, 0))) = '430buyer'
      and pg_temp.val(s1, 'authenticated', format('select (select m.seller_charge::text from public.seller_order_money(array[%L]::uuid[]) m)', pg_temp.oid(r, 0))) = '0'
      and pg_temp.val(s1, 'authenticated', format('select seller_charge::text from public.orders where id = %L', pg_temp.oid(r, 0))) like 'ERR %permission denied%'
      and pg_temp.run(s1, 'authenticated', format('update public.orders set shipping_fee_operator = 0 where id = %L', pg_temp.oid(r, 0))) like 'ERR %permission denied%'
      and pg_temp.run(s1, 'authenticated', format('update public.orders set seller_charge = 0 where id = %L', pg_temp.oid(r, 0))) like 'ERR %permission denied%', '');
  perform pg_temp.ok('P06e 出品者が代理配送の注文を発送する（運営の送り先へ）', s1, 'authenticated',
    format('select public.ship_order(%L, %L, %L)', pg_temp.oid(r, 0), 'japanpost', 'AB1234567'));
  perform pg_temp.chk('P06f 購入者へのチャットの一言は「代理配送のため」で、運営から発送することを書く（「匿名配送」と書かない）',
    exists (select 1 from public.messages m where m.order_id = pg_temp.oid(r, 0) and m.kind = 'shipping'
              and m.body like '%代理配送のため、荷物はいったん運営に届き、運営からお届け先へ発送します%')
      and not exists (select 1 from public.messages m where m.order_id = pg_temp.oid(r, 0) and m.body like '%匿名配送%'), '');

  -- 03 個人（15%）の例 ---------------------------------------------------------------------------------
  r := pg_temp.co2(pg_temp.nb(), jsonb_build_array(pg_temp.it(l5, 'yupack_cod', 0)));
  perform pg_temp.chk('P07 個人 15% の着払い: 手数料 600・入金 3,400（率は出品者ごと）',
    pg_temp.is_money(pg_temp.oid(r, 0), 0, 0, 0, 4000, 600, 3400)
      and (select o.fee_rate = 0.15 from public.orders o where o.id = pg_temp.oid(r, 0)),
    r || ' ' || coalesce(pg_temp.money(pg_temp.oid(r, 0)), ''));
  r := pg_temp.co2(pg_temp.nb(), jsonb_build_array(pg_temp.it(l6, 'letterpack_light', 430)));
  perform pg_temp.chk('P07b 個人 15% のライト: 入金 3,830', pg_temp.is_money(pg_temp.oid(r, 0), 0, 430, 0, 4430, 600, 3830),
    r || ' ' || coalesce(pg_temp.money(pg_temp.oid(r, 0)), ''));
  r := pg_temp.co2(pg_temp.nb(), jsonb_build_array(pg_temp.an(l7, 'letterpack_light', 860)));
  perform pg_temp.chk('P07c 個人 15% の代理配送＋ライト（購入者の負担）: 入金 3,830（足すのは出品者の分の 430 だけ）',
    pg_temp.is_money(pg_temp.oid(r, 0), 600, 860, 430, 5460, 600, 3830), r || ' ' || coalesce(pg_temp.money(pg_temp.oid(r, 0)), ''));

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
  perform pg_temp.chk('F01 画面の送料が DB の額と違えば止める（購入者の負担の代理配送のライトを 430 と見せていた）',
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

  -- 選べなくなった配送方法を断る ----------------------------------------------------------------------------------
  perform pg_temp.chk('X01 レターパックプラス（自宅・直接）は選べない',
    pg_temp.co2(pg_temp.nb(), jsonb_build_array(pg_temp.it(l14, 'letterpack_plus', 600))) like 'ERR pantia:bad_ship%'
      and pg_temp.co2(pg_temp.nb(), jsonb_build_array(pg_temp.it(l14, 'letterpack_plus'))) like 'ERR pantia:bad_ship%', '');
  perform pg_temp.chk('X02 レターパックプラス（郵便局留め・代理配送）も選べない',
    pg_temp.co2(pg_temp.nb(), jsonb_build_array(pg_temp.it(l14, 'letterpack_plus', 600)), pg_temp.po()) like 'ERR pantia:bad_ship%'
      and pg_temp.co2(pg_temp.nb(), jsonb_build_array(pg_temp.an(l14, 'letterpack_plus', 1200))) like 'ERR pantia:bad_ship%', '');
  perform pg_temp.chk('X02b ヤマト宅急便・クール ヤマト宅急便も選べない（社長「郵便局サービスだけでまとめる」「クール便をやめる」）',
    pg_temp.co2(pg_temp.nb(), jsonb_build_array(pg_temp.it(l14, 'yamato_cod', 0))) like 'ERR pantia:bad_ship%'
      and pg_temp.co2(pg_temp.nb(), jsonb_build_array(pg_temp.it(lc, 'yamato_cool_cod', 0))) like 'ERR pantia:bad_ship%'
      and pg_temp.co2(pg_temp.nb(), jsonb_build_array(pg_temp.an(l14, 'yamato_cod', 0))) like 'ERR pantia:bad_ship%', '');
  perform pg_temp.chk('X03 断った呼び出しでは注文を作らない', not exists (select 1 from public.orders where listing_id = l14), '');

  -- 郵便局留め ----------------------------------------------------------------------------------------------
  perform pg_temp.chk('Y01 郵便局留めで着払いは選べない（直接・代理配送）',
    pg_temp.co2(pg_temp.nb(), jsonb_build_array(pg_temp.it(l14, 'yupack_cod', 0)), pg_temp.po()) like 'ERR pantia:bad_ship%'
      and pg_temp.co2(pg_temp.nb(), jsonb_build_array(pg_temp.an(l14, 'yupack_cod', 0)), pg_temp.po()) like 'ERR pantia:bad_ship%', '');
  r := pg_temp.co2(pg_temp.nb(), jsonb_build_array(pg_temp.an(l14, 'letterpack_light', 860)), pg_temp.po());
  perform pg_temp.chk('Y02 郵便局留めで代理配送＋ライトを選べる（5,460）',
    r not like 'ERR %' and pg_temp.is_money(pg_temp.oid(r, 0), 600, 860, 430, 5460, 400, 4030)
      and (select o.delivery = 'post_office' from public.orders o where o.id = pg_temp.oid(r, 0)), r);
  r := pg_temp.co2(pg_temp.nb(), jsonb_build_array(pg_temp.it(l15, 'letterpack_light', 430)), pg_temp.po());
  perform pg_temp.chk('Y03 郵便局留めで直接のライトを選べる（4,430）',
    r not like 'ERR %' and pg_temp.is_money(pg_temp.oid(r, 0), 0, 430, 0, 4430, 400, 4030), r);

  -- クール便の印は読まない（社長「クール便をやめる」）--------------------------------------------------------------------
  r := pg_temp.co2(pg_temp.nb(), jsonb_build_array(pg_temp.it(lc, 'yupack_cod', 0)));
  perform pg_temp.chk('C01 前にクール便を付けた商品も、ゆうパック着払いで買える', r not like 'ERR %', r);
  r := pg_temp.co2(pg_temp.nb(), jsonb_build_array(pg_temp.an(lca, 'letterpack_light', 860)), pg_temp.po());
  perform pg_temp.chk('C02 前にクール便を付けた商品も、代理配送＋ライト・郵便局留めで買える',
    r not like 'ERR %' and pg_temp.is_money(pg_temp.oid(r, 0), 600, 860, 430, 5460, 400, 4030), r);
  perform pg_temp.ok('C03 前にクール便を付けた商品も「代理配送で送る」にできる（クール便との check は入れない）', s1, 'authenticated',
    format('update public.listings set anonymous_only = true where id = %L', lc));

  -- 代理配送を選べる商品・「代理配送で送る」---------------------------------------------------------------------------
  r := pg_temp.co2(pg_temp.nb(), jsonb_build_array(pg_temp.an(lold, 'yupack_cod', 0)));
  perform pg_temp.chk('A01 前に匿名配送対応を付けていない商品も、代理配送を選べる（購入者の希望に合わせる・購入者の負担）',
    r not like 'ERR %' and (select o.anonymous and o.anonymous_fee = 600 and o.anonymous_by = 'buyer' from public.orders o where o.id = pg_temp.oid(r, 0)), r);
  perform pg_temp.ok('A02 出品者は自分の商品を「代理配送で送る」にできる', s1, 'authenticated',
    format('update public.listings set anonymous_only = true where id = %L', lonly));
  perform pg_temp.chk('A03 「代理配送で送る」の商品の見積もりは、代理配送を選ばなくても代理配送・出品者の負担（代理配送料 0）',
    pg_temp.val(b6, 'authenticated', format('select (public.quote_listing(%L, %L::jsonb) ->> %L)', lonly, '{}', 'anonymous')) = 'true'
      and pg_temp.val(b6, 'authenticated', format('select (public.quote_listing(%L, %L::jsonb) ->> %L)', lonly, '{}', 'anonymous_by')) = 'seller'
      and pg_temp.val(b6, 'authenticated', format('select (public.quote_listing(%L, %L::jsonb) ->> %L)', lonly, '{"anonymous":false}', 'total')) = '4000'
      and pg_temp.val(b6, 'authenticated', format('select (public.quote_listing(%L, %L::jsonb) ->> %L)', l14, '{"anonymous":true}', 'anonymous_by')) = 'buyer', '');
  perform pg_temp.chk('A04 「代理配送で送る」の商品は購入者の負担の額にならない（ライト 860 を見せた呼び出しは止まる）',
    pg_temp.co2(pg_temp.nb(), jsonb_build_array(pg_temp.it(lonly, 'letterpack_light', 860))) like 'ERR pantia:ship_fee_changed%', '');
  r := pg_temp.co2(pg_temp.nb(), jsonb_build_array(pg_temp.it(lonly, 'yupack_cod', 0, '{"anonymous":false}'::jsonb)));
  perform pg_temp.chk('A05 「代理配送で送る」の商品を代理配送を外して送っても、出品者の負担の代理配送の注文になる（店舗 10%: 4,000−400−600）',
    r not like 'ERR %' and pg_temp.is_self(pg_temp.oid(r, 0), 0, 600, 4000, 400, 3000), r || ' ' || coalesce(pg_temp.money(pg_temp.oid(r, 0)), ''));
  perform pg_temp.chk('A06 「代理配送で送る」の列は出品者が書ける（列の権限）',
    has_column_privilege('authenticated', 'public.listings', 'anonymous_only', 'UPDATE')
      and has_column_privilege('authenticated', 'public.listings', 'anonymous_only', 'INSERT'), '');

  -- 出品者の負担（社長 2026-12-21）---------------------------------------------------------------------------------
  r := pg_temp.co2(pg_temp.nb(), jsonb_build_array(pg_temp.it(d1, 'letterpack_light', 430)));
  perform pg_temp.chk('D01 ¥4,000・個人 15%・代理＋ライト（出品者の負担）: 決済 4,430・入金 4,000−600＋430−600−430＝2,800',
    r not like 'ERR %' and (r::jsonb ->> 'total')::integer = 4430 and pg_temp.is_self(pg_temp.oid(r, 0), 430, 1030, 4430, 600, 2800),
    r || ' ' || coalesce(pg_temp.money(pg_temp.oid(r, 0)), ''));
  v_before := pg_temp.fee_month(adm);
  perform pg_temp.chk('D01b 下ごしらえ（入金）', pg_temp.pay(pg_temp.gid(r)) = 'paid', '');
  v_after := pg_temp.fee_month(adm);
  perform pg_temp.chk('D01c 運営の受け取りは 手数料 600 ＋ 代理配送料 600 ＋ 再発送の 430',
    v_after - v_before = 600 + 600 + 430, format('before %s after %s', v_before, v_after));
  r := pg_temp.co2(pg_temp.nb(), jsonb_build_array(pg_temp.it(d2, 'yupack_cod', 0)));
  perform pg_temp.chk('D02 代理＋着払い（出品者の負担）: 決済 4,000（受け取りのときに着払いの送料）・入金 4,000−600−600＝2,800',
    r not like 'ERR %' and pg_temp.is_self(pg_temp.oid(r, 0), 0, 600, 4000, 600, 2800), r || ' ' || coalesce(pg_temp.money(pg_temp.oid(r, 0)), ''));
  r := pg_temp.co2(pg_temp.nb(), jsonb_build_array(pg_temp.it(d3, 'letterpack_light', 430)), pg_temp.po());
  perform pg_temp.chk('D03 郵便局留めでも、出品者の負担の代理配送＋ライトを選べる',
    r not like 'ERR %' and pg_temp.is_self(pg_temp.oid(r, 0), 430, 1030, 4430, 600, 2800), r);
  -- 同じ箱に、購入者が代理配送を選んだ物（3,000）と出品者が「代理配送で送る」を選んだ物（4,000）
  r := pg_temp.co2(pg_temp.nb(), jsonb_build_array(pg_temp.an(d4, 'letterpack_light', 430), pg_temp.it(d5, 'letterpack_light', 430)));
  g := pg_temp.gid(r); oa := pg_temp.oid(r, 0); ob := pg_temp.oid(r, 1);
  perform pg_temp.chk('D04 「代理配送で送る」の物が1つでもある箱は、全部出品者の負担（購入者は 3,000＋4,000＋430、代理配送料なし）',
    r not like 'ERR %' and (r::jsonb ->> 'total')::integer = 7430
      and (select count(distinct o.shipment_id) = 1 and bool_and(o.anonymous_by = 'seller') and sum(o.anonymous_fee) = 0
           from public.orders o where o.group_id = g), r);
  perform pg_temp.chk('D04b 箱の料金は小計のいちばん大きい物（4,000）に付く。ほかは 0',
    pg_temp.is_self(ob, 430, 1030, 4430, 600, 2800) and pg_temp.is_self(oa, 0, 0, 3000, 450, 2550),
    pg_temp.money(oa) || ' / ' || pg_temp.money(ob));
  perform pg_temp.chk('D05 前の画面（送料を送らない）で出品者の負担のライトは止める',
    pg_temp.co2(pg_temp.nb(), jsonb_build_array(pg_temp.it(d6, 'letterpack_light'))) like 'ERR pantia:bad_ship%', '');

  -- 入金額がマイナスにならない -------------------------------------------------------------------------------------
  perform pg_temp.ng('D06 個人 15%・¥700 は「代理配送で送る」にできない（700−105−600 < 0。値段は100円単位）', s2, 'authenticated',
    format('update public.listings set anonymous_only = true where id = %L', dlow), 'pantia:proxy_price_low');
  perform pg_temp.ng('D06b 新しく出すときも止める（¥500）', s2, 'authenticated',
    format('insert into public.listings (title, description, category, worn_days, price, image_paths, status, anonymous_only) values (%L, %L, %L, 2, 500, array[%L], %L, true)',
      'テスト商品', '説明です', 'panty', s2::text || '/' || gen_random_uuid()::text || '.webp', 'published'), 'pantia:proxy_price_low');
  perform pg_temp.ok('D06c ¥800 なら「代理配送で送る」にできる（800−120−600 ≥ 0）', s2, 'authenticated',
    format('update public.listings set price = 800, anonymous_only = true where id = %L', dlow));
  perform pg_temp.ng('D06d 「代理配送で送る」の商品の値段を下げて 0 を下回るなら止める', s2, 'authenticated',
    format('update public.listings set price = 700 where id = %L', dlow), 'pantia:proxy_price_low');
  -- 代理配送料をあとで上げても、値段・印を替えない更新は止めない。買うときは止める
  update public.site_settings set anonymous_fee = 5000 where id;
  perform pg_temp.ok('D07 設定を替えたあとも、値段・印を替えない更新は止めない', s2, 'authenticated',
    format('update public.listings set title = %L where id = %L', '題を替えた', dlow));
  perform pg_temp.chk('D07b 買うときに売上が 0 を下回るなら pantia:proxy_net で止める（注文を作らない）',
    pg_temp.co2(pg_temp.nb(), jsonb_build_array(pg_temp.it(dlow, 'yupack_cod', 0))) like 'ERR pantia:proxy_net%'
      and not exists (select 1 from public.orders where listing_id = dlow), '');
  update public.site_settings set anonymous_fee = 600 where id;

  -- 出品者の負担の箱の取り消し: 負担を同じ箱の残りへ移す ----------------------------------------------------------------------
  r := pg_temp.co2(pg_temp.nb(), jsonb_build_array(pg_temp.it(d8, 'letterpack_light', 430), pg_temp.it(d7, 'letterpack_light', 430)));
  g := pg_temp.gid(r); oa := pg_temp.oid(r, 0); ob := pg_temp.oid(r, 1);
  perform pg_temp.chk('M11 下ごしらえ（出品者の負担の2点・入金）',
    pg_temp.pay(g) = 'paid' and pg_temp.is_self(oa, 430, 1030, 4430, 600, 2800), r || ' ' || coalesce(pg_temp.money(oa), ''));
  perform pg_temp.ok('M12 出品者が料金の付いた注文を取り消す', s2, 'authenticated', format('select public.seller_cancel_order(%L, %L)', oa, '在庫の都合'));
  perform pg_temp.chk('M12b 取り消した注文: 商品の分だけ返金、出品者の負担は外れる',
    (select o.total = 4000 and o.shipping_fee = 0 and o.seller_charge = 0 and o.seller_net = 3400 from public.orders o where o.id = oa), pg_temp.money(oa));
  perform pg_temp.chk('M12c 残りの注文に送料 430 と出品者の負担 1,030 が移る（3,000−450＋430−1,030＝1,950）',
    pg_temp.is_self(ob, 430, 1030, 3430, 450, 1950), pg_temp.money(ob));
  perform pg_temp.chk('M12d 監査ログに出品者の負担を移したことを残す（かぶった分は 0）',
    exists (select 1 from public.audit_logs a where a.action = 'order.seller_charge_moved' and a.target_id = oa::text
              and (a.detail ->> 'seller_charge')::integer = 1030 and (a.detail ->> 'waived')::integer = 0), '');
  -- 残りの売上で負担しきれないとき（購入者が代理配送を選んだ ¥500 の物だけが残る）
  r := pg_temp.co2(pg_temp.nb(), jsonb_build_array(pg_temp.it(d10, 'letterpack_light', 430), pg_temp.an(d9, 'letterpack_light', 430)));
  g := pg_temp.gid(r); oa := pg_temp.oid(r, 0); ob := pg_temp.oid(r, 1);
  perform pg_temp.chk('M13 下ごしらえ（¥4,000 の「代理配送で送る」と ¥500 の物・入金）', pg_temp.pay(g) = 'paid', r);
  perform pg_temp.ok('M13b 出品者が料金の付いた注文を取り消す', s2, 'authenticated', format('select public.seller_cancel_order(%L, %L)', oa, '在庫の都合'));
  perform pg_temp.chk('M13c 残りの売上が 0 を下回らない所まで移す（500−75＋430＝855 を移し、残りの 175 は運営がかぶる）',
    pg_temp.is_self(ob, 430, 855, 930, 75, 0) and (select o.seller_charge = 0 from public.orders o where o.id = oa),
    pg_temp.money(oa) || ' / ' || pg_temp.money(ob));
  perform pg_temp.chk('M13d 監査ログに、運営がかぶった額を残す',
    exists (select 1 from public.audit_logs a where a.action = 'order.seller_charge_moved' and a.target_id = oa::text
              and (a.detail ->> 'seller_charge')::integer = 855 and (a.detail ->> 'waived')::integer = 175), '');
  -- 入金額が 0 円の注文も完了まで進む（台帳は amount <> 0。Codex の点検 P1）。D の 0036 が受け取りの決まりを替えても
  -- 揺れないよう、受け取りの操作と自動の完了が呼ぶ finish_order を直に呼ぶ
  zb := ob;
  update public.orders set status = 'shipped', shipped_at = now() where id = zb;
  select sales_count into zs from public.profiles where id = s2;
  begin
    perform public.finish_order(zb, false);
    m := 'ok';
  exception when others then m := sqlerrm;
  end;
  perform pg_temp.chk('Z01 入金額 0 円の注文の受け取り: 台帳に行を入れずに完了する',
    m = 'ok' and (select o.status = 'completed' and o.seller_net = 0 from public.orders o where o.id = zb)
      and not exists (select 1 from public.ledger_entries e where e.order_id = zb)
      and (select p.sales_count = zs + 1 from public.profiles p where p.id = s2), m || ' ' || coalesce(pg_temp.money(zb), ''));
  perform pg_temp.chk('Z01b 出品者への知らせは「入金額は ¥0」',
    exists (select 1 from public.notifications n where n.user_id = s2 and n.title = '取引が完了しました' and n.body like '%入金額は ¥0 です%'), '');
  r := pg_temp.val(null, 'service_role', format('select public.admin_revert_test_order(%L, %L)::text', adm, zb));
  perform pg_temp.chk('Z02 入金額 0 円の完了した注文も、テスト取引として戻せる（戻しの台帳の行も入れない）',
    r not like 'ERR %' and (r::jsonb ->> 'ledger')::integer = 0
      and not exists (select 1 from public.ledger_entries e where e.order_id = zb)
      and (select t.ledger_amount = 0 from public.order_test_reverts t where t.order_id = zb), r);
  z1 := pg_temp.listing(s2, 'published', 'price = 4000, anonymous_only = true');
  z2 := pg_temp.listing(s2, 'published', 'price = 500');
  r := pg_temp.co2(pg_temp.nb(), jsonb_build_array(pg_temp.it(z1, 'letterpack_light', 430), pg_temp.an(z2, 'letterpack_light', 430)));
  g := pg_temp.gid(r);
  perform pg_temp.chk('Z03 下ごしらえ（入金額 0 円の注文をもう1つ）', pg_temp.pay(g) = 'paid', r);
  perform pg_temp.ok('Z03b 出品者が料金の付いた注文を取り消す', s2, 'authenticated',
    format('select public.seller_cancel_order(%L, %L)', pg_temp.oid(r, 0), '在庫の都合'));
  zb2 := pg_temp.oid(r, 1);
  update public.orders set status = 'shipped', shipped_at = now() - interval '30 days' where id = zb2;
  begin
    perform public.finish_order(zb2, true);
    m := 'ok';
  exception when others then m := sqlerrm;
  end;
  perform pg_temp.chk('Z04 自動の完了（finish_order の auto）も、入金額 0 円の注文で止まらない',
    m = 'ok' and (select o.status = 'completed' and o.auto_completed and o.seller_net = 0 from public.orders o where o.id = zb2)
      and not exists (select 1 from public.ledger_entries e where e.order_id = zb2), m || ' ' || coalesce(pg_temp.money(zb2), ''));
  -- 遅れた入金（出品者の負担の箱）
  r := pg_temp.co2(pg_temp.nb(), jsonb_build_array(pg_temp.it(d11, 'yupack_cod', 0), pg_temp.it(d6, 'yupack_cod', 0)));
  g := pg_temp.gid(r); oa := pg_temp.oid(r, 1); ob := pg_temp.oid(r, 0);
  perform pg_temp.chk('M14 下ごしらえ: 料金は小計の大きい 2 番目の物（¥4,000）に付く', pg_temp.is_self(oa, 0, 600, 4000, 600, 2800), pg_temp.money(oa));
  perform pg_temp.eq('M14b 運営が入金前の注文（料金の付いた方）を取り消す', null, 'service_role',
    format('select (public.admin_cancel_order(%L, %L, %L) ->> %L)', adm, oa, '試験の取り消し', 'needs_refund'), 'false');
  perform pg_temp.chk('M14c 全額の入金で、取り消し済みは返金・残りは支払い済み', pg_temp.pay(g) = 'refund_needed', '');
  perform pg_temp.chk('M14d 返金になる注文から、支払い済みの注文へ出品者の負担を移す（3,000−450−600＝1,950）',
    pg_temp.is_self(ob, 0, 600, 3000, 450, 1950) and (select o.seller_charge = 0 and o.seller_net = 3400 from public.orders o where o.id = oa),
    pg_temp.money(oa) || ' / ' || pg_temp.money(ob));

  -- 出品者の負担の箱で、ほかの注文が先に完了してから料金の付いた注文を取り消す（Codex の再点検 P1）。取引中の注文が無いので、
  -- 完了した注文へ負担を移し（入金額を減らす）、その注文の行として台帳に差し引きの行を入れる（次の入金から引く）。
  -- 引くのは、その注文で出品者が受け取った額まで（2回目の再点検 P2: 月の集計・テスト取引の戻しと合うように、注文の額も直す）
  y1 := pg_temp.listing(s2, 'published', 'price = 4000, anonymous_only = true');
  y2 := pg_temp.listing(s2, 'published', 'price = 3000');
  r := pg_temp.co2(pg_temp.nb(), jsonb_build_array(pg_temp.it(y1, 'letterpack_light', 430), pg_temp.an(y2, 'letterpack_light', 430)));
  g := pg_temp.gid(r); oa := pg_temp.oid(r, 0); ob := pg_temp.oid(r, 1);
  perform pg_temp.chk('Y01 下ごしらえ（出品者の負担の2点・入金・料金の付いていない方だけ完了）',
    pg_temp.pay(g) = 'paid' and pg_temp.is_self(oa, 430, 1030, 4430, 600, 2800) and pg_temp.is_self(ob, 0, 0, 3000, 450, 2550),
    r || ' ' || coalesce(pg_temp.money(oa), '') || ' / ' || coalesce(pg_temp.money(ob), ''));
  update public.orders set status = 'shipped', shipped_at = now() where id = ob;
  perform public.finish_order(ob, false);
  select coalesce(sum(e.amount), 0) into v_bal from public.ledger_entries e where e.user_id = s2;
  v_before := pg_temp.fee_month(adm);
  v_nb := (pg_temp.val(s2, 'authenticated', 'select public.seller_stats() ->> ''net_month''')::integer);
  perform pg_temp.ok('Y01b 出品者が料金の付いた注文を取り消す', s2, 'authenticated', format('select public.seller_cancel_order(%L, %L)', oa, '在庫の都合'));
  perform pg_temp.chk('Y01c 同じ箱の残りが完了済みだけなら、出品者の負担 1,030 を完了した注文へ移し（入金 2,550 → 1,520）、台帳から差し引く',
    exists (select 1 from public.ledger_entries e where e.user_id = s2 and e.order_id = ob and e.kind = 'adjustment' and e.amount = -1030)
      and not exists (select 1 from public.ledger_entries e where e.order_id = oa)
      and (select coalesce(sum(e.amount), 0) from public.ledger_entries e where e.user_id = s2) = v_bal - 1030
      and (select coalesce(sum(e.amount), 0) from public.ledger_entries e where e.order_id = ob) = 1520
      and pg_temp.is_self(ob, 0, 1030, 3000, 450, 1520)
      and (select o.seller_charge = 0 and o.status = 'cancelled' from public.orders o where o.id = oa),
    pg_temp.money(oa) || ' / ' || pg_temp.money(ob) || format(' bal %s → %s', v_bal, (select sum(e.amount) from public.ledger_entries e where e.user_id = s2)));
  v_after := pg_temp.fee_month(adm);
  v_na := (pg_temp.val(s2, 'authenticated', 'select public.seller_stats() ->> ''net_month''')::integer);
  perform pg_temp.chk('Y01e 月の集計: 出品者の手数料後は 取り消した 2,800 と差し引いた 1,030 だけ減り、運営の受け取りは取り消した手数料 600 だけ減る',
    v_na - v_nb = -(2800 + 1030) and v_after - v_before = -600,
    format('net %s → %s / fee %s → %s', v_nb, v_na, v_before, v_after));
  perform pg_temp.chk('Y01d 監査ログに台帳から引いた額を残し、出品者に知らせる',
    exists (select 1 from public.audit_logs a where a.action = 'order.seller_charge_moved' and a.target_id = oa::text
              and (a.detail ->> 'seller_charge')::integer = 0 and (a.detail ->> 'clawed')::integer = 1030 and (a.detail ->> 'waived')::integer = 0)
      and exists (select 1 from public.notifications n where n.user_id = s2 and n.title = '代理配送の費用を売上から差し引きました'
                    and n.body like '%¥1,030%'), '');
  perform pg_temp.ok('Y01f 差し引いた箱の取り消した注文も、テスト取引として戻せる（台帳の行は完了した注文の側）', null, 'service_role',
    format('select public.admin_revert_test_order(%L, %L)', adm, oa));
  perform pg_temp.ok('Y01g 負担を受けた完了した注文も、テスト取引として戻せる（台帳の合計 1,520 ＝ 入金額）', null, 'service_role',
    format('select public.admin_revert_test_order(%L, %L)', adm, ob));
  perform pg_temp.chk('Y01h 戻したあと、その注文の台帳の合計は 0',
    (select coalesce(sum(e.amount), 0) from public.ledger_entries e where e.order_id = ob) = 0
      and (select coalesce(sum(e.amount), 0) from public.ledger_entries e where e.user_id = s2) = v_bal - 1030 - 1520, '');
  -- 差し引くのは、その箱で出品者が受け取った額まで（超えた分は運営がかぶる。移すときと同じ決まり）
  y3 := pg_temp.listing(s2, 'published', 'price = 4000, anonymous_only = true');
  y4 := pg_temp.listing(s2, 'published', 'price = 500');
  r := pg_temp.co2(pg_temp.nb(), jsonb_build_array(pg_temp.it(y3, 'letterpack_light', 430), pg_temp.an(y4, 'letterpack_light', 430)));
  g := pg_temp.gid(r); oa := pg_temp.oid(r, 0); ob := pg_temp.oid(r, 1);
  perform pg_temp.chk('Y02 下ごしらえ（¥4,000 の「代理配送で送る」と ¥500・入金）', pg_temp.pay(g) = 'paid', r);
  update public.orders set status = 'shipped', shipped_at = now() where id = ob;
  perform public.finish_order(ob, false);
  perform pg_temp.ok('Y02b 出品者が料金の付いた注文を取り消す', s2, 'authenticated', format('select public.seller_cancel_order(%L, %L)', oa, '在庫の都合'));
  perform pg_temp.chk('Y02c 台帳から引くのは、完了した注文の売上 425 まで（入金 0。残りの 605 は運営がかぶる）',
    exists (select 1 from public.ledger_entries e where e.order_id = ob and e.kind = 'adjustment' and e.amount = -425)
      and pg_temp.is_self(ob, 0, 425, 500, 75, 0)
      and exists (select 1 from public.audit_logs a where a.action = 'order.seller_charge_moved' and a.target_id = oa::text
                    and (a.detail ->> 'clawed')::integer = 425 and (a.detail ->> 'waived')::integer = 605), pg_temp.money(oa));

  -- 続けて取り消すと、2回目に引けるのは完了した注文の残り（425 − 175 ＝ 250）まで（2回目の再点検 P2。確認の文も同じ額）
  y11 := pg_temp.listing(s2, 'published', 'price = 4000, anonymous_only = true');
  y12 := pg_temp.listing(s2, 'published', 'price = 500');
  y13 := pg_temp.listing(s2, 'published', 'price = 500');
  r := pg_temp.co2(pg_temp.nb(), jsonb_build_array(pg_temp.it(y11, 'yupack_cod', 0), pg_temp.an(y12, 'yupack_cod', 0), pg_temp.an(y13, 'yupack_cod', 0)));
  g := pg_temp.gid(r); oa := pg_temp.oid(r, 0); ob := pg_temp.oid(r, 1); oc := pg_temp.oid(r, 2);
  perform pg_temp.chk('Y05 下ごしらえ（4,000 の「代理配送で送る」・500・500・着払い・入金・2つ目だけ完了）',
    pg_temp.pay(g) = 'paid' and pg_temp.is_self(oa, 0, 600, 4000, 600, 2800), r);
  update public.orders set status = 'shipped', shipped_at = now() where id = ob;
  perform public.finish_order(ob, false);
  perform pg_temp.ok('Y05b 料金の付いた ¥4,000 を取り消す', s2, 'authenticated', format('select public.seller_cancel_order(%L, %L)', oa, '在庫の都合'));
  perform pg_temp.chk('Y05c 負担 600 は、取引中の ¥500 へ 425、残りの 175 は完了した ¥500 から引く（入金 425 → 250）',
    pg_temp.is_self(oc, 0, 425, 500, 75, 0) and pg_temp.is_self(ob, 0, 175, 500, 75, 250)
      and exists (select 1 from public.ledger_entries e where e.order_id = ob and e.kind = 'adjustment' and e.amount = -175),
    pg_temp.money(ob) || ' / ' || pg_temp.money(oc));
  perform pg_temp.ok('Y05d 負担を受けた取引中の ¥500 も取り消す', s2, 'authenticated', format('select public.seller_cancel_order(%L, %L)', oc, '在庫の都合'));
  perform pg_temp.chk('Y05e 2回目に引けるのは残りの 250 まで（完了した注文の入金 0）。残りの 175 は運営がかぶる',
    pg_temp.is_self(ob, 0, 425, 500, 75, 0)
      and (select coalesce(sum(e.amount), 0) from public.ledger_entries e where e.order_id = ob) = 0
      and exists (select 1 from public.audit_logs a where a.action = 'order.seller_charge_moved' and a.target_id = oc::text
                    and (a.detail ->> 'seller_charge')::integer = 0 and (a.detail ->> 'clawed')::integer = 250
                    and (a.detail ->> 'waived')::integer = 175),
    pg_temp.money(ob));

  -- 確認で見せた額（移す額・引く額・運営の負担・返金）を取り消しの関数に渡し、今の額と違えば止める（4回目の再点検 P1）。
  -- 同じ箱の注文を別のタブで開いて片方を取り消したあと、古いタブの確認（何も引かない）のまま完了した注文の売上から引かない
  y14 := pg_temp.listing(s2, 'published', 'price = 4000, anonymous_only = true');
  y15 := pg_temp.listing(s2, 'published', 'price = 500');
  y16 := pg_temp.listing(s2, 'published', 'price = 500');
  r := pg_temp.co2(pg_temp.nb(), jsonb_build_array(pg_temp.it(y14, 'yupack_cod', 0), pg_temp.an(y15, 'yupack_cod', 0), pg_temp.an(y16, 'yupack_cod', 0)));
  g := pg_temp.gid(r); oa := pg_temp.oid(r, 0); ob := pg_temp.oid(r, 1); oc := pg_temp.oid(r, 2);
  perform pg_temp.chk('C01 下ごしらえ（Y05 と同じ箱: 4,000 の「代理配送で送る」・500・500・着払い・入金・2つ目だけ完了）',
    pg_temp.pay(g) = 'paid' and pg_temp.is_self(oa, 0, 600, 4000, 600, 2800), r);
  update public.orders set status = 'shipped', shipped_at = now() where id = ob;
  perform public.finish_order(ob, false);
  perform pg_temp.ng('C02 見せた額が今の額と違えば pantia:cancel_changed で止める（移す額を 0 と見せていた）', s2, 'authenticated',
    format('select public.seller_cancel_order_shown(%L, %L, %L::jsonb)', oa, '在庫の都合',
           '{"shipping":0,"anonymous":0,"seller_charge":0,"clawed":0,"waived":0,"refund":4000}'), 'pantia:cancel_changed');
  perform pg_temp.chk('C02b 止めたときは何も動かない（取り消さず、負担も移らず、台帳も同じ）',
    (select o.status from public.orders o where o.id = oa) = 'paid'
      and (select o.seller_charge from public.orders o where o.id = oc) = 0
      and not exists (select 1 from public.ledger_entries e where e.order_id = ob and e.kind = 'adjustment'), pg_temp.money(oa));
  perform pg_temp.ng('C02c 合計が同じでも、注文ごとの行き先を見せていなければ止める（5回目の再点検 P2）', s2, 'authenticated',
    format('select public.seller_cancel_order_shown(%L, %L, %L::jsonb)', oa, '在庫の都合',
           '{"shipping":0,"anonymous":0,"seller_charge":425,"clawed":175,"waived":0,"refund":4000}'), 'pantia:cancel_changed');
  perform pg_temp.ok('C03 見せた額（取引中の注文へ 425・完了した注文から 175）が今の額と同じなら取り消せる', s2, 'authenticated',
    format('select public.seller_cancel_order_shown(%L, %L, %L::jsonb)', oa, '在庫の都合',
           jsonb_build_object('shipping', 0, 'anonymous', 0, 'seller_charge', 425, 'clawed', 175, 'waived', 0, 'refund', 4000, 'to', null,
             'charges', jsonb_build_array(jsonb_build_object('id', oc, 'order_no', 1, 'amount', 425)),
             'claws', jsonb_build_array(jsonb_build_object('id', ob, 'order_no', 1, 'amount', 175)))));
  perform pg_temp.chk('C03b 取り消して、負担は取引中の注文へ 425、完了した注文から 175',
    (select o.status from public.orders o where o.id = oa) = 'cancelled' and (select o.seller_charge from public.orders o where o.id = oc) = 425
      and exists (select 1 from public.ledger_entries e where e.order_id = ob and e.kind = 'adjustment' and e.amount = -175), pg_temp.money(oc));
  -- 古いタブ（oc を開いたときは負担 0・全額 ¥500 の返金と見せていた）から続けて取り消す。今は完了した注文から 250 を引くので止め、
  -- 今の額を detail で返す（画面はこの額を見せて、もう一度押してもらう）
  begin
    perform set_config('request.jwt.claims', json_build_object('sub', s2, 'role', 'authenticated')::text, true);
    execute 'set local role authenticated';
    perform public.seller_cancel_order_shown(oc, '在庫の都合', '{"shipping":0,"anonymous":0,"seller_charge":0,"clawed":0,"waived":0,"refund":500}'::jsonb);
    execute 'reset role';
    v_got := 'no error|';
  exception when others then
    get stacked diagnostics m = message_text, v_det = pg_exception_detail;
    v_got := m || '|' || coalesce(v_det, '');
  end;
  perform pg_temp.chk('C04 古いタブの確認のままでは、2回目の取り消しで完了した注文の売上から 250 を引かない。今の額を返す',
    split_part(v_got, '|', 1) = 'pantia:cancel_changed'
      and case when split_part(v_got, '|', 2) like '{%}'
               then split_part(v_got, '|', 2)::jsonb - 'claws'
                      = '{"shipping":0,"anonymous":0,"seller_charge":0,"clawed":250,"waived":175,"refund":500,"to":null,"charges":[]}'::jsonb
                    and split_part(v_got, '|', 2)::jsonb -> 'claws'
                      = jsonb_build_array(jsonb_build_object('id', ob, 'order_no', (select o.order_no from public.orders o where o.id = ob), 'amount', 250))
               else false end
      and (select o.status from public.orders o where o.id = oc) = 'paid'
      and (select coalesce(sum(e.amount), 0) from public.ledger_entries e where e.order_id = ob) = 250, v_got);
  perform pg_temp.ok('C05 返ってきた今の額で確かめ直すと取り消せる', s2, 'authenticated',
    format('select public.seller_cancel_order_shown(%L, %L, %L::jsonb)', oc, '在庫の都合', split_part(v_got, '|', 2)));
  perform pg_temp.chk('C05b 250 を引き（完了した注文の台帳は 0）、175 は運営の負担',
    (select o.status from public.orders o where o.id = oc) = 'cancelled'
      and (select coalesce(sum(e.amount), 0) from public.ledger_entries e where e.order_id = ob) = 0
      and exists (select 1 from public.audit_logs a where a.action = 'order.seller_charge_moved' and a.target_id = oc::text
                    and (a.detail ->> 'clawed')::integer = 250 and (a.detail ->> 'waived')::integer = 175), pg_temp.money(ob));
  -- 料金の移らない注文（全額の返金）も、返金の額で照らす
  y17 := pg_temp.listing(s2, 'published', 'price = 3000');
  r := pg_temp.co2(pg_temp.nb(), jsonb_build_array(pg_temp.it(y17, 'yupack_cod', 0)));
  g := pg_temp.gid(r); oa := pg_temp.oid(r, 0);
  perform pg_temp.chk('C06 下ごしらえ（¥3,000・直接配送・着払い・入金）', pg_temp.pay(g) = 'paid', r);
  perform pg_temp.ng('C06b 返金の額が違えば止める', s2, 'authenticated',
    format('select public.seller_cancel_order_shown(%L, %L, %L::jsonb)', oa, '在庫の都合',
           '{"shipping":0,"anonymous":0,"seller_charge":0,"clawed":0,"waived":0,"refund":2999}'), 'pantia:cancel_changed');
  perform pg_temp.ng('C07 見せた額の形が違えば断る（配列）', s2, 'authenticated',
    format('select public.seller_cancel_order_shown(%L, %L, %L::jsonb)', oa, '在庫の都合', '[]'), 'pantia:bad_request');
  perform pg_temp.ok('C07b 同じ額なら取り消せる', s2, 'authenticated',
    format('select public.seller_cancel_order_shown(%L, %L, %L::jsonb)', oa, '在庫の都合',
           '{"shipping":0,"anonymous":0,"seller_charge":0,"clawed":0,"waived":0,"refund":3000}'));
  perform pg_temp.chk('C08 新しい関数はログインした人だけが呼べ、search_path を固定している',
    to_regprocedure('public.seller_cancel_order_shown(uuid, text, jsonb)') is not null
      and not has_function_privilege('anon', 'public.seller_cancel_order_shown(uuid, text, jsonb)', 'EXECUTE')
      and has_function_privilege('authenticated', 'public.seller_cancel_order_shown(uuid, text, jsonb)', 'EXECUTE')
      and (select p.prosecdef and 'search_path=""' = any (p.proconfig) from pg_proc p
           where p.oid = to_regprocedure('public.seller_cancel_order_shown(uuid, text, jsonb)')), '');

  -- 3件の箱で、別のタブから負担の移す先（入金額の大きい b）を先に取り消すと、合計（600）は同じまま移す先が c に変わる。
  -- 合計だけを照らすと古い確認（b へ移す）のまま通ってしまう（5回目の再点検 P2）
  y18 := pg_temp.listing(s2, 'published', 'price = 4000, anonymous_only = true');
  y19 := pg_temp.listing(s2, 'published', 'price = 3000');
  y20 := pg_temp.listing(s2, 'published', 'price = 2000');
  r := pg_temp.co2(pg_temp.nb(), jsonb_build_array(pg_temp.it(y18, 'yupack_cod', 0), pg_temp.an(y19, 'yupack_cod', 0), pg_temp.an(y20, 'yupack_cod', 0)));
  g := pg_temp.gid(r); oa := pg_temp.oid(r, 0); ob := pg_temp.oid(r, 1); oc := pg_temp.oid(r, 2);
  perform pg_temp.chk('C09 下ごしらえ（4,000 の「代理配送で送る」・3,000・2,000・着払い・入金）',
    pg_temp.pay(g) = 'paid' and pg_temp.is_self(oa, 0, 600, 4000, 600, 2800) and pg_temp.is_self(ob, 0, 0, 3000, 450, 2550), r);
  perform pg_temp.ok('C09b 別のタブで b（3,000）を先に取り消す（料金も負担も無いので何も動かない）', s2, 'authenticated',
    format('select public.seller_cancel_order(%L, %L)', ob, '在庫の都合'));
  perform pg_temp.ng('C09c 古い確認（負担 600 を b へ移す）のままでは、合計が同じでも止める', s2, 'authenticated',
    format('select public.seller_cancel_order_shown(%L, %L, %L::jsonb)', oa, '在庫の都合',
           jsonb_build_object('shipping', 0, 'anonymous', 0, 'seller_charge', 600, 'clawed', 0, 'waived', 0, 'refund', 4000, 'to', null,
             'charges', jsonb_build_array(jsonb_build_object('id', ob, 'order_no', 1, 'amount', 600)), 'claws', '[]'::jsonb)), 'pantia:cancel_changed');
  perform pg_temp.chk('C09d 止めたときは何も動かない', (select o.status from public.orders o where o.id = oa) = 'paid'
    and (select o.seller_charge from public.orders o where o.id = oc) = 0, pg_temp.money(oc));
  perform pg_temp.ok('C09e 今の移す先（c）を見せれば取り消せる', s2, 'authenticated',
    format('select public.seller_cancel_order_shown(%L, %L, %L::jsonb)', oa, '在庫の都合',
           jsonb_build_object('shipping', 0, 'anonymous', 0, 'seller_charge', 600, 'clawed', 0, 'waived', 0, 'refund', 4000, 'to', null,
             'charges', jsonb_build_array(jsonb_build_object('id', oc, 'order_no', 1, 'amount', 600)), 'claws', '[]'::jsonb)));
  perform pg_temp.chk('C09f 負担 600 は c へ（入金 1,700 → 1,100）', pg_temp.is_self(oc, 0, 600, 2000, 300, 1100), pg_temp.money(oc));

  -- 管理の取り消しも、確認で見せた額を DB で照らす（5回目の再点検 P1。前は照らさず、読めなかった箱を空として「運営の負担」と見せた）
  y21 := pg_temp.listing(s2, 'published', 'price = 4000, anonymous_only = true');
  y22 := pg_temp.listing(s2, 'published', 'price = 500');
  y23 := pg_temp.listing(s2, 'published', 'price = 500');
  r := pg_temp.co2(pg_temp.nb(), jsonb_build_array(pg_temp.it(y21, 'yupack_cod', 0), pg_temp.an(y22, 'yupack_cod', 0), pg_temp.an(y23, 'yupack_cod', 0)));
  g := pg_temp.gid(r); oa := pg_temp.oid(r, 0); ob := pg_temp.oid(r, 1); oc := pg_temp.oid(r, 2);
  perform pg_temp.chk('A01 下ごしらえ（C01 と同じ箱・2つ目だけ完了）', pg_temp.pay(g) = 'paid' and pg_temp.is_self(oa, 0, 600, 4000, 600, 2800), r);
  update public.orders set status = 'shipped', shipped_at = now() where id = ob;
  perform public.finish_order(ob, false);
  perform pg_temp.ng('A02 運営の取り消しも、見せた額（何も動かない）が今の額と違えば止める', null, 'service_role',
    format('select public.admin_cancel_order_shown(%L, %L, %L, %L::jsonb)', adm, oa, '試験の取り消し',
           '{"shipping":0,"anonymous":0,"seller_charge":0,"clawed":0,"waived":0,"refund":4000}'), 'pantia:cancel_changed');
  perform pg_temp.chk('A02b 止めたときは何も動かない（取り消さず、負担も移らず、台帳も同じ）',
    (select o.status from public.orders o where o.id = oa) = 'paid' and (select o.seller_charge from public.orders o where o.id = oc) = 0
      and not exists (select 1 from public.ledger_entries e where e.order_id = ob and e.kind = 'adjustment'), pg_temp.money(oa));
  perform pg_temp.eq('A03 見せた額（c へ 425・完了した b から 175）が今の額と同じなら取り消せる（返金する額を返す）', null, 'service_role',
    format('select public.admin_cancel_order_shown(%L, %L, %L, %L::jsonb) ->> %L', adm, oa, '試験の取り消し',
           jsonb_build_object('shipping', 0, 'anonymous', 0, 'seller_charge', 425, 'clawed', 175, 'waived', 0, 'refund', 4000, 'to', null,
             'charges', jsonb_build_array(jsonb_build_object('id', oc, 'order_no', 1, 'amount', 425)),
             'claws', jsonb_build_array(jsonb_build_object('id', ob, 'order_no', 1, 'amount', 175))), 'total'), '4000');
  perform pg_temp.chk('A03b 取り消して、負担は c へ 425、完了した b から 175',
    (select o.status from public.orders o where o.id = oa) = 'cancelled' and pg_temp.is_self(oc, 0, 425, 500, 75, 0)
      and exists (select 1 from public.ledger_entries e where e.order_id = ob and e.kind = 'adjustment' and e.amount = -175), pg_temp.money(oc));
  perform pg_temp.eq('A04 前の呼び方（admin_cancel_order。見せた額なし）は照らさずに取り消す（前のアプリのため）', null, 'service_role',
    format('select public.admin_cancel_order(%L, %L, %L) ->> %L', adm, oc, '試験の取り消し', 'needs_refund'), 'true');
  perform pg_temp.chk('A04b 250 を引き（完了した b の台帳は 0）、175 は運営の負担',
    (select o.status from public.orders o where o.id = oc) = 'cancelled'
      and (select coalesce(sum(e.amount), 0) from public.ledger_entries e where e.order_id = ob) = 0, pg_temp.money(ob));
  -- 支払い前の注文は何も動かない（返金の額＝合計で照らす）
  y24 := pg_temp.listing(s2, 'published', 'price = 3000');
  r := pg_temp.co2(pg_temp.nb(), jsonb_build_array(pg_temp.it(y24, 'letterpack_light')));
  od := pg_temp.oid(r, 0);
  perform pg_temp.ng('A05 支払い前の注文も、返金の額（合計 3,430）が違えば止める', null, 'service_role',
    format('select public.admin_cancel_order_shown(%L, %L, %L, %L::jsonb)', adm, od, '試験の取り消し',
           '{"shipping":0,"anonymous":0,"seller_charge":0,"clawed":0,"waived":0,"refund":3000}'), 'pantia:cancel_changed');
  perform pg_temp.eq('A05b 同じなら取り消せる（返金なし）', null, 'service_role',
    format('select public.admin_cancel_order_shown(%L, %L, %L, %L::jsonb) ->> %L', adm, od, '試験の取り消し',
           '{"shipping":0,"anonymous":0,"seller_charge":0,"clawed":0,"waived":0,"refund":3430}', 'needs_refund'), 'false');
  perform pg_temp.ng('A06 管理者でない人の id では取り消せない', null, 'service_role',
    format('select public.admin_cancel_order_shown(%L, %L, %L, null)', s2, od, '試験の取り消し'), 'pantia:not_admin');
  perform pg_temp.ng('A06b ログインした人（画面）からは呼べない', s2, 'authenticated',
    format('select public.admin_cancel_order_shown(%L, %L, %L, null)', adm, od, '試験の取り消し'), 'permission denied');
  perform pg_temp.chk('A07 管理の新しい関数は service_role だけが呼べ、照らす部品は画面から呼べない。どれも search_path を固定している',
    to_regprocedure('public.admin_cancel_order_shown(uuid, uuid, text, jsonb)') is not null
      and not has_function_privilege('anon', 'public.admin_cancel_order_shown(uuid, uuid, text, jsonb)', 'EXECUTE')
      and not has_function_privilege('authenticated', 'public.admin_cancel_order_shown(uuid, uuid, text, jsonb)', 'EXECUTE')
      and has_function_privilege('service_role', 'public.admin_cancel_order_shown(uuid, uuid, text, jsonb)', 'EXECUTE')
      and not has_function_privilege('authenticated', 'public.cancel_shown_check(jsonb, integer)', 'EXECUTE')
      and not has_function_privilege('anon', 'public.cancel_shown_check(jsonb, integer)', 'EXECUTE')
      and not has_function_privilege('authenticated', 'public.cancel_shown_norm(jsonb)', 'EXECUTE')
      and (select bool_and('search_path=""' = any (p.proconfig)) from pg_proc p
           where p.oid in (to_regprocedure('public.admin_cancel_order_shown(uuid, uuid, text, jsonb)'),
                           to_regprocedure('public.cancel_shown_check(jsonb, integer)'), to_regprocedure('public.cancel_shown_norm(jsonb)'))), '');

  -- 画面の入口 seller_cancel_order_shown は、見せた額を必ず求める（null で照らしを飛ばせない。6回目の再点検 P2）。
  -- 中身の seller_cancel_order_run は画面から呼べない
  y24 := pg_temp.listing(s2, 'published', 'price = 3000');
  r := pg_temp.co2(pg_temp.nb(), jsonb_build_array(pg_temp.it(y24, 'yupack_cod', 0)));
  g := pg_temp.gid(r); oa := pg_temp.oid(r, 0);
  perform pg_temp.chk('N01 下ごしらえ（¥3,000・着払い・入金）', pg_temp.pay(g) = 'paid', r);
  perform pg_temp.ng('N02 見せた額なし（null）では、画面の入口から取り消せない', s2, 'authenticated',
    format('select public.seller_cancel_order_shown(%L, %L, null)', oa, '在庫の都合'), 'pantia:bad_request');
  perform pg_temp.ng('N02b 中身（seller_cancel_order_run）は画面から呼べない', s2, 'authenticated',
    format('select public.seller_cancel_order_run(%L, %L, null)', oa, '在庫の都合'), 'permission denied');
  perform pg_temp.chk('N02c 止めたときは取り消していない', (select o.status from public.orders o where o.id = oa) = 'paid', pg_temp.money(oa));
  perform pg_temp.ok('N03 前の呼び方（seller_cancel_order）は、アプリを出すまでは照らさずに取り消せる（post-deploy の 20 で閉じる）', s2, 'authenticated',
    format('select public.seller_cancel_order(%L, %L)', oa, '在庫の都合'));

  -- 「代理配送で送る」の商品は、出品のあとに率か代理配送料が替わって入金額が 0 を下回ると、見積もりで proxy_ok = false を返し、
  -- 購入の確定はどの商品かを detail に入れて止める（6回目の再点検 P2）
  s3 := pg_temp.mkuser('しょっぷ', 'seller');
  perform pg_temp.ok('Q00 下ごしらえ（s3 を店舗に）', null, 'service_role', format('select public.admin_set_shop(%L, %L, true, %L, %L)', adm, s3,
      (select s.fee_rate from public.site_settings s where s.id), (select s.shop_fee_rate from public.site_settings s where s.id)));
  -- 店舗 10%: ¥700 − 70 − 600 ＝ 30（出品できる）
  lq := pg_temp.listing(s3, 'published', 'price = 700, anonymous_only = true, opt_video = true, title = $q$試験の代理配送の品$q$');
  lq2 := pg_temp.listing(s3, 'published', 'price = 700');
  perform pg_temp.eq('Q01 店舗のあいだは買える（proxy_ok = true）', b1, 'authenticated',
    format('select public.quote_listing(%L, %L::jsonb) ->> %L', lq, '{}', 'proxy_ok'), 'true');
  perform pg_temp.ok('Q01b 店舗の印を外す（15% になる）', null, 'service_role', format('select public.admin_set_shop(%L, %L, false, %L, %L)', adm, s3,
      (select s.shop_fee_rate from public.site_settings s where s.id), (select s.fee_rate from public.site_settings s where s.id)));
  -- 個人 15%: ¥700 − 105 − 600 ＝ −5
  perform pg_temp.eq('Q02 入金額が 0 を下回ると、見積もりが proxy_ok = false を返す（値段の答えは今までどおり）', b1, 'authenticated',
    format('select (public.quote_listing(%L, %L::jsonb) ->> %L) || %L || (public.quote_listing(%L, %L::jsonb) ->> %L)', lq, '{}', 'proxy_ok', '/', lq, '{}', 'total'),
    'false/700');
  perform pg_temp.eq('Q02b 「購入者の希望に合わせる」の商品はいつも proxy_ok = true（購入者が代理配送を選んでも）', b1, 'authenticated',
    format('select public.quote_listing(%L, %L::jsonb) ->> %L', lq2, '{"anonymous":true}', 'proxy_ok'), 'true');
  begin
    perform public.create_checkout(pg_temp.nb(), jsonb_build_array(pg_temp.it(lq2, 'yupack_cod', 0), pg_temp.it(lq, 'yupack_cod', 0)), 'mock', pg_temp.addr());
    v_got := 'no error|';
  exception when others then
    get stacked diagnostics m = message_text, v_det = pg_exception_detail;
    v_got := m || '|' || coalesce(v_det, '');
  end;
  perform pg_temp.chk('Q03 購入の確定は pantia:proxy_net で止め、どの商品かを detail で返す', v_got = 'pantia:proxy_net|試験の代理配送の品', v_got);
  -- 買えるかは商品の値段だけで見る（有料のオプションを足しても救わない。7回目の再点検 P2）。¥700＋動画 ¥800 でも買えない
  perform pg_temp.eq('Q04 有料のオプションを足しても proxy_ok = false のまま（値段だけで見る）', b1, 'authenticated',
    format('select public.quote_listing(%L, %L::jsonb) ->> %L', lq, '{"video":true}', 'proxy_ok'), 'false');
  begin
    perform public.create_checkout(pg_temp.nb(), jsonb_build_array(pg_temp.it(lq, 'yupack_cod', 0, '{"video":true}'::jsonb)), 'mock', pg_temp.addr());
    v_got := 'no error|';
  exception when others then
    get stacked diagnostics m = message_text, v_det = pg_exception_detail;
    v_got := m || '|' || coalesce(v_det, '');
  end;
  perform pg_temp.chk('Q04b 有料のオプションを足しても、購入の確定は pantia:proxy_net で止める', v_got = 'pantia:proxy_net|試験の代理配送の品', v_got);
  -- 同じ箱に出品者の負担の品（¥800）と購入者が選んだ品（¥900）。代理配送料が 600 から 900 に上がると、負担を受けられないのは
  -- 出品者の負担の品（800−120−900）。止めたときに名前を出すのはその品（前は箱の料金を付ける ¥900 の品の名前だった。7回目の再点検 P2）
  lq4 := pg_temp.listing(s3, 'published', 'price = 800, anonymous_only = true, title = $q$試験の負担の品$q$');
  lq5 := pg_temp.listing(s3, 'published', 'price = 900, title = $q$試験の選んだ品$q$');
  update public.site_settings set anonymous_fee = 900 where id;
  begin
    perform public.create_checkout(pg_temp.nb(), jsonb_build_array(pg_temp.it(lq4, 'yupack_cod', 0), pg_temp.an(lq5, 'yupack_cod', 0)), 'mock', pg_temp.addr());
    v_got := 'no error|';
  exception when others then
    get stacked diagnostics m = message_text, v_det = pg_exception_detail;
    v_got := m || '|' || coalesce(v_det, '');
  end;
  update public.site_settings set anonymous_fee = 600 where id;
  perform pg_temp.chk('Q05 同じ箱で止めたときは、負担を受けられない出品者の負担の品の名前を返す', v_got = 'pantia:proxy_net|試験の負担の品', v_got);

  -- 移す先は、引いても入金額が 0 を下回りにくい注文（入金額の大きい方）から（Codex の再点検 P2。前は注文の順で、¥500 に移った）
  y5 := pg_temp.listing(s2, 'published', 'price = 4000, anonymous_only = true');
  y6 := pg_temp.listing(s2, 'published', 'price = 500');
  y7 := pg_temp.listing(s2, 'published', 'price = 3000');
  r := pg_temp.co2(pg_temp.nb(), jsonb_build_array(pg_temp.it(y5, 'yupack_cod', 0), pg_temp.an(y6, 'yupack_cod', 0), pg_temp.an(y7, 'yupack_cod', 0)));
  g := pg_temp.gid(r); oa := pg_temp.oid(r, 0); ob := pg_temp.oid(r, 1); oc := pg_temp.oid(r, 2);
  perform pg_temp.chk('Y03 下ごしらえ（4,000・500・3,000 の順の箱・着払い・入金）', pg_temp.pay(g) = 'paid' and pg_temp.is_self(oa, 0, 600, 4000, 600, 2800), r);
  perform pg_temp.ok('Y03b 出品者が料金の付いた ¥4,000 を取り消す', s2, 'authenticated', format('select public.seller_cancel_order(%L, %L)', oa, '在庫の都合'));
  perform pg_temp.chk('Y03c 出品者の負担 600 は ¥3,000 の注文へ全部移る（3,000−450−600＝1,950）。¥500 の注文と運営の負担はそのまま',
    pg_temp.is_self(oc, 0, 600, 3000, 450, 1950) and pg_temp.is_self(ob, 0, 0, 500, 75, 425)
      and exists (select 1 from public.audit_logs a where a.action = 'order.seller_charge_moved' and a.target_id = oa::text
                    and (a.detail ->> 'seller_charge')::integer = 600 and (a.detail ->> 'waived')::integer = 0),
    pg_temp.money(ob) || ' / ' || pg_temp.money(oc));
  -- 1件で受けきれなければ、残りを同じ箱のほかの注文へ分ける
  y8 := pg_temp.listing(s2, 'published', 'price = 4000, anonymous_only = true');
  y9 := pg_temp.listing(s2, 'published', 'price = 600');
  y10 := pg_temp.listing(s2, 'published', 'price = 500');
  r := pg_temp.co2(pg_temp.nb(), jsonb_build_array(pg_temp.it(y8, 'letterpack_light', 430), pg_temp.an(y9, 'letterpack_light', 430),
                                                   pg_temp.an(y10, 'letterpack_light', 430)));
  g := pg_temp.gid(r); oa := pg_temp.oid(r, 0); ob := pg_temp.oid(r, 1); oc := pg_temp.oid(r, 2);
  perform pg_temp.chk('Y04 下ごしらえ（4,000・600・500 の箱・ライト・入金）', pg_temp.pay(g) = 'paid', r);
  perform pg_temp.ok('Y04b 出品者が料金の付いた ¥4,000 を取り消す', s2, 'authenticated', format('select public.seller_cancel_order(%L, %L)', oa, '在庫の都合'));
  perform pg_temp.chk('Y04c ¥600 の注文が送料 430 と負担 940 を受け（入金 0）、残りの 90 は ¥500 の注文へ（入金 335）。運営の負担は 0',
    pg_temp.is_self(ob, 430, 940, 1030, 90, 0) and pg_temp.is_self(oc, 0, 90, 500, 75, 335)
      and exists (select 1 from public.audit_logs a where a.action = 'order.seller_charge_moved' and a.target_id = oa::text
                    and (a.detail ->> 'seller_charge')::integer = 1030 and (a.detail ->> 'waived')::integer = 0),
    pg_temp.money(ob) || ' / ' || pg_temp.money(oc));

  -- 取り消しで箱の料金を移す（購入者の負担。送料の運営の分も一緒に）-----------------------------------------------------------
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

  -- 画面に出した箱の区分とお支払い合計（Codex の点検 P1。出品者が「代理配送で送る」を替えたあと、確定の時に代理配送が外れて
  -- 住所が出品者に見える・箱が分かれて画面より高い注文ができる、を止める）-------------------------------------------------------
  x1 := pg_temp.listing(s2, 'published', 'price = 4000');
  x2 := pg_temp.listing(s2, 'published', 'price = 4000, anonymous_only = true');
  x3 := pg_temp.listing(s2, 'published', 'price = 4000');
  x4 := pg_temp.listing(s2, 'published', 'price = 4000');
  x5 := pg_temp.listing(s1, 'published', 'price = 4000');
  x6 := pg_temp.listing(s1, 'published', 'price = 4000');
  x7 := pg_temp.listing(s1, 'published', 'price = 4000');
  x8 := pg_temp.listing(s2, 'published', 'price = 4000, anonymous_only = true');
  x9 := pg_temp.listing(s1, 'published', 'price = 4000');
  r := pg_temp.co2(pg_temp.nb(), jsonb_build_array(pg_temp.px(pg_temp.it(x5, 'letterpack_light', 430), 'none', 4430)));
  perform pg_temp.chk('C01 区分と合計が合えば通る（直接配送 4,430）',
    r not like 'ERR %' and pg_temp.is_money(pg_temp.oid(r, 0), 0, 430, 0, 4430, 400, 4030), r);
  r := pg_temp.co2(pg_temp.nb(), jsonb_build_array(pg_temp.px(pg_temp.an(x6, 'letterpack_light', 860), 'buyer', 5460)));
  perform pg_temp.chk('C01b 購入者の負担の代理配送＋ライト 5,460',
    r not like 'ERR %' and pg_temp.is_money(pg_temp.oid(r, 0), 600, 860, 430, 5460, 400, 4030), r);
  r := pg_temp.co2(pg_temp.nb(), jsonb_build_array(pg_temp.px(pg_temp.it(x8, 'letterpack_light', 430), 'seller', 4430)));
  perform pg_temp.chk('C01c 出品者の負担の代理配送＋ライト 4,430', r not like 'ERR %' and pg_temp.is_self(pg_temp.oid(r, 0), 430, 1030, 4430, 600, 2800), r);
  -- 画面を出したあとに、出品者が「代理配送で送る」を付けた（直接配送 → 出品者の負担）
  update public.listings set anonymous_only = true where id = x1;
  r := pg_temp.co2(pg_temp.nb(), jsonb_build_array(pg_temp.px(pg_temp.it(x1, 'letterpack_light', 430), 'none', 4430)));
  perform pg_temp.chk('C02 直接配送で見せた物が出品者の負担の代理配送に変わったら pantia:ship_changed で止める（注文は作らない）',
    r like 'ERR pantia:ship_changed%' and not exists (select 1 from public.orders o where o.listing_id = x1), r);
  -- 出品者が「代理配送で送る」を外した（出品者の負担 → 直接配送。そのまま通すと購入者の住所が出品者に見える）
  update public.listings set anonymous_only = false where id = x2;
  r := pg_temp.co2(pg_temp.nb(), jsonb_build_array(pg_temp.px(pg_temp.it(x2, 'letterpack_light', 430), 'seller', 4430)));
  perform pg_temp.chk('C03 出品者の負担の代理配送で見せた物が直接配送に変わったら pantia:ship_changed で止める（注文は作らない）',
    r like 'ERR pantia:ship_changed%' and not exists (select 1 from public.orders o where o.listing_id = x2), r);
  -- 同じ出品者の直接配送2点（ライト1箱 430・合計 8,430）を見せたあと、片方が「代理配送で送る」に変わった → DB では2箱で送料 860
  update public.listings set anonymous_only = true where id = x4;
  r := pg_temp.co2(pg_temp.nb(), jsonb_build_array(pg_temp.px(pg_temp.it(x3, 'letterpack_light', 430), 'none', 8430),
                                                   pg_temp.px(pg_temp.it(x4, 'letterpack_light', 430), 'none', 8430)));
  perform pg_temp.chk('C04 箱が分かれる道: 前の区分のままなら pantia:ship_changed', r like 'ERR pantia:ship_changed%', r);
  r := pg_temp.co2(pg_temp.nb(), jsonb_build_array(pg_temp.px(pg_temp.it(x3, 'letterpack_light', 430), 'none', 8430),
                                                   pg_temp.px(pg_temp.it(x4, 'letterpack_light', 430), 'seller', 8430)));
  perform pg_temp.chk('C04b 箱ごとの送料が合っても、合計（8,860）が画面（8,430）と違えば pantia:total_changed（注文は作らない）',
    r like 'ERR pantia:total_changed%' and not exists (select 1 from public.orders o where o.listing_id in (x3, x4)), r);
  r := pg_temp.co2(pg_temp.nb(), jsonb_build_array(pg_temp.px(pg_temp.it(x7, 'letterpack_light', 430), 'none', 4431)));
  perform pg_temp.chk('C05 合計が1円でも違えば pantia:total_changed', r like 'ERR pantia:total_changed%', r);
  perform pg_temp.chk('C06 区分・合計の形の誤りは pantia:bad_ship（知らない区分・数でない区分・文字や負の数や小数の合計）',
    pg_temp.co2(pg_temp.nb(), jsonb_build_array(pg_temp.px(pg_temp.it(x7, 'letterpack_light', 430), 'anonymous', 4430))) like 'ERR pantia:bad_ship%'
      and pg_temp.co2(pg_temp.nb(), jsonb_build_array(pg_temp.it(x7, 'letterpack_light', 430) || '{"proxy": 1}'::jsonb)) like 'ERR pantia:bad_ship%'
      and pg_temp.co2(pg_temp.nb(), jsonb_build_array(pg_temp.it(x7, 'letterpack_light', 430) || '{"shown_total": "4430"}'::jsonb)) like 'ERR pantia:bad_ship%'
      and pg_temp.co2(pg_temp.nb(), jsonb_build_array(pg_temp.it(x7, 'letterpack_light', 430) || '{"shown_total": -1}'::jsonb)) like 'ERR pantia:bad_ship%'
      and pg_temp.co2(pg_temp.nb(), jsonb_build_array(pg_temp.it(x7, 'letterpack_light', 430) || '{"shown_total": 4430.5}'::jsonb)) like 'ERR pantia:bad_ship%', '');
  perform pg_temp.chk('C06b 同じ箱で区分が違う・物ごとに合計が違う・合計を付けない物が混ざる、は pantia:bad_ship',
    pg_temp.co2(pg_temp.nb(), jsonb_build_array(pg_temp.px(pg_temp.it(x7, 'letterpack_light', 430), 'none', 8430),
                                                pg_temp.px(pg_temp.it(x9, 'letterpack_light', 430), 'buyer', 8430))) like 'ERR pantia:bad_ship%'
      and pg_temp.co2(pg_temp.nb(), jsonb_build_array(pg_temp.px(pg_temp.it(x7, 'letterpack_light', 430), 'none', 8430),
                                                      pg_temp.px(pg_temp.it(x9, 'letterpack_light', 430), 'none', 8431))) like 'ERR pantia:bad_ship%'
      and pg_temp.co2(pg_temp.nb(), jsonb_build_array(pg_temp.px(pg_temp.it(x7, 'letterpack_light', 430), 'none', 8430),
                                                      pg_temp.it(x9, 'letterpack_light', 430))) like 'ERR pantia:bad_ship%', '');
  r := pg_temp.co2(pg_temp.nb(), jsonb_build_array(pg_temp.px(pg_temp.it(x7, 'letterpack_light', 430), 'none', 8430),
                                                   pg_temp.px(pg_temp.it(x9, 'letterpack_light', 430), 'none', 8430)));
  perform pg_temp.chk('C07 同じ箱の2点（送料 430 は1回・合計 8,430）は通る', r not like 'ERR %' and (r::jsonb ->> 'total')::integer = 8430, r);

  -- キャラの出品（管理画面）も「代理配送で送る」を写す ----------------------------------------------------------------------
  perform pg_temp.chk('K01 キャラの出品の関数は anonymous_only を写し、クール便は false で書く',
    (select prosrc from pg_proc where oid = to_regprocedure('public.admin_create_character_listing(uuid,uuid,jsonb,boolean)')) like '%anonymous_only%', '');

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
  begin
    update public.orders set seller_charge = 100, seller_net = seller_net - 100 where id = ob;
    m := 'ok';
  exception when check_violation then m := 'check';
  end;
  perform pg_temp.chk('T03 出品者の負担は、出品者の負担の代理配送の注文にしか付けられない', m = 'check', m);
  begin
    update public.orders set seller_charge = 100, seller_net = seller_net - 100 where listing_id = l1;
    m := 'ok';
  exception when check_violation then m := 'check';
  end;
  perform pg_temp.chk('T03b 直接配送の注文（負担の印が null）にも出品者の負担は付けられない（null を通さない）', m = 'check', m);
  begin
    update public.orders set anonymous_by = 'seller' where listing_id = l1;
    m := 'ok';
  exception when check_violation then m := 'check';
  end;
  perform pg_temp.chk('T04 代理配送でない注文に負担の印は付けられない', m = 'check', m);
  perform pg_temp.chk('T05 部品は画面から呼べない',
    pg_temp.val(b1, 'authenticated', 'select public.ship_box_fee(''letterpack_light'', true, ''buyer'')::text') like 'ERR %permission denied%'
      and pg_temp.val(b1, 'authenticated', 'select public.ship_operator_fee(''letterpack_light'', true, ''buyer'')::text') like 'ERR %permission denied%'
      and pg_temp.val(b1, 'authenticated', 'select public.ship_seller_charge(''letterpack_light'', true, ''seller'', 600)::text') like 'ERR %permission denied%'
      and pg_temp.val(b1, 'authenticated', 'select public.proxy_price_ok(1000, 0.15, 600)::text') like 'ERR %permission denied%'
      and pg_temp.val(b1, 'authenticated', 'select public.ship_method_offered(''letterpack_light'')::text') like 'ERR %permission denied%', '');
  perform pg_temp.chk('T06 新しい購入の注文は、売上が 0 以上・運営の分が出品者の分を超えない',
    not exists (select 1 from public.orders o where o.seller_id in (s1, s2)
                  and (o.seller_net < 0 or (o.shipping_fee > 0 and o.shipping_fee - o.shipping_fee_operator <= 0))), '');

  -- 出品者の手数料・率・入金額は、購入者には見せない（2回目の再点検 P2。率から店舗かが分かるため）。出品者は seller_order_money で読む。
  -- 列の許可を外すのは、新しいアプリを出したあと（supabase/post-deploy/20_hide_seller_money.sql と同じ文をここで流す）
  y11 := pg_temp.listing(s2, 'published', 'price = 4000');
  r := pg_temp.co2(pg_temp.nb(), jsonb_build_array(pg_temp.it(y11, 'letterpack_light', 430)));
  oa := pg_temp.oid(r, 0);
  select o.buyer_id into ob from public.orders o where o.id = oa;
  perform pg_temp.eq('P01 出品者は seller_order_money で自分の注文の率・手数料・入金額を読める（個人 15%: 4,000−600＋430）', s2, 'authenticated',
    format('select (select m.fee_rate::text || '','' || m.fee || '','' || m.seller_net || '','' || m.seller_charge from public.seller_order_money(array[%L]::uuid[]) m)', oa), '0.150,600,3830,0');
  perform pg_temp.eq('P02 購入者・ほかの出品者は seller_order_money で読めない（0 行）', ob, 'authenticated',
    format('select count(*)::text from public.seller_order_money(array[%L]::uuid[])', oa), '0');
  perform pg_temp.eq('P02b ほかの出品者も 0 行', s1, 'authenticated',
    format('select count(*)::text from public.seller_order_money(array[%L]::uuid[])', oa), '0');
  perform pg_temp.chk('P03 ログインしていない人は seller_order_money を呼べない',
    to_regprocedure('public.seller_order_money(uuid[])') is not null
      and not has_function_privilege('anon', 'public.seller_order_money(uuid[])', 'EXECUTE')
      and has_function_privilege('authenticated', 'public.seller_order_money(uuid[])', 'EXECUTE')
      and (select p.prosecdef and 'search_path=""' = any (p.proconfig) from pg_proc p
           where p.oid = to_regprocedure('public.seller_order_money(uuid[])')), '');
  perform pg_temp.ng('P03b 購入者は出品者の負担（seller_charge）を表から読めない（migration のときから。率と店舗が分かるため）', ob, 'authenticated',
    format('select seller_charge from public.orders where id = %L', oa), 'permission denied');
  -- カートに入れたときに見せた配送の区分（3回目の再点検 P1。購入の画面で今の区分と違えば選び直してもらう）
  perform pg_temp.ok('K01 購入者はカートの行に、見せた区分を書ける', ob, 'authenticated',
    format('insert into public.cart_items (listing_id, options, shown_proxy) values (%L, %L::jsonb, %L)', y11, '{}', 'seller'));
  perform pg_temp.ok('K01b 置き換えるときも書ける', ob, 'authenticated',
    format('update public.cart_items set shown_proxy = %L where listing_id = %L', 'none', y11));
  perform pg_temp.ng('K02 区分は buyer・seller・none だけ', ob, 'authenticated',
    format('update public.cart_items set shown_proxy = %L where listing_id = %L', 'x', y11), 'violates check');
  perform pg_temp.eq('K03 ほかの人のカートの行は書き換えられない', s1, 'authenticated',
    format('with u as (update public.cart_items set shown_proxy = %L where listing_id = %L returning 1) select count(*)::text from u', 'seller', y11), '0');
  execute 'revoke select (fee_rate, fee, seller_net) on public.orders from authenticated';
  perform pg_temp.ng('P04 列の許可を外したあと、購入者は注文の率・手数料・入金額を読めない', ob, 'authenticated',
    format('select fee_rate, fee, seller_net from public.orders where id = %L', oa), 'permission denied');
  perform pg_temp.ng('P04b 出品者も表からは読めない（seller_order_money だけ）', s2, 'authenticated',
    format('select seller_net from public.orders where id = %L', oa), 'permission denied');
  perform pg_temp.eq('P05 列の許可を外したあとも、seller_order_money は読める', s2, 'authenticated',
    format('select (select m.seller_net::text from public.seller_order_money(array[%L]::uuid[]) m)', oa), '3830');
  perform pg_temp.eq('P06 購入者は、画面が読むほかの列（合計・送料・代理配送の負担）は今までどおり読める', ob, 'authenticated',
    format('select total || '','' || shipping_fee || '','' || shipping_fee_operator from public.orders where id = %L', oa), '4430,430,0');
end $t$;
