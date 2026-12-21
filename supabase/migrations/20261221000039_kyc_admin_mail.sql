-- 0039 年齢確認（本人確認）の申請が届いたら、運営あてに知らせのメールを送る（2026-12-21）
--
-- 社長の言葉: 「年齢確認が飛んできたときに運営のメールにメール通知が飛ぶようにしてほしい」
--
-- 形:
--   ・運営あての知らせは、表 admin_mail_queue に積む。積むのは public.enqueue_admin_mail の1か所だけ
--     （店舗の申込みなど、ほかの知らせもこれを呼ぶ。kind で分ける）
--   ・送るのはアプリ（lib/mail-dispatch.ts の flushMail）。claim_admin_mail_batch で拾い、送ったら今までどおり mail_outbox に控えを残す
--     （kind は admin.<kind>。MAIL_MODE=mock のあいだは送らずに控えだけ）。お知らせのメール（claim_mail_batch）には手を入れない
--   ・宛先は site_settings.admin_mail_to（運営のアドレス1件）。管理画面のサイト設定で変える（admin_set_admin_mail_to）。
--     admin_update_settings は作り直さない。画面の利用者（anon・authenticated）には列の権限を渡さない
--   ・宛先が空のあいだは拾わずに待たせる。作って3日以内の分は、宛先を入れると次の送り出しで送る。3日より前の分は送らない
--     （お知らせのメールと同じ。入れ替えの直後に古い物を一斉に送らない）。表の行は30日で消す
--
-- 年齢確認の申請:
--   ・kyc_applications に申請が入ったら（書類を出した・却下のあとに出し直した）、trigger が1通積む
--   ・同じ申請では1通だけ（dedupe_key に申請の id。審査を始めた・判定した、では積まない）。出し直しは新しい申請なので、その分を1通
--   ・18歳未満で submit_kyc がその場で却下した申請（status = 'rejected' で入る）は、運営が見る物が無いので積まない
--   ・本文に書くのは、申請番号・ニックネーム（「. : / @」は全角にする）・申請の日時（日本時間）・管理画面の申請のページだけ。
--     生年月日・書類の種類・書類の置き場・メールアドレス・利用者の id は書かない
--   ・同じ種類の知らせは1時間に1通まで。そのあいだに届いた分は、次の1通にまとめる（4 の claim_admin_mail_batch）
--   ・積むのに失敗しても、申請は止めない（trigger の中で例外を受け止めて、警告だけ残す）
--   ・submit_kyc の中身は変えない（0006 のまま）

-- -----------------------------------------------------------------------------
-- 1. 宛先（運営のアドレス1件。空なら送らずに待たせる）
-- -----------------------------------------------------------------------------
alter table public.site_settings
  add column admin_mail_to text not null default ''
    constraint site_settings_admin_mail_to_ok
    check (admin_mail_to = ''
           or (char_length(admin_mail_to) <= 254
               and admin_mail_to ~ '^[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$'
               and admin_mail_to !~ '(^\.|\.\.|\.@)'));
-- anon・authenticated には列の権限を渡さない（0002 の grant は列を選んで渡しているので、何もしなければ読めない）

