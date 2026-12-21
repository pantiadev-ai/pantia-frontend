-- 25 店舗の販売手数料（0034）
-- 先方の配送仕様書（2026-12-21）: 店舗の販売手数料は商品代金の 10%、個人登録は 15%。
-- 決まり:
--   ・profiles.is_shop（既定 false）。本人は書けない（列の権限を渡さない＋trigger で止める）。読むのは本人の my_profile() と管理画面だけ
--   ・印を替えるのは admin_set_shop（service_role・管理者の id）だけ。記録 user.shop_on / user.shop_off が残る
--     自分自身・退会済みの人は替えられない。店舗にできるのは出品者だけ。今と同じ値にはしない（bad_state）
--   ・site_settings.shop_fee_rate（既定 0.100・0 以上 0.5 未満）。誰でも読める（fee_rate と同じ）。変えるのは admin_update_settings
--   ・seller_fee_rate(出品者) は、店舗なら shop_fee_rate、ほかは fee_rate。画面からは呼べない（create_checkout などの中から呼ぶ）
create function pg_temp.shop(p_admin uuid, p_user uuid, p_on boolean) returns text language sql as $f$
  select format('select public.admin_set_shop(%L, %L, %L)', p_admin, p_user, p_on);
$f$;
create function pg_temp.rate(p_user uuid) returns text language sql as $f$
  select format('select public.seller_fee_rate(%L)::text', p_user);
$f$;
create function pg_temp.setp(p_admin uuid, p_patch text) returns text language sql as $f$
  select format('select public.admin_update_settings(%L, %L::jsonb)', p_admin, p_patch);
$f$;

do $t$
declare
  adm uuid; shop1 uuid; solo uuid; buyer uuid; gone uuid;
