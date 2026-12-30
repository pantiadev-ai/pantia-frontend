-- 19 一覧の「取引中」（0025）・振込の注文の売手へのお知らせと振込先の改行（0026）・週間ランキングの固定（0027）
-- 決まり:
--   ・search_listings の items に reserved を返す。入金待ちの注文が押さえている1点物の公開の商品だけ true（listing_reserved と同じ）
--   ・振込の注文が入ったら、売手に「新しい注文が入りました（入金待ち）」。期限切れで取り消したら売手に「入金がなく注文が取り消されました」。
--     購入者が入金の前に自分で取り消したら売手に「入金前に注文が取り消されました」（「入金待ち」を受けた売手を待たせたままにしない）
--   ・振込のご案内の本文は、金額・振込名義・振込先（銀行名・支店名・口座の種類・口座番号・口座名義）を1行ずつ
--   ・週間ランキングは、運営が固定した女の子・商品を決めた順位に置き、空いた順位を自動の集計で埋める。
--     固定した相手がいま出せない（停止・非公開など）なら飛ばして自動で埋める。固定の操作は管理者だけ（service_role の関数）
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
create function pg_temp.items(variadic p_ids uuid[]) returns jsonb language sql as $f$
  select jsonb_agg(jsonb_build_object('listing_id', x, 'options', '{}'::jsonb)) from unnest(p_ids) x;
$f$;
-- search_listings の1件の reserved
create function pg_temp.resv(p_seller uuid, p_listing uuid) returns text language sql as $f$
  select format('select x->>%L from jsonb_array_elements(public.search_listings(%L::jsonb)->%L) x where x->>%L = %L',
    'reserved', jsonb_build_object('seller', p_seller, 'limit', 50), 'items', 'id', p_listing);
$f$;
-- ランキングの n 番目（1から）の id
create function pg_temp.rank_at(p_kind text, p_n integer) returns text language sql as $f$
  select format('select public.weekly_ranking(%L, 50)->(%s)->>%L', p_kind, p_n - 1, 'id');
$f$;
-- ランキングに p_id が何回出るか
create function pg_temp.rank_count(p_kind text, p_id uuid) returns text language sql as $f$
  select format('select count(*)::text from jsonb_array_elements(public.weekly_ranking(%L, 50)) x where x->>%L = %L', p_kind, 'id', p_id);
$f$;
create function pg_temp.pin(p_admin uuid, p_kind text, p_pos integer, p_target uuid) returns text language sql as $f$
  select pg_temp.run(null, 'service_role', format('select public.admin_pin_ranking(%L, %L, %s, %L)', p_admin, p_kind, p_pos, p_target));
$f$;
create function pg_temp.unpin(p_admin uuid, p_kind text, p_pos integer) returns text language sql as $f$
  select pg_temp.run(null, 'service_role', format('select public.admin_unpin_ranking(%L, %L, %s)', p_admin, p_kind, p_pos));
$f$;

do $t$
declare
  adm uuid; s1 uuid; s2 uuid; s3 uuid; s4 uuid; b1 uuid; b2 uuid;
  l1 uuid; l2 uuid; l3 uuid; l4 uuid; lm uuid;
  r text; j jsonb; o1 uuid; no1 integer; body text;
