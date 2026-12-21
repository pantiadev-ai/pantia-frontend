-- 30 年齢確認（本人確認）の申請が届いたら、運営あての知らせのメールを1通積む（0039）
-- 決まり:
--   ・申請（書類を出した・却下のあとに出し直した）が入ると、運営あての知らせを1通、admin_mail_queue に積む
--     （積むのは enqueue_admin_mail の1か所。kyc_applications の trigger が呼ぶ）
--   ・同じ申請では1通だけ（審査を始めた・同じ申請で積み直そうとした、では増えない）。出し直しは新しい申請なので、その分を1通
--   ・18歳未満で DB がその場で却下した申請は、運営が見る物が無いので積まない
--   ・本文に書くのは、申請番号・ニックネーム・申請の日時・管理画面の申請のページだけ。生年月日・書類の置き場・メールアドレスは書かない
--     ニックネームの「. : / @」は全角にする（URL やアドレスの形でリンクにさせない。点検の指摘 P2-1）
--   ・宛先は site_settings.admin_mail_to（管理画面のサイト設定で変える）。空のあいだは拾わずに待たせる。3日より前の分は送らない
--   ・同じ種類は1時間に1回分しか拾わない（そのあいだの分は次にまとめて拾う。種類ごと。点検の指摘 P2-2）。30日より前の行は消す（P2-5）
--   ・積むのに失敗しても、申請は止めない
--   ・一般の会員は、積む・拾う・宛先を変える関数を呼べず、表と宛先の列も読めない
create function pg_temp.doc(p_user uuid) returns text language sql as $f$
  select p_user::text || '/' || gen_random_uuid()::text || '.webp';
$f$;
create function pg_temp.today() returns date language sql as $f$ select (now() at time zone 'Asia/Tokyo')::date; $f$;
-- 書類1枚で申請する（service_role）。戻り値は submit_kyc の jsonb（文字）
create function pg_temp.submit(p_user uuid, p_birth date default '1995-04-01') returns text language sql as $f$
  select pg_temp.val(null, 'service_role', format('select public.submit_kyc(%L, %L, %L, array[%L], %L::date)::text',
    p_user, 'manual', 'license', pg_temp.doc(p_user), p_birth));
$f$;
-- 拾った行を写しておく表（送り出しの service_role から書けるようにする）
create temp table _claimed (id bigint, to_address text, kind text, subject text, body text, link text);
grant all on _claimed to public;
-- その申請の分の知らせの数
create function pg_temp.queued(p_app uuid) returns text language sql as $f$
  select count(*)::text from public.admin_mail_queue where kind = 'kyc' and dedupe_key = p_app::text;
$f$;
-- 拾った行のうち、その申請の分の宛先（拾えなければ null）
create function pg_temp.claim_to(p_app uuid) returns text language sql as $f$
  select pg_temp.val(null, 'service_role', format(
    'select coalesce(string_agg(to_address, %L), %L) from public.claim_admin_mail_batch(100) where link = %L', ',', '', '/admin/kyc/' || p_app::text));
$f$;
-- 1時間たったことにする（送った印を2時間前へずらす）
create function pg_temp.cool() returns void language sql as $f$
  update public.admin_mail_queue set mailed_at = mailed_at - interval '2 hours' where mailed_at is not null;
$f$;

do $t$
declare
  adm uuid; k1 uuid; k2 uuid; k3 uuid; k4 uuid; k5 uuid; k6 uuid; k7 uuid;
  app uuid; app2 uuid; app3 uuid; app4 uuid; app5 uuid; app6 uuid; app7 uuid;
  r text; q public.admin_mail_queue;
