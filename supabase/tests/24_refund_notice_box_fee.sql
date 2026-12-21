-- 24 取り消しで購入者へ出す返金の文は、実際の返金額（0033。0032 の点検の指摘 P2）
-- 何が起きていたか: 同じ箱で買った注文の、料金（送料・匿名配送の料金）の付いた方を返金つきで取り消すと、料金は同じ箱の取引中の注文へ移り
--   （trigger orders_shipping_on_cancel → box_fee_give）、返金は移したあとの total。なのに通知とチャットは「全額返金」と書いていた
-- 決まり:
--   ・通知とチャットに、返金する額（取り消したあとの total）を書く。「全額」とは書かない
--   ・料金が同じ箱のほかの注文へ移ったときは、移った物を書いて「同じ箱で届くほかの注文に移りました」を足す
--   ・移す先が無い（箱の残りが無い）取り消しは、料金を含む額を書き、「移りました」は書かない
--   ・入金前の取り消し（返金なし）は、返金の文を出さない
-- 0035（配送仕様書 2026-12-21）で変わった所: 名前は「代理配送料」。レターパックプラスは選べないので、配送方法はレターパックライト
--   （購入者の負担の代理配送は2枚分 ¥860。直接配送は ¥430）
create function pg_temp.co2(p_buyer uuid, p_items jsonb) returns text language sql as $f$
  select pg_temp.val(null, 'service_role', format('select public.create_checkout(%L, %L::jsonb, %L, %L::jsonb)::text',
    p_buyer, p_items, 'mock', pg_temp.addr()));
$f$;
-- 買う物1つ（p_anon で代理配送。配送方法はレターパックライト。画面に出した箱の送料は 代理配送 ¥860・直接配送 ¥430）
create function pg_temp.it(p_listing uuid, p_anon boolean) returns jsonb language sql as $f$
  select jsonb_build_object('listing_id', p_listing, 'options', case when p_anon then '{"anonymous":true}'::jsonb else '{}'::jsonb end,
                            'ship', 'letterpack_light', 'ship_fee', case when p_anon then 860 else 430 end);
$f$;
-- 買う物1つ（匿名配送・配送方法を送らない前の画面の形。送料は 0。23 番の A10 と同じ）
create function pg_temp.noship(p_listing uuid) returns jsonb language sql as $f$
  select jsonb_build_object('listing_id', p_listing, 'options', '{"anonymous":true}'::jsonb);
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
-- 購入者に届いた取り消しの通知の本文
create function pg_temp.notice(p_buyer uuid, p_order uuid) returns text language sql as $f$
  select n.body from public.notifications n
  where n.user_id = p_buyer and n.title = '注文がキャンセルされました' and n.link = '/orders/' || p_order::text
  limit 1;
$f$;
-- チャットに出た取り消しの一言
create function pg_temp.chat(p_order uuid) returns text language sql as $f$
  select m.body from public.messages m
  where m.order_id = p_order and m.kind = 'system' and m.body like '%キャンセルされました%'
  limit 1;
$f$;
create function pg_temp.yen(p_order uuid) returns text language sql as $f$
  select '¥' || to_char(o.total, 'FM999,999,990') from public.orders o where o.id = p_order;
$f$;

do $t$
declare
  adm uuid; s1 uuid; b1 uuid; b2 uuid; b3 uuid; b4 uuid; b5 uuid; b6 uuid;
  a1 uuid; a2 uuid; a3 uuid; a4 uuid; a5 uuid; a6 uuid; a7 uuid; a8 uuid; a9 uuid; a10 uuid; a11 uuid; a12 uuid;
  r text; g uuid; oa uuid; ob uuid; v text; c text;
