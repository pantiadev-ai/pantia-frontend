-- 23 匿名配送の料金は発送の箱に1回・箱の料金を移す決まり（0032）
-- 社長の答え（2026-12-20）: 「箱に1回（推奨）」。同じ出品者の商品を2点まとめて匿名配送で買ったとき、
--   匿名配送の料金（site_settings.anonymous_fee）は1回だけ。購入者が払い、運営の受け取り（今のまま）
-- 決まり:
--   ・箱（orders.shipment_id）= 1回の購入 × 出品者 × 匿名配送か（0030）。匿名配送の箱には匿名配送の注文だけが入る
--   ・匿名配送の料金は送料と同じく、箱の最初の注文にだけ付け、同じ箱のほかの注文は ¥0（合計 = 小計 ＋ 匿名配送 ＋ 送料）
--   ・返金する取り消しで、料金の付いた注文を取り消したとき、同じ箱に取引中（支払い済み〜発送済み）の注文が残れば、
--     匿名配送の料金も送料と一緒にその注文へ移す（監査ログ order.anonymous_fee_moved）。
--     残りが無い・全部完了なら移さず、取り消した注文と一緒に返金する。入金前の取り消し・返金しない取り消しは移さない
--   ・入金前に取り消された（期限切れ・運営の取り消し）料金の付いた注文が、遅れて届いた入金で返金になり、
--     同じ箱の残りが入金で支払い済みになったときも、料金をその注文へ移す（mark_group_paid。点検の指摘 P2-1）
--   ・0032 より前の注文（物ごとに匿名配送の料金が付いた箱）は書き換えない。移す先にもう料金があれば移さない（二重にしない）
-- 0035（配送仕様書 2026-12-21）で変わった所: 匿名配送は「代理配送」、レターパックプラスは選べない。
--   購入者の負担の代理配送のライトは2枚分（860）で、出品者の売上に入るのは1枚分（430）。残りの 430 は運営の受け取り（再発送の分）。
--   この試験の匿名配送の箱はライト（画面に出した送料 860 を送る）。運営の分を移すことと、出品者の負担は 26 番で見る
create function pg_temp.co2(p_buyer uuid, p_items jsonb, p_addr jsonb default null, p_method text default 'mock') returns text language sql as $f$
  select pg_temp.val(null, 'service_role', format('select public.create_checkout(%L, %L::jsonb, %L, %L::jsonb)::text',
    p_buyer, p_items, p_method, coalesce(p_addr, pg_temp.addr())));
$f$;
-- 買う物1つ（匿名配送・配送方法と、画面に出した箱の送料つき。購入者の負担の代理配送は2枚分。0035）
create function pg_temp.an(p_listing uuid, p_ship text default 'letterpack_light') returns jsonb language sql as $f$
  select jsonb_build_object('listing_id', p_listing, 'options', '{"anonymous":true}'::jsonb)
         || case when p_ship is null then '{}'::jsonb
                 else jsonb_build_object('ship', p_ship, 'ship_fee', 2 * coalesce(public.ship_method_fee(p_ship), 0)) end;
$f$;
-- 買う物1つ（匿名配送なし）
create function pg_temp.it(p_listing uuid, p_ship text) returns jsonb language sql as $f$
  select jsonb_build_object('listing_id', p_listing, 'options', '{}'::jsonb, 'ship', p_ship);
$f$;
create function pg_temp.pay(p_group uuid, p_amount integer default null) returns text language sql as $f$
  select pg_temp.val(null, 'service_role', format('select public.mark_group_paid(%L, %L, %s)', p_group, 'mock:' || p_group::text,
    coalesce(p_amount, (select sum(total) from public.orders where group_id = p_group))));
$f$;
create function pg_temp.oid(r text, i integer) returns uuid language sql as $f$
  select (r::jsonb -> 'order_ids' ->> i)::uuid;
$f$;
create function pg_temp.gid(r text) returns uuid language sql as $f$
  select (r::jsonb ->> 'group_id')::uuid;
$f$;
create function pg_temp.money(p_order uuid) returns text language sql as $f$
  select format('anon %s ship %s total %s fee %s net %s %s', o.anonymous_fee, o.shipping_fee, o.total, o.fee, o.seller_net, o.status)
  from public.orders o where o.id = p_order;
