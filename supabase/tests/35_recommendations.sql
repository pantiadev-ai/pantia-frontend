-- 35 「おすすめ」を順位の固定から切り離す・公開のランキングに件数と固定の印を出さない（0044）
-- 決まり:
--   ・公開の weekly_ranking は、件数（n・sales_count・score）と固定の印（pinned）を返さない。運営用の weekly_ranking_rows は service_role だけ
--   ・recommended は運営が選んだ相手だけ true。順位の固定とは関係しない（固定しても付かない・選んでも順位は動かない）
--   ・止まった人・使えない店のキャスト・非公開の商品は、選んであっても出ない
--   ・選ぶ・外すは管理者だけ（service_role の関数）。表は利用者から読めず、service_role も直接は書けない。記録に残る
create function pg_temp.keys_of(p_kind text) returns text language sql as $f$
  select format('select string_agg(distinct k, %L order by k) from jsonb_array_elements(public.weekly_ranking(%L, 50)) x, jsonb_object_keys(x) k', ',', p_kind);
$f$;
create function pg_temp.rec_of(p_kind text, p_id uuid) returns text language sql as $f$
  select format('select x->>%L from jsonb_array_elements(public.weekly_ranking(%L, 50)) x where x->>%L = %L', 'recommended', p_kind, 'id', p_id);
$f$;
create function pg_temp.ids_of(p_kind text) returns text language sql as $f$
  select string_agg(x ->> 'id', ',' order by i) from jsonb_array_elements(public.weekly_ranking(p_kind, 50)) with ordinality t(x, i);
$f$;
create function pg_temp.rec(p_admin uuid, p_kind text, p_target uuid) returns text language sql as $f$
  select pg_temp.run(null, 'service_role', format('select public.admin_recommend(%L, %L, %L)', p_admin, p_kind, p_target));
$f$;
create function pg_temp.unrec(p_admin uuid, p_kind text, p_target uuid) returns text language sql as $f$
  select pg_temp.run(null, 'service_role', format('select public.admin_unrecommend(%L, %L, %L)', p_admin, p_kind, p_target));
$f$;

do $t$
declare
  adm uuid; s1 uuid; s2 uuid; s3 uuid; b1 uuid; shop uuid; l1 uuid; l2 uuid; lf uuid; before text; r text;
