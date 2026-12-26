-- 33 カテゴリ「画像・動画」（0042。先方の追加の依頼 ㊴㊵㊷）
-- 出品（着用日数なし・物の欄が落ちる）・検索・値段・購入（お届け先なし・送料0・代理配送なし）・物との混在・
-- 画面を開いたあとの区分違い・送付の連絡（deliver_media_order）・受け取りと売上
create function pg_temp.co(p_buyer uuid, p_items jsonb, p_addr jsonb, p_method text default 'mock') returns text language sql as $f$
  select pg_temp.val(null, 'service_role', format('select public.create_checkout(%L, %L::jsonb, %L, %L::jsonb)::text', p_buyer, p_items, p_method, p_addr));
$f$;
-- 画像・動画1つ（配送方法と送料は付けない）
create function pg_temp.md(p_listing uuid, p_total integer, p_opts jsonb default '{}'::jsonb) returns jsonb language sql as $f$
  select jsonb_build_object('listing_id', p_listing, 'options', p_opts, 'proxy', 'media', 'shown_total', p_total);
$f$;
-- 物1つ
create function pg_temp.gd(p_listing uuid, p_ship text, p_fee integer, p_proxy text, p_total integer) returns jsonb language sql as $f$
  select jsonb_build_object('listing_id', p_listing, 'options', '{}'::jsonb, 'ship', p_ship, 'ship_fee', p_fee, 'proxy', p_proxy, 'shown_total', p_total);
$f$;
create function pg_temp.pay(p_group uuid) returns text language sql as $f$
  select pg_temp.val(null, 'service_role', format('select public.mark_group_paid(%L, %L, %s)', p_group, 'mock:' || p_group::text,
    (select sum(total) from public.orders where group_id = p_group)));
$f$;
create function pg_temp.oid(r text, i integer) returns uuid language sql as $f$ select (r::jsonb -> 'order_ids' ->> i)::uuid; $f$;
create function pg_temp.gid(r text) returns uuid language sql as $f$ select (r::jsonb ->> 'group_id')::uuid; $f$;
create function pg_temp.nb() returns uuid language sql as $f$ select pg_temp.mkuser('かう' || substr(md5(random()::text), 1, 6), 'buyer'); $f$;
create function pg_temp.st(p_order uuid) returns text language sql as $f$ select status from public.orders where id = p_order; $f$;

do $t$
declare
  s1 uuid; s2 uuid; b1 uuid; b2 uuid; r text; o1 uuid; o2 uuid; n uuid;
  m1 uuid; m2 uuid; m3 uuid; m4 uuid; m5 uuid; m6 uuid; g1 uuid; g2 uuid; v text; x public.listings; od public.orders;
