-- =============================================================================
-- 0043 managed characters — 管理者が、自分のアカウント1つで複数のキャラを登録・管理する
-- -----------------------------------------------------------------------------
-- 決まり
--   ・キャラ（character_accounts）を、管理者がログインし直さずに扱う。店舗がキャストを扱う道（acting_ids・acts_for）を管理者にも通す
--   ・通すのは、管理者の名簿（admin_users）にいて、利用中で、二段階認証まで済んだログイン（JWT の aal が aal2）のときだけ。
--     相手は利用中のキャラだけ。店舗のアカウントと店のキャスト（shop_casts）は入れない
--   ・管理者自身の用事（お知らせ・会話の一覧と未読・カート・お気に入り・フォロー）には混ぜない。そこは own_ids（今までの acting_ids の中身）で見る
--   ・メールアドレスの無いキャラ（created_via = 'managed'）を作れる。ログインはできない（サーバーが使えないアドレスと停止で作る）。
--     このキャラあてのメールは、運営あての知らせ（admin_mail_queue）に積み替える。メールつきのキャラは今までどおり本人のアドレスへ
--   ・管理者がキャラとして操作した記録は、監査ログに actor＝管理者・character.… で残す（店舗の shop.… と分ける）
--   ・振込の申請は通さない（request_payout は本人だけを見る。運営のキャラの売上は運営の物なので、振り込む先が無い）
--   ・消す物・戻せない書き換えは無い。流し直しても同じ形になる
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. キャラの作り方に「メール無し」を足す
-- -----------------------------------------------------------------------------
alter table public.character_accounts drop constraint if exists character_accounts_created_via_check;
alter table public.character_accounts add constraint character_accounts_created_via_check check (created_via in ('mark', 'create', 'managed'));

-- -----------------------------------------------------------------------------
-- 2. 誰として操作できるか
-- -----------------------------------------------------------------------------
-- 名前を admin_ で始めないのは、admin_ の関数は service_role だけの決まりのため（この2つは、ログイン中の本人の権限で RLS から呼ぶ）
-- 管理者が代わりに操作できるキャラ。二段階認証の前のログイン・外した管理者・止めた管理者には0件
create or replace function public.operated_character_ids()
returns setof uuid
language sql
stable
security definer
set search_path = ''
as $$
  select ch.user_id
  from public.character_accounts ch
  join public.profiles p on p.id = ch.user_id and p.role = 'seller' and p.status = 'active'
  where (select auth.jwt()) ->> 'aal' = 'aal2'
    and exists (select 1 from public.admin_users a join public.profiles me on me.id = a.user_id
                where a.user_id = (select auth.uid()) and me.status = 'active')
    and not exists (select 1 from public.shop_casts c where c.cast_id = ch.user_id)
    and not exists (select 1 from public.shops s where s.user_id = ch.user_id);
$$;
revoke all on function public.operated_character_ids() from public, anon;
grant execute on function public.operated_character_ids() to authenticated, service_role;

-- 自分の持ち物として見る出品者（本人＋承認済みの自分の店のキャスト。0037 の acting_ids の中身）
create or replace function public.own_ids()
returns setof uuid
language sql
stable
security definer
set search_path = ''
as $$
  select (select auth.uid()) where (select auth.uid()) is not null
  union all
  select c.cast_id from public.shop_casts c
  where c.shop_id = (select auth.uid()) and public.shop_ok((select auth.uid()));
$$;
revoke all on function public.own_ids() from public;
grant execute on function public.own_ids() to anon, authenticated, service_role;

-- 「その人として」読み書きできる出品者（own_ids ＋ 管理者のキャラ）。acts_for（0037）と、これを使う RLS はそのまま
create or replace function public.acting_ids()
returns setof uuid
language sql
stable
security definer
set search_path = ''
as $$
  select o from public.own_ids() o
  union all
  select c from public.operated_character_ids() c;
$$;
revoke all on function public.acting_ids() from public;
grant execute on function public.acting_ids() to anon, authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 3. 管理者自身の用事に、キャラの分を混ぜない（0040 の方針と一覧の acting_ids を own_ids に）
-- -----------------------------------------------------------------------------
drop policy if exists notifications_own_read on public.notifications;
create policy notifications_own_read on public.notifications for select to authenticated
  using (user_id in (select public.own_ids()));
drop policy if exists notifications_own_update on public.notifications;
create policy notifications_own_update on public.notifications for update to authenticated
  using (user_id in (select public.own_ids())) with check (user_id in (select public.own_ids()));
drop policy if exists notifications_own_delete on public.notifications;
create policy notifications_own_delete on public.notifications for delete to authenticated
  using (user_id in (select public.own_ids()));

