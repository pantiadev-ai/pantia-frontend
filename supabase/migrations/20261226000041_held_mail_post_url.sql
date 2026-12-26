-- 0041 保留になったメッセージを運営へメールで知らせる・つぶやきに URL を載せない
-- 先方の依頼（2026-12-26）:
--   ㊸ サイト全体のメッセージのやり取りで保留が出たら、運営のメールで知らせてほしい
--   ㊺ つぶやきに URL を載せられてしまったので、載せられないようにしてほしい
-- 足す物だけ（表・列・行は変えない。過去のつぶやきも書き換えない）。くり返し流せる。

-- -----------------------------------------------------------------------------
-- 1. メッセージが保留で入った・あとから保留に変わったら、運営あての知らせを1通積む（trigger）。失敗しても送信は止めない
--    0039 の仕組みに乗せる（同じ種類は1時間に1通までにまとめて送る）。会話の中身・メールアドレスは書かない
-- -----------------------------------------------------------------------------
create or replace function public.messages_held_admin_mail()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_nick text;
begin
  begin
    select p.nickname into v_nick from public.profiles p where p.id = new.sender_id;
    -- ニックネームは利用者が決めるので、「. : / @」を全角にしてリンクにさせない（0039 の年齢確認の知らせと同じ）
    v_nick := translate(coalesce(v_nick, ''), '.:/@', '．：／＠');
    perform public.enqueue_admin_mail(
      'held_message',
      '保留になったメッセージがあります',
      'メッセージが保留になりました（相手にはまだ届いていません）。管理画面で中身を確かめて、承認か非表示をしてください。' || E'\n'
        || '送った人: ' || coalesce(nullif(v_nick, ''), '（不明）') || E'\n'
        || '送った日時: ' || to_char(new.created_at at time zone 'Asia/Tokyo', 'YYYY/MM/DD HH24:MI'),
      '/admin/moderation?type=message',
      new.id::text);
  exception when others then
    raise warning 'pantia: 運営あての知らせを積めませんでした（メッセージ %）: %', new.id, sqlerrm;
  end;
  return null;
end;
$$;
revoke all on function public.messages_held_admin_mail() from public, anon, authenticated, service_role;

drop trigger if exists messages_held_admin_mail_ins on public.messages;
create trigger messages_held_admin_mail_ins
  after insert on public.messages
  for each row when (new.status = 'held')
  execute function public.messages_held_admin_mail();

drop trigger if exists messages_held_admin_mail_upd on public.messages;
create trigger messages_held_admin_mail_upd
  after update of status on public.messages
  for each row when (new.status = 'held' and old.status is distinct from new.status)
  execute function public.messages_held_admin_mail();

-- -----------------------------------------------------------------------------
-- 2. 文に URL が入っているか。lib/post-url.ts の containsUrl と同じ形（unit 試験が1文字ずつ照らす。変えるときは両方）
--    見えない文字を消し、NFKC で半角に寄せ、小文字にしてから見る。looks_spammy（保留の判定）は変えない
-- -----------------------------------------------------------------------------
create or replace function public.contains_url(p_text text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select lower(normalize(regexp_replace(coalesce(p_text, ''), '[\u00ad\u200b-\u200f\u2060\ufeff]', '', 'g'), NFKC)) ~ (
    '[a-z]{2,}\s*:\s*/\s*/'
    || '|hxxp'
    || '|(^|[^a-z0-9])www\.[a-z0-9-]+\.[a-z]'
    || '|[a-z][0-9-]*\.(com|net|org|jp|info|biz|io|co|tv|cc|xyz|site|online|shop|store|app|dev|link|website|tokyo|asia|cn|kr|tw|ru|uk|ly|gl|gg|gd|ee|icu)(?![a-z0-9])'
    || '|[0-9]{3}\.(com|net|org|jp)(?![a-z0-9])'
    || '|[ぁ-んァ-ヶー一-龠]\.(com|net|org|jp)(?![a-z0-9])'
    || '|[a-z][0-9-]*\.(me|to|be|in|us|it|la|de|fr|eu|ai|sh|one|love|life|work|live|fun|art|top|pro|space|club|page|blog|chat|fans|cam|bio|click|cloud|vip|moe|sex)/[a-z0-9@_~-]'
  )
$$;
revoke all on function public.contains_url(text) from public, anon;
grant execute on function public.contains_url(text) to authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 3. つぶやきの本文に URL があれば、保存を断る。posts_guard は一般の会員でない書き手（管理画面・service_role）を先に通すので、別の trigger で見る
--    本文が変わらない更新（固定・いいねの数・非表示・写真の変更）は見ない。前からある URL 入りの投稿を止めないため
-- -----------------------------------------------------------------------------
create or replace function public.posts_url_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'UPDATE' then
    if new.body is not distinct from old.body then return new; end if;
  end if;
  if public.contains_url(new.body) then
    raise exception 'pantia:post_url' using errcode = '22023';
  end if;
  return new;
end;
$$;
revoke all on function public.posts_url_guard() from public, anon, authenticated, service_role;

drop trigger if exists posts_url_guard on public.posts;
create trigger posts_url_guard
  before insert or update of body on public.posts
  for each row execute function public.posts_url_guard();