begin
  update public.site_settings set anonymous_fee = 600, fee_rate = 0.15 where id;
  s1 := pg_temp.mkuser('みさき', 'seller');
  s2 := pg_temp.mkuser('ゆい', 'seller');
  b1 := pg_temp.mkuser('たろう', 'buyer');
  b2 := pg_temp.mkuser('じろう', 'buyer');

  -- 出品 -------------------------------------------------------------------
  v := pg_temp.val(s1, 'authenticated', format(
    'insert into public.listings (title, description, category, price, image_paths, status, material, color, size, opt_photo, anonymous_only, same_day)
     values (%L, %L, %L, 4000, array[%L], %L, %L, %L, %L, true, true, true) returning id',
    '写真セット', '10枚です', 'media', s1::text || '/' || gen_random_uuid()::text || '.webp', 'published', 'cotton', 'white', 'M'));
  perform pg_temp.chk('L01 画像・動画は着用日数なしで公開できる', v not like 'ERR %', v);
  if v like 'ERR %' then return; end if;
  m1 := v::uuid;
  select * into x from public.listings where id = m1;
  perform pg_temp.chk('L02 物の欄は落ちる（素材・色・サイズ・写真・代理配送・即日）',
    x.worn_days is null and x.material is null and x.color is null and x.size is null and not x.opt_photo and not x.anonymous_only and not x.same_day, x::text);
  perform pg_temp.ng('L03 ほかのカテゴリは、今までどおり着用日数が無いと公開できない', s1, 'authenticated', format(
    'insert into public.listings (title, description, category, price, image_paths, status) values (%L, %L, %L, 3000, array[%L], %L)',
    '白', '説明', 'panty', s1::text || '/' || gen_random_uuid()::text || '.webp', 'published'), 'listings_complete');
  perform pg_temp.ng('L04 画像・動画のまま着用日数なしで、ショーツへ替えられない', s1, 'authenticated',
    format('update public.listings set category = %L where id = %L', 'panty', m1), 'listings_complete');
  perform pg_temp.ng('L05 知らないカテゴリは断る', s1, 'authenticated',
    format('update public.listings set category = %L where id = %L', 'movie', m1), 'listings_category_check');
  m2 := pg_temp.listing(s1, 'published', 'price = 4000, category = ''media''');
  m3 := pg_temp.listing(s1, 'published', 'price = 2000, category = ''media''');
  m4 := pg_temp.listing(s1, 'published', 'price = 4000, category = ''media''');
  m5 := pg_temp.listing(s1, 'published', 'price = 4000, category = ''media''');
  m6 := pg_temp.listing(s1, 'published', 'price = 4000, category = ''media''');
  g1 := pg_temp.listing(s1, 'published', 'price = 4000');
  g2 := pg_temp.listing(s1, 'published', 'price = 4000');

  -- 検索 -------------------------------------------------------------------
  v := pg_temp.val(null, 'anon', format('select public.search_listings(%L::jsonb)::text', '{"categories":["media"]}'));
  perform pg_temp.chk('S01 カテゴリで絞ると画像・動画が出て、物は出ない', v like '%' || m1 || '%' and v not like '%' || g1 || '%', left(v, 150));

  -- 値段 -------------------------------------------------------------------
  select public.listing_quote(l, '{"anonymous":true,"worn_days":9}'::jsonb, 500, 500, 600)::text into v from public.listings l where l.id = m1;
  perform pg_temp.chk('Q01 代理配送を選んで送っても、付かない・日数の追加も無い（合計＝価格）',
    (v::jsonb ->> 'total')::integer = 4000 and not (v::jsonb ->> 'anonymous')::boolean and (v::jsonb ->> 'worn_days')::integer = 0
      and v::jsonb ->> 'anonymous_by' is null, v);

  -- 画像・動画だけの購入 -----------------------------------------------------
  r := pg_temp.co(b1, jsonb_build_array(pg_temp.md(m1, 4000)), '{}'::jsonb);
  perform pg_temp.chk('C01 お届け先なしで買える・合計は価格だけ', r not like 'ERR %' and (r::jsonb ->> 'total')::integer = 4000, r);
  if r like 'ERR %' then return; end if;
  o1 := pg_temp.oid(r, 0);
  select * into od from public.orders where id = o1;
  perform pg_temp.chk('C02 送料 0・代理配送なし・配送方法なし・日数 0・手数料 15%',
    od.shipping_fee = 0 and od.anonymous_fee = 0 and od.seller_charge = 0 and not od.anonymous and od.anonymous_by is null
      and od.ship_method is null and od.worn_days = 0 and od.total = 4000 and od.fee = 600 and od.seller_net = 3400, od::text);
  perform pg_temp.chk('C03 お届け先は残らない', not exists (select 1 from public.order_addresses where order_id = o1), '');
  n := pg_temp.nb();
  r := pg_temp.co(n, jsonb_build_array(pg_temp.md(m2, 4000)), pg_temp.addr());
  perform pg_temp.chk('C04 お届け先を送っても残さない', r not like 'ERR %' and not exists (select 1 from public.order_addresses where buyer_id = n), r);
  r := pg_temp.co(pg_temp.nb(), jsonb_build_array(pg_temp.md(m3, 6000), pg_temp.md(m4, 6000)), '{}'::jsonb);
  perform pg_temp.chk('C05 同じ出品者の画像・動画2点は、箱を分けて送料 0 のまま買える',
    r not like 'ERR %' and (r::jsonb ->> 'total')::integer = 6000
      and (select count(distinct shipment_id) = 2 and sum(shipping_fee) = 0 from public.orders where group_id = pg_temp.gid(r)), r);

  -- 物と一緒 ----------------------------------------------------------------
  r := pg_temp.co(b2, jsonb_build_array(pg_temp.gd(g1, 'letterpack_light', 430, 'none', 8430), pg_temp.md(m5, 8430)), pg_temp.addr());
  perform pg_temp.chk('X01 物と一緒に買うと、送料は物の1箱分だけ', r not like 'ERR %' and (r::jsonb ->> 'total')::integer = 8430, r);
  if r not like 'ERR %' then
    perform pg_temp.chk('X02 お届け先は物の注文だけに残る',
      (select array_agg(order_id) from public.order_addresses where buyer_id = b2) = array[pg_temp.oid(r, 0)], '');
    perform pg_temp.chk('X03 送料は物の注文に付き、画像・動画の注文は 0',
      (select shipping_fee from public.orders where id = pg_temp.oid(r, 0)) = 430 and (select total from public.orders where id = pg_temp.oid(r, 1)) = 4000, '');
  end if;
  r := pg_temp.co(pg_temp.nb(), jsonb_build_array(pg_temp.gd(g2, 'letterpack_light', 430, 'none', 8430), pg_temp.md(m6, 8430)), '{}'::jsonb);
  perform pg_temp.chk('X04 物があるのにお届け先が無ければ止まる', r like '%pantia:bad_address%', r);

  -- 画面を開いたあとの区分違い -------------------------------------------------
  r := pg_temp.co(pg_temp.nb(), jsonb_build_array(pg_temp.gd(m6, 'letterpack_light', 430, 'none', 4430)), pg_temp.addr());
  perform pg_temp.chk('D01 物として出した商品が画像・動画に替わっていれば ship_changed', r like '%pantia:ship_changed%', r);
  r := pg_temp.co(pg_temp.nb(), jsonb_build_array(pg_temp.md(g2, 4000)), pg_temp.addr());
  perform pg_temp.chk('D02 画像・動画として出した商品が物に替わっていれば ship_changed', r like '%pantia:ship_changed%', r);
  r := pg_temp.co(pg_temp.nb(), jsonb_build_array(pg_temp.md(g2, 4000)), '{}'::jsonb);
  perform pg_temp.chk('D03 物を画像・動画と偽って、お届け先なしでは買えない', r like 'ERR %', r);
  r := pg_temp.co(pg_temp.nb(), jsonb_build_array(pg_temp.md(m6, 3900)), '{}'::jsonb);
  perform pg_temp.chk('D04 画面の合計と違えば total_changed', r like '%pantia:total_changed%', r);

  -- 送付の連絡・受け取り --------------------------------------------------------
  perform pg_temp.ng('E01 入金の前は送付の連絡ができない', s1, 'authenticated', format('select public.deliver_media_order(%L)', o1), 'pantia:bad_state');
  perform pg_temp.chk('E02 入金が確定する', pg_temp.pay(od.group_id) = 'paid', '');
  perform pg_temp.ng('E03 発送の準備は使えない', s1, 'authenticated', format('select public.prepare_order(%L)', o1), 'pantia:bad_state');
  perform pg_temp.ng('E04 追跡番号つきの発送は使えない', s1, 'authenticated', format('select public.ship_order(%L, %L, %L)', o1, 'yamato', 'ABC-1234'), 'pantia:bad_state');
  perform pg_temp.ng('E05 ほかの出品者は連絡できない', s2, 'authenticated', format('select public.deliver_media_order(%L)', o1), 'pantia:bad_state');
  perform pg_temp.ng('E06 購入者は連絡できない', b1, 'authenticated', format('select public.deliver_media_order(%L)', o1), 'pantia:bad_state');
  perform pg_temp.ng('E07 ログインしていない人は呼べない', null, 'anon', format('select public.deliver_media_order(%L)', o1), 'permission denied');
  perform pg_temp.ok('E08 出品者は送付を連絡できる', s1, 'authenticated', format('select public.deliver_media_order(%L)', o1));
  perform pg_temp.chk('E09 発送済みになり、追跡番号は無い', (select status = 'shipped' and shipped_at is not null and tracking_no is null from public.orders where id = o1), pg_temp.st(o1));
  perform pg_temp.chk('E10 購入者にお知らせが1つ届く',
    (select count(*) = 1 from public.notifications where user_id = b1 and title = '画像・動画が送られました'), '');
  perform pg_temp.ng('E11 2回は連絡できない', s1, 'authenticated', format('select public.deliver_media_order(%L)', o1), 'pantia:bad_state');
  perform pg_temp.ok('E12 購入者が受け取る', b1, 'authenticated', format('select public.complete_order(%L)', o1));
  perform pg_temp.chk('E13 取引完了・売上 3,400 が台帳に入る', pg_temp.st(o1) = 'completed'
    and (select coalesce(sum(amount), 0) = 3400 from public.ledger_entries where user_id = s1), pg_temp.st(o1));

  -- 物の注文には送付の連絡を使えない
  r := pg_temp.co(pg_temp.nb(), jsonb_build_array(pg_temp.gd(g2, 'yupack_cod', 0, 'none', 4000)), pg_temp.addr());
  perform pg_temp.chk('E14 物の購入は今までどおり', r not like 'ERR %', r);
  if r not like 'ERR %' then
    o2 := pg_temp.oid(r, 0);
    perform pg_temp.pay(pg_temp.gid(r));
    perform pg_temp.ng('E15 物の注文に送付の連絡は使えない', s1, 'authenticated', format('select public.deliver_media_order(%L)', o2), 'pantia:bad_state');
    perform pg_temp.ok('E16 物の注文は発送の準備に入れる', s1, 'authenticated', format('select public.prepare_order(%L)', o2));
  end if;
end $t$;
