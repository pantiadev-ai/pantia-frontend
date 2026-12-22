-- 22 郵便局留め・配送方法・発送のまとまり（0030）
-- 先方の依頼（2026-12-20）と社長の答え（2026-12-20）:
--   ・受け取り方に「郵便局留め」。受取郵便局名・局の郵便番号と住所・受取人の氏名は必須、電話番号は任意
--   ・配送方法: ゆうパック着払い ¥0・レターパックプラス ¥600・ライト ¥430・ヤマト宅急便 着払い ¥0・クール ヤマト宅急便 着払い ¥0
--     郵便局留めはレターパックの2つだけ／匿名配送は着払いを出さない（レターパックだけ）／
--     クール便の商品が入った箱はクール ヤマト宅急便だけ（匿名配送・郵便局留めとは一緒に選べない）
--   ・郵便局留めの注文の自動の取引完了は発送から14日（自宅などは設定の日数のまま）
--   ・同じ出品者の物はまとめて1つの箱（発送のまとまり = 1回の購入 × 出品者 × 匿名配送か）。送料はまとまりに1回
-- 決まり:
--   ・配送方法は p_items の各物の "ship"。同じまとまりの物は同じ配送方法。送料はまとまりの最初の注文に付ける
--   ・合計 = 小計 ＋ 匿名配送 ＋ 送料。手数料と売上は public.order_money（送料の行き先は注文に写した shipping_fee_to）
--   ・支払い済みの注文を取り消すとき、送料が付いていて同じ箱に取引中の注文が残れば、送料はその注文へ移す。
--     残りが無い・残りが全部取引完了なら、送料も一緒に返金する。入金前の取り消しは移さない
--   ・郵便局留めの受取先は order_addresses（同じ RLS・同じ消す時期）
--   ・配送方法を送らない呼び出し（出し入れの間の前の画面）は、配送方法なし・送料 0 で通す
-- 0035（配送仕様書 2026-12-21）で変わった所（この試験の期待も合わせた。新しい決まりの全体は 26 番）:
--   ・新しい購入で選べるのはゆうパック着払い・レターパックライトだけ（プラス・ヤマトの2つは古い注文の表示のためだけに残す）
--   ・郵便局留めはレターパックライトだけ／代理配送（前の匿名配送）でも着払いを選べる／クール便の決まりはやめた
--   ・購入者の負担の代理配送のライトは2枚分（860）。画面に出した箱の送料（"ship_fee"）を送らない前の画面は、その箱を断る
create function pg_temp.co2(p_buyer uuid, p_items jsonb, p_addr jsonb default null, p_method text default 'mock') returns text language sql as $f$
  select pg_temp.val(null, 'service_role', format('select public.create_checkout(%L, %L::jsonb, %L, %L::jsonb)::text',
    p_buyer, p_items, p_method, coalesce(p_addr, pg_temp.addr())));
$f$;
-- 買う物1つ（配送方法つき）
create function pg_temp.it(p_listing uuid, p_ship text, p_opts jsonb default '{}'::jsonb) returns jsonb language sql as $f$
  select jsonb_build_object('listing_id', p_listing, 'options', p_opts) || case when p_ship is null then '{}'::jsonb else jsonb_build_object('ship', p_ship) end;
$f$;
-- 買う物1つ（配送方法と、画面に出した箱の送料つき。0035）
create function pg_temp.itf(p_listing uuid, p_ship text, p_fee integer, p_opts jsonb default '{}'::jsonb) returns jsonb language sql as $f$
  select pg_temp.it(p_listing, p_ship, p_opts) || jsonb_build_object('ship_fee', p_fee);
$f$;
-- 郵便局留めの受取先（作り物の局と住所）
create function pg_temp.po() returns jsonb language sql as $f$
  select jsonb_build_object('delivery', 'post_office', 'post_office', '試験郵便局', 'name', '試験 花子',
    'postal', '1600023', 'prefecture', '東京都', 'address1', '新宿区試験町9-9-9', 'address2', '', 'phone', '');
$f$;
create function pg_temp.paid(p_group uuid) returns text language sql as $f$
  select pg_temp.val(null, 'service_role', format('select public.mark_group_paid(%L, %L, %s)', p_group, 'mock:' || p_group::text,
    (select sum(total) from public.orders where group_id = p_group)));
$f$;
create function pg_temp.oid(r text, i integer) returns uuid language sql as $f$
  select (r::jsonb -> 'order_ids' ->> i)::uuid;
$f$;
create function pg_temp.money(p_order uuid) returns text language sql as $f$
  select format('ship %s total %s fee %s net %s', o.shipping_fee, o.total, o.fee, o.seller_net) from public.orders o where o.id = p_order;
$f$;

