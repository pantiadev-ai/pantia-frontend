-- 27 代理配送の到着と再発送（0036。先方の配送仕様書 2026-12-21「05 画面ごとの表示と発送の手順」）
-- 決まり:
--   ・代理配送（orders.anonymous）の注文は、出品者が運営の転送先へ送り（ship_order・ship_shipment で shipped）、
--     運営が「到着」を登録して中身を照らし合わせ、購入者の指定先へ運営の名義で「再発送」する
--   ・到着と再発送の記録は表 proxy_reships（注文ごと）。出品者は読めない（再発送の追跡番号から購入者の届け先の地域が分かるため）。
--     購入者本人は到着・再発送の時刻と追跡番号だけ読める。照合のメモは運営の控え（購入者にも見せない）
--   ・管理者の関数（service_role だけ・assert_admin・監査ログ）。同じ箱（orders.shipment_id）の注文はまとめて扱う（再発送の追跡番号は1つ）
--   ・再発送したら購入者にお知らせ（追跡番号つき・注文のメールの対象）。チャットには書かない（出品者も見る）
--   ・自動の取引完了は再発送から数える（郵便局留めは14日も同じ）。再発送の前は自動でも受け取りの連絡でも完了しない
--   ・0036 より前に発送済みだった代理配送の注文（legacy の印）は今までどおり（発送から数える・受け取りの連絡もできる）
create function pg_temp.co2(p_buyer uuid, p_items jsonb, p_addr jsonb default null) returns text language sql as $f$
  select pg_temp.val(null, 'service_role', format('select public.create_checkout(%L, %L::jsonb, %L, %L::jsonb)::text',
    p_buyer, p_items, 'mock', coalesce(p_addr, pg_temp.addr())));
$f$;
-- 買う物1つ（購入者の負担の代理配送・レターパックライト。画面に出した箱の送料は2枚分の 860。
-- 0035 でレターパックプラスは選べなくなり、代理配送で送料のかかる箱は画面の送料が要る）
create function pg_temp.an(p_listing uuid) returns jsonb language sql as $f$
  select jsonb_build_object('listing_id', p_listing, 'options', '{"anonymous":true}'::jsonb, 'ship', 'letterpack_light', 'ship_fee', 860);
$f$;
-- 買う物1つ（代理配送なし・レターパックライト 430）
create function pg_temp.it(p_listing uuid) returns jsonb language sql as $f$
  select jsonb_build_object('listing_id', p_listing, 'options', '{}'::jsonb, 'ship', 'letterpack_light', 'ship_fee', 430);
$f$;
-- 郵便局留めの受取先（作り物の局と住所）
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
-- 管理の関数はサーバー（service_role）から呼ぶ
create function pg_temp.arr(p_admin uuid, p_order uuid, p_note text default '') returns text language sql as $f$
  select pg_temp.val(null, 'service_role', format('select public.admin_proxy_arrived(%L, %L, %L)::text', p_admin, p_order, p_note));
$f$;
create function pg_temp.rs(p_admin uuid, p_order uuid, p_carrier text default 'japanpost', p_tracking text default 'RS-0001') returns text language sql as $f$
  select pg_temp.val(null, 'service_role', format('select public.admin_proxy_reship(%L, %L, %L, %L)::text', p_admin, p_order, p_carrier, p_tracking));
$f$;
create function pg_temp.addr_of(p_admin uuid, p_order uuid) returns text language sql as $f$
  select pg_temp.val(null, 'service_role', format('select public.admin_proxy_address(%L, %L)::text', p_admin, p_order));
$f$;
-- 自動の取引完了を流して、その注文の状態を返す
create function pg_temp.auto(p_order uuid) returns text language plpgsql as $f$
declare v text;
begin
  v := pg_temp.val(null, 'service_role', 'select public.auto_complete_orders()::text');
  if v like 'ERR %' then return v; end if;
  return (select status from public.orders where id = p_order);
end $f$;
-- 出品者が発送した形にする（日数を戻して試すため。ship_order と同じ列）
create function pg_temp.shipped(p_order uuid, p_days_ago integer default 0) returns void language sql as $f$
  update public.orders set status = 'shipped', carrier = 'yamato', tracking_no = 'SELLER-0009',
         shipped_at = now() - make_interval(days => p_days_ago)
  where id = p_order and status in ('paid', 'preparing');
$f$;

do $t$
declare
  adm uuid; s1 uuid; b1 uuid; b2 uuid; b3 uuid; x1 uuid;
  l1 uuid; l2 uuid; l3 uuid; l4 uuid; l5 uuid; l6 uuid; l7 uuid; l8 uuid; n1 uuid;
  l9 uuid; l10 uuid; l11 uuid; l12 uuid; l13 uuid;
  r text; v text; oa uuid; ob uuid; oc uuid; od uuid; oe uuid; ofx uuid; og uuid; oh uuid; oi uuid;
  op uuid; oq uuid; ot uuid; ou uuid; ow uuid; v_body text;
  v_days integer := 7;
