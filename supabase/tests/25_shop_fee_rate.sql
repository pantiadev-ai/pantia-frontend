-- 25 店舗の販売手数料（0034）
-- 先方の配送仕様書（2026-12-21）: 店舗の販売手数料は商品代金の 10%、個人登録は 15%。
-- 決まり:
--   ・profiles.is_shop（既定 false）。本人は書けない（列の権限を渡さない＋trigger で止める）。読むのは本人の my_profile() と管理画面だけ
--   ・印を替えるのは admin_set_shop（service_role・管理者の id）だけ。記録 user.shop_on / user.shop_off が残る
--     自分自身・退会済みの人は替えられない。店舗にできるのは出品者だけ。今と同じ値にはしない（bad_state）
--   ・site_settings.shop_fee_rate（既定 0.100・0 以上 0.5 未満）。誰でも読める（fee_rate と同じ）。変えるのは admin_update_settings
--   ・seller_fee_rate(出品者) は、店舗なら shop_fee_rate、ほかは fee_rate。画面からは呼べない（create_checkout などの中から呼ぶ）
-- 印を替える。確認の窓に出した「替わる前の率」と「替わったあとの率」を一緒に送る（再点検 3・4）。ここでは今の率をそのまま送る
create function pg_temp.shop(p_admin uuid, p_user uuid, p_on boolean) returns text language sql as $f$
  select format('select public.admin_set_shop(%L, %L, %L, %L, %L)', p_admin, p_user, p_on,
    (select case when p_on then s.fee_rate else s.shop_fee_rate end from public.site_settings s where s.id),
    (select case when p_on then s.shop_fee_rate else s.fee_rate end from public.site_settings s where s.id));
$f$;
-- 確認した率（前と後）を決めて送る（空も送れる）
create function pg_temp.shop_at(p_admin uuid, p_user uuid, p_on boolean, p_from numeric, p_to numeric) returns text language sql as $f$
  select format('select public.admin_set_shop(%L, %L, %L, %L, %L)', p_admin, p_user, p_on, p_from, p_to);
$f$;
create function pg_temp.rate(p_user uuid) returns text language sql as $f$
  select format('select public.seller_fee_rate(%L)::text', p_user);
$f$;
create function pg_temp.setp(p_admin uuid, p_patch text) returns text language sql as $f$
  select format('select public.admin_update_settings(%L, %L::jsonb)', p_admin, p_patch);
$f$;
-- 振込先を5つまとめて送るときの中身: 変える振込先 p_patch と、画面を開いたときの振込先 p_seen・受付の状態 p_seen_on（transfer_expected）
create function pg_temp.acct(p_patch text, p_seen text, p_seen_on boolean default false) returns text language sql as $f$
  select (p_patch::jsonb || jsonb_build_object('transfer_expected', p_seen::jsonb || jsonb_build_object('transfer_enabled', p_seen_on)))::text;
$f$;