begin
  update public.site_settings set anonymous_fee = 900 where id;
  adm := pg_temp.mkuser('運営', 'buyer');
  insert into public.admin_users (user_id) values (adm);
  s1 := pg_temp.mkuser('みさき', 'seller');
  b1 := pg_temp.mkuser('たろう', 'buyer');
  b2 := pg_temp.mkuser('じろう', 'buyer');
  b3 := pg_temp.mkuser('さぶろう', 'buyer');
  b4 := pg_temp.mkuser('しろう', 'buyer');
  a1 := pg_temp.listing(s1, 'published', 'anonymous_ok = true'); a2 := pg_temp.listing(s1, 'published', 'anonymous_ok = true');
  a3 := pg_temp.listing(s1, 'published', 'anonymous_ok = true'); a4 := pg_temp.listing(s1, 'published', 'anonymous_ok = true');
  a5 := pg_temp.listing(s1); a6 := pg_temp.listing(s1);
  a7 := pg_temp.listing(s1, 'published', 'anonymous_ok = true'); a8 := pg_temp.listing(s1, 'published', 'anonymous_ok = true');
  a9 := pg_temp.listing(s1, 'published', 'anonymous_ok = true'); a10 := pg_temp.listing(s1, 'published', 'anonymous_ok = true');
  a11 := pg_temp.listing(s1, 'published', 'anonymous_ok = true'); a12 := pg_temp.listing(s1, 'published', 'anonymous_ok = true');
  b5 := pg_temp.mkuser('ごろう', 'buyer');
  b6 := pg_temp.mkuser('ろくろう', 'buyer');

  -- 1. 出品者が料金の付いた注文を取り消す（箱の残りがある → 料金が移る）------------------------------------
  -- X ¥3,000 と Y ¥2,000 の例と同じ形（ここではどちらも ¥3,000）。A = ¥3,000 ＋ 代理配送料 ¥900 ＋ 送料 ¥860 = ¥4,760、B = ¥3,000
  r := pg_temp.co2(b1, jsonb_build_array(pg_temp.it(a1, true), pg_temp.it(a2, true)));
  g := pg_temp.gid(r); oa := pg_temp.oid(r, 0); ob := pg_temp.oid(r, 1);
  perform pg_temp.chk('N00 下ごしらえ（2点を匿名配送で買って入金）', r not like 'ERR %' and pg_temp.pay(g) = 'paid', r);
  perform pg_temp.ok('N01 出品者が料金の付いた注文を取り消す', s1, 'authenticated', format('select public.seller_cancel_order(%L, %L)', oa, '在庫の都合'));
  v := pg_temp.notice(b1, oa); c := pg_temp.chat(oa);
  perform pg_temp.chk('N01b 返金は料金を移したあとの ¥3,000（下ごしらえの確かめ）', pg_temp.yen(oa) = '¥3,000', pg_temp.yen(oa));
  perform pg_temp.chk('N01c 通知に、実際に返す額（移したあとの total）を書く', v like '%' || pg_temp.yen(oa) || ' を返金します%', v);
  perform pg_temp.chk('N01d 通知に、送料・匿名配送の料金が同じ箱のほかの注文へ移ったと書く',
    v like '%送料・代理配送料は、同じ箱で届くほかの注文に移りました%', v);
  perform pg_temp.chk('N01e 通知に「全額」と書かない', v not like '%全額%', v);
  perform pg_temp.chk('N01f チャットにも、実際に返す額と移ったことを書く（「全額」と書かない）',
    c like '%' || pg_temp.yen(oa) || ' を返金%' and c like '%送料・代理配送料は、同じ箱で届くほかの注文に移りました%' and c not like '%全額%', c);

  -- 2. 残りも取り消す（移す先が無い → 料金ごと返す）-----------------------------------------------------------
  perform pg_temp.ok('N02 残りの注文も取り消す', s1, 'authenticated', format('select public.seller_cancel_order(%L, %L)', ob, '在庫の都合'));
  v := pg_temp.notice(b1, ob); c := pg_temp.chat(ob);
  perform pg_temp.chk('N02b 返金は料金ごとの ¥4,760（下ごしらえの確かめ）', pg_temp.yen(ob) = '¥4,760', pg_temp.yen(ob));
  perform pg_temp.chk('N02c 箱の残りが無い取り消しは、送料・匿名配送の料金を含む額を書き、「移りました」と書かない',
    v like '%¥4,760 を返金します%' and v not like '%移りました%' and v not like '%全額%', v);
  perform pg_temp.chk('N02d チャットも同じ', c like '%¥4,760 を返金%' and c not like '%移りました%' and c not like '%全額%', c);

  -- 3. 運営が料金の付いた注文を取り消す（箱の残りがある）-----------------------------------------------------
  r := pg_temp.co2(b2, jsonb_build_array(pg_temp.it(a3, true), pg_temp.it(a4, true)));
  g := pg_temp.gid(r); oa := pg_temp.oid(r, 0); ob := pg_temp.oid(r, 1);
  perform pg_temp.chk('N03 下ごしらえ（2点を匿名配送で買って入金）', r not like 'ERR %' and pg_temp.pay(g) = 'paid', r);
  perform pg_temp.eq('N03b 運営が料金の付いた注文を取り消す。返す total は返金する額（移したあと）', null, 'service_role',
    format('select (public.admin_cancel_order(%L, %L, %L) ->> %L)', adm, oa, '試験の取り消し', 'total'), '3000');
  v := pg_temp.notice(b2, oa); c := pg_temp.chat(oa);
  perform pg_temp.chk('N03c 通知に、実際に返す額と移ったことを書く（「全額」と書かない）',
    v like '%¥3,000 を返金します%' and v like '%送料・代理配送料は、同じ箱で届くほかの注文に移りました%' and v not like '%全額%', v);
  perform pg_temp.chk('N03d チャットも同じ',
    c like '%¥3,000 を返金%' and c like '%送料・代理配送料は、同じ箱で届くほかの注文に移りました%' and c not like '%全額%', c);
  perform pg_temp.eq('N03e 運営が残りを取り消す（移す先が無い）', null, 'service_role',
    format('select (public.admin_cancel_order(%L, %L, %L) ->> %L)', adm, ob, '試験の取り消し', 'total'), '4760');
  v := pg_temp.notice(b2, ob);
  perform pg_temp.chk('N03f 移す先が無い運営の取り消しは、料金を含む額を書き、「移りました」と書かない',
    v like '%¥4,760 を返金します%' and v not like '%移りました%' and v not like '%全額%', v);

  -- 4. 送料だけが移る（匿名配送なし）→ 移った物だけを書く --------------------------------------------------
  r := pg_temp.co2(b3, jsonb_build_array(pg_temp.it(a5, false), pg_temp.it(a6, false)));
  g := pg_temp.gid(r); oa := pg_temp.oid(r, 0); ob := pg_temp.oid(r, 1);
  perform pg_temp.chk('N04 下ごしらえ（2点を匿名配送なしで買って入金）', r not like 'ERR %' and pg_temp.pay(g) = 'paid', r);
  perform pg_temp.ok('N04b 出品者が送料の付いた注文を取り消す', s1, 'authenticated', format('select public.seller_cancel_order(%L, %L)', oa, '在庫の都合'));
  v := pg_temp.notice(b3, oa);
  perform pg_temp.chk('N04c 送料だけが移ったときは、送料が移ったとだけ書く（匿名配送の料金とは書かない）',
    v like '%¥3,000 を返金します%' and v like '%送料は、同じ箱で届くほかの注文に移りました%' and v not like '%代理配送%' and v not like '%全額%', v);

  -- 5. 料金の付いていない注文を取り消す → 移らないので「移りました」と書かない --------------------------------------
  perform pg_temp.ok('N05 料金の付いていない残りの注文を取り消す（送料は移ってきている）', s1, 'authenticated',
    format('select public.seller_cancel_order(%L, %L)', ob, '在庫の都合'));
  v := pg_temp.notice(b3, ob);
  perform pg_temp.chk('N05b 移ってきた送料を含む額（¥3,430）を書き、「移りました」と書かない',
    v like '%¥3,430 を返金します%' and v not like '%移りました%', v);

  -- 6. 入金前に運営が取り消す → 返金の文を出さない ---------------------------------------------------------
  r := pg_temp.co2(b4, jsonb_build_array(pg_temp.it(a7, true), pg_temp.it(a8, true)));
  oa := pg_temp.oid(r, 0);
  perform pg_temp.eq('N06 運営が入金前の注文を取り消す', null, 'service_role',
    format('select (public.admin_cancel_order(%L, %L, %L) ->> %L)', adm, oa, '試験の取り消し', 'needs_refund'), 'false');
  v := pg_temp.notice(b4, oa);
  perform pg_temp.chk('N06b 入金前の取り消しの通知には、返金の文を書かない', v is not null and v not like '%返金%', coalesce(v, '(通知なし)'));

  -- 7. 入金前の注文は、出品者は取り消せない（行は変わらない。#41 の点検 P2 の1件目の確かめ）-----------------------------
  ob := pg_temp.oid(r, 1);
  perform pg_temp.ng('N07 入金前（pending）の注文に出品者の取り消しを呼ぶと bad_state で止まる', s1, 'authenticated',
    format('select public.seller_cancel_order(%L, %L)', ob, '在庫の都合'), 'bad_state');
  perform pg_temp.chk('N07b 止まった注文の行はそのまま（入金待ち・取り消しの印なし・返金の印なし・料金も同じ）',
    (select o.status = 'pending' and o.cancelled_at is null and o.cancel_reason is null and not o.needs_refund
            and o.anonymous_fee = 0 and o.shipping_fee = 0 and o.total = 3000 from public.orders o where o.id = ob),
    (select format('%s anon %s ship %s total %s', o.status, o.anonymous_fee, o.shipping_fee, o.total) from public.orders o where o.id = ob));
  perform pg_temp.chk('N07c 止まった注文には取り消しの通知を出さない', pg_temp.notice(b4, ob) is null, coalesce(pg_temp.notice(b4, ob), ''));

  -- 8. 匿名配送の料金だけが移る（送料の無い箱。23 番の A10 と同じ下ごしらえ）→ 匿名配送の料金だけを書く ---------------------
  r := pg_temp.co2(b5, jsonb_build_array(pg_temp.noship(a9), pg_temp.noship(a10)));
  g := pg_temp.gid(r); oa := pg_temp.oid(r, 0); ob := pg_temp.oid(r, 1);
  perform pg_temp.chk('N08 下ごしらえ（配送方法なしの2点を匿名配送で買って入金。送料 0・匿名配送の料金は1回）',
    r not like 'ERR %' and (r::jsonb ->> 'total')::integer = 2 * 3000 + 900 and pg_temp.pay(g) = 'paid', r);
  perform pg_temp.ok('N08b 出品者が匿名配送の料金の付いた注文を取り消す', s1, 'authenticated',
    format('select public.seller_cancel_order(%L, %L)', oa, '在庫の都合'));
  v := pg_temp.notice(b5, oa); c := pg_temp.chat(oa);
  perform pg_temp.chk('N08c 返金は匿名配送の料金を移したあとの ¥3,000（下ごしらえの確かめ）', pg_temp.yen(oa) = '¥3,000', pg_temp.yen(oa));
  perform pg_temp.chk('N08d 匿名配送の料金だけが移ったときは、匿名配送の料金が移ったとだけ書く（送料とは書かない）',
    v like '%¥3,000 を返金します。代理配送料は、同じ箱で届くほかの注文に移りました。%' and v not like '%。送料%' and v not like '%全額%', v);
  perform pg_temp.chk('N08e チャットも同じ',
    c like '%（¥3,000 を返金します。代理配送料は、同じ箱で届くほかの注文に移りました）%' and c not like '%。送料%', c);

  -- 9. 古い箱（物ごとに匿名配送の料金が付いている。23 番の A11 と同じ下ごしらえ）で送料の付いた方を取り消す ----------------
  --    送料だけが移り、匿名配送の料金は移さない（移す先にもう付いている）→ 送料だけを書き、返金額は匿名配送の料金を含む
  r := pg_temp.co2(b6, jsonb_build_array(pg_temp.it(a11, true), pg_temp.it(a12, true)));
  g := pg_temp.gid(r); oa := pg_temp.oid(r, 0); ob := pg_temp.oid(r, 1);
  update public.orders set anonymous_fee = 900, total = total - anonymous_fee + 900 where id = ob;
  perform pg_temp.chk('N09 下ごしらえ（前の決まりの箱・入金）', r not like 'ERR %' and pg_temp.pay(g) = 'paid', r);
  perform pg_temp.ok('N09b 出品者が送料の付いた最初の注文を取り消す', s1, 'authenticated',
    format('select public.seller_cancel_order(%L, %L)', oa, '在庫の都合'));
  v := pg_temp.notice(b6, oa); c := pg_temp.chat(oa);
  perform pg_temp.chk('N09c 返金は匿名配送の料金を含む ¥3,900（送料だけが移る。下ごしらえの確かめ）',
    (select o.anonymous_fee = 900 and o.shipping_fee = 0 and o.total = 3900 from public.orders o where o.id = oa), pg_temp.yen(oa));
  perform pg_temp.chk('N09d 送料だけが移ったと書き、匿名配送の料金が移ったとは書かない。額は匿名配送の料金を含む',
    v like '%¥3,900 を返金します。送料は、同じ箱で届くほかの注文に移りました。%' and v not like '%代理配送%' and v not like '%全額%', v);
  perform pg_temp.chk('N09e チャットも同じ',
    c like '%（¥3,900 を返金します。送料は、同じ箱で届くほかの注文に移りました）%' and c not like '%代理配送%', c);
end $t$;
