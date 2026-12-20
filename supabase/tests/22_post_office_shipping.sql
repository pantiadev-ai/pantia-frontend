-- 22 郵便局留めと配送方法（0030）
-- 先方の依頼（2026-12-20）:
--   ・受け取り方に「郵便局留め」（自宅住所を出品者に知らせず、指定の郵便局で受け取る）。
--     受取郵便局名・局の郵便番号と住所・受取人の氏名は必須、電話番号は任意
--   ・配送方法を選ぶ（金額の計算に入れる）: ゆうパック着払い ¥0・レターパックプラス ¥600・レターパックライト ¥430・
--     ヤマト宅急便 着払い ¥0・クール ヤマト宅急便 着払い ¥0。郵便局留めは日本郵便の3つだけ
-- 決まり:
--   ・送料は注文ごと（1点ずつ）。合計 = 小計 ＋ 匿名配送 ＋ 送料
--   ・送料の行き先は public.shipping_fee_to()（社長の答えまで仮に 'seller' = 出品者の売上に入れ、販売手数料はかけない）
--   ・郵便局留めの受取先は order_addresses に入れる（同じ RLS・同じ消す時期）
--   ・配送方法を送らない呼び出し（migration とアプリの出し入れの間の前の画面）は、配送方法なし・送料 0 で通す
create function pg_temp.co2(p_buyer uuid, p_items jsonb, p_addr jsonb, p_method text default 'mock') returns text language sql as $f$
  select pg_temp.val(null, 'service_role', format('select public.create_checkout(%L, %L::jsonb, %L, %L::jsonb)::text',
    p_buyer, p_items, p_method, p_addr));
$f$;
create function pg_temp.one(p_listing uuid) returns jsonb language sql as $f$
  select jsonb_build_array(jsonb_build_object('listing_id', p_listing, 'options', '{}'::jsonb));
$f$;
-- 郵便局留めの受取先（作り物の局と住所）
create function pg_temp.po(p_ship text default 'letterpack_plus') returns jsonb language sql as $f$
  select jsonb_build_object('delivery', 'post_office', 'post_office', '試験郵便局', 'name', '試験 花子',
    'postal', '1600023', 'prefecture', '東京都', 'address1', '新宿区試験町9-9-9', 'address2', '', 'phone', '', 'ship', p_ship);
$f$;
create function pg_temp.paid(p_group uuid) returns text language sql as $f$
  select pg_temp.val(null, 'service_role', format('select public.mark_group_paid(%L, %L, %s)', p_group, 'mock:' || p_group::text,
    (select sum(total) from public.orders where group_id = p_group)));
$f$;

do $t$
declare
  s1 uuid; s2 uuid; b1 uuid; b2 uuid; b3 uuid;
  l1 uuid; l2 uuid; l3 uuid; l4 uuid; l5 uuid; l6 uuid; l7 uuid; l8 uuid; l9 uuid;
  r text; g uuid; o1 uuid; o2 uuid; o3 uuid; v_rate numeric; v_fee integer; m text;