-- -----------------------------------------------------------------------------
-- 2. 運営あての知らせの表。service_role にも直には触らせない（関数だけ）
-- -----------------------------------------------------------------------------
create table public.admin_mail_queue (
  id         bigint generated always as identity primary key,
  kind       text not null check (kind ~ '^[a-z][a-z0-9_]{0,29}$'),
  dedupe_key text check (dedupe_key is null or char_length(dedupe_key) between 1 and 120),
  subject    text not null check (char_length(subject) between 1 and 150 and subject !~ '[[:cntrl:]]'),
  body       text not null check (char_length(body) <= 2000 and body !~ '[\x01-\x09\x0b-\x1f\x7f]'),
  link       text check (link is null or (char_length(link) <= 300 and link ~ '^/[^/\\]' and link !~ '[[:cntrl:][:space:]]')),
  created_at timestamptz not null default now(),
  mailed_at  timestamptz
);
create unique index admin_mail_queue_dedupe_uq on public.admin_mail_queue (kind, dedupe_key) where dedupe_key is not null;
create index admin_mail_queue_wait_idx on public.admin_mail_queue (created_at) where mailed_at is null;
create index admin_mail_queue_created_idx on public.admin_mail_queue (created_at);
alter table public.admin_mail_queue enable row level security;
revoke all on public.admin_mail_queue from public, anon, authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 3. 積む（DB の関数・trigger から呼ぶ。サーバーからは service_role で呼べる）。積めたら true、同じ dedupe_key が積んであれば積まずに false
--    件名は1行（制御文字は空白）で150字まで。本文は改行を LF にそろえ、ほかの制御文字を消して2000字まで。
--    リンクはサイトの中のパス（/ で始まり、// や /\ で始まらない）だけ。件名の頭の【サイト名】はアプリが付ける
-- -----------------------------------------------------------------------------
create or replace function public.enqueue_admin_mail(p_kind text, p_subject text, p_body text, p_link text default null,
                                                     p_dedupe_key text default null)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_subject text := left(btrim(regexp_replace(coalesce(p_subject, ''), '[[:cntrl:]]+', ' ', 'g')), 150);
  v_body    text := left(btrim(regexp_replace(replace(replace(coalesce(p_body, ''), E'\r\n', E'\n'), E'\r', E'\n'),
                                              '[\x01-\x09\x0b-\x1f\x7f]+', '', 'g'), E' \t\n'), 2000);
  v_link    text := nullif(btrim(coalesce(p_link, '')), '');
  v_key     text := left(nullif(btrim(coalesce(p_dedupe_key, '')), ''), 120);
  v_id      bigint;
begin
  if p_kind is null or p_kind !~ '^[a-z][a-z0-9_]{0,29}$' or v_subject = '' then
    raise exception 'pantia:bad_request' using errcode = '22023';
  end if;
  if v_link is not null and (char_length(v_link) > 300 or v_link !~ '^/[^/\\]' or v_link ~ '[[:cntrl:][:space:]]') then
    raise exception 'pantia:bad_request' using errcode = '22023';
  end if;
  insert into public.admin_mail_queue (kind, dedupe_key, subject, body, link)
  values (p_kind, v_key, v_subject, v_body, v_link)
  on conflict (kind, dedupe_key) where dedupe_key is not null do nothing
  returning id into v_id;
  return v_id is not null;
end;
$$;
revoke all on function public.enqueue_admin_mail(text, text, text, text, text) from public, anon, authenticated;
grant execute on function public.enqueue_admin_mail(text, text, text, text, text) to service_role;

-- -----------------------------------------------------------------------------
-- 4. 拾う（service_role。lib/mail-dispatch.ts の flushMail）
--    拾った行には mailed_at を付ける。送れたかどうかは mail_outbox に残る（送れなかった分は送り直さない。お知らせのメールと同じ）
--    宛先が空のあいだは拾わない（3日以内の分は、宛先を入れると次に送られる）。3日より前の分は拾わない。30日より前の行は消す
--    通数の上限: 同じ種類は1時間に1通まで。前に拾ってから1時間たつまで、その種類は拾わずに待たせ、たったら待っていた分を
--      まとめて拾う（アプリが種類ごとに1通にまとめて送る）。登録と申請を繰り返されても、運営あては1種類につき1日24通まで
--      （Resend の1日の上限を使い切って、利用者へのお知らせが止まらないように。点検の指摘 P2-2）
--    同時に2つ走ったときは advisory lock で順に並べる（あとの方は先の mailed_at を見て1時間の決まりを守る）
-- -----------------------------------------------------------------------------
create or replace function public.claim_admin_mail_batch(p_limit integer default 50)
returns table (id bigint, to_address text, kind text, subject text, body text, link text)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_to text;
begin
  perform pg_advisory_xact_lock(hashtext('pantia.claim_admin_mail_batch'));
  delete from public.admin_mail_queue q where q.created_at < now() - interval '30 days';
  select btrim(coalesce(st.admin_mail_to, '')) into v_to from public.site_settings st where st.id;
  if coalesce(v_to, '') = '' then
    return;
  end if;
  return query
  with picked as (
    select q.id as qid
    from public.admin_mail_queue q
    where q.mailed_at is null
      and q.created_at > now() - interval '3 days'
      and not exists (select 1 from public.admin_mail_queue r
                      where r.kind = q.kind and r.mailed_at > now() - interval '1 hour')
    order by q.created_at, q.id
    limit least(greatest(coalesce(p_limit, 50), 1), 200)
    for update skip locked
  )
  update public.admin_mail_queue q
  set mailed_at = now()
  from picked
  where q.id = picked.qid
  returning q.id, v_to, q.kind, q.subject, q.body, q.link;
