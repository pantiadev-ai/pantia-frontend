-- 32 保留になったメッセージを運営へ知らせる・つぶやきに URL を載せない（0041）
-- 決まり:
--   ・メッセージが保留（status = 'held'）で入ったとき・あとから保留に変わったときに、運営あての知らせを1通積む（種類は held_message）
--     同じメッセージでは1通だけ。保留でないメッセージ・承認・非表示では積まない
--   ・本文に書くのは、送った人のニックネーム（「. : / @」は全角）と日時（日本時間）だけ。メッセージの中身・メールアドレス・利用者の id は書かない
--   ・積むのに失敗しても、メッセージは送れる
--   ・つぶやきの本文に URL があれば保存を断る（作成と本文の変更。出品者本人・店のキャラ・管理画面のキャラ・service_role のどの道でも）
--   ・前からある URL 入りのつぶやきは、本文を変えない更新（固定・いいねの数・非表示・写真の変更）では止めない。消せる
--   ・コメントは今までどおり（保留）。looks_spammy も変えない
create function pg_temp.send(p_thread uuid, p_body text) returns text language sql as $f$
  select format('select public.send_message(%L, %L)', p_thread, p_body);
$f$;
create function pg_temp.held_mails(p_msg text) returns text language sql as $f$
  select count(*)::text from public.admin_mail_queue where kind = 'held_message' and dedupe_key = p_msg;
$f$;
create function pg_temp.post_sql(p_body text) returns text language sql as $f$
  select format('insert into public.posts (body) values (%L) returning id', p_body);
$f$;

do $t$
declare
  adm uuid; s1 uuid; b1 uuid; ch uuid; shop uuid; ca uuid; th uuid;
  m1 text; m2 text; m3 text; m4 text; p1 text; p2 text; old uuid; r text; x text;
  q public.admin_mail_queue;