-- 買う側の印は今までどおり（管理者がキャラの商品を試しに買う・気に入りに入れる・フォローするのは止めない。店は自分のキャストの物を買えない）
drop policy if exists favorites_own_insert on public.favorites;
create policy favorites_own_insert on public.favorites for insert to authenticated
  with check (
    user_id = (select auth.uid())
    -- 下の exists は呼んだ人の RLS で読む＝見えない出品には付けられない
    and exists (select 1 from public.listings l where l.id = listing_id and l.status = 'published'
                and l.seller_id not in (select public.own_ids()))
  );
drop policy if exists cart_own_insert on public.cart_items;
create policy cart_own_insert on public.cart_items for insert to authenticated
  with check (
    user_id = (select auth.uid())
    and exists (select 1 from public.listings l where l.id = listing_id and l.status = 'published'
                and l.seller_id not in (select public.own_ids()))
  );
drop policy if exists follows_insert on public.follows;
create policy follows_insert on public.follows for insert to authenticated
  with check (
    follower_id = (select auth.uid())
    and seller_id not in (select public.own_ids())
    and public.seller_is_public(seller_id)
    and not public.is_blocked_with(seller_id)
    and exists (select 1 from public.profiles me where me.id = (select auth.uid()) and me.status = 'active')
  );

-- 会話の一覧（0040）。引数なしは本人と店のキャストの分だけ（my_unread_messages も）。管理者のキャラの会話は p_as で1人ずつ読む。
-- 名前が無いときの言葉は、店の人は「キャスト」、運営の売手は「キャラ」
create or replace function public.my_threads(p_as uuid default null)
returns table (
  thread_id uuid, other_id uuid, other_name text, other_avatar text, other_role text, other_last_seen timestamptz,
  other_verified boolean, last_message_at timestamptz, preview text, unread integer, muted boolean, other_read_at timestamptz,
  negotiating boolean, as_id uuid, as_name text
)
language sql
stable
set search_path = ''
as $$
  -- 新しい200件と、それより古くても未読のある会話（未読の数と、未読のタブの中身を合わせる）
  with q (thread_id, other_id, other_name, other_avatar, other_role, other_last_seen, other_verified, last_message_at, preview, unread, muted,
          other_read_at, negotiating, as_id, as_name, rn) as (
  select t.id,
         o.id,
         coalesce(o.public_name, '退会したユーザー'),
         o.avatar_path,
         o.role,
         o.last_seen_at,
         coalesce(o.kyc_status = 'approved', false),
         t.last_message_at,
         t.last_message_preview,
         (select count(*)::integer from public.messages m
          where m.thread_id = t.id and m.status = 'visible' and m.sender_id is distinct from s.me
            and m.created_at > coalesce(case when s.as_buyer then t.buyer_last_read_at else t.seller_last_read_at end, '-infinity'::timestamptz)),
         case when s.as_buyer then t.buyer_muted else t.seller_muted end,
         case when s.as_buyer then t.seller_last_read_at else t.buyer_last_read_at end,
         t.negotiating,
         s.me,
         case when s.me <> (select auth.uid()) then coalesce(a.public_name, case when s.me in (select public.own_ids()) then 'キャスト' else 'キャラ' end) end,
         row_number() over (order by t.last_message_at desc, t.id)
  from public.threads t
  cross join lateral (
    select t.buyer_id = (select auth.uid()) as as_buyer,
           case when t.buyer_id = (select auth.uid()) then t.buyer_id else t.seller_id end as me
  ) s
  left join public.profiles o on o.id = case when s.as_buyer then t.seller_id else t.buyer_id end
  left join public.profiles a on a.id = s.me and s.me <> (select auth.uid())
  where case when p_as is null
             then t.seller_id in (select public.own_ids()) or t.buyer_id = (select auth.uid())
             else t.seller_id = p_as and (select public.acts_for(p_as)) end
  )
  select q.thread_id, q.other_id, q.other_name, q.other_avatar, q.other_role, q.other_last_seen, q.other_verified, q.last_message_at, q.preview, q.unread, q.muted,
         q.other_read_at, q.negotiating, q.as_id, q.as_name
  from q
  where q.rn <= 200 or q.unread > 0
  order by q.last_message_at desc, q.thread_id
  limit 1000;
$$;
revoke all on function public.my_threads(uuid) from public, anon;
grant execute on function public.my_threads(uuid) to authenticated;