do $t$
declare
  adm uuid; s1 uuid; s2 uuid; b1 uuid; b2 uuid; b3 uuid; b4 uuid; b5 uuid;
  l1 uuid; l2 uuid; l3 uuid; l4 uuid; l5 uuid; l6 uuid; l7 uuid; l8 uuid; l9 uuid; lc1 uuid; lc2 uuid; lc3 uuid; lc4 uuid;
  lh uuid; lpo uuid; oh uuid; opo uuid; v_got text; v_want text;
  la uuid; lb uuid; lx uuid; ly uuid; lz uuid; lp uuid; lq uuid; lr uuid; ls uuid; lt uuid; lw uuid;
  r text; g uuid; o1 uuid; o2 uuid; o3 uuid; oa uuid; ob uuid; v_rate numeric; v_fee integer; m text; v_sum integer;
begin
  adm := pg_temp.mkuser('運営', 'buyer');
  insert into public.admin_users (user_id) values (adm);
  s1 := pg_temp.mkuser('みさき', 'seller');
  s2 := pg_temp.mkuser('ゆい', 'seller');
  b1 := pg_temp.mkuser('たろう', 'buyer');
  b2 := pg_temp.mkuser('じろう', 'buyer');
  b3 := pg_temp.mkuser('さぶろう', 'buyer');
  b4 := pg_temp.mkuser('しろう', 'buyer');
  b5 := pg_temp.mkuser('ごろう', 'buyer');
  l1 := pg_temp.listing(s1); l2 := pg_temp.listing(s1); l3 := pg_temp.listing(s2); l4 := pg_temp.listing(s1);
  l5 := pg_temp.listing(s1); l6 := pg_temp.listing(s1); l7 := pg_temp.listing(s1); l9 := pg_temp.listing(s2);
  l8 := pg_temp.listing(s1, 'published', 'anonymous_ok = true');
  lc1 := pg_temp.listing(s1, 'published', 'cool_shipping = true'); lc2 := pg_temp.listing(s1); lc3 := pg_temp.listing(s1, 'published', 'cool_shipping = true');
  lc4 := pg_temp.listing(s1, 'published', 'cool_shipping = true, anonymous_ok = true');
  lh := pg_temp.listing(s2); lpo := pg_temp.listing(s2);
  la := pg_temp.listing(s1, 'published', 'anonymous_ok = true'); lb := pg_temp.listing(s1, 'published', 'anonymous_ok = true');
  lx := pg_temp.listing(s1); ly := pg_temp.listing(s1); lz := pg_temp.listing(s1);
  lp := pg_temp.listing(s1); lq := pg_temp.listing(s1); lr := pg_temp.listing(s1); ls := pg_temp.listing(s1);
  lt := pg_temp.listing(s1); lw := pg_temp.listing(s1);
  select fee_rate into v_rate from public.site_settings where id;
  v_fee := round(3000 * v_rate)::integer;

  -- 決まりの値 -----------------------------------------------------------------------
  perform pg_temp.chk('S00 配送方法ごとの送料（古い注文の表示のため、5つとも額は残す）',
    public.ship_method_fee('yupack_cod') = 0 and public.ship_method_fee('letterpack_plus') = 600
      and public.ship_method_fee('letterpack_light') = 430 and public.ship_method_fee('yamato_cod') = 0
      and public.ship_method_fee('yamato_cool_cod') = 0 and public.ship_method_fee('sagawa') is null, '');
  -- 選べるかの決まり（引数: 配送方法・郵便局留めか・匿名配送か・クール便の商品があるか）。lib/shipping.ts の shipAllowed と同じ
  perform pg_temp.chk('S00b 郵便局留めで選べるのはレターパックライトだけ（0035）',
    not public.ship_method_allowed('letterpack_plus', true, false, false) and public.ship_method_allowed('letterpack_light', true, false, false)
      and not public.ship_method_allowed('yupack_cod', true, false, false) and not public.ship_method_allowed('yamato_cod', true, false, false)
      and not public.ship_method_allowed(null, true, false, false), '');
  perform pg_temp.chk('S00b2 代理配送でも着払い（ゆうパック）を選べる（0035。前の「匿名配送は着払いなし」をやめた）',
    public.ship_method_allowed('letterpack_light', false, true, false) and public.ship_method_allowed('yupack_cod', false, true, false)
      and not public.ship_method_allowed('yamato_cod', false, true, false), '');
  perform pg_temp.chk('S00b3 クール便の決まりはやめた（0035）。クール便の印があっても、ゆうパック着払い・ライトを選べる',
    public.ship_method_allowed('yupack_cod', false, false, true) and public.ship_method_allowed('letterpack_light', false, false, true)
      and public.ship_method_allowed('letterpack_light', true, false, true) and public.ship_method_allowed('yupack_cod', false, true, true), '');
  perform pg_temp.chk('S00b4 レターパックプラス・ヤマトの2つは、新しい購入では選べない（0035）',
    not public.ship_method_allowed('letterpack_plus', false, false, false) and not public.ship_method_allowed('yamato_cod', false, false, false)
      and not public.ship_method_allowed('yamato_cool_cod', false, false, true) and not public.ship_method_allowed('yamato_cool_cod', false, false, false), '');
  perform pg_temp.chk('S00b5 局留めの自動の取引完了は14日', public.post_office_auto_complete_days() = 14, '');
  perform pg_temp.chk('S00c 送料の行き先は出品者（手数料なし。決定 2026-12-20 社長）。lib/price-estimate.ts の SHIPPING_FEE_TO と同じ',
    public.shipping_fee_to() = 'seller', public.shipping_fee_to());
  perform pg_temp.chk('S00d 式の3つの分かれ道（lib/price-estimate.ts の orderMoney と同じ値）',
    public.order_money(3000, 600, 0.15, 'seller') = jsonb_build_object('fee', 450, 'seller_net', 3150)
      and public.order_money(3000, 600, 0.15, 'seller_fee') = jsonb_build_object('fee', 540, 'seller_net', 3060)
      and public.order_money(3000, 600, 0.15, 'operator') = jsonb_build_object('fee', 450, 'seller_net', 2550),
    public.order_money(3000, 600, 0.15, 'seller')::text);
  perform pg_temp.ng('S00e 式の部品は画面から呼べない', b1, 'authenticated', 'select public.order_money(3000, 600, 0.15, ''seller'')', 'permission denied');

  -- 自宅＋レターパックライト ------------------------------------------------------------
  r := pg_temp.co2(b1, jsonb_build_array(pg_temp.it(l1, 'letterpack_light')));
  perform pg_temp.chk('S01 自宅に届ける・レターパックライトで注文できる', r not like 'ERR %', r);
  o1 := pg_temp.oid(r, 0);
  perform pg_temp.chk('S01b 送料 ¥430 が合計に入り、手数料は商品だけに、売上には送料がそのまま入る',
    (select o.ship_method = 'letterpack_light' and o.shipping_fee = 430 and o.shipping_fee_to = 'seller' and o.shipping_fee_operator = 0
            and o.total = 3430 and o.fee = v_fee and o.seller_net = 3000 - v_fee + 430 from public.orders o where o.id = o1),
    pg_temp.money(o1));
  perform pg_temp.chk('S01c 返す合計（決済に渡す額）にも送料が入る', (r::jsonb ->> 'total')::integer = 3430, r);
  perform pg_temp.chk('S01d 自宅の受け取りの印', (select a.delivery = 'home' and a.post_office = '' from public.order_addresses a where a.order_id = o1), '');

  -- 発送のまとまり: 同じ出品者は1回 --------------------------------------------------------
  r := pg_temp.co2(b2, jsonb_build_array(pg_temp.it(l2, 'letterpack_light'), pg_temp.it(l3, 'letterpack_light'), pg_temp.it(l4, 'letterpack_light')));
  perform pg_temp.chk('S02 同じ出品者の2点は送料1回、別の出品者は別に1回。合計は 3点 × 3000 ＋ 2 × 430',
    r not like 'ERR %' and (r::jsonb ->> 'total')::integer = 3 * 3000 + 2 * 430, r);
  g := (r::jsonb ->> 'group_id')::uuid;
  perform pg_temp.chk('S02b 送料は最初の注文に付き、同じ箱のほかの注文は ¥0',
    (select o.shipping_fee from public.orders o where o.id = pg_temp.oid(r, 0)) = 430
      and (select o.shipping_fee from public.orders o where o.id = pg_temp.oid(r, 2)) = 0
      and (select o.shipping_fee from public.orders o where o.id = pg_temp.oid(r, 1)) = 430,
    (select string_agg(o.order_no || ':' || o.shipping_fee, ' ') from public.orders o where o.group_id = g));
  perform pg_temp.chk('S02c 同じ出品者の注文は同じ箱、別の出品者は別の箱。配送方法はどれにも写す',
    (select o.shipment_id from public.orders o where o.id = pg_temp.oid(r, 0)) = (select o.shipment_id from public.orders o where o.id = pg_temp.oid(r, 2))
      and (select o.shipment_id from public.orders o where o.id = pg_temp.oid(r, 0)) <> (select o.shipment_id from public.orders o where o.id = pg_temp.oid(r, 1))
      and (select count(*) from public.orders o where o.group_id = g and o.ship_method = 'letterpack_light') = 3, '');
  perform pg_temp.chk('S02d 合計で入金を確かめられる（mark_group_paid）', pg_temp.paid(g) = 'paid', '');
  r := pg_temp.co2(b3, jsonb_build_array(pg_temp.it(l5, 'letterpack_light'), pg_temp.it(l6, 'yupack_cod')));
  perform pg_temp.chk('S02e 同じ箱の物に別の配送方法は付けられない', r like 'ERR %pantia:bad_ship%', r);

  -- 着払い・クール便（0035: ヤマトの2つは新しい購入で選べない・クール便の決まりはやめた）---------------------
  r := pg_temp.co2(b1, jsonb_build_array(pg_temp.it(l5, 'yamato_cool_cod')));
  perform pg_temp.chk('S03 クール ヤマト宅急便は、新しい購入では選べない', r like 'ERR %pantia:bad_ship%', r);
  r := pg_temp.co2(b1, jsonb_build_array(pg_temp.it(lc1, 'letterpack_light'), pg_temp.it(lc2, 'letterpack_light')));
  perform pg_temp.chk('S03b クール便の印の商品も、ほかの物と同じ箱でレターパックライトで買える（送料は箱に1回）',
    r not like 'ERR %' and (r::jsonb ->> 'total')::integer = 6000 + 430
      and (select count(*) from public.orders o where o.group_id = (r::jsonb ->> 'group_id')::uuid and o.ship_method = 'letterpack_light') = 2, r);
  r := pg_temp.co2(b3, jsonb_build_array(pg_temp.it(lc3, 'yamato_cod')));
  perform pg_temp.chk('S03c 着払い（ヤマト宅急便）は、新しい購入では選べない', r like 'ERR %pantia:bad_ship%', r);
  r := pg_temp.co2(b5, jsonb_build_array(pg_temp.it(lc4, 'letterpack_plus')));
  perform pg_temp.chk('S03d レターパックプラスは、新しい購入では選べない', r like 'ERR %pantia:bad_ship%', r);
  r := pg_temp.co2(b5, jsonb_build_array(pg_temp.itf(lc4, 'yupack_cod', 0, '{"anonymous":true}')));
  perform pg_temp.chk('S03e クール便の印の商品も、代理配送（ゆうパック着払い）にできる。決済は 商品 ＋ 代理配送料',
    r not like 'ERR %' and (select o.anonymous and o.anonymous_by = 'buyer' and o.shipping_fee = 0 and o.total = 3000 + o.anonymous_fee
                              from public.orders o where o.id = pg_temp.oid(r, 0)), r);
  r := pg_temp.co2(b4, jsonb_build_array(pg_temp.it(lc3, 'letterpack_light')), pg_temp.po());
  perform pg_temp.chk('S03f クール便の印の商品も、郵便局留め（レターパックライト）にできる', r not like 'ERR %', r);

  -- 誤った配送方法・受け取り方 ------------------------------------------------------------------
  r := pg_temp.co2(b3, jsonb_build_array(pg_temp.it(l6, 'sagawa')));
  perform pg_temp.chk('S04 知らない配送方法は断る', r like 'ERR %pantia:bad_ship%', r);
  r := pg_temp.co2(b3, jsonb_build_array(jsonb_build_object('listing_id', l6, 'options', '{}'::jsonb, 'ship', 600)));
  perform pg_temp.chk('S04b 配送方法が文字でなければ断る', r like 'ERR %pantia:bad_ship%', r);
  r := pg_temp.co2(b3, jsonb_build_array(pg_temp.it(l6, 'yupack_cod')), pg_temp.addr() || '{"delivery":"locker"}');
  perform pg_temp.chk('S04c 知らない受け取り方は断る', r like 'ERR %pantia:bad_address%', r);

  -- 前の画面（配送方法を送らない）-----------------------------------------------------------
  r := pg_temp.co2(b4, jsonb_build_array(pg_temp.it(l6, null)));
  perform pg_temp.chk('S05 配送方法を送らない前の画面の注文は、配送方法なし・送料 0 で通す（出し入れの間）',
    r not like 'ERR %' and (select o.ship_method is null and o.shipping_fee = 0 and o.total = 3000 from public.orders o where o.id = pg_temp.oid(r, 0)), r);

  -- 郵便局留め ---------------------------------------------------------------------------
  r := pg_temp.co2(b2, jsonb_build_array(pg_temp.it(l7, 'yamato_cod')), pg_temp.po());
  perform pg_temp.chk('S06 郵便局留めでヤマトは選べない', r like 'ERR %pantia:bad_ship%', r);
  r := pg_temp.co2(b2, jsonb_build_array(pg_temp.it(l7, 'yupack_cod')), pg_temp.po());
  perform pg_temp.chk('S06a 郵便局留めで着払いゆうパックは選べない', r like 'ERR %pantia:bad_ship%', r);
  r := pg_temp.co2(b2, jsonb_build_array(pg_temp.it(l7, null)), pg_temp.po());
  perform pg_temp.chk('S06b 郵便局留めは配送方法が要る', r like 'ERR %pantia:bad_ship%', r);
  r := pg_temp.co2(b2, jsonb_build_array(pg_temp.it(l7, 'letterpack_light')), pg_temp.po() || '{"post_office":"試験町"}');
  perform pg_temp.chk('S06c 郵便局名は「〇〇郵便局」の形', r like 'ERR %pantia:bad_address%', r);
  r := pg_temp.co2(b2, jsonb_build_array(pg_temp.it(l7, 'letterpack_light')), pg_temp.po() || '{"post_office":""}');
  perform pg_temp.chk('S06d 郵便局名は必須', r like 'ERR %pantia:bad_address%', r);
  r := pg_temp.co2(b2, jsonb_build_array(pg_temp.it(l7, 'letterpack_light')), pg_temp.po() || jsonb_build_object('post_office', repeat('局', 28) || '郵便局'));
  perform pg_temp.chk('S06e 郵便局名は30字まで', r like 'ERR %pantia:bad_address%', r);
  r := pg_temp.co2(b2, jsonb_build_array(pg_temp.it(l7, 'letterpack_light')), pg_temp.po() || jsonb_build_object('post_office', '試験' || chr(10) || '郵便局'));
  perform pg_temp.chk('S06f 郵便局名に改行などは入れられない', r like 'ERR %pantia:bad_address%', r);
  r := pg_temp.co2(b2, jsonb_build_array(pg_temp.it(l7, 'letterpack_light')), pg_temp.po() || '{"phone":"12345"}');
  perform pg_temp.chk('S06g 電話番号は任意だが、入れたら形を確かめる', r like 'ERR %pantia:bad_address%', r);
  r := pg_temp.co2(b2, jsonb_build_array(pg_temp.it(l7, 'letterpack_light')), pg_temp.po() || '{"name":""}');
  perform pg_temp.chk('S06h 受取人の氏名は必須', r like 'ERR %pantia:bad_address%', r);
  r := pg_temp.co2(b2, jsonb_build_array(pg_temp.it(l7, 'letterpack_light')), pg_temp.po() || '{"postal":"12-34"}');
  perform pg_temp.chk('S06i 局の郵便番号は7桁', r like 'ERR %pantia:bad_address%', r);
  r := pg_temp.co2(b3, jsonb_build_array(pg_temp.it(l7, 'yupack_cod')), pg_temp.addr() || '{"phone":""}');
  perform pg_temp.chk('S06j 自宅に届けるときは電話番号が要る（今までどおり）', r like 'ERR %pantia:bad_address%', r);

  r := pg_temp.co2(b2, jsonb_build_array(pg_temp.it(l7, 'letterpack_light')), pg_temp.po());
  perform pg_temp.chk('S07 郵便局留め・レターパックライト・電話なしで注文できる', r not like 'ERR %', r);
  o2 := pg_temp.oid(r, 0);
  perform pg_temp.chk('S07a 注文に受け取り方を写す（個人情報でない印）', (select o.delivery = 'post_office' from public.orders o where o.id = o2), '');
  perform pg_temp.chk('S07b 受取先（郵便局名・局の住所・受取人の氏名）を注文に結ぶ',
    (select a.delivery = 'post_office' and a.post_office = '試験郵便局' and a.name = '試験 花子' and a.postal = '160-0023'
            and a.address1 = '新宿区試験町9-9-9' and a.phone = '' from public.order_addresses a where a.order_id = o2), '');
  perform pg_temp.eq('S07c 入金前は、出品者に受取先を見せない', s1, 'authenticated',
    format('select count(*)::text from public.order_addresses where order_id = %L', o2), '0');
  perform pg_temp.eq('S07d 出品者は入金前でも配送方法と送料を読める', s1, 'authenticated',
    format('select ship_method || %L || shipping_fee from public.orders where id = %L', '/', o2), 'letterpack_light/430');
  perform pg_temp.chk('S07e 入金', pg_temp.paid((r::jsonb ->> 'group_id')::uuid) = 'paid', '');
  perform pg_temp.eq('S07f 入金のあと、出品者は郵便局の住所・郵便局名・受取人の氏名を読める', s1, 'authenticated',
    format('select delivery || %L || post_office || %L || name || %L || postal from public.order_addresses where order_id = %L', '/', '/', '/', o2),
    'post_office/試験郵便局/試験 花子/160-0023');
  perform pg_temp.eq('S07g ほかの出品者は読めない', s2, 'authenticated',
    format('select count(*)::text from public.order_addresses where order_id = %L', o2), '0');
  perform pg_temp.eq('S07h ほかの購入者は読めない', b1, 'authenticated',
    format('select count(*)::text from public.order_addresses where order_id = %L', o2), '0');
  perform pg_temp.ng('S07i 利用者は受取先を書き換えられない', b2, 'authenticated',
    format('update public.order_addresses set post_office = %L where order_id = %L', '別の郵便局', o2), 'permission denied');

  -- 代理配送（前の匿名配送）---------------------------------------------------------------------
  r := pg_temp.co2(b3, jsonb_build_array(pg_temp.it(l8, 'yamato_cod', '{"anonymous":true}')));
  perform pg_temp.chk('S08b 代理配送でも、ヤマトは新しい購入では選べない', r like 'ERR %pantia:bad_ship%', r);
  r := pg_temp.co2(b3, jsonb_build_array(pg_temp.it(lw, 'yupack_cod', '{"anonymous":true}')));
  perform pg_temp.chk('S08 代理配送でも着払い（ゆうパック）を選べる（0035）。送料 0・決済は 商品 ＋ 代理配送料',
    r not like 'ERR %' and (select o.anonymous and o.shipping_fee = 0 and o.total = 3000 + o.anonymous_fee from public.orders o where o.id = pg_temp.oid(r, 0)), r);
  r := pg_temp.co2(b4, jsonb_build_array(pg_temp.it(lb, 'letterpack_light', '{"anonymous":true}')), pg_temp.po());
  perform pg_temp.chk('S08c0 画面に出した送料を送らない前の画面の、代理配送のライトの箱は断る（1枚分を見せて2枚分を取らない）',
    r like 'ERR %pantia:bad_ship%', r);
  r := pg_temp.co2(b4, jsonb_build_array(pg_temp.itf(l8, 'letterpack_light', 860, '{"anonymous":true}')), pg_temp.po());
  perform pg_temp.chk('S08c 代理配送と郵便局留めは一緒に選べる（合計 = 商品 ＋ 代理配送料 ＋ ライト2枚分）',
    r not like 'ERR %' and (select o.anonymous and o.total = 3000 + o.anonymous_fee + 860 and o.shipping_fee_operator = 430
                              from public.orders o where o.id = pg_temp.oid(r, 0)), r);
  o3 := pg_temp.oid(r, 0);
  perform pg_temp.chk('S08d 入金', pg_temp.paid((r::jsonb ->> 'group_id')::uuid) = 'paid', '');
  perform pg_temp.eq('S08e 匿名配送なら、郵便局留めでも出品者に受取先を見せない（今までどおり）', s1, 'authenticated',
    format('select count(*)::text from public.order_addresses where order_id = %L', o3), '0');
  r := pg_temp.co2(b5, jsonb_build_array(pg_temp.itf(la, 'letterpack_light', 860, '{"anonymous":true}'), pg_temp.it(lb, 'yupack_cod')));
  perform pg_temp.chk('S08f 同じ出品者でも、代理配送の物とそうでない物は別の箱（送料もそれぞれ）',
    r not like 'ERR %' and (select o.shipment_id from public.orders o where o.id = pg_temp.oid(r, 0)) <> (select o.shipment_id from public.orders o where o.id = pg_temp.oid(r, 1))
      and (r::jsonb ->> 'total')::integer = 6000 + 860 + (select o.anonymous_fee from public.orders o where o.id = pg_temp.oid(r, 0)), r);

  -- お金の決まりを表で守る ---------------------------------------------------------------------
  begin
    update public.orders set shipping_fee = shipping_fee + 1 where id = o1;
    m := 'ok';
  exception when check_violation then m := 'check';
  end;
  perform pg_temp.chk('S09 送料だけを書き換えると、合計・売上の決まりで止まる', m = 'check', m);
  begin
    update public.orders set ship_method = 'sagawa' where id = o1;
    m := 'ok';
  exception when check_violation then m := 'check';
  end;
  perform pg_temp.chk('S09b 知らない配送方法は表に入らない', m = 'check', m);
  begin
    update public.order_addresses set delivery = 'post_office' where order_id = o1;
    m := 'ok';
  exception when check_violation then m := 'check';
  end;
  perform pg_temp.chk('S09c 郵便局名のない郵便局留めは表に入らない', m = 'check', m);

  -- 取り消しと送料 ---------------------------------------------------------------------------
  -- 同じ箱の2件（lx に送料、ly は ¥0）。lx を出品者が取り消すと、送料は ly へ移る
  r := pg_temp.co2(b1, jsonb_build_array(pg_temp.it(lx, 'letterpack_light'), pg_temp.it(ly, 'letterpack_light')));
  g := (r::jsonb ->> 'group_id')::uuid; oa := pg_temp.oid(r, 0); ob := pg_temp.oid(r, 1);
  perform pg_temp.chk('S11 下ごしらえ（入金）', pg_temp.paid(g) = 'paid', r);
  select sum(total) into v_sum from public.orders where group_id = g;
  perform pg_temp.ok('S11b 出品者が送料の付いた注文を取り消せる', s1, 'authenticated',
    format('select public.seller_cancel_order(%L, %L)', oa, '在庫の都合'));
  perform pg_temp.chk('S11c 取り消した注文は送料を除いた額を返金する（送料は同じ箱の残りへ）',
    (select o.status = 'cancelled' and o.needs_refund and o.shipping_fee = 0 and o.total = 3000 and o.seller_net = 3000 - v_fee
       from public.orders o where o.id = oa), pg_temp.money(oa));
  perform pg_temp.chk('S11d 同じ箱の残りの注文に送料が移り、合計・売上が足し直される',
    (select o.shipping_fee = 430 and o.total = 3430 and o.seller_net = 3000 - v_fee + 430 from public.orders o where o.id = ob), pg_temp.money(ob));
  perform pg_temp.chk('S11e 購入全体の額は変わらない', (select sum(total) from public.orders where group_id = g) = v_sum, '');
  perform pg_temp.chk('S11f 送料を移したことを監査ログに残す',
    exists (select 1 from public.audit_logs a where a.action = 'order.shipping_moved' and a.target_id = oa::text
              and (a.detail ->> 'to_order')::uuid = ob and (a.detail ->> 'shipping_fee')::integer = 430), '');
  perform pg_temp.ok('S11g 残りの注文も取り消す', s1, 'authenticated', format('select public.seller_cancel_order(%L, %L)', ob, '在庫の都合'));
  perform pg_temp.chk('S11h 箱の全部を取り消したら、送料も返金する（最後の注文が送料ごと返る）',
    (select o.total = 3430 and o.shipping_fee = 430 and o.needs_refund from public.orders o where o.id = ob), pg_temp.money(ob));

  -- 残りが取引完了なら、送料は取り消した注文と一緒に返す（完了した売上はあとから動かさない）
  r := pg_temp.co2(b2, jsonb_build_array(pg_temp.it(lz, 'letterpack_light'), pg_temp.it(lp, 'letterpack_light')));
  g := (r::jsonb ->> 'group_id')::uuid; oa := pg_temp.oid(r, 0); ob := pg_temp.oid(r, 1);
  perform pg_temp.chk('S12 下ごしらえ（入金・1件だけ完了）', pg_temp.paid(g) = 'paid', r);
  update public.orders set status = 'shipped', shipped_at = now(), carrier = 'japanpost', tracking_no = 'TEST-0001' where id in (oa, ob);
  perform public.finish_order(ob, false);
  perform pg_temp.eq('S12b 運営が送料の付いた注文（発送済み）を取り消す', null, 'service_role',
    format('select (public.admin_cancel_order(%L, %L, %L) ->> %L)', adm, oa, '試験の取り消し', 'needs_refund'), 'true');
  perform pg_temp.chk('S12c 残りが完了済みなら、送料は取り消した注文と一緒に返金する',
    (select o.total = 3430 and o.shipping_fee = 430 from public.orders o where o.id = oa)
      and (select o.total = 3000 and o.shipping_fee = 0 from public.orders o where o.id = ob), pg_temp.money(oa) || ' / ' || pg_temp.money(ob));
  perform pg_temp.chk('S12d 完了した注文の台帳は変わらない',
    (select sum(e.amount) from public.ledger_entries e where e.order_id = ob) = 3000 - v_fee, '');

  -- 入金前の取り消しは移さない
  r := pg_temp.co2(b3, jsonb_build_array(pg_temp.it(lq, 'letterpack_light'), pg_temp.it(lr, 'letterpack_light')));
  oa := pg_temp.oid(r, 0); ob := pg_temp.oid(r, 1);
  perform pg_temp.eq('S13 運営が入金前の注文（送料の付いた方）を取り消す', null, 'service_role',
    format('select (public.admin_cancel_order(%L, %L, %L) ->> %L)', adm, oa, '試験の取り消し', 'needs_refund'), 'false');
  perform pg_temp.chk('S13b 入金前の取り消しでは送料を移さない（mark_group_paid の照らし合わせが変わらないように）',
    (select o.shipping_fee = 430 from public.orders o where o.id = oa) and (select o.shipping_fee = 0 from public.orders o where o.id = ob), '');
  r := pg_temp.val(b3, 'authenticated', format('select public.cancel_my_pending_group(%L)', (select group_id from public.orders where id = ob)));
  perform pg_temp.chk('S13c 購入者が購入ごと取り消せる（同じ処理の中で送料を移さない）',
    (select o.status = 'cancelled' from public.orders o where o.id = ob), r);

  -- まとめて発送 -----------------------------------------------------------------------------
  r := pg_temp.co2(b4, jsonb_build_array(pg_temp.it(ls, 'letterpack_light'), pg_temp.it(lt, 'letterpack_light'), pg_temp.it(l9, 'yupack_cod')));
  perform pg_temp.chk('S14 下ごしらえ', r not like 'ERR %' and pg_temp.paid((r::jsonb ->> 'group_id')::uuid) = 'paid', r);
  oa := pg_temp.oid(r, 0); ob := pg_temp.oid(r, 1); o3 := pg_temp.oid(r, 2);
  perform pg_temp.ng('S14b ほかの出品者は、まとめて発送の準備に入れない', s2, 'authenticated', format('select public.prepare_shipment(%L)', oa), 'pantia:bad_state');
  perform pg_temp.ng('S14c 購入者は、まとめて発送の準備に入れない', b4, 'authenticated', format('select public.prepare_shipment(%L)', oa), 'pantia:bad_state');
  perform pg_temp.ok('S14d 出品者は同じ箱の注文をまとめて発送の準備に入れる', s1, 'authenticated', format('select public.prepare_shipment(%L)', oa));
  perform pg_temp.chk('S14e 同じ箱の2件が発送の準備に入り、別の箱（別の出品者）は変わらない',
    (select count(*) from public.orders o where o.id in (oa, ob) and o.status = 'preparing') = 2
      and (select o.status from public.orders o where o.id = o3) = 'paid', '');
  perform pg_temp.ng('S14f 追跡番号の形が違えば止める', s1, 'authenticated',
    format('select public.ship_shipment(%L, %L, %L)', ob, 'japanpost', 'x'), 'pantia:bad_tracking');
  perform pg_temp.ok('S14g 出品者は同じ箱の注文を、追跡番号1つでまとめて発送できる', s1, 'authenticated',
    format('select public.ship_shipment(%L, %L, %L)', ob, 'japanpost', 'lp-1234-5678'));
  perform pg_temp.chk('S14h 同じ箱の2件が発送済み・同じ配送会社と追跡番号',
    (select count(*) from public.orders o where o.id in (oa, ob) and o.status = 'shipped' and o.carrier = 'japanpost' and o.tracking_no = 'LP-1234-5678') = 2, '');
  perform pg_temp.ng('S14i 発送済みの箱は、もう一度まとめて発送できない', s1, 'authenticated',
    format('select public.ship_shipment(%L, %L, %L)', oa, 'japanpost', 'LP-0000'), 'pantia:bad_state');

  -- 郵便局留めの自動の取引完了は発送から14日 -------------------------------------------------------
  r := pg_temp.co2(b5, jsonb_build_array(pg_temp.it(lh, 'yupack_cod')));
  oh := pg_temp.oid(r, 0);
  perform pg_temp.chk('S15 下ごしらえ（自宅・入金）', pg_temp.paid((r::jsonb ->> 'group_id')::uuid) = 'paid', r);
  r := pg_temp.co2(b3, jsonb_build_array(pg_temp.it(lpo, 'letterpack_light')), pg_temp.po());
  opo := pg_temp.oid(r, 0);
  perform pg_temp.chk('S15b 下ごしらえ（郵便局留め・入金）', pg_temp.paid((r::jsonb ->> 'group_id')::uuid) = 'paid', r);
  update public.orders set status = 'shipped', carrier = 'japanpost', tracking_no = 'TEST-0002',
         shipped_at = now() - make_interval(days => (select auto_complete_days from public.site_settings where id) + 1)
  where id in (oh, opo);
  perform public.auto_complete_orders();
  perform pg_temp.chk('S15c 設定の日数を過ぎると、自宅などの注文は自動で完了する', (select status from public.orders where id = oh) = 'completed', '');
  perform pg_temp.chk('S15d 郵便局留めの注文は、設定の日数では完了しない（局の保管の間に戻ることがある）',
    (select status from public.orders where id = opo) = 'shipped', '');
  update public.orders set shipped_at = now() - interval '14 days' + interval '1 hour' where id = opo;
  perform public.auto_complete_orders();
  perform pg_temp.chk('S15e 14日の手前ではまだ完了しない', (select status from public.orders where id = opo) = 'shipped', '');
  update public.orders set shipped_at = now() - interval '14 days' - interval '1 hour' where id = opo;
  perform public.auto_complete_orders();
  perform pg_temp.chk('S15f 発送から14日を過ぎると完了する（売上が台帳に入る）',
    (select status from public.orders where id = opo) = 'completed'
      and exists (select 1 from public.ledger_entries e where e.order_id = opo and e.kind = 'sale'), '');

  -- 集計: 出品者の売上は出品者の分の送料を含み、運営の手数料収入は運営の受け取りの送料（代理配送の再発送の分を含む）を含む ----
  -- 送料の行き先が運営の注文を1件作る（行き先を替えたときに集計が付いてくるか）
  update public.orders set shipping_fee_to = 'operator', seller_net = seller_net - shipping_fee where id = o2;
  select coalesce(sum(o.subtotal + case when o.shipping_fee_to = 'operator' then 0 else o.shipping_fee - o.shipping_fee_operator end), 0)::text into v_want
  from public.orders o where o.seller_id = s1 and o.paid_at is not null and o.status <> 'cancelled'
    and o.paid_at >= date_trunc('month', now() at time zone 'Asia/Tokyo') at time zone 'Asia/Tokyo';
  v_got := pg_temp.val(s1, 'authenticated', 'select public.seller_stats(''month'') ->> ''sales_month''');
  perform pg_temp.chk('S16 出品者の今月の売上 = 小計 ＋ 出品者が受け取る送料（運営の分は入れない）', v_got = v_want, 'got ' || v_got || ' want ' || v_want);
  v_got := pg_temp.val(s1, 'authenticated',
    'select ((public.seller_stats(''month'') ->> ''net_month'')::int <= (public.seller_stats(''month'') ->> ''sales_month'')::int)::text');
  perform pg_temp.chk('S16b 手数料後は売上より大きく出ない', v_got = 'true', v_got);
  select coalesce(sum(o.fee + o.anonymous_fee + o.seller_charge
                      + case when o.shipping_fee_to = 'operator' then o.shipping_fee else o.shipping_fee_operator end), 0)::text into v_want
  from public.orders o where o.paid_at is not null and o.status <> 'cancelled'
    and o.paid_at >= date_trunc('month', now() at time zone 'Asia/Tokyo') at time zone 'Asia/Tokyo';
  v_got := pg_temp.val(null, 'service_role', format('select public.admin_dashboard(%L) ->> %L', adm, 'fee_month'));
  perform pg_temp.chk('S16c 運営の今月の手数料収入に、運営の受け取りの送料が入る', v_got = v_want, 'got ' || v_got || ' want ' || v_want);
  update public.orders set shipping_fee_to = 'seller', seller_net = seller_net + shipping_fee where id = o2;

  -- 取引の終わりから90日で消す（今までどおり）---------------------------------------------------
  update public.orders set status = 'completed', completed_at = now() - interval '91 days' where id = o2;
  perform public.cleanup_retention();
  perform pg_temp.chk('S10 郵便局留めの受取先も、取引の終わりから90日で消える',
    not exists (select 1 from public.order_addresses a where a.order_id = o2), '');
  perform pg_temp.chk('S10b 注文の配送方法と送料は残る（お金の記録）',
    (select o.ship_method = 'letterpack_light' and o.shipping_fee = 430 from public.orders o where o.id = o2), '');
end $t$;