begin
  -- 率をそろえる（試験の終わりに全部取り消される）
  -- 全体の率と店舗の率を両方決めてから試す（S02b・S07c などは店舗の率 0.100 が前提。PR #43 の点検 P3）
  update public.site_settings set fee_rate = 0.150, shop_fee_rate = 0.100 where id;
  adm := pg_temp.mkuser('運営', 'buyer');
  insert into public.admin_users (user_id) values (adm);
  shop1 := pg_temp.mkuser('おみせ', 'seller');
  solo := pg_temp.mkuser('こじん', 'seller');
  buyer := pg_temp.mkuser('かう', 'buyer');
  gone := pg_temp.mkuser('やめた', 'seller');
  update public.profiles set status = 'withdrawn' where id = gone;

  -- 列 ---------------------------------------------------------------------------
  perform pg_temp.eq('S01 is_shop は既定 false・空にできない', null, 'postgres',
    $q$select column_default || '/' || is_nullable from information_schema.columns where table_schema = 'public' and table_name = 'profiles' and column_name = 'is_shop'$q$, 'false/NO');
  perform pg_temp.eq('S01b 登録したての出品者は false', null, 'postgres',
    format('select is_shop::text from public.profiles where id = %L', shop1), 'false');
  perform pg_temp.eq('S02 shop_fee_rate は既定 0.100・空にできない', null, 'postgres',
    $q$select column_default || '/' || is_nullable from information_schema.columns where table_schema = 'public' and table_name = 'site_settings' and column_name = 'shop_fee_rate'$q$, '0.100/NO');
  perform pg_temp.eq('S02b 匿名でも店舗の率を読める（fee_rate と同じ）', null, 'anon',
    'select shop_fee_rate::text from public.site_settings', '0.100');
  perform pg_temp.eq('S02c ログイン中の利用者も読める', solo, 'authenticated',
    'select shop_fee_rate::text from public.site_settings', '0.100');
  perform pg_temp.ng('S02d 画面からは店舗の率を書き換えられない', adm, 'authenticated',
    'update public.site_settings set shop_fee_rate = 0 where id', 'permission denied');

  -- 本人は印を書けない ---------------------------------------------------------------
  perform pg_temp.ng('S03 本人が自分の is_shop を直に書き換えようとすると止まる', solo, 'authenticated',
    format('update public.profiles set is_shop = true where id = %L', solo), 'permission denied');
  perform pg_temp.ng('S03b ほかの人の is_shop も書けない', solo, 'authenticated',
    format('update public.profiles set is_shop = true where id = %L', shop1), 'permission denied');
  perform pg_temp.ng('S03c 自己紹介と一緒に書いても止まる', solo, 'authenticated',
    format('update public.profiles set bio = %L, is_shop = true where id = %L', 'こんにちは', solo), 'permission denied');
  perform pg_temp.ok('S03d 自己紹介だけなら今までどおり書ける', solo, 'authenticated',
    format('update public.profiles set bio = %L where id = %L', 'こんにちは', solo));
  perform pg_temp.ng('S03e 匿名からも書けない', null, 'anon',
    format('update public.profiles set is_shop = true where id = %L', solo), 'permission denied');
  perform pg_temp.ng('S03f 画面からは is_shop を読めない（ほかの人が店舗かは見せない）', buyer, 'authenticated',
    format('select is_shop::text from public.profiles where id = %L', shop1), 'permission denied');
  perform pg_temp.eq('S03g 本人は my_profile() で自分の印を読める', solo, 'authenticated',
    'select is_shop::text from public.my_profile()', 'false');
  -- 列の権限をうっかり渡してしまっても、trigger が止める（守りの二重）
  grant update (is_shop) on public.profiles to authenticated;
  perform pg_temp.ng('S04 列の権限があっても、画面の利用者が書くと trigger が止める', solo, 'authenticated',
    format('update public.profiles set is_shop = true where id = %L', solo), 'pantia:shop_admin_only');
  revoke update (is_shop) on public.profiles from authenticated;
  perform pg_temp.eq('S04b 止めたあとも false のまま', null, 'postgres',
    format('select is_shop::text from public.profiles where id = %L', solo), 'false');
  perform pg_temp.ng('S04c 管理画面の RPC を画面から呼んでも止まる', solo, 'authenticated', pg_temp.shop(solo, solo, true), 'permission denied');
  perform pg_temp.ng('S04d 匿名からも呼べない', null, 'anon', pg_temp.shop(adm, solo, true), 'permission denied');

  -- 率 -----------------------------------------------------------------------------
  perform pg_temp.eq('S05 個人の出品者は全体の率 0.150', null, 'service_role', pg_temp.rate(solo), '0.150');
  perform pg_temp.eq('S05b 知らない id も全体の率', null, 'service_role', pg_temp.rate(gen_random_uuid()), '0.150');
  perform pg_temp.ng('S05c seller_fee_rate は画面から呼べない', solo, 'authenticated', pg_temp.rate(solo), 'permission denied');
  perform pg_temp.ng('S05d 匿名からも呼べない', null, 'anon', pg_temp.rate(solo), 'permission denied');

  -- 管理者が印を付ける ---------------------------------------------------------------
  perform pg_temp.ng('S06 管理者でない id は断る', null, 'service_role', pg_temp.shop(buyer, shop1, true), 'not_admin');
  perform pg_temp.ng('S06b 管理者の id が空なら断る', null, 'service_role', pg_temp.shop(null, shop1, true), 'not_admin');
  perform pg_temp.eq('S06c 断ったあとも false のまま', null, 'postgres',
    format('select is_shop::text from public.profiles where id = %L', shop1), 'false');
  perform pg_temp.ok('S07 管理者は出品者を店舗にできる', null, 'service_role', pg_temp.shop(adm, shop1, true));
  perform pg_temp.eq('S07b 印が付く', null, 'postgres',
    format('select is_shop::text from public.profiles where id = %L', shop1), 'true');
  perform pg_temp.eq('S07c 店舗の率は 0.100', null, 'service_role', pg_temp.rate(shop1), '0.100');
  perform pg_temp.eq('S07d 個人の率は 0.150 のまま', null, 'service_role', pg_temp.rate(solo), '0.150');
  perform pg_temp.eq('S07e 監査ログ user.shop_on が残る（だれが・だれを・率）', null, 'postgres',
    format('select count(*)::text || %L || max(detail ->> %L) from public.audit_logs where action = %L and actor_id = %L and target_type = %L and target_id = %L',
      '/', 'fee_rate', 'user.shop_on', adm, 'user', shop1::text), '1/0.100');
  perform pg_temp.eq('S07f 本人の my_profile() にも印が出る', shop1, 'authenticated',
    'select is_shop::text from public.my_profile()', 'true');
  perform pg_temp.ng('S07g 店舗の本人が印を外そうとしても止まる', shop1, 'authenticated',
    format('update public.profiles set is_shop = false where id = %L', shop1), 'permission denied');
  perform pg_temp.ng('S08 もう店舗の人をもう一度店舗にはしない', null, 'service_role', pg_temp.shop(adm, shop1, true), 'bad_state');
  perform pg_temp.ng('S08b 購入者は店舗にできない', null, 'service_role', pg_temp.shop(adm, buyer, true), 'bad_state');
  perform pg_temp.ng('S08c 退会済みの人は替えられない', null, 'service_role', pg_temp.shop(adm, gone, true), 'bad_state');
  perform pg_temp.ng('S08d 自分自身は替えられない', null, 'service_role', pg_temp.shop(adm, adm, true), 'bad_request');
  perform pg_temp.ng('S08e 知らない id は断る', null, 'service_role', pg_temp.shop(adm, gen_random_uuid(), true), 'bad_state');
  perform pg_temp.ng('S08f 付けるか外すかが空なら断る', null, 'service_role', pg_temp.shop(adm, solo, null), 'bad_request');

  -- 店舗の率を変える -------------------------------------------------------------------
  perform pg_temp.ok('S09 運営が店舗の率を変えられる', null, 'service_role', pg_temp.setp(adm, '{"shop_fee_rate":0.08}'));
  perform pg_temp.eq('S09b 店舗の率が 0.080 になり、全体の率はそのまま', null, 'postgres',
    'select shop_fee_rate::text || ''/'' || fee_rate::text from public.site_settings', '0.080/0.150');
  perform pg_temp.eq('S09c 店舗の出品者の率も 0.080', null, 'service_role', pg_temp.rate(shop1), '0.080');
  perform pg_temp.eq('S09d 記録 settings.update に shop_fee_rate が残る', null, 'postgres',
    format('select detail ->> %L from public.audit_logs where action = %L and actor_id = %L order by id desc limit 1', 'shop_fee_rate', 'settings.update', adm), '0.08');
  perform pg_temp.ng('S09e 0.5 以上にはできない', null, 'service_role', pg_temp.setp(adm, '{"shop_fee_rate":0.5}'), 'shop_fee_rate');
  perform pg_temp.ng('S09f 負の率にはできない', null, 'service_role', pg_temp.setp(adm, '{"shop_fee_rate":-0.01}'), 'shop_fee_rate');
  perform pg_temp.ng('S09g 管理者でない id は断る', null, 'service_role', pg_temp.setp(buyer, '{"shop_fee_rate":0}'), 'not_admin');
  perform pg_temp.ng('S09h 画面からは呼べない', adm, 'authenticated', pg_temp.setp(adm, '{"shop_fee_rate":0}'), 'permission denied');
  perform pg_temp.ok('S09i ほかの設定（全体の率）も今までどおり変えられる', null, 'service_role', pg_temp.setp(adm, '{"fee_rate":0.12}'));
  perform pg_temp.eq('S09j 個人の率は 0.120・店舗は 0.080 のまま', null, 'service_role',
    format('select public.seller_fee_rate(%L)::text || %L || public.seller_fee_rate(%L)::text', solo, '/', shop1), '0.120/0.080');
  perform pg_temp.ng('S09k 知らない項目は今までどおり断る', null, 'service_role', pg_temp.setp(adm, '{"is_shop":true}'), 'bad_request');

  -- 外す -------------------------------------------------------------------------------
  perform pg_temp.ok('S10 管理者は店舗の印を外せる', null, 'service_role', pg_temp.shop(adm, shop1, false));
  perform pg_temp.eq('S10b 印が外れ、全体の率に戻る', null, 'service_role',
    format('select (select is_shop::text from public.profiles where id = %L) || %L || public.seller_fee_rate(%L)::text', shop1, '/', shop1), 'false/0.120');
  perform pg_temp.eq('S10c 監査ログ user.shop_off が残る', null, 'postgres',
    format('select count(*)::text from public.audit_logs where action = %L and actor_id = %L and target_id = %L', 'user.shop_off', adm, shop1::text), '1');
  perform pg_temp.ng('S10d 店舗でない人の印は外せない（もう外れている）', null, 'service_role', pg_temp.shop(adm, shop1, false), 'bad_state');
end $t$;