-- 未読の数（だれあてか。自分とキャスト）。一覧の200件で切らずに全部の会話を数える
create or replace function public.my_unread_by_owner()
returns table (as_id uuid, unread integer)
language sql
stable
set search_path = ''
as $$
  select s.me, count(*)::integer
  from public.threads t
  cross join lateral (
    select t.buyer_id = (select auth.uid()) as as_buyer,
           case when t.buyer_id = (select auth.uid()) then t.buyer_id else t.seller_id end as me
  ) s
  join public.messages m on m.thread_id = t.id and m.status = 'visible' and m.sender_id is distinct from s.me
    and m.created_at > coalesce(case when s.as_buyer then t.buyer_last_read_at else t.seller_last_read_at end, '-infinity'::timestamptz)
  where t.seller_id in (select public.own_ids()) or t.buyer_id = (select auth.uid())
  group by s.me;
$$;
revoke all on function public.my_unread_by_owner() from public, anon;
grant execute on function public.my_unread_by_owner() to authenticated;

create or replace function public.my_unread_messages()
returns integer
language sql
stable
set search_path = ''
as $$
  select coalesce(sum(unread), 0)::integer from public.my_unread_by_owner();
$$;
revoke all on function public.my_unread_messages() from public, anon;
grant execute on function public.my_unread_messages() to authenticated;