begin
  update public.site_settings set auto_complete_days = v_days, anonymous_fee = 900 where id;
  adm := pg_temp.mkuser('運営', 'buyer');
  insert into public.admin_users (user_id) values (adm);
  s1 := pg_temp.mkuser('みさき', 'seller');
  b1 := pg_temp.mkuser('たろう', 'buyer');
  b2 := pg_temp.mkuser('じろう', 'buyer');
  b3 := pg_temp.mkuser('はなこ', 'buyer');
  x1 := pg_temp.mkuser('だれか', 'buyer');
  l1 := pg_temp.listing(s1, 'published', 'anonymous_ok = true'); l2 := pg_temp.listing(s1, 'published', 'anonymous_ok = true');
  l3 := pg_temp.listing(s1, 'published', 'anonymous_ok = true'); l4 := pg_temp.listing(s1, 'published', 'anonymous_ok = true');
  l5 := pg_temp.listing(s1, 'published', 'anonymous_ok = true'); l6 := pg_temp.listing(s1, 'published', 'anonymous_ok = true');
  l9 := pg_temp.listing(s1, 'published', 'anonymous_ok = true'); l10 := pg_temp.listing(s1, 'published', 'anonymous_ok = true');
  l11 := pg_temp.listing(s1, 'published', 'anonymous_ok = true'); l12 := pg_temp.listing(s1, 'published', 'anonymous_ok = true');
  l13 := pg_temp.listing(s1, 'published', 'anonymous_ok = true');
  l7 := pg_temp.listing(s1, 'published', 'anonymous_ok = true'); l8 := pg_temp.listing(s1, 'published', 'anonymous_ok = true');
  n1 := pg_temp.listing(s1);

  -- 下ごしらえ: 同じ出品者の2点を代理配送で買う（1つの箱） -------------------------------------------------
  r := pg_temp.co2(b1, jsonb_build_array(pg_temp.an(l1), pg_temp.an(l2)));
  perform pg_temp.chk('R00 下ごしらえ: 同じ出品者の2点を代理配送で買える', r not like 'ERR %', r);
  oa := pg_temp.oid(r, 0); ob := pg_temp.oid(r, 1);
  perform pg_temp.chk('R00b 下ごしらえ: 入金', pg_temp.pay(pg_temp.gid(r)) = 'paid', '');
  v := pg_temp.arr(adm, oa);
  perform pg_temp.chk('R01 出品者が発送する前は、到着を登録できない', v like 'ERR %pantia:bad_state%', v);
  perform pg_temp.ok('R02 出品者は運営の転送先へまとめて発送する（今までどおり）', s1, 'authenticated',
    format('select public.ship_shipment(%L, %L, %L)', oa, 'yamato', 'SELLER-0001'));

  -- だれが呼べるか -----------------------------------------------------------------------------------
  perform pg_temp.ng('R03 出品者は到着の登録を呼べない', s1, 'authenticated',
    format('select public.admin_proxy_arrived(%L, %L, %L)', s1, oa, ''), 'permission denied');
  perform pg_temp.ng('R03b 購入者は到着の登録を呼べない', b1, 'authenticated',
    format('select public.admin_proxy_arrived(%L, %L, %L)', b1, oa, ''), 'permission denied');
  perform pg_temp.ng('R03c ログインなしは到着の登録を呼べない', null, 'anon',
    format('select public.admin_proxy_arrived(%L, %L, %L)', adm, oa, ''), 'permission denied');
  perform pg_temp.ng('R03d 購入者は再発送の登録を呼べない', b1, 'authenticated',
    format('select public.admin_proxy_reship(%L, %L, %L, %L)', b1, oa, 'yamato', 'AAAA-0001'), 'permission denied');
  perform pg_temp.ng('R03e 出品者は再発送の登録を呼べない', s1, 'authenticated',
    format('select public.admin_proxy_reship(%L, %L, %L, %L)', s1, oa, 'yamato', 'AAAA-0001'), 'permission denied');
  perform pg_temp.ng('R03f 出品者は宛先を読む関数を呼べない', s1, 'authenticated',
    format('select public.admin_proxy_address(%L, %L)', s1, oa), 'permission denied');
  v := pg_temp.arr(x1, oa);
  perform pg_temp.chk('R03g サーバーから呼んでも、管理者でない人の id では到着を登録できない', v like 'ERR %pantia:not_admin%', v);
  v := pg_temp.rs(x1, oa);
  perform pg_temp.chk('R03h 管理者でない人の id では再発送を登録できない', v like 'ERR %pantia:not_admin%', v);
  v := pg_temp.addr_of(x1, oa);
  perform pg_temp.chk('R03i 管理者でない人の id では宛先を読めない', v like 'ERR %pantia:not_admin%', v);

  -- 到着の前・再発送の前 ---------------------------------------------------------------------------------
  v := pg_temp.rs(adm, oa);
  perform pg_temp.chk('R04 到着の前は再発送を登録できない', v like 'ERR %pantia:not_arrived%', v);
  perform pg_temp.ng('R05 再発送の前は、購入者は受け取りの連絡ができない', b1, 'authenticated',
    format('select public.complete_order(%L)', oa), 'pantia:not_reshipped');
  update public.orders set shipped_at = now() - interval '30 days' where id in (oa, ob);
  v := pg_temp.auto(oa);
  perform pg_temp.chk('R06 再発送の前は、出品者の発送から日数がたっても自動で完了しない',
    v = 'shipped' and (select status from public.orders where id = ob) = 'shipped', v);

  -- 到着 ------------------------------------------------------------------------------------------------
  v := pg_temp.arr(adm, oa, repeat('あ', 501));
  perform pg_temp.chk('R07 照合のメモは500字まで', v like 'ERR %pantia:bad_note%', v);
  v := pg_temp.arr(adm, oa, 'ベル' || chr(7));
  perform pg_temp.chk('R07b 照合のメモに制御文字は入れられない', v like 'ERR %pantia:bad_note%', v);
  v := pg_temp.arr(adm, oa, E'  中身2点そろい\nオプションの写真あり  ');
  perform pg_temp.chk('R08 管理者は到着を登録できる。同じ箱の2件をまとめて', v not like 'ERR %' and (v::jsonb ->> 'count')::integer = 2, v);
  perform pg_temp.chk('R08b 2件とも到着の時刻・登録した管理者・メモ（前後の空白を除く）が入る',
    (select count(*) from public.proxy_reships p where p.order_id in (oa, ob) and p.arrived_at is not null and p.arrived_by = adm
       and p.check_note = E'中身2点そろい\nオプションの写真あり' and p.reshipped_at is null and not p.legacy) = 2, '');
  perform pg_temp.chk('R08c 到着は監査ログに残る（注文ごと・登録した管理者）',
    (select count(*) from public.audit_logs a where a.action = 'order.proxy_arrived' and a.target_type = 'order'
       and a.target_id in (oa::text, ob::text) and a.actor_id = adm) = 2, '');
  v := pg_temp.arr(adm, ob);
  perform pg_temp.chk('R08d 2回目は断る（同じ箱のほかの注文からでも）', v like 'ERR %pantia:bad_state%', v);
  v := pg_temp.auto(oa);
  perform pg_temp.chk('R08e 到着しても、再発送の前は自動で完了しない', v = 'shipped', v);
  perform pg_temp.ng('R08f 到着しても、再発送の前は受け取りの連絡ができない', b1, 'authenticated',
    format('select public.complete_order(%L)', ob), 'pantia:not_reshipped');

  -- だれが読めるか（RLS・列の許可） ------------------------------------------------------------------------
  perform pg_temp.eq('R09 出品者は到着・再発送の記録を読めない（0件）', s1, 'authenticated',
    format('select count(*)::text from public.proxy_reships where order_id in (%L, %L)', oa, ob), '0');
  perform pg_temp.ng('R09b 出品者は照合のメモの列を読めない', s1, 'authenticated', 'select check_note from public.proxy_reships', 'permission denied');
  perform pg_temp.ng('R09c 購入者も照合のメモは読めない（運営の控え）', b1, 'authenticated', 'select check_note from public.proxy_reships', 'permission denied');
  perform pg_temp.eq('R09d 購入者本人は到着を読める', b1, 'authenticated',
    format('select count(*)::text from public.proxy_reships where order_id in (%L, %L) and arrived_at is not null', oa, ob), '2');
  perform pg_temp.eq('R09e ほかの購入者は読めない', b2, 'authenticated', 'select count(*)::text from public.proxy_reships', '0');
  perform pg_temp.ng('R09f ログインなしは読めない', null, 'anon', 'select count(*) from public.proxy_reships', 'permission denied');
  perform pg_temp.ng('R09g 購入者は書き換えられない', b1, 'authenticated',
    format('update public.proxy_reships set tracking_no = %L where order_id = %L', 'XXXX-0000', oa), 'permission denied');
  perform pg_temp.ng('R09h 購入者は行を足せない', b1, 'authenticated',
    format('insert into public.proxy_reships (order_id, buyer_id, shipment_id) values (%L, %L, %L)', oa, b1, gen_random_uuid()), 'permission denied');
  perform pg_temp.chk('R09i 注文の表に再発送の列を足していない（出品者が行ごと読めるため）',
    not exists (select 1 from information_schema.columns c where c.table_schema = 'public' and c.table_name = 'orders'
                  and (c.column_name like '%reship%' or c.column_name like '%arrived%' or c.column_name like '%check_note%')), '');

  -- 宛先（運営が再発送するため。代理配送の注文だけ・見たら記録） -------------------------------------------------
  v := pg_temp.addr_of(adm, oa);
  perform pg_temp.chk('R10 管理者は代理配送の注文の宛先を読める',
    v not like 'ERR %' and v::jsonb ->> 'name' = (select a.name from public.order_addresses a where a.order_id = oa)
      and v::jsonb ->> 'delivery' = 'home', v);
  perform pg_temp.chk('R10b 宛先を見たことが記録に残る',
    exists (select 1 from public.audit_logs a where a.action = 'order.proxy_address_view' and a.target_id = oa::text and a.actor_id = adm), '');
  perform pg_temp.chk('R10c 宛先を見た記録に、氏名・住所・電話は入れない（注文番号と有無だけ）',
    coalesce((select bool_and(not (a.detail ?| array['name', 'postal', 'prefecture', 'address1', 'address2', 'phone', 'post_office'])
                     and position(ad.name in a.detail::text) = 0 and position(ad.address1 in a.detail::text) = 0
                     and position(ad.postal in a.detail::text) = 0
                     and (coalesce(ad.phone, '') = '' or position(ad.phone in a.detail::text) = 0))
              from public.audit_logs a join public.order_addresses ad on ad.order_id = oa
              where a.action = 'order.proxy_address_view' and a.target_id = oa::text), false),
    (select string_agg(a.detail::text, ' / ') from public.audit_logs a where a.action = 'order.proxy_address_view' and a.target_id = oa::text));

  -- 再発送 ------------------------------------------------------------------------------------------------
  v := pg_temp.rs(adm, ob, 'japanpost', 'abc');
  perform pg_temp.chk('R11 追跡番号の形が違えば断る', v like 'ERR %pantia:bad_tracking%', v);
  v := pg_temp.rs(adm, ob, 'kuroneko', 'ABCD-1234');
  perform pg_temp.chk('R11a 知らない配送会社は断る', v like 'ERR %pantia:bad_tracking%', v);
  v := pg_temp.rs(adm, ob, 'japanpost', ' lp-1234-5678 ');
  perform pg_temp.chk('R11b 到着のあと、管理者は再発送を登録できる（同じ箱の2件をまとめて）',
    v not like 'ERR %' and (v::jsonb ->> 'count')::integer = 2, v);
  perform pg_temp.chk('R11c 2件とも同じ配送会社・追跡番号（大文字にそろえる）・時刻・登録した管理者',
    (select count(*) from public.proxy_reships p where p.order_id in (oa, ob) and p.carrier = 'japanpost'
       and p.tracking_no = 'LP-1234-5678' and p.reshipped_at is not null and p.reshipped_by = adm) = 2, '');
  perform pg_temp.chk('R11d 再発送は監査ログに残る（注文ごと）',
    (select count(*) from public.audit_logs a where a.action = 'order.proxy_reshipped' and a.target_id in (oa::text, ob::text)
       and a.actor_id = adm and a.detail ->> 'tracking_no' = 'LP-1234-5678') = 2, '');
  perform pg_temp.chk('R11e 購入者にお知らせが箱で1回届き、追跡番号が書いてある（注文のページへ）',
    (select count(*) from public.notifications n where n.user_id = b1 and n.kind = 'order' and n.title = '運営から商品を発送しました'
       and n.body like '%LP-1234-5678%' and n.body like '%日本郵便%' and n.link = '/orders/' || ob::text) = 1, '');
  perform pg_temp.chk('R11f お知らせは注文のメールの対象（まだ送っていない行として残る）',
    exists (select 1 from public.notifications n where n.user_id = b1 and n.title = '運営から商品を発送しました' and n.mailed_at is null), '');
  perform pg_temp.chk('R11g 出品者には再発送の追跡番号を知らせない',
    not exists (select 1 from public.notifications n where n.user_id = s1 and n.body like '%LP-1234-5678%'), '');
  perform pg_temp.chk('R11h 取引のチャット（出品者も見る）に再発送の追跡番号を書かない',
    not exists (select 1 from public.messages m where m.body like '%LP-1234-5678%'), '');
  v := pg_temp.rs(adm, oa, 'yamato', 'XXXX-0000');
  perform pg_temp.chk('R11i 2回目は断る', v like 'ERR %pantia:bad_state%', v);
  perform pg_temp.eq('R12 購入者本人は再発送の追跡番号を読める', b1, 'authenticated',
    format('select string_agg(distinct tracking_no, %L) from public.proxy_reships where order_id in (%L, %L)', ',', oa, ob), 'LP-1234-5678');
  perform pg_temp.eq('R12b 出品者は再発送の追跡番号を読めない', s1, 'authenticated',
    'select count(*)::text from public.proxy_reships where tracking_no is not null', '0');

  -- 自動の取引完了は再発送から数える -------------------------------------------------------------------
  v := pg_temp.auto(oa);
  perform pg_temp.chk('R13 出品者の発送から30日でも、再発送したばかりなら自動で完了しない', v = 'shipped', v);
  update public.proxy_reships set reshipped_at = now() - make_interval(days => v_days) + interval '1 hour' where order_id in (oa, ob);
  v := pg_temp.auto(oa);
  perform pg_temp.chk('R13b 再発送から設定の日数の手前では完了しない', v = 'shipped', v);
  update public.proxy_reships set reshipped_at = now() - make_interval(days => v_days) - interval '1 hour' where order_id in (oa, ob);
  v := pg_temp.auto(oa);
  perform pg_temp.chk('R13c 再発送から設定の日数を過ぎると自動で完了する（同じ箱の2件とも・売上が入る）',
    v = 'completed' and (select o.status = 'completed' and o.auto_completed from public.orders o where o.id = ob)
      and (select count(*) from public.ledger_entries e where e.order_id in (oa, ob) and e.kind = 'sale') = 2, v);

  -- 郵便局留め: 再発送から14日 -----------------------------------------------------------------------------
  r := pg_temp.co2(b2, jsonb_build_array(pg_temp.an(l3)), pg_temp.po());
  oc := pg_temp.oid(r, 0);
  perform pg_temp.chk('R14 下ごしらえ: 郵便局留め・代理配送・入金', r not like 'ERR %' and pg_temp.pay(pg_temp.gid(r)) = 'paid', r);
  perform pg_temp.shipped(oc, 40);
  v := pg_temp.arr(adm, oc);
  perform pg_temp.chk('R14b 到着', v not like 'ERR %', v);
  v := pg_temp.addr_of(adm, oc);
  perform pg_temp.chk('R14c 宛先に郵便局留めの局名が入る', v not like 'ERR %' and v::jsonb ->> 'delivery' = 'post_office'
    and v::jsonb ->> 'post_office' = '試験郵便局', v);
  v := pg_temp.rs(adm, oc, 'japanpost', 'LP-0000-0002');
  perform pg_temp.chk('R14d 再発送', v not like 'ERR %', v);
  update public.proxy_reships set reshipped_at = now() - make_interval(days => v_days + 1) where order_id = oc;
  v := pg_temp.auto(oc);
  perform pg_temp.chk('R14e 郵便局留めは、再発送から設定の日数では完了しない', v = 'shipped', v);
  update public.proxy_reships set reshipped_at = now() - interval '14 days' - interval '1 hour' where order_id = oc;
  v := pg_temp.auto(oc);
  perform pg_temp.chk('R14f 郵便局留めは再発送から14日を過ぎると完了する', v = 'completed', v);

  -- 代理配送でない注文 ------------------------------------------------------------------------------------
  r := pg_temp.co2(b2, jsonb_build_array(pg_temp.it(n1)));
  od := pg_temp.oid(r, 0);
  perform pg_temp.chk('R15 下ごしらえ: 代理配送でない注文・入金', r not like 'ERR %' and pg_temp.pay(pg_temp.gid(r)) = 'paid', r);
  perform pg_temp.ok('R15a 下ごしらえ: 出品者が購入者へ発送', s1, 'authenticated', format('select public.ship_order(%L, %L, %L)', od, 'yamato', 'DIRECT-0001'));
  v := pg_temp.arr(adm, od);
  perform pg_temp.chk('R15b 代理配送でない注文は到着を登録できない', v like 'ERR %pantia:not_proxy%', v);
  v := pg_temp.rs(adm, od);
  perform pg_temp.chk('R15c 代理配送でない注文は再発送を登録できない', v like 'ERR %pantia:not_proxy%', v);
  v := pg_temp.addr_of(adm, od);
  perform pg_temp.chk('R15d 代理配送でない注文の宛先は読まない（管理画面に住所を出すのは代理配送だけ）', v like 'ERR %pantia:not_proxy%', v);
  update public.orders set shipped_at = now() - make_interval(days => v_days + 1) where id = od;
  v := pg_temp.auto(od);
  perform pg_temp.chk('R15e 代理配送でない注文は、今までどおり出品者の発送から日数で自動で完了する', v = 'completed', v);

  -- 箱の一部だけ発送したとき ---------------------------------------------------------------------------------
  r := pg_temp.co2(b3, jsonb_build_array(pg_temp.an(l4), pg_temp.an(l5)));
  oe := pg_temp.oid(r, 0); ofx := pg_temp.oid(r, 1);
  perform pg_temp.chk('R16 下ごしらえ: 2点を代理配送で買う・入金', r not like 'ERR %' and pg_temp.pay(pg_temp.gid(r)) = 'paid', r);
  perform pg_temp.ok('R16a 出品者が1件だけ発送する', s1, 'authenticated', format('select public.ship_order(%L, %L, %L)', oe, 'yamato', 'SELLER-0003'));
  v := pg_temp.arr(adm, oe);
  perform pg_temp.chk('R16b 箱のうち発送済みの注文だけを到着にする',
    v not like 'ERR %' and (v::jsonb ->> 'count')::integer = 1
      and not exists (select 1 from public.proxy_reships p where p.order_id = ofx), v);
  v := pg_temp.arr(adm, ofx);
  perform pg_temp.chk('R16c 出品者が発送する前の注文は到着を登録できない', v like 'ERR %pantia:bad_state%', v);
  perform pg_temp.ok('R16d 出品者が残りを発送する', s1, 'authenticated', format('select public.ship_order(%L, %L, %L)', ofx, 'yamato', 'SELLER-0004'));
  v := pg_temp.arr(adm, ofx);
  perform pg_temp.chk('R16e 残りの到着を登録できる', v not like 'ERR %' and (v::jsonb ->> 'count')::integer = 1, v);
  v := pg_temp.rs(adm, oe, 'yamato', 'RS-0003');
  perform pg_temp.chk('R16f 到着済みの箱の注文をまとめて再発送する（追跡番号は1つ）',
    v not like 'ERR %' and (v::jsonb ->> 'count')::integer = 2
      and (select count(*) from public.proxy_reships p where p.order_id in (oe, ofx) and p.tracking_no = 'RS-0003') = 2, v);

  -- 箱の注文を出品者が別々の荷物で送ったとき（届いた荷物の注文だけを到着にする） ------------------------------------------
  r := pg_temp.co2(b3, jsonb_build_array(pg_temp.an(l9), pg_temp.an(l10)));
  op := pg_temp.oid(r, 0); oq := pg_temp.oid(r, 1);
  perform pg_temp.chk('R16g 下ごしらえ: 2点を代理配送で買う・入金', r not like 'ERR %' and pg_temp.pay(pg_temp.gid(r)) = 'paid', r);
  perform pg_temp.ok('R16h 出品者が1件目を発送する（荷物1）', s1, 'authenticated', format('select public.ship_order(%L, %L, %L)', op, 'yamato', 'SELLER-0005'));
  perform pg_temp.ok('R16i 出品者が2件目を別の荷物で発送する（荷物2）', s1, 'authenticated', format('select public.ship_order(%L, %L, %L)', oq, 'yamato', 'SELLER-0006'));
  v := pg_temp.arr(adm, op);
  perform pg_temp.chk('R16j 届いた荷物（同じ配送会社・追跡番号）の注文だけを到着にする。別の荷物の注文は未着のまま',
    v not like 'ERR %' and (v::jsonb ->> 'count')::integer = 1
      and not exists (select 1 from public.proxy_reships p where p.order_id = oq and p.arrived_at is not null), v);
  v := pg_temp.rs(adm, op, 'yamato', 'RS-0005');
  perform pg_temp.chk('R16k 再発送の対象も、到着した注文だけ',
    v not like 'ERR %' and (v::jsonb ->> 'count')::integer = 1
      and not exists (select 1 from public.proxy_reships p where p.order_id = oq and p.reshipped_at is not null), v);
  v := pg_temp.rs(adm, oq, 'yamato', 'RS-0006');
  perform pg_temp.chk('R16l 未着の荷物の注文は再発送できない', v like 'ERR %pantia:not_arrived%', v);

  -- 箱の1件が取り消されたとき（到着・再発送・お知らせの対象から外す） -------------------------------------------------
  r := pg_temp.co2(b2, jsonb_build_array(pg_temp.an(l11), pg_temp.an(l12), pg_temp.an(l13)));
  ot := pg_temp.oid(r, 0); ou := pg_temp.oid(r, 1); ow := pg_temp.oid(r, 2);
  perform pg_temp.chk('R16m 下ごしらえ: 3点を代理配送で買う・入金', r not like 'ERR %' and pg_temp.pay(pg_temp.gid(r)) = 'paid', r);
  v := pg_temp.addr_of(adm, ot);
  perform pg_temp.chk('R16n 出品者が発送する前（入金済み）は、宛先を読まない', v like 'ERR %pantia:bad_state%', v);
  perform pg_temp.ok('R16o 出品者が3点を1つの箱で発送する', s1, 'authenticated',
    format('select public.ship_shipment(%L, %L, %L)', ot, 'yamato', 'SELLER-0007'));
  v := pg_temp.val(null, 'service_role', format('select public.admin_cancel_order(%L, %L, %L)', adm, ou, '試験の取り消し'));
  perform pg_temp.chk('R16p 下ごしらえ: 到着の前に1件を取り消す',
    v not like 'ERR %' and (select status from public.orders where id = ou) = 'cancelled', v);
  v := pg_temp.arr(adm, ot);
  perform pg_temp.chk('R16q 取り消した注文は、到着の対象から外す',
    v not like 'ERR %' and (v::jsonb ->> 'count')::integer = 2
      and not exists (select 1 from public.proxy_reships p where p.order_id = ou and p.arrived_at is not null), v);
  v := pg_temp.arr(adm, ou);
  perform pg_temp.chk('R16r 取り消した注文は到着を登録できない', v like 'ERR %pantia:bad_state%', v);
  v := pg_temp.addr_of(adm, ou);
  perform pg_temp.chk('R16s 取り消した注文の宛先は読まない', v like 'ERR %pantia:bad_state%', v);
  v := pg_temp.val(null, 'service_role', format('select public.admin_cancel_order(%L, %L, %L)', adm, ow, '試験の取り消し'));
  perform pg_temp.chk('R16t 下ごしらえ: 到着のあとに1件を取り消す',
    v not like 'ERR %' and (select status from public.orders where id = ow) = 'cancelled', v);
  v := pg_temp.rs(adm, ot, 'japanpost', 'RS-0007');
  perform pg_temp.chk('R16u 取り消した注文は、再発送の対象から外す',
    v not like 'ERR %' and (v::jsonb ->> 'count')::integer = 1
      and not exists (select 1 from public.proxy_reships p where p.order_id in (ou, ow) and p.reshipped_at is not null), v);
  v_body := (select n.body from public.notifications n
             where n.user_id = b2 and n.title = '運営から商品を発送しました' and n.body like '%RS-0007%');
  perform pg_temp.chk('R16v お知らせの注文番号に、取り消した注文は入らない',
    v_body ~ ('#' || (select order_no from public.orders where id = ot) || '([^0-9]|$)')
      and v_body !~ ('#' || (select order_no from public.orders where id = ou) || '([^0-9]|$)')
      and v_body !~ ('#' || (select order_no from public.orders where id = ow) || '([^0-9]|$)'), coalesce(v_body, '(お知らせなし)'));

  -- 移行前の注文（0036 より前に発送済み。migration が legacy の印を付けた形） ----------------------------------------
  r := pg_temp.co2(b3, jsonb_build_array(pg_temp.an(l6)));
  og := pg_temp.oid(r, 0);
  perform pg_temp.chk('R17 下ごしらえ: 移行前の代理配送の注文・入金', r not like 'ERR %' and pg_temp.pay(pg_temp.gid(r)) = 'paid', r);
  perform pg_temp.shipped(og, v_days + 1);
  insert into public.proxy_reships (order_id, buyer_id, shipment_id, legacy)
  select o.id, o.buyer_id, o.shipment_id, true from public.orders o where o.id = og;
  v := pg_temp.auto(og);
  perform pg_temp.chk('R17b 移行前の注文は、今までどおり出品者の発送から日数で自動で完了する', v = 'completed', v);
  r := pg_temp.co2(b3, jsonb_build_array(pg_temp.an(l7)));
  oh := pg_temp.oid(r, 0);
  perform pg_temp.chk('R17c 下ごしらえ: もう1件', r not like 'ERR %' and pg_temp.pay(pg_temp.gid(r)) = 'paid', r);
  perform pg_temp.shipped(oh, 0);
  insert into public.proxy_reships (order_id, buyer_id, shipment_id, legacy)
  select o.id, o.buyer_id, o.shipment_id, true from public.orders o where o.id = oh;
  perform pg_temp.ok('R17d 移行前の注文は、再発送の記録が無くても購入者が受け取りを連絡できる', b3, 'authenticated',
    format('select public.complete_order(%L)', oh));

  -- 受け取りの連絡は再発送のあと -------------------------------------------------------------------------------
  r := pg_temp.co2(b2, jsonb_build_array(pg_temp.an(l8)));
  oi := pg_temp.oid(r, 0);
  perform pg_temp.chk('R18 下ごしらえ: 代理配送・入金・発送・到着・再発送',
    r not like 'ERR %' and pg_temp.pay(pg_temp.gid(r)) = 'paid', r);
  perform pg_temp.shipped(oi, 0);
  perform pg_temp.arr(adm, oi);
  perform pg_temp.rs(adm, oi, 'sagawa', 'SG-0001');
  perform pg_temp.ok('R18a 再発送のあとは、購入者が受け取りを連絡できる', b2, 'authenticated', format('select public.complete_order(%L)', oi));
  perform pg_temp.chk('R18b 受け取りで売上が台帳に入る',
    (select o.status = 'completed' and not o.auto_completed from public.orders o where o.id = oi)
      and exists (select 1 from public.ledger_entries e where e.order_id = oi and e.kind = 'sale'), '');
  v := pg_temp.addr_of(adm, oi);
  perform pg_temp.chk('R18c 取引が完了した注文の宛先は読まない', v like 'ERR %pantia:bad_state%', v);

  -- 関数と表の守り -------------------------------------------------------------------------------------------
  perform pg_temp.chk('R19 新しい関数は security definer で search_path を固定',
    (select count(*) from pg_proc p where p.oid in (to_regprocedure('public.admin_proxy_arrived(uuid,uuid,text)'),
       to_regprocedure('public.admin_proxy_reship(uuid,uuid,text,text)'), to_regprocedure('public.admin_proxy_address(uuid,uuid)'),
       to_regprocedure('public.admin_proxy_orders(uuid,text,integer)'))
       and p.prosecdef and 'search_path=""' = any(p.proconfig)) = 4, '');
  perform pg_temp.chk('R19b 新しい関数は利用者・匿名から呼べず、service_role だけが呼べる',
    (select bool_and(not has_function_privilege('anon', f, 'EXECUTE') and not has_function_privilege('authenticated', f, 'EXECUTE')
                     and has_function_privilege('service_role', f, 'EXECUTE'))
     from unnest(array['public.admin_proxy_arrived(uuid,uuid,text)', 'public.admin_proxy_reship(uuid,uuid,text,text)',
                       'public.admin_proxy_address(uuid,uuid)', 'public.admin_proxy_orders(uuid,text,integer)']) f), '');
  perform pg_temp.chk('R19c 表は RLS が有効で、service_role も直には書けない（書くのは関数だけ）',
    (select c.relrowsecurity from pg_class c where c.oid = 'public.proxy_reships'::regclass)
      and not has_table_privilege('service_role', 'public.proxy_reships', 'INSERT')
      and not has_table_privilege('service_role', 'public.proxy_reships', 'UPDATE')
      and not has_table_privilege('service_role', 'public.proxy_reships', 'DELETE')
      and has_table_privilege('service_role', 'public.proxy_reships', 'SELECT'), '');
  perform pg_temp.chk('R19d 購入者に許す列は時刻・配送会社・追跡番号・移行前の印だけ（メモと登録した管理者は許さない）',
    has_column_privilege('authenticated', 'public.proxy_reships', 'tracking_no', 'SELECT')
      and has_column_privilege('authenticated', 'public.proxy_reships', 'reshipped_at', 'SELECT')
      and not has_column_privilege('authenticated', 'public.proxy_reships', 'check_note', 'SELECT')
      and not has_column_privilege('authenticated', 'public.proxy_reships', 'arrived_by', 'SELECT')
      and not has_column_privilege('authenticated', 'public.proxy_reships', 'reshipped_by', 'SELECT'), '');

  -- 管理画面の一覧（未着・到着済み・再発送済み） ---------------------------------------------------------------------
  v := pg_temp.val(null, 'service_role', format('select public.admin_proxy_orders(%L, %L, 1)::text', x1, 'waiting'));
  perform pg_temp.chk('R20 一覧も管理者でない人の id では断る', v like 'ERR %pantia:not_admin%', v);
  v := pg_temp.val(null, 'service_role', format('select public.admin_proxy_orders(%L, %L, 1)::text', adm, 'reshipped'));
  perform pg_temp.chk('R20b 再発送済みの一覧に、再発送した注文が入る（追跡番号つき）',
    v not like 'ERR %' and exists (select 1 from jsonb_array_elements(v::jsonb -> 'rows') x
                                   where (x ->> 'id')::uuid = oe and x ->> 'tracking_no' = 'RS-0003'), left(v, 200));
  perform pg_temp.chk('R20c 件数は3つの絞り込みごと', v::jsonb -> 'counts' ? 'waiting' and v::jsonb -> 'counts' ? 'arrived'
    and v::jsonb -> 'counts' ? 'reshipped', left(v, 200));
  v := pg_temp.val(null, 'service_role', format('select public.admin_proxy_orders(%L, %L, 1)::text', adm, 'waiting'));
  perform pg_temp.chk('R20d 運営に未着の一覧に、再発送した注文は入らない',
    v not like 'ERR %' and not exists (select 1 from jsonb_array_elements(v::jsonb -> 'rows') x where (x ->> 'id')::uuid in (oe, ofx)), left(v, 200));

  -- 運営あての知らせと、出品者への完了の知らせ（0047） ---------------------------------------------------------------
  perform pg_temp.chk('R21 支払いで「依頼」、出品者の発送で「作業」が、注文ごとに1つずつ積まれる',
    (select count(*) from public.admin_mail_queue q where q.dedupe_key = 'proxy_request:' || oe::text) = 1
      and (select count(*) from public.admin_mail_queue q where q.dedupe_key = 'proxy_arrive:' || oe::text) = 1, '');
  perform pg_temp.chk('R21b 知らせに購入者の住所・氏名・電話は書かない',
    not exists (select 1 from public.admin_mail_queue q join public.order_addresses a on a.order_id = oe
                where q.dedupe_key in ('proxy_request:' || oe::text, 'proxy_arrive:' || oe::text)
                  and (position(a.address1 in q.body) > 0 or position(a.name in q.body) > 0 or (a.phone <> '' and position(a.phone in q.body) > 0))), '');
  perform pg_temp.chk('R21c 代理配送でない注文では積まない',
    not exists (select 1 from public.admin_mail_queue q join public.orders o on q.dedupe_key in ('proxy_request:' || o.id::text, 'proxy_arrive:' || o.id::text)
                where not o.anonymous), '');
  perform pg_temp.chk('R22 発送を完了すると、出品者にも1通届く（追跡番号は書かない）',
    (select count(*) from public.notifications n join public.orders o on o.id = oe
     where n.user_id = o.seller_id and n.title = '運営が購入者へ発送しました（代理配送）' and n.link = '/orders/' || oe::text
       and n.body not like '%RS-0003%') = 1, '');
  v := pg_temp.val(null, 'service_role', format('select public.admin_proxy_orders(%L, %L, 1)::text', adm, 'requested'));
  perform pg_temp.chk('R23 依頼（出品者の発送待ち）の一覧は、支払い済み・準備中の注文だけ',
    v not like 'ERR %' and v::jsonb -> 'counts' ? 'requested'
      and not exists (select 1 from jsonb_array_elements(v::jsonb -> 'rows') x where x ->> 'status' not in ('paid', 'preparing')), left(v, 200));
  v := pg_temp.val(null, 'service_role', format('select public.admin_proxy_counts(%L)::text', adm));
  perform pg_temp.chk('R24 メニューの件数は、一覧の件数と同じ',
    v not like 'ERR %' and v::jsonb = (pg_temp.val(null, 'service_role', format('select public.admin_proxy_orders(%L, %L, 1)::text', adm, 'waiting'))::jsonb -> 'counts') - 'reshipped', left(v, 200));
  v := pg_temp.val(null, 'service_role', format('select public.admin_proxy_counts(%L)::text', x1));
  perform pg_temp.chk('R24b 件数も管理者でない人の id では断る', v like 'ERR %pantia:not_admin%', v);
  perform pg_temp.chk('R25 知らせの本文の . : / @ は全角（商品名やニックネームを押せるリンクにしない）',
    not exists (select 1 from public.admin_mail_queue q where q.kind in ('proxy_request', 'proxy_arrive') and q.body ~ '(https?://|www\.|@)'), '');
end $t$;