do $t$
declare
  adm uuid; shop1 uuid; solo uuid; buyer uuid; gone uuid;
  -- 振込先（架空の値）。開いたときの振込先 a_old・新しい振込先 a_new・ほかの管理者が先に入れた振込先 a_other
  a_old   text := '{"transfer_bank":"テスト銀行","transfer_branch":"本店","transfer_type":"ordinary","transfer_number":"1111111","transfer_holder":"カ）テスト"}';
  a_new   text := '{"transfer_bank":"みほん銀行","transfer_branch":"駅前支店","transfer_type":"checking","transfer_number":"2222222","transfer_holder":"カ）ミホン"}';
  a_other text := '{"transfer_bank":"あおば銀行","transfer_branch":"北支店","transfer_type":"ordinary","transfer_number":"4444444","transfer_holder":"カ）アオバ"}';
  q_acct  text := $q$select concat_ws('/', transfer_bank, transfer_branch, transfer_type, transfer_number, transfer_holder) from public.site_settings where id$q$;
  q_on    text := $q$select concat_ws('/', transfer_enabled::text, transfer_number) from public.site_settings where id$q$;
  a_cur   text;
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

  -- 振込先は一組（PR #43 の点検 Codex P1） -------------------------------------------------
  -- 設定の保存は変えた項目だけを送る（P2 の直し）。そのままだと、古い画面から口座番号だけを直すと、
  -- ほかの管理者が替えた銀行・支店と、古い画面の番号が組み合わさる（必須の確かめも通ってしまう）。
  -- 振込先（銀行名・支店名・種別・口座番号・名義）は5つまとめて、画面を開いたときの振込先（transfer_expected）と一緒に送る。
  -- 今の振込先が transfer_expected と違えば settings_conflict で断る（ほかの管理者が先に変えた）
  update public.site_settings set transfer_enabled = false, transfer_bank = 'テスト銀行', transfer_branch = '本店', transfer_type = 'ordinary',
    transfer_number = '1111111', transfer_holder = 'カ）テスト' where id;
  perform pg_temp.ng('S11 口座番号だけを送ると断る（振込先は5つまとめて送る）', null, 'service_role',
    pg_temp.setp(adm, '{"transfer_number":"3333333"}'), 'bad_request');
  perform pg_temp.ng('S11b 銀行名だけでも断る', null, 'service_role', pg_temp.setp(adm, '{"transfer_bank":"みほん銀行"}'), 'bad_request');
  perform pg_temp.ng('S11c 開いたときの振込先があっても、5つそろっていなければ断る', null, 'service_role',
    pg_temp.setp(adm, pg_temp.acct('{"transfer_number":"3333333"}', a_old)), 'bad_request');
  perform pg_temp.eq('S11d 断ったあとも振込先はそのまま', null, 'postgres', q_acct, 'テスト銀行/本店/ordinary/1111111/カ）テスト');
  perform pg_temp.ng('S11e 5つそろっていても、開いたときの振込先が無ければ断る', null, 'service_role', pg_temp.setp(adm, a_new), 'bad_request');
  perform pg_temp.ok('S12 開いたときの振込先が今と同じなら、5つまとめて変えられる', null, 'service_role',
    pg_temp.setp(adm, pg_temp.acct(a_new, a_old)));
  perform pg_temp.eq('S12b 5つとも新しい振込先になる', null, 'postgres', q_acct, 'みほん銀行/駅前支店/checking/2222222/カ）ミホン');
  perform pg_temp.chk('S12c 記録に口座番号を残さない（新しい番号も、開いたときの番号も・開いたときの振込先も残さない）',
    (select detail::text not like '%1111111%' and detail::text not like '%2222222%' and not (detail ? 'transfer_expected')
            and detail ->> 'transfer_number' = 'changed' and detail ->> 'transfer_bank' = 'みほん銀行'
       from public.audit_logs where action = 'settings.update' and actor_id = adm order by id desc limit 1), '');
  perform pg_temp.ok('S12d 名義だけ直しても5つまとめて送る（開いたときの振込先は今と同じ）', null, 'service_role',
    pg_temp.setp(adm, pg_temp.acct(jsonb_set(a_new::jsonb, '{transfer_holder}', '"カ）ミホン２"')::text, a_new)));
  perform pg_temp.chk('S12e 番号を変えていなければ、記録は same（番号は残さない）',
    (select detail ->> 'transfer_number' = 'same' and detail::text not like '%2222222%' and detail ->> 'transfer_holder' = 'カ）ミホン２'
       from public.audit_logs where action = 'settings.update' and actor_id = adm order by id desc limit 1), '');
  -- ほかの管理者が先に振込先を変えた（表を直に書き換えて、別の画面から保存したことにする）
  update public.site_settings set transfer_bank = 'あおば銀行', transfer_branch = '北支店', transfer_type = 'ordinary',
    transfer_number = '4444444', transfer_holder = 'カ）アオバ' where id;
  perform pg_temp.ng('S13 古い画面（開いたときは a_new）から口座番号だけ直しても断る（ほかの管理者が先に変えた）', null, 'service_role',
    pg_temp.setp(adm, pg_temp.acct(jsonb_set(a_new::jsonb, '{transfer_number}', '"3333333"')::text, a_new)), 'settings_conflict');
  perform pg_temp.eq('S13b 断ったあとも、ほかの管理者の振込先のまま（混ざらない）', null, 'postgres', q_acct, 'あおば銀行/北支店/ordinary/4444444/カ）アオバ');
  perform pg_temp.ng('S13c 受付をオンにするときも、開いたときの振込先が今と違えば断る', null, 'service_role',
    pg_temp.setp(adm, pg_temp.acct('{"transfer_enabled":true}', a_new)), 'settings_conflict');
  perform pg_temp.eq('S13d 断ったので受付はオフのまま', null, 'postgres', 'select transfer_enabled::text from public.site_settings where id', 'false');
  perform pg_temp.ok('S13e 開いたときの振込先が今と同じなら、受付をオンにできる', null, 'service_role',
    pg_temp.setp(adm, pg_temp.acct('{"transfer_enabled":true}', a_other)));
  perform pg_temp.ok('S13f 受付をオフにするのは、振込先を送らなくてもできる', null, 'service_role', pg_temp.setp(adm, '{"transfer_enabled":false}'));
  perform pg_temp.ok('S13g 振込先に触れないほかの設定は、今までどおり変えた項目だけで保存できる', null, 'service_role',
    pg_temp.setp(adm, '{"auto_complete_days":9}'));
  -- 開いたときの振込先の形
  perform pg_temp.ng('S14 開いたときの振込先が1つ欠けていれば断る', null, 'service_role',
    pg_temp.setp(adm, pg_temp.acct(a_new, (a_other::jsonb - 'transfer_holder')::text)), 'bad_request');
  perform pg_temp.ng('S14b 開いたときの振込先に知らない項目があれば断る', null, 'service_role',
    pg_temp.setp(adm, pg_temp.acct(a_new, (a_other::jsonb || '{"fee_rate":"0.1"}')::text)), 'bad_request');
  perform pg_temp.ng('S14c 開いたときの振込先の値が文字でなければ断る', null, 'service_role',
    pg_temp.setp(adm, pg_temp.acct(a_new, jsonb_set(a_other::jsonb, '{transfer_number}', '4444444')::text)), 'bad_request');
  perform pg_temp.ng('S14d 開いたときの振込先が object でなければ断る', null, 'service_role',
    pg_temp.setp(adm, pg_temp.acct(a_new, '"x"')), 'bad_request');
  perform pg_temp.eq('S14e 形で断ったあとも、ほかの管理者の振込先のまま', null, 'postgres', q_acct, 'あおば銀行/北支店/ordinary/4444444/カ）アオバ');

  -- 受付の状態も照らす（PR #43 の再点検 Codex P1） ---------------------------------------
  -- 受付オフの画面を開いたあとで、ほかの管理者が受付だけオンにした。古い画面が受付オフのつもりで口座番号を直すと、
  -- 振込先の5つは同じなので通ってしまい、直した口座が受付オンのまま購入者に出る。開いたときの受付の状態（transfer_enabled）も比べる
  perform pg_temp.eq('S15 準備: 振込先は a_other・受付はオフ', null, 'postgres', q_on, 'false/4444444');
  perform pg_temp.ok('S15a ほかの管理者が受付だけオンにする（開いたときは受付オフ）', null, 'service_role',
    pg_temp.setp(adm, pg_temp.acct('{"transfer_enabled":true}', a_other, false)));
  a_cur := jsonb_set(a_other::jsonb, '{transfer_number}', '"5555555"')::text;
  perform pg_temp.ng('S15b 受付オフのつもりの古い画面から口座番号を直すと断る', null, 'service_role',
    pg_temp.setp(adm, pg_temp.acct(a_cur, a_other, false)), 'settings_conflict');
  perform pg_temp.eq('S15c 断ったあとも口座はそのまま・受付はオン', null, 'postgres', q_on, 'true/4444444');
  perform pg_temp.ok('S15d 受付オンの今の画面からなら、口座番号を直せる', null, 'service_role',
    pg_temp.setp(adm, pg_temp.acct(a_cur, a_other, true)));
  perform pg_temp.eq('S15e 直した口座になる', null, 'postgres', q_on, 'true/5555555');

  -- 受付をオンにするときは、開いたときの振込先が要る（PR #43 の再点検 Codex P2） ------------------
  perform pg_temp.ok('S16 準備: 受付をオフにする（オフは振込先を送らなくてよい）', null, 'service_role', pg_temp.setp(adm, '{"transfer_enabled":false}'));
  perform pg_temp.ng('S16b 開いたときの振込先なしに受付をオンにはできない（振込先がそろっていても）', null, 'service_role',
    pg_temp.setp(adm, '{"transfer_enabled":true}'), 'bad_request');
  perform pg_temp.ng('S16c 開いたときの振込先に受付の状態が無ければ断る', null, 'service_role',
    pg_temp.setp(adm, ('{"transfer_enabled":true}'::jsonb || jsonb_build_object('transfer_expected', a_cur::jsonb))::text), 'bad_request');
  perform pg_temp.ng('S16d 開いたときの受付の状態が真偽でなければ断る', null, 'service_role',
    pg_temp.setp(adm, ('{"transfer_enabled":true}'::jsonb
      || jsonb_build_object('transfer_expected', a_cur::jsonb || '{"transfer_enabled":"false"}'::jsonb))::text), 'bad_request');
  perform pg_temp.eq('S16e 断ったので受付はオフのまま', null, 'postgres', q_on, 'false/5555555');
  perform pg_temp.ok('S16f 開いたときの振込先と受付の状態がそろっていれば、受付をオンにできる', null, 'service_role',
    pg_temp.setp(adm, pg_temp.acct('{"transfer_enabled":true}', a_cur, false)));
  perform pg_temp.eq('S16g 受付がオンになる', null, 'postgres', q_on, 'true/5555555');

  -- 店舗の印は、確認の窓に出した率で替える（PR #43 の再点検 Codex 3） -------------------------------
  -- 確認の窓を開いたあとで、ほかの管理者が率を変えていたら断る（確かめていない率を当てない・記録にも残さない）
  -- ここまでで全体の率は 0.120・店舗の率は 0.080。shop1 は店舗でない
  perform pg_temp.ok('S17 確認した店舗の率（0.080）が今と同じなら、店舗にできる', null, 'service_role', pg_temp.shop_at(adm, shop1, true, 0.12, 0.08));
  perform pg_temp.ok('S17b 確認した個人の率（0.120）が今と同じなら、印を外せる', null, 'service_role', pg_temp.shop_at(adm, shop1, false, 0.08, 0.12));
  -- 確認の窓を開いたあとで、ほかの管理者が店舗の率を 0.200 にした
  update public.site_settings set shop_fee_rate = 0.200 where id;
  perform pg_temp.ng('S17c 確認した率（0.080）と今の店舗の率が違えば断る', null, 'service_role', pg_temp.shop_at(adm, shop1, true, 0.12, 0.08), 'pantia:fee_rate_changed');
  perform pg_temp.eq('S17d 断ったので印は付かず、記録も増えない', null, 'postgres',
    format('select (select is_shop::text from public.profiles where id = %L) || %L || (select count(*)::text from public.audit_logs where action = %L and target_id = %L)',
      shop1, '/', 'user.shop_on', shop1::text), 'false/2');
  perform pg_temp.ok('S17e 今の率（0.200）を確かめ直せば、店舗にできる', null, 'service_role', pg_temp.shop_at(adm, shop1, true, 0.12, 0.2));
  perform pg_temp.eq('S17f 記録の率は確認した率（今の率）', null, 'postgres',
    format('select detail ->> %L from public.audit_logs where action = %L and target_id = %L order by id desc limit 1', 'fee_rate', 'user.shop_on', shop1::text), '0.200');
  -- 外すときも同じ。確認の窓を開いたあとで、全体の率が 0.130 になった
  update public.site_settings set fee_rate = 0.130 where id;
  perform pg_temp.ng('S17g 外すときも、確認した個人の率（0.120）と今の全体の率が違えば断る', null, 'service_role',
    pg_temp.shop_at(adm, shop1, false, 0.2, 0.12), 'pantia:fee_rate_changed');
  perform pg_temp.eq('S17h 断ったので印は付いたまま', null, 'postgres', format('select is_shop::text from public.profiles where id = %L', shop1), 'true');
  perform pg_temp.ng('S17i 確認した率が空なら断る', null, 'service_role', pg_temp.shop_at(adm, solo, true, 0.13, null), 'bad_request');
  perform pg_temp.ng('S17j 確認した前の率が空でも断る', null, 'service_role', pg_temp.shop_at(adm, solo, true, null, 0.2), 'bad_request');

  -- 替わる前の率も照らす（PR #43 の4回目の点検 P2） ------------------------------------------
  -- 「13% から 20%」と確認したあとで、ほかの管理者が個人の率を 5% にした。そのままだと実は「5% から 20%」の引き上げになる
  -- ここまでで全体の率は 0.130・店舗の率は 0.200。solo は店舗でない・shop1 は店舗
  update public.site_settings set fee_rate = 0.050 where id;
  perform pg_temp.ng('S19 確認した前の率（0.130）と今の本人の率（個人の率 0.050）が違えば、後の率が同じでも断る', null, 'service_role',
    pg_temp.shop_at(adm, solo, true, 0.13, 0.2), 'pantia:fee_rate_changed');
  perform pg_temp.eq('S19b 断ったので印は付かない', null, 'postgres', format('select is_shop::text from public.profiles where id = %L', solo), 'false');
  perform pg_temp.ok('S19c 今の前の率（0.050）で確かめ直せば、店舗にできる', null, 'service_role', pg_temp.shop_at(adm, solo, true, 0.05, 0.2));
  -- 外すときも同じ。「20% から 5%」と確認したあとで、店舗の率が 25% になった
  update public.site_settings set shop_fee_rate = 0.250 where id;
  perform pg_temp.ng('S19d 外すとき、確認した前の率（店舗の率 0.200）と今が違えば断る', null, 'service_role',
    pg_temp.shop_at(adm, shop1, false, 0.2, 0.05), 'pantia:fee_rate_changed');
  perform pg_temp.eq('S19e 断ったので印は付いたまま', null, 'postgres', format('select is_shop::text from public.profiles where id = %L', shop1), 'true');

  -- 振込先の5つは文字だけ（PR #43 の再点検 Codex 4） ---------------------------------------------
  -- キーがあるかだけを見ると、JSON の null が通り、前の値が残って新しい支店・口座番号と混ざる
  perform pg_temp.ng('S18 振込先のどれかが JSON の null なら断る（前の銀行名が残って混ざらない）', null, 'service_role',
    pg_temp.setp(adm, pg_temp.acct(jsonb_set(jsonb_set(a_cur::jsonb, '{transfer_bank}', 'null'), '{transfer_branch}', '"南支店"')::text, a_cur, true)),
    'bad_request');
  perform pg_temp.ng('S18b 口座番号が数字（文字でない）なら断る', null, 'service_role',
    pg_temp.setp(adm, pg_temp.acct(jsonb_set(a_cur::jsonb, '{transfer_number}', '5555556')::text, a_cur, true)), 'bad_request');
  perform pg_temp.eq('S18c 断ったあとも振込先はそのまま', null, 'postgres', q_acct, 'あおば銀行/北支店/ordinary/5555555/カ）アオバ');
end $t$;