-- -----------------------------------------------------------------------------
-- 4. メールアドレスの無いキャラを作る・外さない
-- -----------------------------------------------------------------------------
-- サーバーが auth.admin.createUser で作った直後に呼ぶ（shop_create_cast と同じ作り。app_metadata はサーバーだけが書ける）
create or replace function public.admin_create_managed_character(p_admin uuid, p_user uuid, p_note text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_note text := btrim(regexp_replace(coalesce(p_note, ''), '[[:cntrl:]]', ' ', 'g'));
begin
  perform public.assert_admin(p_admin);
  if p_user is null or p_user = p_admin or char_length(v_note) > 200 then
    raise exception 'pantia:bad_request' using errcode = '22023';
  end if;
  perform 1 from public.profiles where id = p_user for update;
  if not public.shop_fresh_seller(p_user)
     or not exists (select 1 from auth.users u where u.id = p_user and u.raw_app_meta_data ->> 'pantia_character' = p_admin::text) then
    raise exception 'pantia:bad_state';
  end if;
  insert into public.character_accounts (user_id, note, marked_by, created_via) values (p_user, v_note, p_admin, 'managed');
  -- キャラは運営そのものなので本人確認は済みにする。メッセージは運営が読んで返すので、はじめから受け付ける
  update public.profiles set kyc_status = 'approved', accept_messages = true where id = p_user;
  perform public.audit(p_admin, 'kyc.character_skip', 'user', p_user::text, jsonb_build_object('from', 'unsubmitted'));
  perform public.audit(p_admin, 'user.character_create', 'user', p_user::text, jsonb_build_object('note', v_note, 'managed', true));
end;
$$;
revoke all on function public.admin_create_managed_character(uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.admin_create_managed_character(uuid, uuid, text) to service_role;

-- キャラの印を外す（0017）。メールアドレスの無いキャラは、外すと誰も操作できなくなるので断る
create or replace function public.admin_unmark_character(p_admin uuid, p_user uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_via text;
begin
  perform public.assert_admin(p_admin);
  select created_via into v_via from public.character_accounts where user_id = p_user for update;
  if not found then
    raise exception 'pantia:bad_state';
  end if;
  if v_via = 'managed' then
    raise exception 'pantia:character_managed';
  end if;
  delete from public.character_accounts where user_id = p_user;
  perform public.audit(p_admin, 'user.character_unmark', 'user', p_user::text, '{}'::jsonb);
end;
$$;
revoke all on function public.admin_unmark_character(uuid, uuid) from public, anon, authenticated;
grant execute on function public.admin_unmark_character(uuid, uuid) to service_role;

-- -----------------------------------------------------------------------------
-- 5. 管理の画面が読む物
-- -----------------------------------------------------------------------------
-- キャラ1人のプロフィール（shop_cast_profile と同じ列と、率の種類 is_shop。編集の画面と、サーバーが「その人として」書く前の確かめに使う）
create or replace function public.operated_character_profile(p_user uuid)
returns table (id uuid, nickname text, bio text, avatar_path text, cover_path text, photo_paths text[], age smallint, occupation text,
               height_cm smallint, body_type text, ship_estimate text, supported_options text[], ng_note text, accept_messages boolean,
               status text, kyc_status text, is_shop boolean)
language sql
stable
security definer
set search_path = ''
as $$
  select p.id, p.nickname, p.bio, p.avatar_path, p.cover_path, p.photo_paths, p.age, p.occupation,
         p.height_cm, p.body_type, p.ship_estimate, p.supported_options, p.ng_note, p.accept_messages,
         p.status, p.kyc_status, p.is_shop
  from public.profiles p
  where p.id = p_user and p.id in (select public.operated_character_ids());
$$;
revoke all on function public.operated_character_profile(uuid) from public, anon;
grant execute on function public.operated_character_profile(uuid) to authenticated;

-- 一覧の数（出品・公開中・対応中の注文・未読のメッセージ）。未読の数え方は my_threads と同じ
create or replace function public.admin_character_stats(p_admin uuid, p_ids uuid[])
returns table (user_id uuid, listings integer, published integer, open_orders integer, unread_messages integer)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform public.assert_admin(p_admin);
  return query
  select c.user_id,
         (select count(*)::integer from public.listings l where l.seller_id = c.user_id and l.status <> 'deleted'),
         (select count(*)::integer from public.listings l where l.seller_id = c.user_id and l.status = 'published'),
         (select count(*)::integer from public.orders o where o.seller_id = c.user_id and o.status in ('paid', 'preparing')),
         (select count(*)::integer from public.threads t join public.messages m on m.thread_id = t.id
          where t.seller_id = c.user_id and m.status = 'visible' and m.sender_id is distinct from c.user_id
            and m.created_at > coalesce(t.seller_last_read_at, '-infinity'::timestamptz))
  from public.character_accounts c
  where c.user_id = any (p_ids[1:200]);
end;
$$;
revoke all on function public.admin_character_stats(uuid, uuid[]) from public, anon, authenticated;
grant execute on function public.admin_character_stats(uuid, uuid[]) to service_role;

-- -----------------------------------------------------------------------------
-- 6. 監査ログ（actor＝管理者）
-- -----------------------------------------------------------------------------
-- 管理者がキャラとして操作したか（管理者で、相手がキャラ）
create or replace function public.is_admin_character(p_actor uuid, p_seller uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select p_actor is not null and p_actor is distinct from p_seller
    and exists (select 1 from public.admin_users a where a.user_id = p_actor)
    and exists (select 1 from public.character_accounts c where c.user_id = p_seller);
$$;
revoke all on function public.is_admin_character(uuid, uuid) from public, anon, authenticated;
grant execute on function public.is_admin_character(uuid, uuid) to service_role;

-- 出品・つぶやき・プロフィールの書き込みの記録（0037 の shop_act_log に、管理者のキャラを足した）
create or replace function public.shop_act_log()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid   uuid := (select auth.uid());
  v_row   jsonb;
  v_owner uuid;
  v_what  text := case tg_table_name when 'listings' then 'listing' when 'posts' then 'post' else 'profile' end;
  v_by    text;
  -- いいね・フォロー・閲覧などで trigger が動かす列。これだけの更新は、本人に代わった編集ではない
  v_auto  constant text[] := array['follower_count', 'following_count', 'like_count', 'comment_count', 'view_count', 'sales_count', 'purchase_count',
                                   'rating_sum', 'rating_count', 'last_seen_at', 'updated_at'];
begin
  if v_uid is null then
    return null;
  end if;
  if tg_op = 'UPDATE' and (to_jsonb(new) - v_auto) = (to_jsonb(old) - v_auto) then
    return null;
  end if;
  v_row := case when tg_op = 'DELETE' then to_jsonb(old) else to_jsonb(new) end;
  v_owner := (v_row ->> case tg_table_name when 'listings' then 'seller_id' when 'posts' then 'author_id' else 'id' end)::uuid;
  if v_owner is null or v_owner = v_uid then
    return null;
  end if;
  v_by := case when exists (select 1 from public.shop_casts c where c.cast_id = v_owner and c.shop_id = v_uid) then 'shop'
               when public.is_admin_character(v_uid, v_owner) then 'character' end;
  if v_by is null then
    return null;
  end if;
  perform public.audit(v_uid, v_by || '.' || v_what || '_' || lower(tg_op),
    case v_what when 'profile' then 'user' else v_what end, v_row ->> 'id',
    jsonb_build_object('cast_id', v_owner)
      || case when v_what = 'listing' then jsonb_build_object('status', v_row ->> 'status') else '{}'::jsonb end);
  return null;
end;
$$;
revoke all on function public.shop_act_log() from public, anon, authenticated;

-- 記録の入口（0001）。代わりに操作する関数（発送・取り消し・返事）は「店がした」と書くので、管理者がキャラとしてした物は、
-- ここで運営の操作の名前に直す。関数の側はどれも同じ道（acts_for）で、誰が代わりにしたかを知らない
create or replace function public.audit(p_actor uuid, p_action text, p_target_type text, p_target_id text, p_detail jsonb default '{}'::jsonb)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_action text := p_action;
  v_detail jsonb := coalesce(p_detail, '{}'::jsonb);
begin
  if p_actor is not null then
    if (p_action like 'shop.order\_%' or p_action = 'shop.message_send')
       and public.is_admin_character(p_actor, coalesce(v_detail ->> 'cast_id', v_detail ->> 'seller')::uuid) then
      v_action := 'character.' || split_part(p_action, '.', 2);
    elsif p_action = 'order.seller_cancel' and v_detail ? 'via_shop'
       and exists (select 1 from public.orders o where o.id::text = p_target_id and public.is_admin_character(p_actor, o.seller_id)) then
      v_detail := (v_detail - 'via_shop') || jsonb_build_object('via_admin', true);
    end if;
  end if;
  insert into public.audit_logs (actor_id, action, target_type, target_id, detail)
  values (p_actor, v_action, p_target_type, p_target_id, v_detail);
end;
$$;
revoke all on function public.audit(uuid, text, text, text, jsonb) from public, anon, authenticated;
grant execute on function public.audit(uuid, text, text, text, jsonb) to service_role;

-- -----------------------------------------------------------------------------
-- 7. お知らせのメール（0040 の版に、メールアドレスの無いキャラを足した）
--   ・拾う条件・店のキャストの宛先・設定（mail_order など）の見方は 0040 と同じ
--   ・メールアドレスの無いキャラあては返さず、運営あての知らせに積む（同じ種類は1時間に1通にまとまる。宛先はサイト設定）
-- -----------------------------------------------------------------------------
create or replace function public.claim_mail_batch(p_limit integer default 50)
returns table (notification_id uuid, user_id uuid, email text, kind text, title text, body text, link text)
language plpgsql
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_ids uuid[];
  r     record;
begin
  with picked as (
    select n.id
    from public.notifications n
    where n.mailed_at is null
      and n.kind in ('order', 'kyc', 'payout')
      and n.created_at > now() - interval '3 days'
    order by n.created_at
    limit least(greatest(coalesce(p_limit, 50), 1), 200)
    for update skip locked
  ), marked as (
    update public.notifications n
    set mailed_at = now()
    from picked
    where n.id = picked.id
    returning n.id
  )
  select coalesce(array_agg(marked.id), '{}') into v_ids from marked;

  -- 名前・題・本文は利用者が決めた文字を含む。メールの中で勝手にリンクにならないように、記号を全角にする（0041 と同じ）
  for r in
    select n.id, n.user_id, n.title, n.body, p.public_name
    from public.notifications n
    join public.character_accounts ch on ch.user_id = n.user_id and ch.created_via = 'managed'
    join public.profiles p on p.id = n.user_id
    left join public.site_settings st on st.id
    where n.id = any (v_ids) and p.status <> 'withdrawn'
      and case n.kind when 'order' then coalesce(st.mail_order, true) and p.notify_order
                      when 'kyc' then coalesce(st.mail_kyc, true)
                      else coalesce(st.mail_payout, true) end
    order by n.created_at, n.id
  loop
    perform public.enqueue_admin_mail('character_notice', 'キャラあてのお知らせ',
      translate('キャラ「' || coalesce(r.public_name, '') || '」' || E'\n' || r.title || E'\n' || r.body, '.:/@', '．：／＠'),
      '/admin/characters/' || r.user_id::text || '?tab=orders', r.id::text);
  end loop;

  return query
  select n.id, n.user_id, coalesce(su.email, u.email)::text, n.kind, n.title, n.body, n.link
  from public.notifications n
  join public.profiles p on p.id = n.user_id
  join auth.users u on u.id = n.user_id
  left join public.shop_casts c on c.cast_id = n.user_id
  left join auth.users su on su.id = c.shop_id and public.shop_ok(c.shop_id)
  left join public.site_settings st on st.id
  where n.id = any (v_ids)
    and p.status <> 'withdrawn'
    and not exists (select 1 from public.character_accounts ch where ch.user_id = n.user_id and ch.created_via = 'managed')
    and (c.cast_id is null or su.id is not null)
    and coalesce(su.email, u.email) is not null
    and coalesce(su.email, u.email) <> ''
    and case n.kind
          when 'order' then coalesce(st.mail_order, true) and p.notify_order
          when 'kyc' then coalesce(st.mail_kyc, true)
          when 'payout' then coalesce(st.mail_payout, true)
          else false
        end;
end;
$$;
revoke all on function public.claim_mail_batch(integer) from public, anon, authenticated;
grant execute on function public.claim_mail_batch(integer) to service_role;