begin
  adm := pg_temp.mkuser('運営', 'buyer');
  insert into public.admin_users (user_id) values (adm);
  s1 := pg_temp.mkuser('うりこ', 'seller');
  b1 := pg_temp.mkuser('かいて', 'buyer');
  th := pg_temp.val(b1, 'authenticated', format('select public.open_thread(%L)', s1))::uuid;

  -- 保留の知らせ ---------------------------------------------------------------
  m1 := pg_temp.val(b1, 'authenticated', pg_temp.send(th, 'こんにちは'));
  perform pg_temp.chk('H01 ふつうのメッセージを送れる', m1 not like 'ERR%', m1);
  perform pg_temp.eq('H02 ふつうのメッセージでは積まない', null, 'postgres', format('select pg_temp.held_mails(%L)', m1), '0');
  update public.profiles set nickname = 'https://x.co/a@b' where id = b1;
  m2 := pg_temp.val(b1, 'authenticated', pg_temp.send(th, 'ひみつの中身です https://example.com/zzz'));
  perform pg_temp.eq('H03 外への誘導は保留になる', null, 'postgres', format('select status from public.messages where id::text = %L', m2), 'held');
  perform pg_temp.eq('H04 保留で運営あての知らせが1通積まれる', null, 'postgres', format('select pg_temp.held_mails(%L)', m2), '1');
  select * into q from public.admin_mail_queue where kind = 'held_message' and dedupe_key = m2;
  perform pg_temp.chk('H05 件名', q.subject = '保留になったメッセージがあります', q.subject);
  perform pg_temp.chk('H06 リンクは管理画面のメッセージの保留の一覧', q.link = '/admin/moderation?type=message', q.link);
  perform pg_temp.chk('H07 ニックネームは「. : / @」を全角にして載せる', position('送った人: https：／／x．co／a＠b' in q.body) > 0, q.body);
  perform pg_temp.chk('H08 日時（日本時間）がある',
    position('送った日時: ' || (select to_char(m.created_at at time zone 'Asia/Tokyo', 'YYYY/MM/DD HH24:MI') from public.messages m where m.id::text = m2) in q.body) > 0, q.body);
  perform pg_temp.chk('H09 メッセージの中身・アドレス・id が入らない',
    position('ひみつ' in q.body) = 0 and position('example' in q.body) = 0 and position('@' in q.body) = 0 and position('://' in q.body) = 0
      and position(b1::text in q.body) = 0 and position('ひみつ' in q.subject) = 0, q.body);
  perform pg_temp.ok('H10 承認する', null, 'service_role', format('select public.admin_moderate(%L, %L, %L, %L)', adm, 'message', m2, 'approve'));
  perform pg_temp.eq('H11 承認では積まない', null, 'postgres', format('select pg_temp.held_mails(%L)', m2), '1');
  update public.messages set status = 'held' where id::text = m1;
  perform pg_temp.eq('H12 あとから保留に変わったときも1通積む', null, 'postgres', format('select pg_temp.held_mails(%L)', m1), '1');
  update public.messages set hearted = true where id::text = m1;
  update public.messages set status = 'visible' where id::text = m1;
  update public.messages set status = 'held' where id::text = m1;
  perform pg_temp.eq('H13 同じメッセージでは1通だけ', null, 'postgres', format('select pg_temp.held_mails(%L)', m1), '1');
  -- 積めなくても送れる
  alter table public.admin_mail_queue add constraint _t_always_fail check (false) not valid;
  m3 := pg_temp.val(s1, 'authenticated', pg_temp.send(th, 'LINEで話そう'));
  perform pg_temp.chk('H14 知らせを積めなくてもメッセージは送れる（保留）',
    m3 not like 'ERR%' and exists (select 1 from public.messages where id::text = m3 and status = 'held'), m3);
  perform pg_temp.eq('H15 そのときは知らせが無いまま', null, 'postgres', format('select pg_temp.held_mails(%L)', m3), '0');
  alter table public.admin_mail_queue drop constraint _t_always_fail;
  m4 := pg_temp.val(s1, 'authenticated', pg_temp.send(th, 'カカオやってる？'));
  perform pg_temp.eq('H16 出品者からの保留も積む', null, 'postgres', format('select pg_temp.held_mails(%L)', m4), '1');
  perform pg_temp.eq('H17 一般の会員・外からは trigger の関数を呼ぶ権限が無い', null, 'postgres',
    'select (has_function_privilege(''authenticated'', ''public.messages_held_admin_mail()'', ''EXECUTE'') or has_function_privilege(''anon'', ''public.messages_held_admin_mail()'', ''EXECUTE''))::text', 'false');

  -- URL の判定（tests/unit/post-url.test.ts がこの2つの一覧を読み、アプリの判定にも同じ例を通す） ------------
  -- 載せられない
  foreach x in array array[
    'https://example.com', 'くわしくは http://example.com/abc で', 'example.com/abc', 'example.comです', '詳細はexample.co.jpまで', 'www.example.museum',
    'ｈｔｔｐｓ：／／ｅｘａｍｐｌｅ．ｃｏｍ', 'ｅｘａｍｐｌｅ．ｊｐ', 'http ://example', 'https: //example', 'http : / / example', 'hxxps[:]//example[.]zz', 'ttps://example',
    'lin.ee/AbC123', 'https://192.0.2.1/a', 't.me/abc', 'youtu.be/abc', 'bit.ly/3abc', 'lit.link/abc', 'x.com', 'X.COM', '1101.com', 'パンティア.com', 'shop-1.net',
    'my-shop.online', 'abc@example.com'
  ] loop
    perform pg_temp.chk('U01 URL とみなす: ' || x, public.contains_url(x), 'false');
  end loop;
  -- 載せられる
  foreach x in array array[
    '3.5cm', '1.2.3', 'え...', '12/24', 'No.1', 'No.1.jpg', '新作です #パンティ #新作', 'a.m.8時からp.m.9時', 'Vol.2 公開しました', '1.JPサイズ 2.USサイズ', '身長158.5cm/体重48.2kg',
    'http って何？', '10:30/11:00', 'Thank you.Me too', 'ok...com', 'おはよう。今日もよろしくね！', '3.14', '¥3,000/1日', 'ｗｗｗ...おもしろい', 'www', 'T.M.Revolution', 'e.g. これ',
    '（:／／）', 'LINEで連絡ください', 'v1.0.2', '24h/7d', '50.5%OFF', 'example.common', 'A.B.C'
  ] loop
    perform pg_temp.chk('U02 URL とみなさない: ' || x, not public.contains_url(x), 'true');
  end loop;
  perform pg_temp.chk('U03 空・null は URL でない', not public.contains_url('') and not public.contains_url(null), '');
  perform pg_temp.chk('U04 見えない文字を挟んでも URL とみなす', public.contains_url('exam' || chr(8203) || 'ple.c' || chr(8205) || 'om'), 'false');

  -- つぶやきの保存を断る（出品者本人） --------------------------------------------
  perform pg_temp.ng('P01 URL 入りはつぶやけない', s1, 'authenticated', pg_temp.post_sql('見てね https://example.com'), 'pantia:post_url');
  perform pg_temp.ng('P02 裸のドメインもつぶやけない', s1, 'authenticated', pg_temp.post_sql('見てね example.com/abc'), 'pantia:post_url');
  perform pg_temp.eq('P03 断ったら行は増えない', null, 'postgres', format('select count(*)::text from public.posts where author_id = %L', s1), '0');
  p1 := pg_temp.val(s1, 'authenticated', pg_temp.post_sql('3.5cm の花です'));
  perform pg_temp.eq('P04 ふつうの文は今までどおり公開', null, 'postgres', format('select status from public.posts where id::text = %L', p1), 'visible');
  p2 := pg_temp.val(s1, 'authenticated', pg_temp.post_sql('LINEで連絡ください'));
  perform pg_temp.eq('P05 URL でない誘導は今までどおり保留', null, 'postgres', format('select status from public.posts where id::text = %L', p2), 'held');
  perform pg_temp.ng('P06 本文を URL 入りに変えられない', s1, 'authenticated',
    format('update public.posts set body = %L where id::text = %L', 'example.jp だよ', p1), 'pantia:post_url');
  perform pg_temp.ok('P07 URL の無い本文には変えられる', s1, 'authenticated', format('update public.posts set body = %L where id::text = %L', '直しました', p1));

  -- 前からある URL 入りのつぶやき（決まりができる前の行を、trigger を止めて置く） ---------
  alter table public.posts disable trigger posts_url_guard;
  insert into public.posts (author_id, body) values (s1, '前の投稿 https://example.com') returning id into old;
  alter table public.posts enable trigger posts_url_guard;
  perform pg_temp.ok('P08 固定できる', s1, 'authenticated', format('select public.pin_post(%L, true)', old));
  perform pg_temp.ok('P09 いいねできる', b1, 'authenticated', format('insert into public.post_likes (post_id) values (%L)', old));
  perform pg_temp.eq('P10 いいねの数が増える', null, 'postgres', format('select like_count::text from public.posts where id = %L', old), '1');
  perform pg_temp.ok('P11 本文を変えずに、ほかの項目を保存できる', s1, 'authenticated',
    format('update public.posts set body = %L, listing_id = null where id = %L', '前の投稿 https://example.com', old));
  perform pg_temp.ng('P12 URL を残したまま本文を変えるのは断る', s1, 'authenticated',
    format('update public.posts set body = %L where id = %L', '前の投稿だよ https://example.com', old), 'pantia:post_url');
  perform pg_temp.ok('P13 運営は非表示にできる', null, 'service_role', format('select public.admin_moderate(%L, %L, %L, %L)', adm, 'post', old, 'hide'));
  perform pg_temp.ok('P14 運営は公開に戻せる', null, 'service_role', format('select public.admin_moderate(%L, %L, %L, %L)', adm, 'post', old, 'approve'));
  perform pg_temp.eq('P15 本文は書き換わらない', null, 'postgres', format('select body from public.posts where id = %L', old), '前の投稿 https://example.com');
  perform pg_temp.ok('P16 本人は消せる', s1, 'authenticated', format('delete from public.posts where id = %L', old));

  -- 管理画面のキャラ・店のキャラ・service_role --------------------------------------
  ch := pg_temp.mkuser('うんえいきゃら', 'seller');
  insert into public.character_accounts (user_id, note, marked_by) values (ch, 'テスト', adm);
  perform pg_temp.ng('P17 管理画面からキャラとしても断る', null, 'service_role',
    format('select public.admin_create_character_post(%L, %L, %L, %L, null, null, null)', adm, ch, 'example.com だよ', '{}'), 'pantia:post_url');
  perform pg_temp.ok('P18 管理画面からふつうの文はつぶやける', null, 'service_role',
    format('select public.admin_create_character_post(%L, %L, %L, %L, null, null, null)', adm, ch, 'おはよう', '{}'));
  shop := pg_temp.mkuser('みせ', 'seller');
  insert into public.shops (user_id, name, rep_name, address, phone, email, payee_name, status, created_via, decided_at, decided_by)
  values (shop, 'テスト店', '代表 太郎', '東京都千代田区1-1', '0312345678', 'shop@example.test', 'テストテン', 'approved', 'admin', now(), adm);
  update public.profiles set is_shop = true where id = shop;
  ca := gen_random_uuid();
  insert into auth.users (instance_id, id, aud, role, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
  values ('00000000-0000-0000-0000-000000000000', ca, 'authenticated', 'authenticated', 'cast-' || ca::text || '@cast.test.invalid', '', now(),
          jsonb_build_object('provider', 'email', 'providers', jsonb_build_array('email'), 'pantia_shop', shop::text),
          jsonb_build_object('nickname', 'きゃら', 'role', 'seller', 'age', '22'), now(), now());
  perform pg_temp.ok('P19 店のキャラを作る', null, 'service_role', format('select public.shop_create_cast(%L, %L, %L::date, %L, %L)', shop, ca,
    ((now() at time zone 'Asia/Tokyo')::date)::text, 'in_person_id', ''));
  perform pg_temp.ng('P20 店がキャラとしても断る', shop, 'authenticated',
    format('insert into public.posts (author_id, body) values (%L, %L)', ca, 'example.com だよ'), 'pantia:post_url');
  perform pg_temp.ok('P21 店がキャラとしてふつうの文はつぶやける', shop, 'authenticated',
    format('insert into public.posts (author_id, body) values (%L, %L)', ca, 'おはよう'));
  perform pg_temp.ng('P22 service_role で直に入れても断る', null, 'postgres',
    format('insert into public.posts (author_id, body) values (%L, %L)', s1, 'example.com だよ'), 'pantia:post_url');

  -- コメントは今までどおり（断らずに保留） -----------------------------------------
  r := pg_temp.val(b1, 'authenticated', format('insert into public.post_comments (post_id, body) values (%L, %L) returning id', p1, 'https://example.com'));
  perform pg_temp.eq('P23 コメントの URL は今までどおり保留', null, 'postgres', format('select status from public.post_comments where id::text = %L', r), 'held');
  perform pg_temp.eq('P24 ログインしていない人は判定の関数を呼ぶ権限が無い', null, 'postgres',
    'select has_function_privilege(''anon'', ''public.contains_url(text)'', ''EXECUTE'')::text', 'false');
end $t$;