end;
$$;
revoke all on function public.claim_admin_mail_batch(integer) from public, anon, authenticated;
grant execute on function public.claim_admin_mail_batch(integer) to service_role;

-- -----------------------------------------------------------------------------
-- 5. 宛先を変える（管理者だけ。空にすると送らずに待たせる）。記録にアドレスそのものは残さない
-- -----------------------------------------------------------------------------
create or replace function public.admin_set_admin_mail_to(p_admin uuid, p_to text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_to text := btrim(coalesce(p_to, ''), E' \t\r\n　');
begin
  perform public.assert_admin(p_admin);
  if v_to <> '' and (char_length(v_to) > 254
                     or v_to !~ '^[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$'
                     or v_to ~ '(^\.|\.\.|\.@)') then
    raise exception 'pantia:bad_request' using errcode = '22023';
  end if;
  update public.site_settings s set admin_mail_to = v_to, updated_by = p_admin where s.id;
  perform public.audit(p_admin, 'settings.update', 'settings', 'site',
    jsonb_build_object('admin_mail_to', case when v_to = '' then 'cleared' else 'changed' end));
end;
$$;
revoke all on function public.admin_set_admin_mail_to(uuid, text) from public, anon, authenticated;
grant execute on function public.admin_set_admin_mail_to(uuid, text) to service_role;

-- -----------------------------------------------------------------------------
-- 6. 年齢確認の申請が入ったら1通積む（trigger）。失敗しても申請は止めない
-- -----------------------------------------------------------------------------
create or replace function public.kyc_applications_admin_mail()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_nick text;
begin
  begin
    select p.nickname into v_nick from public.profiles p where p.id = new.user_id;
    -- ニックネームは利用者が決める（20字・制御文字なし）。URL やアドレスの形のままだとメールのソフトがリンクにするので、
    -- 「. : / @」を全角にしてから載せる（運営をねらった罠のリンクにさせない。点検の指摘 P2-1）
    v_nick := translate(coalesce(v_nick, ''), '.:/@', '．：／＠');
    perform public.enqueue_admin_mail(
      'kyc',
      '年齢確認の申請が届きました',
      '年齢確認（本人確認）の申請が届きました。管理画面で書類を確かめて、承認か却下をしてください。' || E'\n'
        || '申請番号: #' || new.app_no::text || E'\n'
        || 'ニックネーム: ' || coalesce(nullif(v_nick, ''), '（不明）') || E'\n'
        || '申請の日時: ' || to_char(new.created_at at time zone 'Asia/Tokyo', 'YYYY/MM/DD HH24:MI'),
      '/admin/kyc/' || new.id::text,
      new.id::text);
  exception when others then
    raise warning 'pantia: 運営あての知らせを積めませんでした（申請 %）: %', new.id, sqlerrm;
  end;
  return null;
end;
$$;
revoke all on function public.kyc_applications_admin_mail() from public, anon, authenticated, service_role;

drop trigger if exists kyc_applications_admin_mail on public.kyc_applications;
create trigger kyc_applications_admin_mail
  after insert on public.kyc_applications
  for each row when (new.status = 'pending')
  execute function public.kyc_applications_admin_mail();