begin
  adm := pg_temp.mkuser('運営', 'buyer');
  insert into public.admin_users (user_id) values (adm);
  k1 := pg_temp.mkuser('けいこ', 'seller', 'unsubmitted');
  k2 := pg_temp.mkuser('みせいねん', 'buyer', 'unsubmitted');
  k3 := pg_temp.mkuser('まちびと', 'buyer', 'unsubmitted');
  k4 := pg_temp.mkuser('しっぱい', 'buyer', 'unsubmitted');
  k5 := pg_temp.mkuser('ふるい', 'buyer', 'unsubmitted');
  k6 := pg_temp.mkuser('わな', 'buyer', 'unsubmitted');
  update public.profiles set nickname = 'https://x.co/a@b' where id = k6;
  k7 := pg_temp.mkuser('べつ', 'buyer', 'unsubmitted');
  -- このテストの中だけ宛先を入れる（最後に全部取り消す）
  update public.site_settings set admin_mail_to = 'ops@example.com';

  -- 申請で1通 ------------------------------------------------------------------
  r := pg_temp.submit(k1);
  perform pg_temp.chk('A01 申請できる', r !~ '^ERR' and r::jsonb ->> 'status' = 'pending', r);
  app := (r::jsonb ->> 'app_id')::uuid;
  perform pg_temp.eq('A02 申請で運営あての知らせが1通積まれる', null, 'postgres', format('select pg_temp.queued(%L)', app), '1');
  select * into q from public.admin_mail_queue where kind = 'kyc' and dedupe_key = app::text;
  perform pg_temp.chk('A03 件名は「年齢確認の申請が届きました」', q.subject = '年齢確認の申請が届きました', q.subject);
  perform pg_temp.chk('A04 本文にニックネームがある', position('ニックネーム: けいこ' in q.body) > 0, q.body);
  perform pg_temp.chk('A05 本文に申請の日時（日本時間）がある',
    position('申請の日時: ' || (select to_char(a.created_at at time zone 'Asia/Tokyo', 'YYYY/MM/DD HH24:MI') from public.kyc_applications a where a.id = app) in q.body) > 0, q.body);
  perform pg_temp.chk('A06 リンクは管理画面の申請のページ', q.link = '/admin/kyc/' || app::text, q.link);
  perform pg_temp.chk('A07 本文に生年月日が入らない', q.body !~ '1995' and q.body !~ '04[-/]01' and q.body !~ '4月1日', q.body);
  perform pg_temp.chk('A08 本文に書類の置き場・利用者の id・メールアドレスが入らない',
    position(k1::text in q.body) = 0 and position('.webp' in q.body) = 0 and position('kyc-documents' in q.body) = 0
      and position('@' in q.body) = 0 and position(k1::text in q.subject) = 0, q.body);
  perform pg_temp.chk('A09 まだ送っていない', q.mailed_at is null, coalesce(q.mailed_at::text, 'null'));
  perform pg_temp.chk('A09b 本文に申請番号がある',
    position('申請番号: #' || (select a.app_no::text from public.kyc_applications a where a.id = app) in q.body) > 0, q.body);

  -- ニックネームが URL・アドレスの形でもリンクにさせない（P2-1） ----------------------
  r := pg_temp.submit(k6);
  app6 := (r::jsonb ->> 'app_id')::uuid;
  select * into q from public.admin_mail_queue where kind = 'kyc' and dedupe_key = app6::text;
  perform pg_temp.chk('A09c URL の形のニックネームは「. : / @」を全角にして載せる',
    position('ニックネーム: https：／／x．co／a＠b' in q.body) > 0, q.body);
  perform pg_temp.chk('A09d 本文に :// ・ x.co ・ @ が残らない',
    position('://' in q.body) = 0 and position('x.co' in q.body) = 0 and position('@' in q.body) = 0, q.body);

  -- 同じ申請で何度も積まない ----------------------------------------------------
  perform pg_temp.ok('A10 審査を始める', null, 'service_role', format('select public.admin_kyc_start_review(%L, %L)', adm, app));
  perform pg_temp.eq('A11 審査を始めても積み直さない', null, 'postgres', format('select pg_temp.queued(%L)', app), '1');
  perform pg_temp.eq('A12 同じ申請でもう一度積もうとしても積まない（false を返す）', null, 'postgres',
    format('select public.enqueue_admin_mail(%L, %L, %L, %L, %L)::text', 'kyc', '年齢確認の申請が届きました', '二通目', '/admin/kyc/' || app::text, app::text), 'false');
  perform pg_temp.eq('A13 積み直しのあとも1通', null, 'postgres', format('select pg_temp.queued(%L)', app), '1');

  -- 出し直しは、その申請の分を1通 ----------------------------------------------
  perform pg_temp.ok('A14 却下する', null, 'service_role', format('select public.admin_kyc_decide(%L, %L, false, %L)', adm, app, '書類の文字が読めません'));
  perform pg_temp.eq('A15 却下では積まない', null, 'postgres',
    format('select count(*)::text from public.admin_mail_queue where kind = %L and dedupe_key in (select id::text from public.kyc_applications where user_id = %L)', 'kyc', k1), '1');
  r := pg_temp.submit(k1);
  perform pg_temp.chk('A16 却下のあと出し直せる', r !~ '^ERR' and r::jsonb ->> 'status' = 'pending', r);
  app2 := (r::jsonb ->> 'app_id')::uuid;
  perform pg_temp.eq('A17 出し直しの申請の分が1通', null, 'postgres', format('select pg_temp.queued(%L)', app2), '1');
  perform pg_temp.eq('A18 この人の知らせは申請ごとに1通ずつ（合わせて2通）', null, 'postgres',
    format('select count(*)::text from public.admin_mail_queue where kind = %L and dedupe_key in (select id::text from public.kyc_applications where user_id = %L)', 'kyc', k1), '2');

  -- 18歳未満は積まない -----------------------------------------------------------
  r := pg_temp.submit(k2, (pg_temp.today() - interval '18 years' + interval '1 day')::date);
  perform pg_temp.chk('A19 18歳未満はその場で却下', r !~ '^ERR' and r::jsonb ->> 'status' = 'rejected_underage', r);
  perform pg_temp.eq('A20 18歳未満で却下した申請は積まない', null, 'postgres', format('select pg_temp.queued(%L)', (r::jsonb ->> 'app_id')::uuid), '0');

  -- 宛先は設定の値・拾うのは1回だけ --------------------------------------------
  perform pg_temp.ok('A21 送り出し（service_role）は拾える', null, 'service_role', 'insert into _claimed select * from public.claim_admin_mail_batch(100)');
  perform pg_temp.eq('A22 拾うと、宛先は設定の値', null, 'postgres',
    format('select string_agg(to_address, %L) from _claimed where link = %L', ',', '/admin/kyc/' || app::text), 'ops@example.com');
  perform pg_temp.eq('A23 拾うと種類・件名・本文もそのまま返る', null, 'postgres',
    format('select (kind = %L and subject = %L and position(%L in body) > 0)::text from _claimed where link = %L',
      'kyc', '年齢確認の申請が届きました', 'ニックネーム: けいこ', '/admin/kyc/' || app::text), 'true');
  perform pg_temp.eq('A24 出し直しの分も同じ回で拾う', null, 'postgres',
    format('select count(*)::text from _claimed where link in (%L, %L)', '/admin/kyc/' || app::text, '/admin/kyc/' || app2::text), '2');
  perform pg_temp.chk('A25 拾った行には送った印が付く',
    (select mailed_at is not null from public.admin_mail_queue where kind = 'kyc' and dedupe_key = app::text), '');
  perform pg_temp.eq('A26 拾った行は二度と拾わない', null, 'postgres', format('select pg_temp.claim_to(%L)', app), '');
  perform pg_temp.eq('A26b 待っていた同じ種類の分（URL の形の人の申請も）は、同じ1回でまとめて拾う', null, 'postgres',
    format('select count(*)::text from _claimed where kind = %L and link = %L', 'kyc', '/admin/kyc/' || app6::text), '1');

  -- 宛先が空のあいだは待たせる ---------------------------------------------------
  update public.site_settings set admin_mail_to = '';
  r := pg_temp.submit(k3);
  app3 := (r::jsonb ->> 'app_id')::uuid;
  perform pg_temp.eq('A27 宛先が空でも積む', null, 'postgres', format('select pg_temp.queued(%L)', app3), '1');
  perform pg_temp.cool();
  perform pg_temp.eq('A28 宛先が空のあいだは拾わない', null, 'service_role', 'select count(*)::text from public.claim_admin_mail_batch(100)', '0');
  perform pg_temp.chk('A29 待たせた行には送った印が付かない',
    (select mailed_at is null from public.admin_mail_queue where kind = 'kyc' and dedupe_key = app3::text), '');
  update public.site_settings set admin_mail_to = 'ops2@example.com';
  perform pg_temp.eq('A30 宛先を入れると、待たせた分を新しい宛先へ拾う', null, 'postgres', format('select pg_temp.claim_to(%L)', app3), 'ops2@example.com');

  -- 同じ種類は1時間に1回分だけ拾う（P2-2） ---------------------------------------
  r := pg_temp.submit(k7);
  app7 := (r::jsonb ->> 'app_id')::uuid;
  perform pg_temp.eq('A30b 前に拾ってから1時間たつまで、同じ種類は拾わない', null, 'postgres', format('select pg_temp.claim_to(%L)', app7), '');
  perform pg_temp.chk('A30c 待たせた行には送った印が付かない',
    (select mailed_at is null from public.admin_mail_queue where kind = 'kyc' and dedupe_key = app7::text), '');
  perform public.enqueue_admin_mail('shop', '店舗の申込みが届きました', '本文', '/admin', 'shop-1');
  perform pg_temp.eq('A30e 年齢確認が待っていても、店舗の申込みは拾う', null, 'service_role',
    format('select coalesce(string_agg(distinct kind, %L), %L) from public.claim_admin_mail_batch(100)', ',', ''), 'shop');
  perform pg_temp.cool();
  perform pg_temp.eq('A30f 1時間たつと、待っていた分を拾う', null, 'postgres', format('select pg_temp.claim_to(%L)', app7), 'ops2@example.com');

  -- 3日より前の分は送らない ------------------------------------------------------
  r := pg_temp.submit(k5);
  app5 := (r::jsonb ->> 'app_id')::uuid;
  update public.admin_mail_queue set created_at = now() - interval '4 days' where kind = 'kyc' and dedupe_key = app5::text;
  perform pg_temp.cool();
  perform pg_temp.eq('A31 3日より前の分は拾わない', null, 'postgres', format('select pg_temp.claim_to(%L)', app5), '');

  -- 30日より前の行は、拾うときに消す（P2-5） -------------------------------------
  perform public.enqueue_admin_mail('oldtest', '古い知らせ', '本文', null, 'd31');
  perform public.enqueue_admin_mail('oldtest', '古い知らせ', '本文', null, 'd29');
  update public.admin_mail_queue set created_at = now() - interval '31 days', mailed_at = now() - interval '31 days'
  where kind = 'oldtest' and dedupe_key = 'd31';
  update public.admin_mail_queue set created_at = now() - interval '29 days', mailed_at = now() - interval '29 days'
  where kind = 'oldtest' and dedupe_key = 'd29';
  perform pg_temp.ok('A31b 送り出しが拾う', null, 'service_role', 'select count(*) from public.claim_admin_mail_batch(100)');
  perform pg_temp.eq('A31c 作って31日の行は消える', null, 'postgres',
    'select count(*)::text from public.admin_mail_queue where kind = ''oldtest'' and dedupe_key = ''d31''', '0');
  perform pg_temp.eq('A31d 作って29日の行は残る', null, 'postgres',
    'select count(*)::text from public.admin_mail_queue where kind = ''oldtest'' and dedupe_key = ''d29''', '1');

  -- 積むのに失敗しても、申請は止めない -------------------------------------------
  alter table public.admin_mail_queue add constraint _t_always_fail check (false) not valid;
  r := pg_temp.submit(k4);
  perform pg_temp.chk('A32 知らせを積めなくても申請は通る', r !~ '^ERR' and r::jsonb ->> 'status' = 'pending', r);
  app4 := (r::jsonb ->> 'app_id')::uuid;
  perform pg_temp.eq('A33 そのときは知らせが無いまま（申請は残る）', null, 'postgres',
    format('select pg_temp.queued(%L) || %L || (select status from public.kyc_applications where id = %L)', app4, '/', app4), '0/pending');
  alter table public.admin_mail_queue drop constraint _t_always_fail;

  -- 積む関数の入力 ---------------------------------------------------------------
  perform pg_temp.ng('A34 サイトの外へのリンクは断る', null, 'postgres',
    format('select public.enqueue_admin_mail(%L, %L, %L, %L)', 'shop', '店舗の申込み', '本文', 'https://example.com/x'), 'bad_request');
  perform pg_temp.ng('A35 // で始まるリンクは断る', null, 'postgres',
    format('select public.enqueue_admin_mail(%L, %L, %L, %L)', 'shop', '店舗の申込み', '本文', '//example.com/x'), 'bad_request');
  perform pg_temp.ng('A36 件名が空なら断る', null, 'postgres',
    format('select public.enqueue_admin_mail(%L, %L, %L, %L)', 'shop', '  ', '本文', '/admin'), 'bad_request');
  perform pg_temp.ng('A37 種類の形が違えば断る', null, 'postgres',
    format('select public.enqueue_admin_mail(%L, %L, %L, %L)', 'Shop Apply', '店舗の申込み', '本文', '/admin'), 'bad_request');
  perform pg_temp.eq('A38 件名の改行は空白にして積む（ヘッダーへの差し込みを防ぐ）', null, 'postgres',
    format('select public.enqueue_admin_mail(%L, %L, %L, %L)::text', 'shop', E'店舗の\r\nBcc: x@example.com', '本文', '/admin'), 'true');
  perform pg_temp.eq('A39 積んだ件名に改行が無い', null, 'postgres',
    'select (subject !~ ''[[:cntrl:]]'')::text from public.admin_mail_queue where kind = ''shop'' order by id desc limit 1', 'true');
  perform pg_temp.eq('A40 リンクなしでも積める（重複の印なしは毎回積む）', null, 'postgres',
    format('select public.enqueue_admin_mail(%L, %L, %L)::text', 'shop', '店舗の申込み', E'一行目\r\n二行目'), 'true');
  perform pg_temp.eq('A41 本文の改行は LF にそろえる', null, 'postgres',
    'select (body = E''一行目\n二行目'' and link is null)::text from public.admin_mail_queue where kind = ''shop'' order by id desc limit 1', 'true');

  -- 一般の会員・外からは触れない -------------------------------------------------
  perform pg_temp.ng('A42 一般の会員は積む関数を呼べない', k1, 'authenticated',
    format('select public.enqueue_admin_mail(%L, %L, %L, %L)', 'kyc', '偽の知らせ', '本文', '/admin'), 'permission denied');
  perform pg_temp.ng('A43 ログインしていない人も積む関数を呼べない', null, 'anon',
    format('select public.enqueue_admin_mail(%L, %L, %L, %L)', 'kyc', '偽の知らせ', '本文', '/admin'), 'permission denied');
  perform pg_temp.ng('A44 一般の会員は拾う関数を呼べない', k1, 'authenticated', 'select * from public.claim_admin_mail_batch(10)', 'permission denied');
  perform pg_temp.ng('A45 ログインしていない人も拾う関数を呼べない', null, 'anon', 'select * from public.claim_admin_mail_batch(10)', 'permission denied');
  perform pg_temp.ng('A46 一般の会員は知らせの表を読めない', k1, 'authenticated', 'select count(*) from public.admin_mail_queue', 'permission denied');
  perform pg_temp.ng('A47 一般の会員は宛先の列を読めない', k1, 'authenticated', 'select admin_mail_to from public.site_settings', 'permission denied');
  perform pg_temp.ng('A48 ログインしていない人も宛先の列を読めない', null, 'anon', 'select admin_mail_to from public.site_settings', 'permission denied');
  perform pg_temp.eq('A49 一般の会員・外からは trigger の関数を呼ぶ権限が無い', null, 'postgres',
    'select (has_function_privilege(''authenticated'', ''public.kyc_applications_admin_mail()'', ''EXECUTE'') or has_function_privilege(''anon'', ''public.kyc_applications_admin_mail()'', ''EXECUTE''))::text', 'false');

  -- 宛先を変える（管理者だけ） ---------------------------------------------------
  perform pg_temp.ng('A50 一般の会員は宛先を変えられない', k1, 'authenticated',
    format('select public.admin_set_admin_mail_to(%L, %L)', k1, 'evil@example.com'), 'permission denied');
  perform pg_temp.ng('A51 管理者でない id では変えられない', null, 'service_role',
    format('select public.admin_set_admin_mail_to(%L, %L)', k1, 'evil@example.com'), 'not_admin');
  perform pg_temp.ng('A52 アドレスの形でなければ断る', null, 'service_role',
    format('select public.admin_set_admin_mail_to(%L, %L)', adm, 'ops@example.com, other@example.com'), 'bad_request');
  perform pg_temp.ng('A53 改行の入ったアドレスは断る', null, 'service_role',
    format('select public.admin_set_admin_mail_to(%L, %L)', adm, E'ops@example.com\nBcc: x@example.com'), 'bad_request');
  perform pg_temp.ok('A54 管理者は宛先を変えられる', null, 'service_role', format('select public.admin_set_admin_mail_to(%L, %L)', adm, ' info@example.com '));
  perform pg_temp.eq('A55 前後の空白を除いて入る', null, 'postgres', 'select admin_mail_to from public.site_settings', 'info@example.com');
  perform pg_temp.eq('A56 変えたことは監査ログに残る（アドレスそのものは残さない）', null, 'postgres',
    format('select count(*)::text from public.audit_logs where action = %L and actor_id = %L and detail ->> %L = %L and position(%L in detail::text) = 0',
      'settings.update', adm, 'admin_mail_to', 'changed', 'info@example.com'), '1');
  perform pg_temp.ok('A57 空にもできる（送らずに待たせる）', null, 'service_role', format('select public.admin_set_admin_mail_to(%L, %L)', adm, ''));
  perform pg_temp.eq('A58 空になる', null, 'postgres', 'select admin_mail_to from public.site_settings', '');
  perform pg_temp.ng('A59 表に直にアドレスの形でない値は入らない', null, 'postgres', 'update public.site_settings set admin_mail_to = ''not-an-address''', 'site_settings_admin_mail_to_ok');
end $t$;
