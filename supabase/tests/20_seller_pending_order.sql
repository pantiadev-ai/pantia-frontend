-- 20 売手が入金前の注文ページで金額とオプションを見られる・振込の注文のお知らせのリンクを注文ページに（0028）
-- 先方の声 ㊳「購入者がオプションを付けて購入しましたが、売り手のお知らせに届いたページを見ますとオプションが追加されてませんでした」
-- 決まり:
--   ・振込の注文が入ったら、売手に「新しい注文が入りました（入金待ち）」。リンクはその注文のページ（/orders/<id>）。
--     商品ページは商品の値段しか出さないので、選ばれたオプションも合計も見えなかった
--   ・売手は入金前（pending）の注文を読める（orders_party_read）。オプション・合計・売上になる額も読める
--   ・入金前は、売手にお届け先を見せない（order_addresses_seller は paid〜shipped だけ。今までどおり）
--   ・カードの注文（pending）では、売手に入金待ちのお知らせを出さない（今までどおり）
-- 振込先を5つまとめて変える・受付をオンにするときの中身に、今の振込先と受付の状態（画面を開いたときの transfer_expected）を足す（0034・PR #43 の点検 P1）
create function pg_temp.with_seen(p_patch text) returns text language sql as $f$
  select (p_patch::jsonb || jsonb_build_object('transfer_expected', jsonb_build_object(
    'transfer_bank', s.transfer_bank, 'transfer_branch', s.transfer_branch, 'transfer_type', s.transfer_type,
    'transfer_number', s.transfer_number, 'transfer_holder', s.transfer_holder, 'transfer_enabled', s.transfer_enabled)))::text
  from public.site_settings s where s.id;
$f$;
create function pg_temp.co(p_buyer uuid, p_items jsonb, p_method text default 'transfer') returns text language sql as $f$
  select pg_temp.val(null, 'service_role', format('select public.create_checkout(%L, %L::jsonb, %L, %L::jsonb)::text',
    p_buyer, p_items, p_method, pg_temp.addr()));
$f$;

do $t$
declare
  adm uuid; s1 uuid; s2 uuid; b1 uuid; l1 uuid; l2 uuid;
  r text; o1 uuid; no1 bigint; want text;
begin
  adm := pg_temp.mkuser('運営', 'buyer');
  insert into public.admin_users (user_id) values (adm);
  s1 := pg_temp.mkuser('みさき', 'seller');
  s2 := pg_temp.mkuser('ゆい', 'seller');
  b1 := pg_temp.mkuser('たろう', 'buyer');
  l1 := pg_temp.listing(s1, 'published', 'anonymous_ok = true');
  l2 := pg_temp.listing(s2);
  perform pg_temp.run(null, 'service_role', format('select public.admin_update_settings(%L, %L::jsonb)', adm, pg_temp.with_seen(
    '{"transfer_enabled":true,"transfer_bank":"テスト銀行","transfer_branch":"本店","transfer_type":"ordinary","transfer_number":"1234567","transfer_holder":"カ）パンティア"}')));

  -- 匿名配送を付けた振込の注文 ------------------------------------------------------
  r := pg_temp.co(b1, jsonb_build_array(jsonb_build_object('listing_id', l1, 'options', jsonb_build_object('anonymous', true))));
  perform pg_temp.chk('P00 匿名配送つきの振込の注文が作れる', r not like 'ERR %', r);
  o1 := (r::jsonb -> 'order_ids' ->> 0)::uuid;
  select o.order_no into no1 from public.orders o where o.id = o1;
  perform pg_temp.chk('P00b 注文の合計は商品の値段＋匿名配送（下ごしらえの確かめ）',
    (select o.anonymous_fee > 0 and o.total = o.base_price + o.anonymous_fee and o.status = 'pending' from public.orders o where o.id = o1),
    (select format('base %s anon %s total %s %s', o.base_price, o.anonymous_fee, o.total, o.status) from public.orders o where o.id = o1));

  -- お知らせのリンク ------------------------------------------------------------------
  perform pg_temp.chk('P01 売手の「新しい注文が入りました（入金待ち）」のリンクはその注文のページ',
    (select count(*) from public.notifications n where n.user_id = s1 and n.kind = 'order'
       and n.title = '新しい注文が入りました（入金待ち）' and n.link = '/orders/' || o1::text) = 1,
    coalesce((select string_agg(n.title || ' -> ' || coalesce(n.link, '-'), ' / ') from public.notifications n where n.user_id = s1), '(お知らせなし)'));
  perform pg_temp.chk('P01b 商品ページへのリンクのお知らせは出さない',
    not exists (select 1 from public.notifications n where n.user_id = s1 and n.title = '新しい注文が入りました（入金待ち）'
                  and n.link like '/items/%'), '');
  perform pg_temp.chk('P01c 本文は今までどおり（注文番号と「発送しないで」の案内）',
    (select n.body from public.notifications n where n.user_id = s1 and n.title = '新しい注文が入りました（入金待ち）')
      like '注文 #' || no1 || '　%入金の確認が済むまで発送しないでください。%',
    coalesce((select n.body from public.notifications n where n.user_id = s1 and n.title = '新しい注文が入りました（入金待ち）'), '(なし)'));

  -- 売手が入金前の注文を読める -------------------------------------------------------
  select format('%s/%s/%s/%s/%s/%s', o.status, o.base_price, o.anonymous_fee, o.total, o.fee, o.seller_net) into want
    from public.orders o where o.id = o1;
  -- 手数料・売上になる額は表からではなく seller_order_money で読む（0035 の 13。本番ではアプリのあとに表の列の許可を外す）
  perform pg_temp.eq('P02 売手は入金前の注文の金額（商品・匿名配送・合計・手数料・売上になる額）を読める', s1, 'authenticated',
    format('select format(%L, o.status, o.base_price, o.anonymous_fee, o.total, m.fee, m.seller_net) from public.orders o '
           || 'join public.seller_order_money(array[%L]::uuid[]) m on m.id = o.id where o.id = %L',
      '%s/%s/%s/%s/%s/%s', o1, o1), want);
  perform pg_temp.eq('P02b 売手は選ばれたオプション（匿名配送）を読める', s1, 'authenticated',
    format('select options ->> %L from public.orders where id = %L', 'anonymous', o1), 'true');
  perform pg_temp.eq('P02c ほかの売手は読めない', s2, 'authenticated',
    format('select count(*)::text from public.orders where id = %L', o1), '0');

  -- 入金前はお届け先を見せない ---------------------------------------------------------
  perform pg_temp.eq('P03 売手は入金前の注文のお届け先を読めない', s1, 'authenticated',
    format('select count(*)::text from public.order_addresses where order_id = %L', o1), '0');
  perform pg_temp.eq('P03b 購入者は自分のお届け先を読める（今までどおり）', b1, 'authenticated',
    format('select count(*)::text from public.order_addresses where order_id = %L', o1), '1');

  -- カードの注文 ----------------------------------------------------------------------
  r := pg_temp.co(b1, jsonb_build_array(jsonb_build_object('listing_id', l2, 'options', '{}'::jsonb)), 'card');
  perform pg_temp.chk('P04 カードの注文（pending）では売手に入金待ちのお知らせを出さない',
    r not like 'ERR %'
      and not exists (select 1 from public.notifications n where n.user_id = s2 and n.title = '新しい注文が入りました（入金待ち）'), r);
end $t$;