$f$;
create function pg_temp.fee_month(p_admin uuid) returns integer language sql as $f$
  select (pg_temp.val(null, 'service_role', format('select public.admin_dashboard(%L) ->> %L', p_admin, 'fee_month')))::integer;
$f$;

do $t$
declare
  adm uuid; s1 uuid; s2 uuid; b1 uuid; b2 uuid; b3 uuid; b4 uuid; b5 uuid; b6 uuid; b7 uuid;
  a1 uuid; a2 uuid; a3 uuid; a4 uuid; a5 uuid; a6 uuid; a7 uuid; a8 uuid; a9 uuid; a10 uuid; a11 uuid; a12 uuid; a13 uuid;
  a14 uuid; a15 uuid; a16 uuid; a17 uuid; a18 uuid; a19 uuid; a20 uuid; a21 uuid; a22 uuid; a23 uuid; n1 uuid; t1 uuid;
  r text; g uuid; oa uuid; ob uuid; oc uuid; v_rate numeric; v_fee integer; v_sum integer; v_before integer; v_after integer;
  v_got text; m text;
begin
  -- 料金を決めて試す（試験の終わりに全部取り消される）
  update public.site_settings set anonymous_fee = 900, transfer_enabled = true, transfer_bank = '試験銀行', transfer_branch = '試験支店',
         transfer_type = 'ordinary', transfer_number = '0000000', transfer_holder = 'シケン' where id;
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
  b7 := pg_temp.mkuser('ななこ', 'buyer');
  a1 := pg_temp.listing(s1, 'published', 'anonymous_ok = true'); a2 := pg_temp.listing(s1, 'published', 'anonymous_ok = true');
  a3 := pg_temp.listing(s1, 'published', 'anonymous_ok = true'); a4 := pg_temp.listing(s1, 'published', 'anonymous_ok = true');
  a5 := pg_temp.listing(s2, 'published', 'anonymous_ok = true'); a6 := pg_temp.listing(s1, 'published', 'anonymous_ok = true');
  a7 := pg_temp.listing(s1, 'published', 'anonymous_ok = true'); a8 := pg_temp.listing(s1, 'published', 'anonymous_ok = true');
  a9 := pg_temp.listing(s1, 'published', 'anonymous_ok = true'); a10 := pg_temp.listing(s1, 'published', 'anonymous_ok = true');
  a11 := pg_temp.listing(s1, 'published', 'anonymous_ok = true'); a12 := pg_temp.listing(s1, 'published', 'anonymous_ok = true');
  a13 := pg_temp.listing(s1, 'published', 'anonymous_ok = true'); a14 := pg_temp.listing(s1, 'published', 'anonymous_ok = true');
  a15 := pg_temp.listing(s1, 'published', 'anonymous_ok = true'); a16 := pg_temp.listing(s1, 'published', 'anonymous_ok = true');
  a17 := pg_temp.listing(s1, 'published', 'anonymous_ok = true'); a18 := pg_temp.listing(s1, 'published', 'anonymous_ok = true');
  a19 := pg_temp.listing(s1, 'published', 'anonymous_ok = true'); a20 := pg_temp.listing(s1, 'published', 'anonymous_ok = true');
  a21 := pg_temp.listing(s1, 'published', 'anonymous_ok = true'); a22 := pg_temp.listing(s1); a23 := pg_temp.listing(s1);
  n1 := pg_temp.listing(s1); t1 := pg_temp.listing(s1, 'published', 'anonymous_ok = true');
  select fee_rate into v_rate from public.site_settings where id;
  v_fee := round(3000 * v_rate)::integer;

  -- 2点を匿名配送で買う → 合計に1回だけ ------------------------------------------------------------
  v_before := pg_temp.fee_month(adm);
  r := pg_temp.co2(b1, jsonb_build_array(pg_temp.an(a1), pg_temp.an(a2)));
  perform pg_temp.chk('A01 同じ出品者の2点を匿名配送で買える', r not like 'ERR %', r);
  g := pg_temp.gid(r); oa := pg_temp.oid(r, 0); ob := pg_temp.oid(r, 1);
  perform pg_temp.chk('A01b 返す合計（決済に渡す額）は 2点 ＋ 匿名配送1回 ＋ 送料1回',
    (r::jsonb ->> 'total')::integer = 2 * 3000 + 900 + 860, r);
  perform pg_temp.chk('A01c 匿名配送の料金は箱の最初の注文にだけ付く（送料と同じ注文）',
    (select o.anonymous_fee = 900 and o.shipping_fee = 860 and o.total = 3000 + 900 + 860 from public.orders o where o.id = oa)
      and (select o.anonymous_fee = 0 and o.shipping_fee = 0 and o.total = 3000 from public.orders o where o.id = ob),
    pg_temp.money(oa) || ' / ' || pg_temp.money(ob));
  perform pg_temp.chk('A01d どちらも匿名配送の注文で、同じ箱',
    (select bool_and(o.anonymous) and count(distinct o.shipment_id) = 1 from public.orders o where o.group_id = g), '');
  perform pg_temp.chk('A01e 手数料と売上は匿名配送の料金を含まない（今までどおり）',
    (select o.fee = v_fee and o.seller_net = 3000 - v_fee + 430 from public.orders o where o.id = oa)
      and (select o.fee = v_fee and o.seller_net = 3000 - v_fee from public.orders o where o.id = ob),
    pg_temp.money(oa) || ' / ' || pg_temp.money(ob));
  perform pg_temp.chk('A01f 購入全体の合計は、注文の合計の足し算と同じ',
    (select sum(o.total) from public.orders o where o.group_id = g) = (r::jsonb ->> 'total')::integer, '');

  -- 入金の照合が合う -----------------------------------------------------------------------------------
  perform pg_temp.chk('A02 物ごとに匿名配送を足した額（前の決まり）では、入金が合わない',
    pg_temp.pay(g, 2 * 3000 + 2 * 900 + 860) = 'amount_mismatch', '');
  perform pg_temp.chk('A02b 箱に1回の額で、入金が合う', pg_temp.pay(g) = 'paid', '');
  v_after := pg_temp.fee_month(adm);
  perform pg_temp.chk('A02c 運営の今月の受け取り（手数料＋代理配送料＋再発送の送料）に、代理配送料と再発送の送料は1回だけ入る',
    v_after - v_before = 2 * v_fee + 900 + 430, format('before %s after %s', v_before, v_after));
  v_got := pg_temp.val(s1, 'authenticated', 'select public.seller_stats(''month'') ->> ''sales_month''');
  perform pg_temp.chk('A02d 出品者の売上に代理配送料と再発送の送料は入らない（小計 ＋ 出品者の分の送料）',
    v_got::integer = (select coalesce(sum(o.subtotal + o.shipping_fee - o.shipping_fee_operator), 0) from public.orders o
                      where o.seller_id = s1 and o.paid_at is not null and o.status <> 'cancelled'), v_got);

  -- 1点を取り消す → 移る ----------------------------------------------------------------------------
  select sum(total) into v_sum from public.orders where group_id = g;
  v_before := pg_temp.fee_month(adm);
  perform pg_temp.ok('A03 出品者が匿名配送の料金の付いた注文を取り消せる', s1, 'authenticated',
    format('select public.seller_cancel_order(%L, %L)', oa, '在庫の都合'));
  perform pg_temp.chk('A03b 取り消した注文は、匿名配送の料金と送料を除いた額を返金する',
    (select o.status = 'cancelled' and o.needs_refund and o.anonymous_fee = 0 and o.shipping_fee = 0 and o.total = 3000
            and o.fee = v_fee and o.seller_net = 3000 - v_fee from public.orders o where o.id = oa), pg_temp.money(oa));
  perform pg_temp.chk('A03c 同じ箱の残りの注文に、匿名配送の料金と送料が移る',
    (select o.anonymous_fee = 900 and o.shipping_fee = 860 and o.total = 3000 + 900 + 860
            and o.fee = v_fee and o.seller_net = 3000 - v_fee + 430 from public.orders o where o.id = ob), pg_temp.money(ob));
  perform pg_temp.chk('A03d 購入全体の額は変わらない（入金の照合はそのまま）', (select sum(total) from public.orders where group_id = g) = v_sum, '');
  perform pg_temp.chk('A03e 箱の中で匿名配送の料金が付いた注文は1件だけ（二重に移らない）',
    (select count(*) from public.orders o where o.group_id = g and o.anonymous_fee > 0) = 1
      and (select sum(o.anonymous_fee) from public.orders o where o.group_id = g) = 900, '');
  perform pg_temp.chk('A03f 匿名配送の料金を移したことを監査ログに残す（取り消した人・移した先・額）',
    exists (select 1 from public.audit_logs a where a.action = 'order.anonymous_fee_moved' and a.target_id = oa::text
              and (a.detail ->> 'to_order')::uuid = ob and (a.detail ->> 'anonymous_fee')::integer = 900
              and a.actor_id = s1), '');
  perform pg_temp.chk('A03g 送料を移した監査ログも今までどおり残る',
    exists (select 1 from public.audit_logs a where a.action = 'order.shipping_moved' and a.target_id = oa::text
              and (a.detail ->> 'shipping_fee')::integer = 860 and (a.detail ->> 'shipping_fee_operator')::integer = 430), '');
  v_after := pg_temp.fee_month(adm);
  perform pg_temp.chk('A03h 運営の受け取りは、取り消した注文の手数料の分だけ減り、匿名配送の料金は残る',
    v_before - v_after = v_fee, format('before %s after %s', v_before, v_after));

  -- 全部取り消す → 返る ------------------------------------------------------------------------------
  perform pg_temp.ok('A04 残りの注文も取り消す', s1, 'authenticated', format('select public.seller_cancel_order(%L, %L)', ob, '在庫の都合'));
  perform pg_temp.chk('A04b 箱の全部を取り消したら、最後の注文が匿名配送の料金と送料ごと返金になる',
    (select o.status = 'cancelled' and o.needs_refund and o.anonymous_fee = 900 and o.shipping_fee = 860 and o.total = 4760
       from public.orders o where o.id = ob), pg_temp.money(ob));
  perform pg_temp.chk('A04c 返金の合計は、払った額と同じ（ずれない）',
    (select sum(o.total) from public.orders o where o.group_id = g and o.needs_refund) = v_sum, '');
  perform pg_temp.chk('A04d 最後の注文の取り消しでは、移す先が無いので監査ログを足さない',
    not exists (select 1 from public.audit_logs a where a.action = 'order.anonymous_fee_moved' and a.target_id = ob::text), '');

  -- 料金の付いていない注文を取り消しても、何も動かない ---------------------------------------------------------
  r := pg_temp.co2(b2, jsonb_build_array(pg_temp.an(a3), pg_temp.an(a4), pg_temp.an(a6)));
  g := pg_temp.gid(r); oa := pg_temp.oid(r, 0); ob := pg_temp.oid(r, 1); oc := pg_temp.oid(r, 2);
  perform pg_temp.chk('A05 3点でも匿名配送の料金は1回', r not like 'ERR %' and (r::jsonb ->> 'total')::integer = 3 * 3000 + 900 + 860, r);
  perform pg_temp.chk('A05b 下ごしらえ（入金）', pg_temp.pay(g) = 'paid', '');
  perform pg_temp.ok('A05c 料金の付いていない注文を取り消す', s1, 'authenticated', format('select public.seller_cancel_order(%L, %L)', ob, '在庫の都合'));
  perform pg_temp.chk('A05d 料金の付いていない注文の返金は商品の分だけ。料金の付いた注文は変わらない',
    (select o.total = 3000 and o.anonymous_fee = 0 from public.orders o where o.id = ob)
      and (select o.anonymous_fee = 900 and o.shipping_fee = 860 and o.total = 4760 from public.orders o where o.id = oa),
    pg_temp.money(ob) || ' / ' || pg_temp.money(oa));
  perform pg_temp.chk('A05e 移していないので監査ログも無い',
    not exists (select 1 from public.audit_logs a where a.action in ('order.anonymous_fee_moved', 'order.shipping_moved') and a.target_id = ob::text), '');
  perform pg_temp.ok('A05f 料金の付いた注文を取り消す', s1, 'authenticated', format('select public.seller_cancel_order(%L, %L)', oa, '在庫の都合'));
  perform pg_temp.chk('A05g 取り消し済みの注文には移さず、取引中の残りへ移す',
    (select o.anonymous_fee = 0 and o.total = 3000 from public.orders o where o.id = ob)
      and (select o.anonymous_fee = 900 and o.shipping_fee = 860 and o.total = 4760 from public.orders o where o.id = oc),
    pg_temp.money(ob) || ' / ' || pg_temp.money(oc));

  -- 残りが取引完了なら移さず、一緒に返す（完了した注文の残高を動かさない）---------------------------------------
  r := pg_temp.co2(b3, jsonb_build_array(pg_temp.an(a7), pg_temp.an(a8)));
  g := pg_temp.gid(r); oa := pg_temp.oid(r, 0); ob := pg_temp.oid(r, 1);
  perform pg_temp.chk('A06 下ごしらえ（入金・発送・1件だけ完了）', pg_temp.pay(g) = 'paid', r);
  update public.orders set status = 'shipped', shipped_at = now(), carrier = 'japanpost', tracking_no = 'TEST-0101' where id in (oa, ob);
  perform public.finish_order(ob, false);
  perform pg_temp.eq('A06b 運営が料金の付いた注文（発送済み）を取り消す', null, 'service_role',
    format('select (public.admin_cancel_order(%L, %L, %L) ->> %L)', adm, oa, '試験の取り消し', 'needs_refund'), 'true');
  perform pg_temp.chk('A06c 残りが完了済みなら、匿名配送の料金も取り消した注文と一緒に返金する',
    (select o.anonymous_fee = 900 and o.shipping_fee = 860 and o.total = 4760 and o.needs_refund from public.orders o where o.id = oa)
      and (select o.anonymous_fee = 0 and o.shipping_fee = 0 and o.total = 3000 and o.status = 'completed' from public.orders o where o.id = ob),
    pg_temp.money(oa) || ' / ' || pg_temp.money(ob));
  perform pg_temp.chk('A06d 完了した注文の台帳は変わらない',
    (select sum(e.amount) from public.ledger_entries e where e.order_id = ob) = 3000 - v_fee, '');

  -- 入金前の取り消しは、その場では移さない --------------------------------------------------------------------
  r := pg_temp.co2(b4, jsonb_build_array(pg_temp.an(a9), pg_temp.an(a10)));
  g := pg_temp.gid(r); oa := pg_temp.oid(r, 0); ob := pg_temp.oid(r, 1);
  select sum(total) into v_sum from public.orders where group_id = g;
  perform pg_temp.eq('A07 運営が入金前の注文（料金の付いた方）を取り消す', null, 'service_role',
    format('select (public.admin_cancel_order(%L, %L, %L) ->> %L)', adm, oa, '試験の取り消し', 'needs_refund'), 'false');
  perform pg_temp.chk('A07b 入金前の取り消しでは移さない（mark_group_paid の照合の額が変わらない）',
    (select o.anonymous_fee = 900 from public.orders o where o.id = oa) and (select o.anonymous_fee = 0 from public.orders o where o.id = ob)
      and (select sum(total) from public.orders where group_id = g) = v_sum, '');
  -- そのあとに全額が入金された（点検の指摘 P2-1 の2つ目の道）
  perform pg_temp.chk('A07c 全額の入金で、取り消し済みの注文は返金になり、残りは支払い済みになる', pg_temp.pay(g) = 'refund_needed', '');
  perform pg_temp.chk('A07d 返金になる注文から、支払い済みになった同じ箱の注文へ、匿名配送の料金と送料を移す',
    (select o.status = 'cancelled' and o.needs_refund and o.anonymous_fee = 0 and o.shipping_fee = 0 and o.total = 3000
            and o.seller_net = 3000 - v_fee from public.orders o where o.id = oa)
      and (select o.status = 'paid' and o.anonymous_fee = 900 and o.shipping_fee = 860 and o.total = 4760
            and o.fee = v_fee and o.seller_net = 3000 - v_fee + 430 from public.orders o where o.id = ob),
    pg_temp.money(oa) || ' / ' || pg_temp.money(ob));
  perform pg_temp.chk('A07e 購入全体の額は変わらない', (select sum(total) from public.orders where group_id = g) = v_sum, '');
  perform pg_temp.chk('A07f 入金のときに移したことを監査ログに残す（送料・匿名配送の料金。入金のときの印）',
    exists (select 1 from public.audit_logs a where a.action = 'order.shipping_moved' and a.target_id = oa::text
              and (a.detail ->> 'to_order')::uuid = ob and a.detail ->> 'via' = 'late_payment')
      and exists (select 1 from public.audit_logs a where a.action = 'order.anonymous_fee_moved' and a.target_id = oa::text
              and (a.detail ->> 'anonymous_fee')::integer = 900 and a.detail ->> 'via' = 'late_payment'), '');

  -- 期限切れのあとに、料金の付いた注文の商品が別の人に売れてから入金が届いた（P2-1 の1つ目の道）--------------------------
  r := pg_temp.co2(b7, jsonb_build_array(pg_temp.it(a22, 'letterpack_light'), pg_temp.it(a23, 'letterpack_light')), null, 'transfer');
  perform pg_temp.chk('A13 下ごしらえ（振込・レターパックライト・同じ箱の2点）',
    r not like 'ERR %' and (r::jsonb ->> 'total')::integer = 2 * 3000 + 430, r);
  g := pg_temp.gid(r); oa := pg_temp.oid(r, 0); ob := pg_temp.oid(r, 1);
  select sum(total) into v_sum from public.orders where group_id = g;
  update public.orders set status = 'cancelled', cancelled_at = now(), cancel_reason = 'expired' where group_id = g;
  update public.listings set status = 'sold' where id = a22;
  perform pg_temp.chk('A13b 遅れた入金で、売れた商品の注文は返金になり、残りは支払い済みに戻る', pg_temp.pay(g) = 'refund_needed', '');
  perform pg_temp.chk('A13c 送料は、支払い済みに戻った同じ箱の注文へ移る（出品者がレターパックの代金を受け取れる）',
    (select o.status = 'cancelled' and o.needs_refund and o.shipping_fee = 0 and o.total = 3000 from public.orders o where o.id = oa)
      and (select o.status = 'paid' and o.shipping_fee = 430 and o.total = 3430 and o.seller_net = 3000 - v_fee + 430
             from public.orders o where o.id = ob),
    pg_temp.money(oa) || ' / ' || pg_temp.money(ob));
  perform pg_temp.chk('A13d 購入全体の額（入金の額）は変わらない', (select sum(total) from public.orders where group_id = g) = v_sum, '');
  perform pg_temp.chk('A13e 振込の控えの請求額とも合う',
    (select bt.amount from public.bank_transfers bt where bt.group_id = g) = v_sum, '');

  -- 遅れた入金で全部が返金になるなら移さない ------------------------------------------------------------------
  r := pg_temp.co2(b7, jsonb_build_array(pg_temp.an(a20), pg_temp.an(a21)));
  g := pg_temp.gid(r); oa := pg_temp.oid(r, 0); ob := pg_temp.oid(r, 1);
  update public.orders set status = 'cancelled', cancelled_at = now(), cancel_reason = 'expired' where group_id = g;
  update public.listings set status = 'sold' where id in (a20, a21);
  perform pg_temp.chk('A14 遅れた入金で全部が返金になる', pg_temp.pay(g) = 'refund_needed', '');
  perform pg_temp.chk('A14b 移す先が無いので、料金は付いた注文のまま返金する',
    (select o.anonymous_fee = 900 and o.shipping_fee = 860 and o.total = 4760 and o.needs_refund from public.orders o where o.id = oa)
      and (select o.anonymous_fee = 0 and o.total = 3000 and o.needs_refund from public.orders o where o.id = ob),
    pg_temp.money(oa) || ' / ' || pg_temp.money(ob));

  -- 返金しない取り消し（テスト取引の戻しと同じ形）は移さない -------------------------------------------------------
  r := pg_temp.co2(b5, jsonb_build_array(pg_temp.an(a11), pg_temp.an(a12)));
  g := pg_temp.gid(r); oa := pg_temp.oid(r, 0); ob := pg_temp.oid(r, 1);
  perform pg_temp.chk('A08 下ごしらえ（入金）', pg_temp.pay(g) = 'paid', r);
  update public.orders set status = 'cancelled', cancelled_at = now(), needs_refund = false, cancel_reason = '試験の戻し' where id = oa;
  perform pg_temp.chk('A08b 返金しない取り消しでは移さない',
    (select o.anonymous_fee = 900 and o.total = 4760 from public.orders o where o.id = oa)
      and (select o.anonymous_fee = 0 and o.total = 3000 from public.orders o where o.id = ob), pg_temp.money(oa) || ' / ' || pg_temp.money(ob));

  -- 別の出品者・匿名配送でない物は別の箱（それぞれに付く・付かない）------------------------------------------------------
  r := pg_temp.co2(b6, jsonb_build_array(pg_temp.an(a13), pg_temp.an(a5), pg_temp.it(n1, 'yupack_cod'), pg_temp.an(a14)));
  perform pg_temp.chk('A09 匿名配送の料金は、匿名配送の箱ごとに1回（別の出品者の箱は別）。匿名配送でない箱には付かない',
    r not like 'ERR %' and (r::jsonb ->> 'total')::integer = 4 * 3000 + 2 * 900 + 2 * 860, r);
  perform pg_temp.chk('A09b 箱ごとの付き方（s1 の匿名配送の箱は最初の1件・s2 の箱・匿名配送でない箱は ¥0）',
    (select o.anonymous_fee from public.orders o where o.id = pg_temp.oid(r, 0)) = 900
      and (select o.anonymous_fee from public.orders o where o.id = pg_temp.oid(r, 1)) = 900
      and (select o.anonymous_fee + o.shipping_fee from public.orders o where o.id = pg_temp.oid(r, 2)) = 0
      and (select o.anonymous_fee from public.orders o where o.id = pg_temp.oid(r, 3)) = 0,
    (select string_agg(o.order_no || ':' || o.anonymous_fee || '/' || o.shipping_fee, ' ' order by o.order_no) from public.orders o
     where o.group_id = pg_temp.gid(r)));
  perform pg_temp.chk('A09c 入金が合う', pg_temp.pay(pg_temp.gid(r)) = 'paid', '');

  -- 配送方法を送らない前の画面でも、匿名配送の料金は箱に1回 ---------------------------------------------------------
  r := pg_temp.co2(b1, jsonb_build_array(pg_temp.an(a15, null), pg_temp.an(a16, null)));
  perform pg_temp.chk('A10 前の画面（配送方法なし）でも匿名配送の料金は1回（送料 0）',
    r not like 'ERR %' and (r::jsonb ->> 'total')::integer = 2 * 3000 + 900
      and (select sum(o.anonymous_fee) from public.orders o where o.group_id = pg_temp.gid(r)) = 900, r);
  g := pg_temp.gid(r); oa := pg_temp.oid(r, 0); ob := pg_temp.oid(r, 1);
  perform pg_temp.chk('A10b 下ごしらえ（入金）', pg_temp.pay(g) = 'paid', '');
  perform pg_temp.ok('A10c 送料の無い箱で料金の付いた注文を取り消す', s1, 'authenticated', format('select public.seller_cancel_order(%L, %L)', oa, '在庫の都合'));
  perform pg_temp.chk('A10d 送料が無くても、匿名配送の料金は残りの注文へ移る',
    (select o.anonymous_fee = 0 and o.total = 3000 from public.orders o where o.id = oa)
      and (select o.anonymous_fee = 900 and o.shipping_fee = 0 and o.total = 3900 from public.orders o where o.id = ob),
    pg_temp.money(oa) || ' / ' || pg_temp.money(ob));
  perform pg_temp.chk('A10e 送料を移していないので、送料の監査ログは足さない',
    exists (select 1 from public.audit_logs a where a.action = 'order.anonymous_fee_moved' and a.target_id = oa::text)
      and not exists (select 1 from public.audit_logs a where a.action = 'order.shipping_moved' and a.target_id = oa::text), '');

  -- 0032 より前の注文（物ごとに料金が付いた箱）は書き換えず、二重にもしない ----------------------------------------------
  r := pg_temp.co2(b2, jsonb_build_array(pg_temp.an(a17), pg_temp.an(t1)));
  g := pg_temp.gid(r); oa := pg_temp.oid(r, 0); ob := pg_temp.oid(r, 1);
  -- 前の決まりの形にする（2件目にも料金。合計の決まり total = 小計 ＋ 匿名配送 ＋ 送料 は守る）
  update public.orders set anonymous_fee = 900, total = total - anonymous_fee + 900 where id = ob;
  perform pg_temp.chk('A11 下ごしらえ（前の決まりの箱・入金）', pg_temp.pay(g) = 'paid', pg_temp.money(ob));
  select sum(total) into v_sum from public.orders where group_id = g;
  perform pg_temp.ok('A11b 料金の付いた最初の注文を取り消す', s1, 'authenticated', format('select public.seller_cancel_order(%L, %L)', oa, '在庫の都合'));
  perform pg_temp.chk('A11c 送料は移り、匿名配送の料金は移さない（移す先にもう付いている。取り消した注文の分は返金）',
    (select o.anonymous_fee = 900 and o.shipping_fee = 0 and o.total = 3900 from public.orders o where o.id = oa)
      and (select o.anonymous_fee = 900 and o.shipping_fee = 860 and o.total = 4760 from public.orders o where o.id = ob),
    pg_temp.money(oa) || ' / ' || pg_temp.money(ob));
  perform pg_temp.chk('A11d 購入全体の額は変わらない', (select sum(total) from public.orders where group_id = g) = v_sum, '');
  perform pg_temp.chk('A11e 匿名配送の料金を移していないので、その監査ログは無い',
    not exists (select 1 from public.audit_logs a where a.action = 'order.anonymous_fee_moved' and a.target_id = oa::text), '');
  r := pg_temp.co2(b3, jsonb_build_array(pg_temp.an(a18), pg_temp.an(a19)));
  g := pg_temp.gid(r); oa := pg_temp.oid(r, 0); ob := pg_temp.oid(r, 1);
  update public.orders set anonymous_fee = 900, total = total - anonymous_fee + 900 where id = ob;
  perform pg_temp.chk('A11f 下ごしらえ（前の決まりの箱・入金）', pg_temp.pay(g) = 'paid', pg_temp.money(ob));
  perform pg_temp.ok('A11g 前の決まりの箱で、送料の付いていない注文を取り消す', s1, 'authenticated', format('select public.seller_cancel_order(%L, %L)', ob, '在庫の都合'));
  perform pg_temp.chk('A11h その注文の匿名配送の料金は、その注文と一緒に返金する（移さない）',
    (select o.anonymous_fee = 900 and o.total = 3900 and o.needs_refund from public.orders o where o.id = ob)
      and (select o.anonymous_fee = 900 and o.shipping_fee = 860 and o.total = 4760 from public.orders o where o.id = oa),
    pg_temp.money(ob) || ' / ' || pg_temp.money(oa));

  -- 表の決まり（合計 = 小計 ＋ 匿名配送 ＋ 送料）は今までどおり ---------------------------------------------------------
  begin
    update public.orders set anonymous_fee = anonymous_fee + 1 where id = oa;
    m := 'ok';
  exception when check_violation then m := 'check';
  end;
  perform pg_temp.chk('A12 匿名配送の料金だけを書き換えると、合計の決まりで止まる', m = 'check', m);
  perform pg_temp.ng('A12b 利用者は注文の匿名配送の料金を書き換えられない', b3, 'authenticated',
    format('update public.orders set anonymous_fee = 0, total = total - 900 where id = %L', oa), 'permission denied');
  perform pg_temp.ng('A12c 箱の料金を移す部品は画面から呼べない', b3, 'authenticated',
    'select (public.box_fee_target(null::public.orders)).id', 'permission denied');
end $t$;