begin
  adm := pg_temp.mkuser('運営', 'buyer');
  insert into public.admin_users (user_id) values (adm);
  s1 := pg_temp.mkuser('みさき', 'seller');
  s2 := pg_temp.mkuser('ゆい', 'seller');
  s3 := pg_temp.mkuser('あおい', 'seller');
  shop := pg_temp.mkuser('店', 'seller');
  b1 := pg_temp.mkuser('たろう', 'buyer');
  l1 := pg_temp.listing(s1);
  l2 := pg_temp.listing(s1);
  lf := pg_temp.listing(s1, 'published', 'followers_only = true');
  -- 検証用 DB の行に押し出されないよう、試験の相手を固定で上に置く（この取引の中だけ）
  delete from public.ranking_pins;
  delete from public.recommendations;
  perform public.admin_pin_ranking(adm, 'sellers', 1, s1);
  perform public.admin_pin_ranking(adm, 'sellers', 2, s2);
  perform public.admin_pin_ranking(adm, 'sellers', 3, s3);
  perform public.admin_pin_ranking(adm, 'listings', 1, l1);
  perform public.admin_pin_ranking(adm, 'listings', 2, l2);

  -- 公開の返り値 --------------------------------------------------------------------
  perform pg_temp.eq('P01 女の子の返り値の項目（件数・固定の印は無い）', null, 'anon', pg_temp.keys_of('sellers'),
    'age,avatar_path,follower_count,id,last_seen_at,occupation,public_name,rating,rating_count,recommended');
  perform pg_temp.eq('P02 商品の返り値の項目（件数・点数・固定の印は無い）', b1, 'authenticated', pg_temp.keys_of('listings'),
    'category,id,image_path,like_count,price,recommended,seller_id,seller_name,status,title');
  perform pg_temp.ng('P03 ログインなしは運営用の並びを呼べない', null, 'anon', 'select public.weekly_ranking_rows(''sellers'', 10)', 'permission denied');
  perform pg_temp.ng('P04 ログイン中の利用者も呼べない', b1, 'authenticated', 'select public.weekly_ranking_rows(''listings'', 10)', 'permission denied');
  perform pg_temp.chk('P05 運営用と公開の並びは同じ',
    pg_temp.ids_of('sellers') = (select string_agg(x ->> 'id', ',' order by i) from jsonb_array_elements(public.weekly_ranking_rows('sellers', 50)) with ordinality t(x, i)), '');

  -- 固定とおすすめは別 ------------------------------------------------------------------
  perform pg_temp.eq('R01 固定しただけでは、おすすめにならない（女の子）', null, 'anon', pg_temp.rec_of('sellers', s1), 'false');
  perform pg_temp.eq('R01b 固定しただけでは、おすすめにならない（商品）', null, 'anon', pg_temp.rec_of('listings', l1), 'false');
  before := pg_temp.ids_of('sellers');
  r := pg_temp.rec(adm, 'sellers', s2);
  perform pg_temp.chk('R02 女の子をおすすめに選べる', r = 'ok', r);
  perform pg_temp.eq('R02b 選んだ人だけ recommended=true', null, 'anon', pg_temp.rec_of('sellers', s2), 'true');
  perform pg_temp.eq('R02c 選んでいない人は false のまま', null, 'anon', pg_temp.rec_of('sellers', s1), 'false');
  perform pg_temp.chk('R02d 選んでも順位は動かない', before = pg_temp.ids_of('sellers'), '');
  r := pg_temp.rec(adm, 'listings', l2);
  perform pg_temp.chk('R03 商品をおすすめに選べる', r = 'ok', r);
  perform pg_temp.eq('R03b 商品の recommended', null, 'anon', pg_temp.rec_of('listings', l2), 'true');
  perform public.admin_unpin_ranking(adm, 'listings', 2);
  perform pg_temp.chk('R04 固定を外しても、おすすめは残る',
    exists (select 1 from public.recommendations x where x.kind = 'listings' and x.target_id = l2), '');
  r := pg_temp.rec(adm, 'sellers', s2);
  perform pg_temp.chk('R05 もう選んである人を選んでも失敗しない・記録も増えない', r = 'ok'
    and (select count(*) from public.audit_logs a where a.actor_id = adm and a.action = 'recommendation.add') = 2, r);

  -- 出せない相手 ----------------------------------------------------------------------
  update public.profiles set status = 'suspended' where id = s2;
  perform pg_temp.eq('X01 止まった人は、おすすめでも出ない', null, 'anon', pg_temp.rec_of('sellers', s2), null);
  update public.profiles set status = 'active' where id = s2;
  update public.listings set status = 'private' where id = l2;
  perform pg_temp.eq('X02 非公開の商品は、おすすめでも出ない', null, 'anon', pg_temp.rec_of('listings', l2), null);
  r := pg_temp.rec(adm, 'listings', l2);
  perform pg_temp.chk('X03 非公開の商品は選べない', r like '%pantia:bad_state%', r);
  r := pg_temp.rec(adm, 'listings', lf);
  perform pg_temp.chk('X04 フォロワー限定の商品は選べない', r like '%pantia:bad_state%', r);
  r := pg_temp.rec(adm, 'sellers', b1);
  perform pg_temp.chk('X05 購入者は選べない', r like '%pantia:not_found%', r);
  -- 店のキャスト: 使える店なら出て、店の承認を取り消すと出ない
  insert into public.shops (user_id, name, rep_name, address, phone, email, payee_name, status, created_via, decided_at, decided_by)
  values (shop, 'テスト店', '代表 太郎', '東京都千代田区1-1', '0312345678', 'shop@example.test', 'テストテン', 'approved', 'admin', now(), adm);
  update public.profiles set is_shop = true where id = shop;
  insert into public.shop_casts (cast_id, shop_id, checked_on, check_method, checked_by) values (s3, shop, current_date, 'in_person_id', shop);
  perform pg_temp.eq('X06a 使える店のキャストはランキングに出る', null, 'anon', pg_temp.rec_of('sellers', s3), 'false');
  update public.shops set status = 'revoked' where user_id = shop;
  perform pg_temp.eq('X06 使えない店のキャストは、固定してあってもランキングに出ない', null, 'anon', pg_temp.rec_of('sellers', s3), null);
  r := pg_temp.rec(adm, 'sellers', s3);
  perform pg_temp.chk('X07 使えない店のキャストは選べない', r like '%pantia:bad_state%', r);

  -- 外す --------------------------------------------------------------------------
  r := pg_temp.unrec(adm, 'sellers', s2);
  perform pg_temp.chk('U01 外せる', r = 'ok' and not exists (select 1 from public.recommendations x where x.target_id = s2), r);
  perform pg_temp.eq('U01b 外すと札が消える。固定の順位はそのまま', null, 'anon', pg_temp.rec_of('sellers', s2), 'false');
  r := pg_temp.unrec(adm, 'listings', l2);
  perform pg_temp.chk('U02 出せなくなった商品も外せる', r = 'ok' and not exists (select 1 from public.recommendations x where x.target_id = l2), r);
  r := pg_temp.unrec(adm, 'listings', l2);
  perform pg_temp.chk('U03 もう無い物を外しても失敗しない・記録も増えない', r = 'ok'
    and (select count(*) from public.audit_logs a where a.actor_id = adm and a.action = 'recommendation.remove') = 2, r);

  -- 守り --------------------------------------------------------------------------
  r := pg_temp.rec(b1, 'sellers', s1);
  perform pg_temp.chk('G01 管理者でない人は選べない', r like '%pantia:not_admin%', r);
  r := pg_temp.unrec(b1, 'sellers', s1);
  perform pg_temp.chk('G02 管理者でない人は外せない', r like '%pantia:not_admin%', r);
  r := pg_temp.rec(adm, 'users', s1);
  perform pg_temp.chk('G03 種類が違えば断る', r like '%pantia:bad_request%', r);
  perform pg_temp.ng('G04 利用者は関数を呼べない（管理者の印があっても直接は呼べない）', adm, 'authenticated',
    format('select public.admin_recommend(%L, %L, %L)', adm, 'sellers', s1), 'permission denied');
  perform pg_temp.ng('G05 利用者は外す関数も呼べない', adm, 'authenticated',
    format('select public.admin_unrecommend(%L, %L, %L)', adm, 'sellers', s1), 'permission denied');
  perform pg_temp.ng('G06 ログインなしは表を読めない', null, 'anon', 'select count(*) from public.recommendations', 'permission denied');
  perform pg_temp.ng('G07 ログイン中も表を読めない', b1, 'authenticated', 'select count(*) from public.recommendations', 'permission denied');
  perform pg_temp.ng('G08 service_role も表に直接は書けない', null, 'service_role',
    format('insert into public.recommendations (kind, target_id, created_by) values (%L, %L, %L)', 'sellers', s1, adm), 'permission denied');
  perform pg_temp.ok('G09 管理画面（service_role）は読める', null, 'service_role', 'select count(*) from public.recommendations');
end $t$;