begin
  adm := pg_temp.mkuser('運営', 'buyer');
  insert into public.admin_users (user_id) values (adm);
  s1 := pg_temp.mkuser('みさき', 'seller');
  s2 := pg_temp.mkuser('ゆい', 'seller');
  s3 := pg_temp.mkuser('あおい', 'seller');
  s4 := pg_temp.mkuser('ひなた', 'seller');
  b1 := pg_temp.mkuser('たろう', 'buyer');
  b2 := pg_temp.mkuser('じろう', 'buyer');
  l1 := pg_temp.listing(s1);
  l2 := pg_temp.listing(s1);
  l3 := pg_temp.listing(s1, 'published', $s$status = 'sold'$s$);
  l4 := pg_temp.listing(s2);
  lm := pg_temp.listing(s2, 'published', $s$stock_mode = 'multiple'$s$);
  perform pg_temp.run(null, 'service_role', format('select public.admin_update_settings(%L, %L::jsonb)', adm, pg_temp.with_seen(
    '{"transfer_enabled":true,"transfer_bank":"テスト銀行","transfer_branch":"本店","transfer_type":"ordinary","transfer_number":"1234567","transfer_holder":"カ）パンティア"}')));

  -- 振込の注文（l1）を作る ------------------------------------------------------
  r := pg_temp.co(b1, pg_temp.items(l1));
  perform pg_temp.chk('T00 振込の注文が作れる', r not like 'ERR %', r);
  select o.id, o.order_no into o1, no1 from public.orders o where o.listing_id = l1 and o.status = 'pending';

  -- 一覧の取引中 ------------------------------------------------------------------
  perform pg_temp.eq('R01 入金待ちの1点物は reserved=true', null, 'anon', pg_temp.resv(s1, l1), 'true');
  perform pg_temp.eq('R02 注文の無い公開の商品は false', null, 'anon', pg_temp.resv(s1, l2), 'false');
  perform pg_temp.eq('R03 売り切れは false', null, 'anon', pg_temp.resv(s1, l3), 'false');
  perform pg_temp.eq('R04 ログイン中の人が見ても true', b2, 'authenticated', pg_temp.resv(s1, l1), 'true');
  r := pg_temp.co(b2, pg_temp.items(lm));
  perform pg_temp.eq('R05 在庫が複数の物は入金待ちがあっても false', null, 'anon', pg_temp.resv(s2, lm), 'false');

  -- 売手へのお知らせ（注文の時点） --------------------------------------------------
  -- リンクはその注文のページ（0028。0026 では商品ページで、選ばれたオプションも合計も見えなかった。くわしくは 20 番）
  perform pg_temp.chk('T01 振込の注文で売手に「新しい注文が入りました（入金待ち）」が1件。リンクは注文のページ',
    (select count(*) from public.notifications n where n.user_id = s1 and n.kind = 'order'
       and n.title = '新しい注文が入りました（入金待ち）' and n.link = '/orders/' || o1::text) = 1,
    (select string_agg(title, ' / ') from public.notifications where user_id = s1));
  perform pg_temp.chk('T01b 本文は注文番号と「発送しないで」の案内',
    (select n.body from public.notifications n where n.user_id = s1 and n.title = '新しい注文が入りました（入金待ち）')
      like '注文 #' || no1 || '%発送しないでください%',
    (select n.body from public.notifications n where n.user_id = s1 and n.title = '新しい注文が入りました（入金待ち）'));
  perform pg_temp.chk('T01c カードの注文（pending）では売手に入金待ちのお知らせを出さない',
    pg_temp.co(b2, pg_temp.items(l4), 'card') not like 'ERR %'
      and not exists (select 1 from public.notifications n where n.user_id = s2 and n.title = '新しい注文が入りました（入金待ち）'
                        and n.link = '/orders/' || (select o.id from public.orders o where o.listing_id = l4)::text), '');

  -- 振込先の改行 ----------------------------------------------------------------------
  select n.body into body from public.notifications n where n.user_id = b1 and n.title like 'お振込のご案内（%';
  perform pg_temp.chk('T02 振込先を1行ずつ（銀行名・支店名・口座の種類・口座番号・口座名義）',
    body like '%' || chr(10) || '銀行名：テスト銀行' || chr(10) || '支店名：本店' || chr(10) || '口座の種類：普通'
      || chr(10) || '口座番号：1234567' || chr(10) || '口座名義：カ）パンティア' || chr(10) || '%', body);
  perform pg_temp.chk('T02b 金額と振込名義も別の行', body like '金額：3,000円' || chr(10) || '振込名義：%＋お名前%', body);
  perform pg_temp.chk('T02c 期限の注意は残す', body like '%期限までにお振込が確認できないと、注文は取り消されます。', body);

  -- 期限切れ ----------------------------------------------------------------------------
  update public.orders set expires_at = now() - interval '1 minute' where status = 'pending' and buyer_id in (b1, b2);
  perform pg_temp.ok('T03 期限切れの取り消しが動く', null, 'service_role', 'select count(*) from public.cancel_expired_orders()');
  perform pg_temp.chk('T03b 振込の注文の売手に「入金がなく注文が取り消されました」',
    (select count(*) from public.notifications n where n.user_id = s1 and n.title = '入金がなく注文が取り消されました'
       and n.link = '/orders/' || o1::text) = 1, '');
  perform pg_temp.chk('T03c カードの注文の期限切れでは売手に出さない',
    not exists (select 1 from public.notifications n where n.user_id = s2 and n.title = '入金がなく注文が取り消されました'
                  and n.link = '/orders/' || (select o.id from public.orders o where o.listing_id = l4)::text), '');
  perform pg_temp.chk('T03d 取り消した注文は cancelled（今までどおり）',
    (select status from public.orders where id = o1) = 'cancelled', '');
  perform pg_temp.eq('T03e 取り消しのあとは取引中でない', null, 'anon', pg_temp.resv(s1, l1), 'false');

  -- 購入者が入金の前に自分で取り消す ------------------------------------------------------
  declare
    l5 uuid; l6 uuid; g5 uuid; o5 uuid; g6 uuid;
  begin
    l5 := pg_temp.listing(s1);
    l6 := pg_temp.listing(s2);
    j := pg_temp.co(b2, pg_temp.items(l5))::jsonb;
    g5 := (j ->> 'group_id')::uuid;
    o5 := (j -> 'order_ids' ->> 0)::uuid;
    perform pg_temp.eq('T04 購入者は入金前の振込の注文を取り消せる（件数）', b2, 'authenticated',
      format('select public.cancel_my_pending_group(%L)::text', g5), '1');
    perform pg_temp.chk('T04b 売手に「入金前に注文が取り消されました」が1件。リンクは注文ページ（取り消し済みは売手も開ける）',
      (select count(*) from public.notifications n where n.user_id = s1 and n.kind = 'order'
         and n.title = '入金前に注文が取り消されました' and n.link = '/orders/' || o5::text) = 1,
      (select string_agg(title, ' / ') from public.notifications where user_id = s1));
    perform pg_temp.chk('T04c 本文は注文番号と「発送は不要」',
      (select n.body from public.notifications n where n.user_id = s1 and n.title = '入金前に注文が取り消されました')
        like '注文 #%発送は不要です。%', '');
    j := pg_temp.co(b2, pg_temp.items(l6), 'card')::jsonb;
    g6 := (j ->> 'group_id')::uuid;
    perform pg_temp.eq('T04d カードの入金前の注文も今までどおり取り消せる', b2, 'authenticated',
      format('select public.cancel_my_pending_group(%L)::text', g6), '1');
    perform pg_temp.chk('T04e カードの注文の取り消しでは売手に出さない（「入金待ち」を知らせていない）',
      not exists (select 1 from public.notifications n where n.user_id = s2 and n.title = '入金前に注文が取り消されました'), '');
    perform pg_temp.chk('T04f 取り消した注文は cancelled・buyer_cancelled（今までどおり）',
      (select status || '/' || cancel_reason from public.orders where id = o5) = 'cancelled/buyer_cancelled', '');
  end;

  -- ランキングの固定（女の子） ------------------------------------------------------
  perform pg_temp.chk('K01 ひなたを1位に固定できる', pg_temp.pin(adm, 'sellers', 1, s4) = 'ok', pg_temp.pin(adm, 'sellers', 1, s4));
  perform pg_temp.eq('K01b 1位がひなた', null, 'anon', pg_temp.rank_at('sellers', 1), s4::text);
  perform pg_temp.eq('K01c ひなたは1回だけ出る（自動の分に重ならない）', null, 'anon', pg_temp.rank_count('sellers', s4), '1');
  perform pg_temp.eq('K01d 固定の行は、運営用の並びでは pinned=true（公開の返り値には出さない。35 で見る）', null, 'service_role',
    format('select public.weekly_ranking_rows(%L, 50)->0->>%L', 'sellers', 'pinned'), 'true');
  perform pg_temp.chk('K02 あおいを3位に固定できる', pg_temp.pin(adm, 'sellers', 3, s3) = 'ok', '');
  perform pg_temp.eq('K02b 3位があおい', null, 'anon', pg_temp.rank_at('sellers', 3), s3::text);
  perform pg_temp.eq('K02c 2位は自動の人（固定の人ではない）', null, 'anon',
    format('select (public.weekly_ranking(%L, 50)->1->>%L) not in (%L, %L)', 'sellers', 'id', s4, s3)::text, 'true');
  r := pg_temp.pin(adm, 'sellers', 2, s3);
  perform pg_temp.chk('K03 同じ人を別の順位に固定し直すと移る', r = 'ok'
    and (select string_agg(rp.position::text, ',') from public.ranking_pins rp where rp.kind = 'sellers' and rp.target_id = s3) = '2',
    r || ' / ' || coalesce((select string_agg(rp.position::text, ',') from public.ranking_pins rp where rp.target_id = s3), '-'));
  r := pg_temp.pin(adm, 'sellers', 1, s2);
  perform pg_temp.chk('K04 埋まっている順位に別の人を固定すると入れ替わる', r = 'ok'
    and (select rp.target_id from public.ranking_pins rp where rp.kind = 'sellers' and rp.position = 1) = s2
    and not exists (select 1 from public.ranking_pins rp where rp.target_id = s4), r);
  update public.profiles set status = 'suspended' where id = s2;
  perform pg_temp.eq('K05 固定した人が停止中なら出さない', null, 'anon', pg_temp.rank_count('sellers', s2), '0');
  perform pg_temp.eq('K05b 2位の固定（あおい）はそのまま2位', null, 'anon', pg_temp.rank_at('sellers', 2), s3::text);
  update public.profiles set status = 'active' where id = s2;
  r := pg_temp.unpin(adm, 'sellers', 1);
  perform pg_temp.chk('K06 外すと固定が消える', r = 'ok'
    and not exists (select 1 from public.ranking_pins rp where rp.kind = 'sellers' and rp.position = 1), r);

  -- ランキングの固定（商品） ----------------------------------------------------------
  perform pg_temp.chk('K10 商品を1位に固定できる', pg_temp.pin(adm, 'listings', 1, l2) = 'ok', pg_temp.pin(adm, 'listings', 1, l2));
  perform pg_temp.eq('K10b 1位が固定した商品', null, 'anon', pg_temp.rank_at('listings', 1), l2::text);
  perform pg_temp.eq('K10c 固定した商品は1回だけ', null, 'anon', pg_temp.rank_count('listings', l2), '1');
  update public.listings set status = 'private' where id = l2;
  perform pg_temp.eq('K11 非公開にした商品の固定は飛ばす', null, 'anon', pg_temp.rank_count('listings', l2), '0');
  perform pg_temp.ng('K12 下書き・非公開の商品は固定できない', null, 'service_role',
    format('select public.admin_pin_ranking(%L, %L, 2, %L)', adm, 'listings', l2), 'pantia:bad_state');

  -- 件数を少なく取っても（トップは数件だけ）、多く取った並びの先頭と同じ -------------------------
  declare
    top uuid;
  begin
    delete from public.ranking_pins where kind = 'listings';
    top := (public.weekly_ranking('listings', 1) -> 0 ->> 'id')::uuid;
    perform pg_temp.chk('K13 自動の集計で1位の商品を5位に固定できる', pg_temp.pin(adm, 'listings', 5, top) = 'ok', coalesce(top::text, '商品なし'));
    perform pg_temp.chk('K13b 3件で取っても、50件で取った先頭3件と同じ（5位に固定した商品が自動の1位に戻らない）',
      (select jsonb_agg(x ->> 'id' order by i) from jsonb_array_elements(public.weekly_ranking('listings', 3)) with ordinality t(x, i))
        = (select jsonb_agg(x ->> 'id' order by i) from jsonb_array_elements(public.weekly_ranking('listings', 50)) with ordinality t(x, i) where i <= 3),
      (select string_agg(x ->> 'id', ',') from jsonb_array_elements(public.weekly_ranking('listings', 3)) x));
    perform pg_temp.chk('K13c 5件で取ると5件目が固定した商品',
      public.weekly_ranking('listings', 5) -> 4 ->> 'id' = top::text and (public.weekly_ranking_rows('listings', 5) -> 4 ->> 'pinned')::boolean, '');
  end;

  -- 固定の操作の決まり ------------------------------------------------------------------
  perform pg_temp.ng('K20 管理者でない人は固定できない', null, 'service_role',
    format('select public.admin_pin_ranking(%L, %L, 1, %L)', b1, 'sellers', s1), 'pantia:not_admin');
  perform pg_temp.ng('K21 順位が0は断る', null, 'service_role',
    format('select public.admin_pin_ranking(%L, %L, 0, %L)', adm, 'sellers', s1), 'pantia:bad_request');
  perform pg_temp.ng('K22 順位が11は断る', null, 'service_role',
    format('select public.admin_pin_ranking(%L, %L, 11, %L)', adm, 'sellers', s1), 'pantia:bad_request');
  perform pg_temp.ng('K23 種類が違えば断る', null, 'service_role',
    format('select public.admin_pin_ranking(%L, %L, 1, %L)', adm, 'users', s1), 'pantia:bad_request');
  perform pg_temp.ng('K24 購入者は女の子のランキングに固定できない', null, 'service_role',
    format('select public.admin_pin_ranking(%L, %L, 1, %L)', adm, 'sellers', b1), 'pantia:not_found');
  perform pg_temp.ng('K25 ログイン中の利用者は関数を呼べない', b1, 'authenticated',
    format('select public.admin_pin_ranking(%L, %L, 1, %L)', b1, 'sellers', s1), 'permission denied');
  perform pg_temp.ng('K26 ログイン中の利用者は固定の表を読めない', b1, 'authenticated',
    'select count(*) from public.ranking_pins', 'permission denied');
  perform pg_temp.ng('K27 ログインしていない人も読めない', null, 'anon',
    'select count(*) from public.ranking_pins', 'permission denied');
  perform pg_temp.chk('K28 固定・外すは記録に残る',
    (select count(*) from public.audit_logs a where a.actor_id = adm and a.action = 'ranking.pin') >= 4
      and (select count(*) from public.audit_logs a where a.actor_id = adm and a.action = 'ranking.unpin') = 1,
    (select string_agg(action, ',') from public.audit_logs where actor_id = adm));
end $t$;