begin
  s1 := pg_temp.mkuser('みさき', 'seller');
  s2 := pg_temp.mkuser('ゆい', 'seller');
  b1 := pg_temp.mkuser('たろう', 'buyer');
  b2 := pg_temp.mkuser('じろう', 'buyer');
  b3 := pg_temp.mkuser('さぶろう', 'buyer');
  l1 := pg_temp.listing(s1); l2 := pg_temp.listing(s1); l3 := pg_temp.listing(s2);
  l4 := pg_temp.listing(s1); l5 := pg_temp.listing(s1); l6 := pg_temp.listing(s1);
  l7 := pg_temp.listing(s1); l8 := pg_temp.listing(s1, 'published', 'anonymous_ok = true'); l9 := pg_temp.listing(s2);
  select fee_rate into v_rate from public.site_settings where id;

  -- 決まりの値 -----------------------------------------------------------------------
  perform pg_temp.chk('S00 配送方法ごとの送料（日本郵便3つ・ヤマト2つ）',
    public.ship_method_fee('yupack_cod') = 0 and public.ship_method_fee('letterpack_plus') = 600
      and public.ship_method_fee('letterpack_light') = 430 and public.ship_method_fee('yamato_cod') = 0
      and public.ship_method_fee('yamato_cool_cod') = 0 and public.ship_method_fee('sagawa') is null,
    format('%s/%s/%s/%s/%s', public.ship_method_fee('yupack_cod'), public.ship_method_fee('letterpack_plus'),
      public.ship_method_fee('letterpack_light'), public.ship_method_fee('yamato_cod'), public.ship_method_fee('yamato_cool_cod')));
  perform pg_temp.chk('S00b 日本郵便の配送方法は3つ（郵便局留めで選べる物）',
    public.ship_method_japanpost('yupack_cod') and public.ship_method_japanpost('letterpack_plus')
      and public.ship_method_japanpost('letterpack_light') and not public.ship_method_japanpost('yamato_cod')
      and not public.ship_method_japanpost('yamato_cool_cod') and not coalesce(public.ship_method_japanpost(null), false), '');
  perform pg_temp.chk('S00c 送料の行き先は仮に出品者（手数料なし）。lib/price-estimate.ts の SHIPPING_FEE_TO と同じ',
    public.shipping_fee_to() = 'seller', public.shipping_fee_to());
  perform pg_temp.chk('S00d 式: 手数料は小計だけに、送料はそのまま売上に足す',
    public.order_money(3000, 600, 0.15) = jsonb_build_object('fee', 450, 'seller_net', 3150),
    public.order_money(3000, 600, 0.15)::text);
  perform pg_temp.ng('S00e 式の部品は画面から呼べない', b1, 'authenticated', 'select public.order_money(3000, 600, 0.15)', 'permission denied');

  -- 自宅＋レターパックプラス ------------------------------------------------------------
  r := pg_temp.co2(b1, pg_temp.one(l1), pg_temp.addr() || '{"ship":"letterpack_plus"}');
  perform pg_temp.chk('S01 自宅に届ける・レターパックプラスで注文できる', r not like 'ERR %', r);
  o1 := (r::jsonb -> 'order_ids' ->> 0)::uuid;
  v_fee := round(3000 * v_rate)::integer;
  perform pg_temp.chk('S01b 送料 ¥600 が合計に入り、手数料は商品だけに、売上には送料がそのまま入る',
    (select o.ship_method = 'letterpack_plus' and o.shipping_fee = 600 and o.shipping_fee_to = 'seller'
            and o.total = 3600 and o.fee = v_fee and o.seller_net = 3000 - v_fee + 600 from public.orders o where o.id = o1),
    (select format('%s/%s/%s total %s fee %s net %s', o.ship_method, o.shipping_fee, o.shipping_fee_to, o.total, o.fee, o.seller_net)
       from public.orders o where o.id = o1));
  perform pg_temp.chk('S01c 返す合計（決済に渡す額）にも送料が入る', (r::jsonb ->> 'total')::integer = 3600, r);
  perform pg_temp.chk('S01d 自宅の受け取りの印', (select a.delivery = 'home' and a.post_office = '' from public.order_addresses a where a.order_id = o1), '');

  -- まとめ買い（2人の出品者・3点）とレターパックライト ----------------------------------------
  r := pg_temp.co2(b2, jsonb_build_array(jsonb_build_object('listing_id', l2, 'options', '{}'::jsonb),
                                         jsonb_build_object('listing_id', l3, 'options', '{}'::jsonb),
                                         jsonb_build_object('listing_id', l4, 'options', '{}'::jsonb)),
                   pg_temp.addr() || '{"ship":"letterpack_light"}');
  perform pg_temp.chk('S02 まとめ買いでも送料は注文（1点）ごとに ¥430。合計は 3点 × (3000 + 430)',
    r not like 'ERR %' and (r::jsonb ->> 'total')::integer = 3 * 3430
      and (select count(*) from public.orders o where o.group_id = (r::jsonb ->> 'group_id')::uuid and o.shipping_fee = 430) = 3, r);
  g := (r::jsonb ->> 'group_id')::uuid;
  perform pg_temp.chk('S02b 合計で入金を確かめられる（mark_group_paid）', pg_temp.paid(g) not like 'ERR %', pg_temp.paid(g));

  -- 着払い ---------------------------------------------------------------------------
  r := pg_temp.co2(b1, pg_temp.one(l5), pg_temp.addr() || '{"ship":"yamato_cool_cod"}');
  perform pg_temp.chk('S03 着払い（クール ヤマト宅急便）は送料 ¥0。受け取りのときに払う',
    r not like 'ERR %' and (select o.shipping_fee = 0 and o.total = 3000 and o.ship_method = 'yamato_cool_cod'
                            from public.orders o where o.id = (r::jsonb -> 'order_ids' ->> 0)::uuid), r);

  -- 誤った配送方法 ------------------------------------------------------------------------
  r := pg_temp.co2(b1, pg_temp.one(l6), pg_temp.addr() || '{"ship":"sagawa"}');
  perform pg_temp.chk('S04 知らない配送方法は断る', r like 'ERR %pantia:bad_ship%', r);
  r := pg_temp.co2(b1, pg_temp.one(l6), pg_temp.addr() || '{"ship":600}');
  perform pg_temp.chk('S04b 配送方法が文字でなければ断る', r like 'ERR %pantia:bad_ship%', r);
  r := pg_temp.co2(b1, pg_temp.one(l6), pg_temp.addr() || '{"delivery":"locker"}');
  perform pg_temp.chk('S04c 知らない受け取り方は断る', r like 'ERR %pantia:bad_address%', r);

  -- 前の画面（配送方法を送らない）-----------------------------------------------------------
  r := pg_temp.co2(b3, pg_temp.one(l6), pg_temp.addr());
  perform pg_temp.chk('S05 配送方法を送らない前の画面の注文は、配送方法なし・送料 0 で通す（出し入れの間）',
    r not like 'ERR %' and (select o.ship_method is null and o.shipping_fee = 0 and o.total = 3000
                            from public.orders o where o.id = (r::jsonb -> 'order_ids' ->> 0)::uuid), r);

  -- 郵便局留め ---------------------------------------------------------------------------
  r := pg_temp.co2(b2, pg_temp.one(l7), pg_temp.po('yamato_cod'));
  perform pg_temp.chk('S06 郵便局留めでヤマトは選べない', r like 'ERR %pantia:bad_ship%', r);
  r := pg_temp.co2(b2, pg_temp.one(l7), pg_temp.po() - 'ship');
  perform pg_temp.chk('S06b 郵便局留めは配送方法が要る', r like 'ERR %pantia:bad_ship%', r);
  r := pg_temp.co2(b2, pg_temp.one(l7), pg_temp.po() || '{"post_office":"試験町"}');
  perform pg_temp.chk('S06c 郵便局名は「〇〇郵便局」の形', r like 'ERR %pantia:bad_address%', r);
  r := pg_temp.co2(b2, pg_temp.one(l7), pg_temp.po() || '{"post_office":""}');
  perform pg_temp.chk('S06d 郵便局名は必須', r like 'ERR %pantia:bad_address%', r);
  r := pg_temp.co2(b2, pg_temp.one(l7), pg_temp.po() || jsonb_build_object('post_office', repeat('局', 28) || '郵便局'));
  perform pg_temp.chk('S06e 郵便局名は30字まで', r like 'ERR %pantia:bad_address%', r);
  r := pg_temp.co2(b2, pg_temp.one(l7), pg_temp.po() || jsonb_build_object('post_office', '試験' || chr(10) || '郵便局'));
  perform pg_temp.chk('S06f 郵便局名に改行などは入れられない', r like 'ERR %pantia:bad_address%', r);
  r := pg_temp.co2(b2, pg_temp.one(l7), pg_temp.po() || '{"phone":"12345"}');
  perform pg_temp.chk('S06g 電話番号は任意だが、入れたら形を確かめる', r like 'ERR %pantia:bad_address%', r);
  r := pg_temp.co2(b2, pg_temp.one(l7), pg_temp.po() || '{"name":""}');
  perform pg_temp.chk('S06h 受取人の氏名は必須', r like 'ERR %pantia:bad_address%', r);
  r := pg_temp.co2(b2, pg_temp.one(l7), pg_temp.po() || '{"postal":"12-34"}');
  perform pg_temp.chk('S06i 局の郵便番号は7桁', r like 'ERR %pantia:bad_address%', r);
  r := pg_temp.co2(b1, pg_temp.one(l7), pg_temp.addr() || '{"phone":"","ship":"yupack_cod"}');
  perform pg_temp.chk('S06j 自宅に届けるときは電話番号が要る（今までどおり）', r like 'ERR %pantia:bad_address%', r);

  r := pg_temp.co2(b2, pg_temp.one(l7), pg_temp.po());
  perform pg_temp.chk('S07 郵便局留め・レターパックプラス・電話なしで注文できる', r not like 'ERR %', r);
  o2 := (r::jsonb -> 'order_ids' ->> 0)::uuid;
  perform pg_temp.chk('S07b 受取先（郵便局名・局の住所・受取人の氏名）を注文に結ぶ',
    (select a.delivery = 'post_office' and a.post_office = '試験郵便局' and a.name = '試験 花子' and a.postal = '160-0023'
            and a.address1 = '新宿区試験町9-9-9' and a.phone = '' from public.order_addresses a where a.order_id = o2),
    coalesce((select format('%s/%s/%s/%s/%s', a.delivery, a.post_office, a.name, a.postal, a.phone) from public.order_addresses a where a.order_id = o2), '(なし)'));
  perform pg_temp.eq('S07c 入金前は、出品者に受取先を見せない', s1, 'authenticated',
    format('select count(*)::text from public.order_addresses where order_id = %L', o2), '0');
  perform pg_temp.eq('S07d 出品者は入金前でも配送方法と送料を読める', s1, 'authenticated',
    format('select ship_method || %L || shipping_fee from public.orders where id = %L', '/', o2), 'letterpack_plus/600');
  perform pg_temp.chk('S07e 入金', pg_temp.paid((r::jsonb ->> 'group_id')::uuid) not like 'ERR %', '');
  perform pg_temp.eq('S07f 入金のあと、出品者は郵便局の住所・郵便局名・受取人の氏名を読める', s1, 'authenticated',
    format('select delivery || %L || post_office || %L || name || %L || postal from public.order_addresses where order_id = %L', '/', '/', '/', o2),
    'post_office/試験郵便局/試験 花子/160-0023');
  perform pg_temp.eq('S07g ほかの出品者は読めない', s2, 'authenticated',
    format('select count(*)::text from public.order_addresses where order_id = %L', o2), '0');
  perform pg_temp.eq('S07h ほかの購入者は読めない', b1, 'authenticated',
    format('select count(*)::text from public.order_addresses where order_id = %L', o2), '0');
  perform pg_temp.ng('S07i 利用者は受取先を書き換えられない', b2, 'authenticated',
    format('update public.order_addresses set post_office = %L where order_id = %L', '別の郵便局', o2), 'permission denied');

  -- 匿名配送と郵便局留め ---------------------------------------------------------------------
  r := pg_temp.co2(b1, jsonb_build_array(jsonb_build_object('listing_id', l8, 'options', '{"anonymous":true}'::jsonb)), pg_temp.po('yupack_cod'));
  perform pg_temp.chk('S08 匿名配送と郵便局留めは一緒に選べる（合計 = 商品 ＋ 匿名配送 ＋ 送料0）',
    r not like 'ERR %' and (select o.anonymous and o.total = 3000 + o.anonymous_fee and o.shipping_fee = 0
                            from public.orders o where o.id = (r::jsonb -> 'order_ids' ->> 0)::uuid), r);
  o3 := (r::jsonb -> 'order_ids' ->> 0)::uuid;
  perform pg_temp.chk('S08b 入金', pg_temp.paid((r::jsonb ->> 'group_id')::uuid) not like 'ERR %', '');
  perform pg_temp.eq('S08c 匿名配送なら、郵便局留めでも出品者に受取先を見せない（今までどおり）', s1, 'authenticated',
    format('select count(*)::text from public.order_addresses where order_id = %L', o3), '0');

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

  -- 取引の終わりから90日で消す（今までどおり）---------------------------------------------------
  update public.orders set status = 'completed', completed_at = now() - interval '91 days' where id = o2;
  perform public.cleanup_retention();
  perform pg_temp.chk('S10 郵便局留めの受取先も、取引の終わりから90日で消える',
    not exists (select 1 from public.order_addresses a where a.order_id = o2), '');
  perform pg_temp.chk('S10b 注文の配送方法と送料は残る（お金の記録）',
    (select o.ship_method = 'letterpack_plus' and o.shipping_fee = 600 from public.orders o where o.id = o2), '');
end $t$;
