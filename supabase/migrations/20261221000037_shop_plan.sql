-- =============================================================================
-- 0037 shop plan — 店舗プラン（店舗が1つのアカウントで複数のキャラを持ち、スタッフが代わりに出品・投稿する。2026-12-21）
-- -----------------------------------------------------------------------------
-- 先方の資料（店舗プランの案内）と社長の言葉（2026-12-21）:
--   ・登録は運営による承認制。店舗は1アカウントで5人までキャラを持てる。運営のテストの店は10人まで
--   ・出品・つぶやきは、スタッフが売り手（キャラ）を選んで代わりに行う。プロフィールは一画面で管理する
--   ・年齢・本人確認は、店舗が登録前に各キャストを確認する（パンティアは個別に確認しない）
--   ・店舗は事業者なので、店舗ごとの特定商取引法の表記を持つ（キャラと商品のページからリンク）
--
-- 決まり
--   ・店舗＝ログインする profiles の1行（0034 の is_shop）＋ shops の1行（申込み・承認・上限・特商法）
--       - 申し込むのは本人（shop_apply）。承認・却下・取り消し・上限・情報の修正は管理者だけ（admin_*。service_role・assert_admin）
--       - 運営が直接作って承認済みにする道（admin_create_shop）。作ったばかりで一度もログインしていないアカウントだけ
--       - 表は画面の利用者から読めない・書けない（本人は my_shop() で読む）。service_role も直接は書けない（関数だけ）
--   ・キャラ＝ログインしない auth のユーザー＋ profiles の1行＋ shop_casts の1行
--       - サーバーが auth.admin.createUser で作り（パスワードなし・ban・app_metadata.pantia_shop に店の id）、
--         すぐ shop_create_cast（service_role）で結ぶ。作って10分以内・未ログイン・印が同じ店、の物だけ
--       - shop_casts の行が「18歳以上・本人であることを、登録前に店舗が確認した」記録（日・方法・確かめた店舗のユーザー）。
--         結ぶと同時に KYC を approved にし、kyc.shop_confirm を残す（記録の無いキャラは KYC が済まず、公開できない）
--       - キャラ宛てのメッセージは店舗が読めないので、メッセージの受け付けは既定で OFF にする
--       - 上限（shops.cast_limit・既定5・1〜10。社長の決め: 店舗は5人まで・運営のテストは10人まで）を超えるキャラは、
--         insert の trigger が店の行に鍵をかけて数えて止める。取り消した店・承認の前の店にも入れない
--   ・「本人か、その店舗か」: acting_ids()（自分＋承認済みの自分の店のキャラ。RLS で1回だけ評価）と acts_for(p_seller)
--       - 店は「承認済み・is_shop・利用中」のときだけ（shop_ok）。取り消すと、その時点から店はキャラを操作できない
--       - listings の read/insert/update・delete_my_listing・posts の read/insert/update/delete・profiles の update を置き換えた
--       - なりすまし（キャラとしてログインし直す）はしない。店舗がキャラとして書いた物は、trigger が監査ログ shop.* に actor＝店舗で残す
--   ・取り消した店のキャラは公開しない（seller_is_public）
--   ・止め（第2段まで）: 店のキャラは、注文・売上・入金の作り（第2段）が出るまで人前に出さない（3b の shop_cast_held の1か所）
--   ・キャラ宛てのお知らせのメールは、店舗のアカウントのメールへ送る（claim_mail_batch。キャラのメールはダミー）
--   ・注文の作成（create_checkout）は購入者の profile を for key share で読み、店舗の承認（ロールを出品者にする）とぶつける（11）
--   ・運営のキャラ（0017・0020・0024 の character_accounts）とは別の仕組み。店のキャラは運営のキャラにしない・運営のキャラは店のキャラにしない
--   ・手数料（seller_fee_rate）・注文の操作・入金は第2段で作る（注文とお金の関数を作り直している 0035・0036 のあと）
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. 店舗
-- -----------------------------------------------------------------------------
create table public.shops (
  user_id            uuid primary key references public.profiles (id) on delete cascade,
  -- 申込みの情報（特商法の表記の販売業者・代表者・所在地・電話・メールにも使う）
  name               text not null check (char_length(name) between 1 and 60 and name !~ '[[:cntrl:]]'),
  rep_name           text not null check (char_length(rep_name) between 1 and 40 and rep_name !~ '[[:cntrl:]]'),
  address            text not null check (char_length(address) between 1 and 200 and address !~ '[[:cntrl:]]'),
  phone              text not null check (phone ~ '^0[0-9]{9,10}$'),
  email              text not null check (char_length(email) <= 254 and email ~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$'),
  -- 振込先の名義（原則、申し込んだ法人名義か本人名義。入金のときに運営が口座の名義と照らす）
  payee_name         text not null check (char_length(payee_name) between 1 and 60 and payee_name !~ '[[:cntrl:]]'),
  status             text not null default 'pending' check (status in ('pending', 'approved', 'rejected', 'revoked')),
  cast_limit         smallint not null default 5 check (cast_limit between 1 and 10),
  created_via        text not null default 'apply' check (created_via in ('apply', 'admin')),
  -- 却下・取り消しの理由（本人に見せる）
  review_note        text check (char_length(review_note) <= 200),
  applied_at         timestamptz not null default now(),
  decided_at         timestamptz,
  decided_by         uuid references auth.users (id) on delete set null,
  -- 特商法の表記（店舗が書く。改行は使える）
  legal_price        text not null default '各商品ページに表示した金額（税込）'
                     check (char_length(legal_price) between 1 and 500),
  legal_shipping     text not null default '購入の画面に表示する送料（配送の方法によって変わります）'
                     check (char_length(legal_shipping) between 1 and 500),
  legal_payment      text not null default 'パンティアの決済（購入の画面に表示する支払い方法）。お支払いは購入の手続きのときです'
                     check (char_length(legal_payment) between 1 and 500),
  legal_delivery     text not null default 'お支払いの確認のあと、各商品ページに表示した発送の目安までに発送します'
                     check (char_length(legal_delivery) between 1 and 500),
  legal_returns      text not null default '商品の性質上、お客様のご都合による返品・交換はお受けしていません。商品に不備があったときは、受け取りの前に取引の画面からご連絡ください'
                     check (char_length(legal_returns) between 1 and 500),
  -- 電話番号を表記に出すか（false は「請求があれば遅滞なく開示します」）
  legal_phone_public boolean not null default false,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now()
);
create index shops_status_idx on public.shops (status, applied_at desc);
create trigger shops_touch before update on public.shops for each row execute function public.touch_updated_at();
alter table public.shops enable row level security;
revoke all on public.shops from anon, authenticated;
revoke insert, update, delete, truncate on public.shops from service_role;

-- -----------------------------------------------------------------------------
-- 2. 店のキャラと、店舗が確かめた記録
-- -----------------------------------------------------------------------------
create table public.shop_casts (
  -- キャラのアカウントを消すと、年齢・本人確認の記録も消えるので、消すこと自体を断る（restrict）
  cast_id      uuid primary key references public.profiles (id) on delete restrict,
  shop_id      uuid not null references public.shops (user_id) on delete restrict,
  -- 18歳以上であることと本人であることを、店舗が確かめた日・方法・確かめた店舗のユーザー
  checked_on   date not null,
  check_method text not null check (check_method in ('in_person_id', 'id_copy', 'other')),
  check_note   text not null default '' check (char_length(check_note) <= 200 and check_note !~ '[[:cntrl:]]'),
  checked_by   uuid not null references public.profiles (id),
  created_at   timestamptz not null default now(),
  check (cast_id <> shop_id),
  check (check_method <> 'other' or check_note <> '')
);
create index shop_casts_shop_idx on public.shop_casts (shop_id, created_at);
alter table public.shop_casts enable row level security;
revoke all on public.shop_casts from anon, authenticated;
revoke insert, update, delete, truncate on public.shop_casts from service_role;

-- 上限を超えるキャラは作らない（店の行に鍵をかけて数える。同時に2つ作っても超えない。退会したキャラは数えない）。
-- 鍵を取ったあとに店の状態も見直す（shop_create_cast の shop_ok のあと、結ぶ前に取り消しが入っても、取り消した店に入れない）
create or replace function public.shop_casts_limit()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_limit  smallint;
  v_status text;
  v_n      integer;
begin
  select s.cast_limit, s.status into v_limit, v_status from public.shops s where s.user_id = new.shop_id for update;
  if not found then
    raise exception 'pantia:bad_state';
  end if;
  if v_status <> 'approved'
     or not exists (select 1 from public.profiles p where p.id = new.shop_id and p.is_shop and p.status = 'active') then
    raise exception 'pantia:shop_not_approved' using errcode = '42501';
  end if;
  select count(*) into v_n
  from public.shop_casts c join public.profiles p on p.id = c.cast_id
  where c.shop_id = new.shop_id and p.status <> 'withdrawn';
  if v_n >= v_limit then
    raise exception 'pantia:cast_limit' using errcode = '23514';
  end if;
  return new;
end;
$$;
revoke all on function public.shop_casts_limit() from public, anon, authenticated;
create trigger shop_casts_limit before insert on public.shop_casts for each row execute function public.shop_casts_limit();

-- -----------------------------------------------------------------------------
-- 3. 本人か、その店舗か
-- -----------------------------------------------------------------------------
-- 店が使える状態か（承認済み・is_shop・利用中）。中から呼ぶだけ
create or replace function public.shop_ok(p_shop uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.shops s join public.profiles p on p.id = s.user_id
    where s.user_id = p_shop and s.status = 'approved' and p.is_shop and p.status = 'active'
  );
$$;
revoke all on function public.shop_ok(uuid) from public, anon, authenticated;
grant execute on function public.shop_ok(uuid) to service_role;

-- 呼んだ人が「その人として」書ける出品者の id（自分＋承認済みの自分の店のキャラ）。RLS では `in (select public.acting_ids())` で1回だけ評価する
create or replace function public.acting_ids()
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
revoke all on function public.acting_ids() from public;
grant execute on function public.acting_ids() to anon, authenticated, service_role;

-- 本人か、承認済みの店でそのキャラを持っている人か（関数とサーバーの確かめに使う）
create or replace function public.acts_for(p_seller uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select p_seller is not null and exists (select 1 from public.acting_ids() a where a = p_seller);
$$;
revoke all on function public.acts_for(uuid) from public;
grant execute on function public.acts_for(uuid) to anon, authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 3b. 止め（第2段まで）: 店のキャラは、注文・売上・入金の作り（第2段）が出るまで人前に出さない
--   ・出品は公開にできない（下書きの保存だけ）。店舗の画面・運営の画面・service_role の直の書き込みのどれでも（trigger）
--   ・キャラのページ・出品・つぶやきを公開しない（seller_is_public が false。購入の create_checkout・運営の公開の操作もこれで断る）
--   ・キャラのプロフィールの行を、店（acting_ids）のほかは読めない（出品者の一覧・検索・sitemap・/sellers/[id] に出ない）
--   ・キャラとしてつぶやけない（店舗の代理の投稿も、運営の代理の投稿も）
--   ・カート・お気に入りに入らない（公開に紛れた物があっても）
--   第2段で外すときは、shop_cast_held の本文を `select false` にし、画面の SHOP_CAST_HOLD（lib/shop-labels.ts）も false にする
--   （DB と画面の2か所。trigger と seller_is_public はそのままでよい）
-- -----------------------------------------------------------------------------
create or replace function public.shop_cast_held(p_user uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (select 1 from public.shop_casts c where c.cast_id = p_user);
$$;
-- profiles の読む方針から呼ぶので、画面の利用者も呼べる（分かるのは「その id が店のキャラか」だけ。seller_shop も店とキャラの結び付きを返す）
revoke all on function public.shop_cast_held(uuid) from public;
grant execute on function public.shop_cast_held(uuid) to anon, authenticated, service_role;

-- 止めの trigger（出品を公開にする・つぶやく・カートとお気に入りに入れる、の前）
create or replace function public.shop_cast_hold_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_seller uuid;
begin
  if tg_table_name = 'listings' then
    if new.status <> 'published' then
      return new;
    end if;
    if tg_op = 'UPDATE' then
      if old.status = 'published' then
        return new;
      end if;
    end if;
    v_seller := new.seller_id;
  elsif tg_table_name = 'posts' then
    v_seller := new.author_id;
  else
    select l.seller_id into v_seller from public.listings l where l.id = new.listing_id;
  end if;
  if public.shop_cast_held(v_seller) then
    raise exception 'pantia:shop_cast_hold' using errcode = '42501';
  end if;
  return new;
end;
$$;
revoke all on function public.shop_cast_hold_guard() from public, anon, authenticated;
create trigger listings_shop_hold before insert or update of status on public.listings for each row execute function public.shop_cast_hold_guard();
create trigger posts_shop_hold before insert on public.posts for each row execute function public.shop_cast_hold_guard();
create trigger cart_items_shop_hold before insert on public.cart_items for each row execute function public.shop_cast_hold_guard();
create trigger favorites_shop_hold before insert on public.favorites for each row execute function public.shop_cast_hold_guard();

-- プロフィールの行（0002 の定義に、止めと「店は自分のキャラの行を読める」を足した）
drop policy profiles_read on public.profiles;
create policy profiles_read on public.profiles
  for select to anon, authenticated
  using ((status = 'active' and not public.shop_cast_held(id)) or id in (select public.acting_ids()));

-- 公開の出品者か（0003 の定義に「店のキャラなら、その店が使える状態」と「止め（第2段まで）」を足した。ほかは同じ）
create or replace function public.seller_is_public(p_uid uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.profiles p
    where p.id = p_uid and p.role = 'seller' and p.status = 'active' and p.kyc_status = 'approved'
      and not exists (select 1 from public.shop_casts c where c.cast_id = p.id and not public.shop_ok(c.shop_id))
      and not public.shop_cast_held(p.id)
  );
$$;
revoke all on function public.seller_is_public(uuid) from public;
grant execute on function public.seller_is_public(uuid) to anon, authenticated;

-- -----------------------------------------------------------------------------
-- 4. RLS の置き換え（本人の印 `= auth.uid()` を acting_ids に）
-- -----------------------------------------------------------------------------
-- 出品: 出品者を指定して作れる（RLS で acting_ids を確かめる。指定しなければ今までどおり本人）。出品者の付け替えは今までどおりできない
grant insert (seller_id) on public.listings to authenticated;
drop policy listings_read on public.listings;
create policy listings_read on public.listings for select to anon, authenticated
  using (
    (seller_id in (select public.acting_ids()) and status <> 'deleted')
    or (
      status in ('published', 'sold')
      and public.seller_is_public(seller_id)
      and (not followers_only or public.is_following(seller_id))
      and not public.is_blocked_with(seller_id)
    )
  );
drop policy listings_insert_own on public.listings;
create policy listings_insert_own on public.listings for insert to authenticated
  with check (
    seller_id in (select public.acting_ids())
    and exists (select 1 from public.profiles p where p.id = seller_id and p.role = 'seller' and p.status = 'active')
  );
drop policy listings_update_own on public.listings;
create policy listings_update_own on public.listings for update to authenticated
  using (seller_id in (select public.acting_ids()) and status not in ('deleted', 'hidden'))
  with check (seller_id in (select public.acting_ids()));

-- 出品の削除（0009 の定義の本人の確かめを acts_for に。記録の actor は操作した人＝店舗）
create or replace function public.delete_my_listing(p_listing uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_me     uuid := (select auth.uid());
  v_seller uuid;
begin
  if v_me is null then
    raise exception 'pantia:not_allowed' using errcode = '42501';
  end if;
  select seller_id into v_seller from public.listings where id = p_listing for update;
  if not found or not public.acts_for(v_seller) then
    raise exception 'pantia:not_found';
  end if;
  if exists (select 1 from public.orders o where o.listing_id = p_listing and o.status = 'pending') then
    raise exception 'pantia:reserved';
  end if;
  update public.listings
  set status = 'deleted'
  where id = p_listing
    and seller_id = v_seller
    and status in ('draft', 'published', 'private', 'sold');
  if not found then
    raise exception 'pantia:bad_state';
  end if;
  perform public.audit(v_me, 'listing.delete', 'listing', p_listing::text,
    case when v_seller <> v_me then jsonb_build_object('cast_id', v_seller) else '{}'::jsonb end);
end;
$$;
revoke all on function public.delete_my_listing(uuid) from public, anon;
grant execute on function public.delete_my_listing(uuid) to authenticated;

-- つぶやき: 投稿者を指定して作れる（RLS で確かめる）。紐づける商品は投稿者（キャラ）の物だけ
grant insert (author_id) on public.posts to authenticated;
drop policy posts_read on public.posts;
create policy posts_read on public.posts for select to anon, authenticated
  using (
    author_id in (select public.acting_ids())
    or (status = 'visible' and public.seller_is_public(author_id) and not public.is_blocked_with(author_id))
  );
drop policy posts_insert_own on public.posts;
create policy posts_insert_own on public.posts for insert to authenticated
  with check (
    author_id in (select public.acting_ids())
    and public.is_verified(author_id)
    and exists (select 1 from public.profiles p where p.id = author_id and p.role = 'seller')
    and (listing_id is null or exists (
      select 1 from public.listings l where l.id = listing_id and l.seller_id = author_id and l.status in ('published', 'private', 'sold')))
  );
drop policy posts_update_own on public.posts;
create policy posts_update_own on public.posts for update to authenticated
  using (author_id in (select public.acting_ids()) and status <> 'hidden')
  with check (
    author_id in (select public.acting_ids())
    and (listing_id is null or exists (
      select 1 from public.listings l where l.id = listing_id and l.seller_id = author_id and l.status in ('published', 'private', 'sold')))
  );
drop policy posts_delete_own on public.posts;
create policy posts_delete_own on public.posts for delete to authenticated using (author_id in (select public.acting_ids()));

-- プロフィール: 店舗はキャラのプロフィールの項目（列の権限の範囲）を書ける。役割・KYC・状態・店の印は今までどおり書けない
drop policy profiles_update_own on public.profiles;
create policy profiles_update_own on public.profiles
  for update to authenticated
  using (id in (select public.acting_ids()) and status = 'active')
  with check (id in (select public.acting_ids()));

-- -----------------------------------------------------------------------------
-- 5. 店舗がキャラとして書いた物を記録する（actor＝店舗のユーザー）
--   自分の店のキャラの行を、店のユーザーのセッションで書いたときだけ残す（購入者の操作などで動いた行は残さない）
-- -----------------------------------------------------------------------------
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
begin
  if v_uid is null then
    return null;
  end if;
  v_row := case when tg_op = 'DELETE' then to_jsonb(old) else to_jsonb(new) end;
  v_owner := (v_row ->> case tg_table_name when 'listings' then 'seller_id' when 'posts' then 'author_id' else 'id' end)::uuid;
  if v_owner is null or v_owner = v_uid
     or not exists (select 1 from public.shop_casts c where c.cast_id = v_owner and c.shop_id = v_uid) then
    return null;
  end if;
  perform public.audit(v_uid, 'shop.' || v_what || '_' || lower(tg_op),
    case v_what when 'profile' then 'user' else v_what end, v_row ->> 'id',
    jsonb_build_object('cast_id', v_owner)
      || case when v_what = 'listing' then jsonb_build_object('status', v_row ->> 'status') else '{}'::jsonb end);
  return null;
end;
$$;
revoke all on function public.shop_act_log() from public, anon, authenticated;
create trigger listings_shop_act after insert or update on public.listings for each row execute function public.shop_act_log();
create trigger posts_shop_act after insert or update or delete on public.posts for each row execute function public.shop_act_log();
create trigger profiles_shop_act after update on public.profiles for each row execute function public.shop_act_log();

-- -----------------------------------------------------------------------------
-- 6. 入力の形（申込み・運営の修正）。空白と制御文字を整えてから確かめる
-- -----------------------------------------------------------------------------
create or replace function public.shop_clean_info(p_info jsonb, p_partial boolean)
returns jsonb
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_out jsonb := '{}'::jsonb;
  v_key text;
  v_val text;
begin
  if p_info is null or jsonb_typeof(p_info) <> 'object' then
    raise exception 'pantia:bad_request' using errcode = '22023';
  end if;
  for v_key in select jsonb_object_keys(p_info) loop
    if v_key not in ('name', 'rep_name', 'address', 'phone', 'email', 'payee_name') then
      raise exception 'pantia:bad_request' using errcode = '22023';
    end if;
  end loop;
  foreach v_key in array array['name', 'rep_name', 'address', 'phone', 'email', 'payee_name'] loop
    if not (p_info ? v_key) then
      if p_partial then
        continue;
      end if;
      raise exception 'pantia:bad_request' using errcode = '22023';
    end if;
    if jsonb_typeof(p_info -> v_key) <> 'string' then
      raise exception 'pantia:bad_request' using errcode = '22023';
    end if;
    v_val := btrim(regexp_replace(p_info ->> v_key, '[[:cntrl:]]', ' ', 'g'), ' 　');
    if v_key = 'phone' then
      v_val := regexp_replace(v_val, '[- 　]', '', 'g');
      if v_val !~ '^0[0-9]{9,10}$' then
        raise exception 'pantia:bad_request' using errcode = '22023';
      end if;
    elsif v_key = 'email' then
      v_val := lower(v_val);
      if char_length(v_val) > 254 or v_val !~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$' then
        raise exception 'pantia:bad_request' using errcode = '22023';
      end if;
    elsif char_length(v_val) < 1
       or char_length(v_val) > (case v_key when 'rep_name' then 40 when 'address' then 200 else 60 end) then
      raise exception 'pantia:bad_request' using errcode = '22023';
    end if;
    v_out := v_out || jsonb_build_object(v_key, v_val);
  end loop;
  return v_out;
end;
$$;
revoke all on function public.shop_clean_info(jsonb, boolean) from public, anon, authenticated;

-- 却下・取り消しの理由（1〜200字。空白だけは断る）
create or replace function public.shop_clean_reason(p_reason text)
returns text
language plpgsql
immutable
set search_path = ''
as $$
declare
  v text := btrim(regexp_replace(coalesce(p_reason, ''), '[[:cntrl:]]', ' ', 'g'), ' 　');
begin
  if v = '' or char_length(v) > 200 then
    raise exception 'pantia:bad_request' using errcode = '22023';
  end if;
  return v;
end;
$$;
revoke all on function public.shop_clean_reason(text) from public, anon, authenticated;

-- 運営や他の仕組みの印が付いていない、作ったばかり（10分以内）で一度もログインしていない出品者か（代理登録 0013・キャラ 0020 と同じ条件）
create or replace function public.shop_fresh_seller(p_user uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.profiles p join auth.users u on u.id = p.id
    where p.id = p_user and p.role = 'seller' and p.status = 'active' and p.kyc_status = 'unsubmitted' and not p.is_shop
      and p.created_at >= now() - interval '10 minutes' and u.last_sign_in_at is null
  )
  and not exists (select 1 from public.admin_users a where a.user_id = p_user)
  and not exists (select 1 from public.proxy_registrations r where r.user_id = p_user)
  and not exists (select 1 from public.character_accounts c where c.user_id = p_user)
  and not exists (select 1 from public.shop_casts c where c.cast_id = p_user)
  and not exists (select 1 from public.shops s where s.user_id = p_user);
$$;
revoke all on function public.shop_fresh_seller(uuid) from public, anon, authenticated;

-- -----------------------------------------------------------------------------
-- 7. 店舗の本人が使う関数
-- -----------------------------------------------------------------------------
-- 店舗プランに申し込む（何度でも。ただし審査中・承認済みのあいだは断る）
create or replace function public.shop_apply(p_name text, p_rep text, p_address text, p_phone text, p_email text, p_payee text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid    uuid := (select auth.uid());
  v_info   jsonb;
  v_status text;
begin
  if v_uid is null then
    raise exception 'pantia:not_allowed' using errcode = '42501';
  end if;
  v_info := public.shop_clean_info(jsonb_build_object('name', coalesce(p_name, ''), 'rep_name', coalesce(p_rep, ''),
    'address', coalesce(p_address, ''), 'phone', coalesce(p_phone, ''), 'email', coalesce(p_email, ''), 'payee_name', coalesce(p_payee, '')), false);
  perform 1 from public.profiles p where p.id = v_uid and p.status = 'active' for update;
  -- キャラ・管理者・運営のキャラは店舗になれない（管理者のアカウントを店舗にすると、ほかの管理者がログインのメールを替えられてしまう）
  if not found
     or exists (select 1 from public.shop_casts c where c.cast_id = v_uid)
     or exists (select 1 from public.admin_users a where a.user_id = v_uid)
     or exists (select 1 from public.character_accounts ch where ch.user_id = v_uid) then
    raise exception 'pantia:bad_state';
  end if;
  select s.status into v_status from public.shops s where s.user_id = v_uid for update;
  if found then
    if v_status in ('pending', 'approved') then
      raise exception 'pantia:bad_state';
    end if;
    update public.shops set
      name = v_info ->> 'name', rep_name = v_info ->> 'rep_name', address = v_info ->> 'address',
      phone = v_info ->> 'phone', email = v_info ->> 'email', payee_name = v_info ->> 'payee_name',
      status = 'pending', review_note = null, applied_at = now(), decided_at = null, decided_by = null
    where user_id = v_uid;
  else
    insert into public.shops (user_id, name, rep_name, address, phone, email, payee_name)
    values (v_uid, v_info ->> 'name', v_info ->> 'rep_name', v_info ->> 'address', v_info ->> 'phone', v_info ->> 'email', v_info ->> 'payee_name');
  end if;
  perform public.audit(v_uid, 'shop.apply', 'shop', v_uid::text, jsonb_build_object('name', v_info ->> 'name', 'again', v_status is not null));
end;
$$;
revoke all on function public.shop_apply(text, text, text, text, text, text) from public, anon;
grant execute on function public.shop_apply(text, text, text, text, text, text) to authenticated;

-- 自分の店（無ければ0行）
create or replace function public.my_shop()
returns table (status text, name text, rep_name text, address text, phone text, email text, payee_name text,
               cast_limit integer, cast_count integer, review_note text, created_via text, applied_at timestamptz, decided_at timestamptz,
               legal_price text, legal_shipping text, legal_payment text, legal_delivery text, legal_returns text, legal_phone_public boolean,
               shop_ok boolean)
language sql
stable
security definer
set search_path = ''
as $$
  select s.status, s.name, s.rep_name, s.address, s.phone, s.email, s.payee_name,
         s.cast_limit::integer,
         (select count(*)::integer from public.shop_casts c join public.profiles p on p.id = c.cast_id
          where c.shop_id = s.user_id and p.status <> 'withdrawn'),
         s.review_note, s.created_via, s.applied_at, s.decided_at,
         s.legal_price, s.legal_shipping, s.legal_payment, s.legal_delivery, s.legal_returns, s.legal_phone_public,
         -- 店が使える状態か（承認済み・is_shop・利用中）。画面の /shop はこれで分ける（状態と印が食い違っても押せない画面にしない）
         public.shop_ok(s.user_id)
  from public.shops s
  where s.user_id = (select auth.uid());
$$;
revoke all on function public.my_shop() from public, anon;
grant execute on function public.my_shop() to authenticated;

-- 自分の店のキャラの一覧（使える状態の店だけ）
create or replace function public.shop_casts_list()
returns table (id uuid, nickname text, avatar_path text, status text, kyc_status text, checked_on date, check_method text,
               created_at timestamptz, listing_count integer, published_count integer)
language sql
stable
security definer
set search_path = ''
as $$
  select p.id, p.nickname, p.avatar_path, p.status, p.kyc_status, c.checked_on, c.check_method, c.created_at,
         (select count(*)::integer from public.listings l where l.seller_id = p.id and l.status <> 'deleted'),
         (select count(*)::integer from public.listings l where l.seller_id = p.id and l.status = 'published')
  from public.shop_casts c
  join public.profiles p on p.id = c.cast_id
  where c.shop_id = (select auth.uid()) and public.shop_ok((select auth.uid()))
  order by c.created_at, p.id;
$$;
revoke all on function public.shop_casts_list() from public, anon;
grant execute on function public.shop_casts_list() to authenticated;

-- 自分の店のキャラのプロフィールの全部の項目（編集の画面用。呼び名は画面の利用者に列の権限が無いため）
create or replace function public.shop_cast_profile(p_cast uuid)
returns table (id uuid, nickname text, bio text, avatar_path text, cover_path text, photo_paths text[], age smallint, occupation text,
               height_cm smallint, body_type text, ship_estimate text, supported_options text[], ng_note text, accept_messages boolean,
               status text, kyc_status text)
language sql
stable
security definer
set search_path = ''
as $$
  select p.id, p.nickname, p.bio, p.avatar_path, p.cover_path, p.photo_paths, p.age, p.occupation,
         p.height_cm, p.body_type, p.ship_estimate, p.supported_options, p.ng_note, p.accept_messages,
         p.status, p.kyc_status
  from public.profiles p
  join public.shop_casts c on c.cast_id = p.id
  where p.id = p_cast and c.shop_id = (select auth.uid()) and public.shop_ok((select auth.uid()));
$$;
revoke all on function public.shop_cast_profile(uuid) from public, anon;
grant execute on function public.shop_cast_profile(uuid) to authenticated;

-- 特商法の表記の文を書く（使える状態の店だけ）
create or replace function public.shop_update_legal(p_patch jsonb)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid  uuid := (select auth.uid());
  v_key  text;
  v_out  jsonb := '{}'::jsonb;
  v_val  text;
begin
  if v_uid is null or not public.shop_ok(v_uid) then
    raise exception 'pantia:shop_not_approved' using errcode = '42501';
  end if;
  if p_patch is null or jsonb_typeof(p_patch) <> 'object' or p_patch = '{}'::jsonb then
    raise exception 'pantia:bad_request' using errcode = '22023';
  end if;
  for v_key in select jsonb_object_keys(p_patch) loop
    if v_key = 'legal_phone_public' then
      if jsonb_typeof(p_patch -> v_key) <> 'boolean' then
        raise exception 'pantia:bad_request' using errcode = '22023';
      end if;
      v_out := v_out || jsonb_build_object(v_key, p_patch -> v_key);
    elsif v_key in ('legal_price', 'legal_shipping', 'legal_payment', 'legal_delivery', 'legal_returns') then
      if jsonb_typeof(p_patch -> v_key) <> 'string' then
        raise exception 'pantia:bad_request' using errcode = '22023';
      end if;
      -- 改行は残し、ほかの制御文字は空白にする
      v_val := btrim(regexp_replace(replace(p_patch ->> v_key, E'\r', ''), '[\x01-\x09\x0b-\x1f\x7f]', ' ', 'g'), E' 　\n');
      if char_length(v_val) < 1 or char_length(v_val) > 500 then
        raise exception 'pantia:bad_request' using errcode = '22023';
      end if;
      v_out := v_out || jsonb_build_object(v_key, v_val);
    else
      raise exception 'pantia:bad_request' using errcode = '22023';
    end if;
  end loop;
  update public.shops s set
    legal_price        = coalesce(v_out ->> 'legal_price', s.legal_price),
    legal_shipping     = coalesce(v_out ->> 'legal_shipping', s.legal_shipping),
    legal_payment      = coalesce(v_out ->> 'legal_payment', s.legal_payment),
    legal_delivery     = coalesce(v_out ->> 'legal_delivery', s.legal_delivery),
    legal_returns      = coalesce(v_out ->> 'legal_returns', s.legal_returns),
    legal_phone_public = coalesce((v_out ->> 'legal_phone_public')::boolean, s.legal_phone_public)
  where s.user_id = v_uid;
  perform public.audit(v_uid, 'shop.legal_update', 'shop', v_uid::text,
    jsonb_build_object('keys', (select jsonb_agg(k order by k) from jsonb_object_keys(v_out) k)));
end;
$$;
revoke all on function public.shop_update_legal(jsonb) from public, anon;
grant execute on function public.shop_update_legal(jsonb) to authenticated;

-- キャラを結ぶ（サーバーだけ。ログイン中の店の id を p_shop に渡す）。サーバーが auth.admin.createUser で作った直後に呼ぶ
create or replace function public.shop_create_cast(p_shop uuid, p_user uuid, p_checked_on date, p_method text, p_note text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_note  text := btrim(regexp_replace(coalesce(p_note, ''), '[[:cntrl:]]', ' ', 'g'), ' 　');
  v_today date := (now() at time zone 'Asia/Tokyo')::date;
begin
  if p_shop is null or p_user is null or p_user = p_shop then
    raise exception 'pantia:bad_request' using errcode = '22023';
  end if;
  if not public.shop_ok(p_shop) then
    raise exception 'pantia:shop_not_approved' using errcode = '42501';
  end if;
  if p_checked_on is null or p_checked_on > v_today or p_checked_on < v_today - 3650
     or coalesce(p_method, '') not in ('in_person_id', 'id_copy', 'other')
     or char_length(v_note) > 200
     or (p_method = 'other' and v_note = '') then
    raise exception 'pantia:bad_request' using errcode = '22023';
  end if;
  perform 1 from public.profiles where id = p_user for update;
  -- サーバーがこの店のために作ったアカウント（app_metadata はサーバーだけが書ける）で、作ったばかり・未ログイン・ほかの印が無い物だけ
  if not public.shop_fresh_seller(p_user)
     or not exists (select 1 from auth.users u where u.id = p_user and u.raw_app_meta_data ->> 'pantia_shop' = p_shop::text) then
    raise exception 'pantia:bad_state';
  end if;
  insert into public.shop_casts (cast_id, shop_id, checked_on, check_method, check_note, checked_by)
  values (p_user, p_shop, p_checked_on, p_method, v_note, p_shop);
  -- 店舗が確かめた記録をもって KYC を済みにする。キャラ宛てのメッセージは店舗が読めないので受け付けない
  update public.profiles set kyc_status = 'approved', accept_messages = false where id = p_user;
  perform public.audit(p_shop, 'kyc.shop_confirm', 'user', p_user::text,
    jsonb_build_object('from', 'unsubmitted', 'checked_on', p_checked_on, 'method', p_method));
  perform public.audit(p_shop, 'shop.cast_create', 'user', p_user::text, jsonb_build_object('shop_id', p_shop));
end;
$$;
revoke all on function public.shop_create_cast(uuid, uuid, date, text, text) from public, anon, authenticated;
grant execute on function public.shop_create_cast(uuid, uuid, date, text, text) to service_role;

-- -----------------------------------------------------------------------------
-- 8. 公開（特商法の表記と、キャラから店へのリンク）
-- -----------------------------------------------------------------------------
create or replace function public.shop_legal(p_shop uuid)
returns table (shop_id uuid, name text, rep_name text, address text, phone text, phone_public boolean, email text,
               legal_price text, legal_shipping text, legal_payment text, legal_delivery text, legal_returns text, updated_at timestamptz)
language sql
stable
security definer
set search_path = ''
as $$
  select s.user_id, s.name, s.rep_name, s.address,
         case when s.legal_phone_public then s.phone end, s.legal_phone_public, s.email,
         s.legal_price, s.legal_shipping, s.legal_payment, s.legal_delivery, s.legal_returns, s.updated_at
  from public.shops s
  where s.user_id = p_shop and public.shop_ok(p_shop);
$$;
revoke all on function public.shop_legal(uuid) from public;
grant execute on function public.shop_legal(uuid) to anon, authenticated;

create or replace function public.seller_shop(p_seller uuid)
returns table (shop_id uuid, shop_name text)
language sql
stable
security definer
set search_path = ''
as $$
  select s.user_id, s.name
  from public.shop_casts c join public.shops s on s.user_id = c.shop_id
  where c.cast_id = p_seller and public.shop_ok(s.user_id);
$$;
revoke all on function public.seller_shop(uuid) from public;
grant execute on function public.seller_shop(uuid) to anon, authenticated;

-- -----------------------------------------------------------------------------
-- 9. 管理画面（service_role だけ。中で assert_admin）
-- -----------------------------------------------------------------------------
create or replace function public.admin_approve_shop(p_admin uuid, p_shop uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_s public.shops;
  v_p public.profiles;
begin
  perform public.assert_admin(p_admin);
  if p_shop is null or p_shop = p_admin then
    raise exception 'pantia:bad_request' using errcode = '22023';
  end if;
  select * into v_s from public.shops where user_id = p_shop for update;
  if not found or v_s.status not in ('pending', 'revoked') then
    raise exception 'pantia:bad_state';
  end if;
  select * into v_p from public.profiles where id = p_shop for update;
  if not found or v_p.status <> 'active'
     or exists (select 1 from public.shop_casts c where c.cast_id = p_shop)
     or exists (select 1 from public.admin_users a where a.user_id = p_shop)
     or exists (select 1 from public.character_accounts ch where ch.user_id = p_shop) then
    raise exception 'pantia:bad_state';
  end if;
  -- 購入者を出品者にするときは、ロールの変更（admin_role_change_decide）と同じく、進行中の注文があれば断る
  if v_p.role = 'buyer'
     and exists (select 1 from public.orders o where o.buyer_id = p_shop and o.status in ('pending', 'paid', 'preparing', 'shipped')) then
    raise exception 'pantia:open_orders';
  end if;
  -- 店舗は出品者として口座を持ち、入金を受ける（購入者で申し込んだ人は出品者にする）
  update public.profiles set role = 'seller', is_shop = true where id = p_shop;
  update public.shops set status = 'approved', decided_at = now(), decided_by = p_admin, review_note = null where user_id = p_shop;
  perform public.audit(p_admin, 'shop.approve', 'shop', p_shop::text,
    jsonb_build_object('from_role', v_p.role, 'from_status', v_s.status, 'cast_limit', v_s.cast_limit));
  perform public.notify(p_shop, 'system', '店舗プランの申込みが承認されました', '店舗の管理画面から、キャラを登録できます。', '/shop');
end;
$$;
revoke all on function public.admin_approve_shop(uuid, uuid) from public, anon, authenticated;
grant execute on function public.admin_approve_shop(uuid, uuid) to service_role;

create or replace function public.admin_reject_shop(p_admin uuid, p_shop uuid, p_reason text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_reason text;
begin
  perform public.assert_admin(p_admin);
  v_reason := public.shop_clean_reason(p_reason);
  update public.shops set status = 'rejected', review_note = v_reason, decided_at = now(), decided_by = p_admin
  where user_id = p_shop and status = 'pending';
  if not found then
    raise exception 'pantia:bad_state';
  end if;
  perform public.audit(p_admin, 'shop.reject', 'shop', p_shop::text, jsonb_build_object('reason', v_reason));
  perform public.notify(p_shop, 'system', '店舗プランの申込みをお受けできませんでした', v_reason, '/shop');
end;
$$;
revoke all on function public.admin_reject_shop(uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.admin_reject_shop(uuid, uuid, text) to service_role;

-- 承認を取り消す（店の印を外す。その時点から店はキャラを操作できず、キャラと商品は公開されない）
create or replace function public.admin_revoke_shop(p_admin uuid, p_shop uuid, p_reason text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_reason text;
begin
  perform public.assert_admin(p_admin);
  v_reason := public.shop_clean_reason(p_reason);
  update public.shops set status = 'revoked', review_note = v_reason, decided_at = now(), decided_by = p_admin
  where user_id = p_shop and status = 'approved';
  if not found then
    raise exception 'pantia:bad_state';
  end if;
  update public.profiles set is_shop = false where id = p_shop and is_shop;
  perform public.audit(p_admin, 'shop.revoke', 'shop', p_shop::text, jsonb_build_object('reason', v_reason));
  perform public.notify(p_shop, 'system', '店舗プランの承認を取り消しました', v_reason, '/shop');
end;
$$;
revoke all on function public.admin_revoke_shop(uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.admin_revoke_shop(uuid, uuid, text) to service_role;

-- キャラの上限を替える（1〜10。今のキャラの数より下げない）
create or replace function public.admin_set_shop_limit(p_admin uuid, p_shop uuid, p_limit integer)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_from smallint;
  v_n    integer;
begin
  perform public.assert_admin(p_admin);
  if p_limit is null or p_limit not between 1 and 10 then
    raise exception 'pantia:bad_request' using errcode = '22023';
  end if;
  select cast_limit into v_from from public.shops where user_id = p_shop for update;
  if not found then
    raise exception 'pantia:bad_state';
  end if;
  select count(*) into v_n from public.shop_casts c join public.profiles p on p.id = c.cast_id
  where c.shop_id = p_shop and p.status <> 'withdrawn';
  if p_limit < v_n then
    raise exception 'pantia:bad_state';
  end if;
  update public.shops set cast_limit = p_limit where user_id = p_shop;
  perform public.audit(p_admin, 'shop.limit', 'shop', p_shop::text, jsonb_build_object('from', v_from, 'to', p_limit));
end;
$$;
revoke all on function public.admin_set_shop_limit(uuid, uuid, integer) from public, anon, authenticated;
grant execute on function public.admin_set_shop_limit(uuid, uuid, integer) to service_role;

-- 運営が直接、承認済みの店を作る（auth.admin.createUser で作った直後の出品者だけ。古いアカウントは申込みの道へ）
create or replace function public.admin_create_shop(p_admin uuid, p_user uuid, p_info jsonb, p_limit integer)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_info jsonb;
begin
  perform public.assert_admin(p_admin);
  if p_user is null or p_user = p_admin or p_limit is null or p_limit not between 1 and 10 then
    raise exception 'pantia:bad_request' using errcode = '22023';
  end if;
  v_info := public.shop_clean_info(p_info, false);
  perform 1 from public.profiles where id = p_user for update;
  if not public.shop_fresh_seller(p_user) then
    raise exception 'pantia:bad_state';
  end if;
  insert into public.shops (user_id, name, rep_name, address, phone, email, payee_name, status, cast_limit, created_via, decided_at, decided_by)
  values (p_user, v_info ->> 'name', v_info ->> 'rep_name', v_info ->> 'address', v_info ->> 'phone', v_info ->> 'email', v_info ->> 'payee_name',
          'approved', p_limit, 'admin', now(), p_admin);
  update public.profiles set is_shop = true where id = p_user;
  perform public.audit(p_admin, 'shop.create', 'shop', p_user::text, jsonb_build_object('name', v_info ->> 'name', 'cast_limit', p_limit));
end;
$$;
revoke all on function public.admin_create_shop(uuid, uuid, jsonb, integer) from public, anon, authenticated;
grant execute on function public.admin_create_shop(uuid, uuid, jsonb, integer) to service_role;

-- 店の情報を直す（運営のアドレスで仮に作った店を、先方の情報に替えるときなど）
create or replace function public.admin_update_shop(p_admin uuid, p_shop uuid, p_info jsonb)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_info jsonb;
begin
  perform public.assert_admin(p_admin);
  v_info := public.shop_clean_info(p_info, true);
  if v_info = '{}'::jsonb then
    raise exception 'pantia:bad_request' using errcode = '22023';
  end if;
  update public.shops s set
    name       = coalesce(v_info ->> 'name', s.name),
    rep_name   = coalesce(v_info ->> 'rep_name', s.rep_name),
    address    = coalesce(v_info ->> 'address', s.address),
    phone      = coalesce(v_info ->> 'phone', s.phone),
    email      = coalesce(v_info ->> 'email', s.email),
    payee_name = coalesce(v_info ->> 'payee_name', s.payee_name)
  where s.user_id = p_shop;
  if not found then
    raise exception 'pantia:bad_state';
  end if;
  perform public.audit(p_admin, 'shop.update', 'shop', p_shop::text,
    jsonb_build_object('keys', (select jsonb_agg(k order by k) from jsonb_object_keys(v_info) k)));
end;
$$;
revoke all on function public.admin_update_shop(uuid, uuid, jsonb) from public, anon, authenticated;
grant execute on function public.admin_update_shop(uuid, uuid, jsonb) to service_role;

-- 管理画面の操作の記録（auth の管理の API で行う物）
--   link: パスワードを決めるリンクを作る前に呼ぶ。運営が直接作り、まだ一度もログインしていない店だけ（ログインしたあとは本人が「パスワードを忘れた方」から）
--   email: ログインのメールアドレスを替えたあとに呼ぶ（運営のアドレスで仮に作った店を、先方のアドレスに替える）
create or replace function public.admin_shop_event(p_admin uuid, p_shop uuid, p_event text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public.assert_admin(p_admin);
  if coalesce(p_event, '') not in ('link', 'email', 'email_done', 'email_failed') then
    raise exception 'pantia:bad_request' using errcode = '22023';
  end if;
  perform 1 from public.shops s where s.user_id = p_shop for update;
  if not found then
    raise exception 'pantia:bad_state';
  end if;
  if p_event = 'link' and not exists (
       select 1 from public.shops s
       join public.profiles p on p.id = s.user_id
       join auth.users u on u.id = s.user_id
       where s.user_id = p_shop and s.created_via = 'admin' and p.status = 'active' and u.last_sign_in_at is null) then
    raise exception 'pantia:bad_state';
  end if;
  -- ログインのメールを替えるのは、運営が直接作った店（運営のアドレスで仮に作った店を、先方のアドレスに替える）だけ。
  -- 申し込んだだけの利用者のメールを替えると、運営がその人のアカウントに入れてしまうため（#48 の点検 P1）。
  -- サーバーは、替える前にこの記録（email → shop.email_change_try）を残し、通らなければ替えない。
  -- 替えられたら email_done（shop.email_change）、替えられなかったら email_failed（shop.email_change_failed）を残す。
  -- 替える前に「替えました」を残すと、替えに失敗しても替えた記録が残るため、3つに分けた（#48 の点検 P2）
  if p_event in ('email', 'email_done', 'email_failed') and not exists (
       select 1 from public.shops s
       join public.profiles p on p.id = s.user_id
       where s.user_id = p_shop and s.created_via = 'admin' and p.status = 'active') then
    raise exception 'pantia:bad_state';
  end if;
  perform public.audit(p_admin,
    case p_event when 'link' then 'shop.link' when 'email' then 'shop.email_change_try' when 'email_done' then 'shop.email_change'
      else 'shop.email_change_failed' end,
    'shop', p_shop::text, '{}'::jsonb);
end;
$$;
revoke all on function public.admin_shop_event(uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.admin_shop_event(uuid, uuid, text) to service_role;

-- 店舗の印（0034 の admin_set_shop）。店舗プランの店（shops の行がある人）とキャラには使わない。
-- 店の印は承認・取り消し・直接の作成だけが替える（印だけ替えると、店の状態と印が食い違う。#48 の点検 P2）。
-- 0034 で印だけ付けた人（shops の行なし）は、今までどおり店舗の率だけが付く。
-- 0034 の印を付けた人が申し込んで却下された（または取り消した）ときは、店の行が残るが、印を外すことだけはできる
-- （却下・取り消しは印を戻さないので、外す道が無くなる。#48 の点検 P1）。付け直しと、審査中・承認済みの店は今までどおり断る。ほかは 0034 と同じ
create or replace function public.admin_set_shop(p_admin uuid, p_user uuid, p_is_shop boolean, p_from numeric, p_to numeric)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_p    public.profiles;
  v_rate numeric;
  v_s    public.site_settings;
begin
  perform public.assert_admin(p_admin);
  if p_user is null or p_is_shop is null or p_from is null or p_to is null or p_user = p_admin then
    raise exception 'pantia:bad_request' using errcode = '22023';
  end if;
  select * into v_p from public.profiles where id = p_user for update;
  if not found or v_p.status = 'withdrawn' or v_p.is_shop = p_is_shop or (p_is_shop and v_p.role <> 'seller') then
    raise exception 'pantia:bad_state';
  end if;
  if exists (select 1 from public.shop_casts c where c.cast_id = p_user)
     or exists (select 1 from public.shops s where s.user_id = p_user
                and (p_is_shop or s.status not in ('rejected', 'revoked'))) then
    raise exception 'pantia:bad_state';
  end if;
  -- 確認の窓に出した前と後の率を、今の率と比べる（率の保存 admin_update_settings と並ばないよう、設定の行を押さえる）。
  -- 前の率は今の本人の率（今の印で決まる）、後の率は替えたあとの印の率
  select * into v_s from public.site_settings s where s.id for share;
  if (case when v_p.is_shop then v_s.shop_fee_rate else v_s.fee_rate end) is distinct from p_from
     or (case when p_is_shop then v_s.shop_fee_rate else v_s.fee_rate end) is distinct from p_to then
    raise exception 'pantia:fee_rate_changed';
  end if;
  update public.profiles set is_shop = p_is_shop where id = p_user;
  v_rate := public.seller_fee_rate(p_user);
  perform public.audit(p_admin, case when p_is_shop then 'user.shop_on' else 'user.shop_off' end, 'user', p_user::text,
    jsonb_build_object('fee_rate', v_rate));
end;
$$;
revoke all on function public.admin_set_shop(uuid, uuid, boolean, numeric, numeric) from public, anon, authenticated;
grant execute on function public.admin_set_shop(uuid, uuid, boolean, numeric, numeric) to service_role;

-- 運営のキャラにする（0024 の定義に「店のキャラ・店舗のアカウントは断る」を足した。ほかは同じ）
create or replace function public.admin_mark_character(p_admin uuid, p_user uuid, p_note text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_p     public.profiles;
  v_note  text := btrim(regexp_replace(coalesce(p_note, ''), '[[:cntrl:]]', ' ', 'g'));
  v_proxy boolean;
begin
  perform public.assert_admin(p_admin);
  if p_user is null or p_user = p_admin or char_length(v_note) > 200
     or exists (select 1 from public.admin_users a where a.user_id = p_user) then
    raise exception 'pantia:bad_request' using errcode = '22023';
  end if;
  select * into v_p from public.profiles where id = p_user for update;
  if not found or v_p.role <> 'seller' or v_p.status <> 'active' then
    raise exception 'pantia:bad_state';
  end if;
  -- 本人確認を出した人（審査中・却下）は断る。印を付けると書類なしで「確認済み」になる
  if v_p.kyc_status not in ('unsubmitted', 'approved') then
    raise exception 'pantia:bad_state';
  end if;
  if exists (select 1 from public.character_accounts c where c.user_id = p_user) then
    raise exception 'pantia:bad_state';
  end if;
  -- 店のキャラと店舗のアカウントは、運営のキャラにしない（店舗の持ち物・事業者のアカウント。0037）
  if exists (select 1 from public.shop_casts c where c.cast_id = p_user) or exists (select 1 from public.shops s where s.user_id = p_user) then
    raise exception 'pantia:bad_state';
  end if;
  -- 代理登録の人は、キャラにする理由を残す（全角の空白だけのメモも空とみなす）
  v_proxy := exists (select 1 from public.proxy_registrations x where x.user_id = p_user);
  if v_proxy and regexp_replace(v_note, '[[:space:]　]+', '', 'g') = '' then
    raise exception 'pantia:bad_reason' using errcode = '22023';
  end if;
  insert into public.character_accounts (user_id, note, marked_by) values (p_user, v_note, p_admin);
  if v_p.kyc_status <> 'approved' then
    update public.profiles set kyc_status = 'approved' where id = p_user;
    perform public.audit(p_admin, 'kyc.character_skip', 'user', p_user::text,
      jsonb_build_object('from', v_p.kyc_status));
  end if;
  perform public.audit(p_admin, 'user.character_mark', 'user', p_user::text,
    jsonb_build_object('note', v_note, 'from_proxy', v_proxy));
end;
$$;
revoke all on function public.admin_mark_character(uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.admin_mark_character(uuid, uuid, text) to service_role;

-- -----------------------------------------------------------------------------
-- 10. お知らせのメール（0009 の定義の宛先に「キャラなら店舗のアカウントのメール」を足した。ほかは同じ）
-- -----------------------------------------------------------------------------
create or replace function public.claim_mail_batch(p_limit integer default 50)
returns table (notification_id uuid, user_id uuid, email text, kind text, title text, body text, link text)
language sql
security definer
set search_path = ''
as $$
  with s as (
    select coalesce((select st.mail_order from public.site_settings st where st.id), true) as mail_order,
           coalesce((select st.mail_kyc from public.site_settings st where st.id), true) as mail_kyc,
           coalesce((select st.mail_payout from public.site_settings st where st.id), true) as mail_payout
  ), picked as (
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
    returning n.id, n.user_id, n.kind, n.title, n.body, n.link
  )
  select m.id, m.user_id, coalesce(su.email, u.email)::text, m.kind, m.title, m.body, m.link
  from marked m
  join public.profiles p on p.id = m.user_id
  join auth.users u on u.id = m.user_id
  left join public.shop_casts c on c.cast_id = m.user_id
  left join auth.users su on su.id = c.shop_id
  cross join s
  where p.status <> 'withdrawn'
    and coalesce(su.email, u.email) is not null
    and coalesce(su.email, u.email) <> ''
    and case m.kind
          when 'order' then s.mail_order and p.notify_order
          when 'kyc' then s.mail_kyc
          when 'payout' then s.mail_payout
          else false
        end;
$$;
revoke all on function public.claim_mail_batch(integer) from public, anon, authenticated;
grant execute on function public.claim_mail_batch(integer) to service_role;

-- -----------------------------------------------------------------------------
-- 11. 注文の作成（0035 の create_checkout。購入者の profile を for key share で読む1行だけ替えた。ほかは 0035 と同じ）
--     購入者を店舗に承認するとき（admin_approve_shop）は、profile を for update で押さえてから進行中の注文を数え、ロールを出品者にする。
--     注文の作成が profile を鍵なしで読むと、承認が注文を数えたあと・ロールを替える前に注文が入り、出品者に替わった人の支払い待ちが残る。
--     for key share で読めば、承認が先なら替わったあとのロールを読んで断り、注文が先なら承認がその注文を数えて断る（#48 の点検 P2）。
--     for share にしないのは、入金の確定（mark_group_paid）が「listings の update → 購入者の profile の purchase_count の update」の順で鍵を取るため。
--     for share は purchase_count の update（for no key update）とぶつかり、同じ購入者が同じ商品（単品でない物）を注文している間に
--     前の注文の入金が確定すると、互いを待って止まる。for key share は承認の for update とはぶつかり、purchase_count の update とはぶつからない（#48 の再点検 P2）
-- -----------------------------------------------------------------------------
create or replace function public.create_checkout(p_buyer uuid, p_items jsonb, p_method text, p_address jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_set     public.site_settings;
  v_me      public.profiles;
  v_group   uuid := gen_random_uuid();
  v_item    jsonb;
  v_l       public.listings;
  v_q       jsonb;
  v_total   integer := 0;
  v_ids     uuid[] := '{}';
  v_expires timestamptz;
  v_order   uuid;
  v_no      bigint;
  v_sub     integer;
  v_money   jsonb;
  v_code    text;
  v_try     integer;
  v_name    text := btrim(coalesce(p_address ->> 'name', ''));
  v_postal  text := btrim(coalesce(p_address ->> 'postal', ''));
  v_pref    text := btrim(coalesce(p_address ->> 'prefecture', ''));
  v_addr1   text := btrim(coalesce(p_address ->> 'address1', ''));
  v_addr2   text := btrim(coalesce(p_address ->> 'address2', ''));
  v_phone   text := regexp_replace(coalesce(p_address ->> 'phone', ''), '[^0-9]', '', 'g');
  v_deliv   text := coalesce(p_address ->> 'delivery', 'home');
  v_office  text := btrim(coalesce(p_address ->> 'post_office', ''));
  -- 1回目の通り過ぎで集める物（並べた順）
  v_ls      public.listings[] := '{}';
  v_qs      jsonb[] := '{}';
  v_ships   text[] := '{}';
  v_keys    text[] := '{}';
  v_boxes   jsonb := '{}'::jsonb;  -- 箱の鍵（出品者:代理配送か）→ {id, ship, ship_fee, anon, by, first, max_i, max_sub}
  v_box     jsonb;
  v_r       record;
  v_k       text;
  v_ship    text;
  v_shown   jsonb;
  v_sfee    integer;
  v_sop     integer;
  v_afee    integer;
  v_chg     integer;
  v_by      text;
  v_rate    numeric;
  v_net     integer;
  v_carry   integer;
  v_cls     jsonb;
  v_expect  jsonb;
  v_n       integer := 0;
  i         integer;
begin
  select * into v_set from public.site_settings where id;
  if v_set.maintenance then
    raise exception 'pantia:maintenance';
  end if;
  -- 承認（admin_approve_shop の for update）とぶつける鍵。承認が先なら、替わったあとのロール（出品者）を読んで断る。
  -- 入金の確定の purchase_count の update とはぶつからない強さ（for key share）にする（上の 11 の説明）
  select * into v_me from public.profiles where id = p_buyer for key share;
  if not found or v_me.status <> 'active' or v_me.role <> 'buyer' or v_me.kyc_status <> 'approved' then
    raise exception 'pantia:not_allowed' using errcode = '42501';
  end if;
  if p_method is null or p_method not in ('card', 'paypay', 'bank', 'transfer', 'mock') then
    raise exception 'pantia:bad_method' using errcode = '22023';
  end if;
  if p_method = 'transfer' and not v_set.transfer_enabled then
    raise exception 'pantia:bad_method' using errcode = '22023';
  end if;
  if jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) not between 1 and 10 then
    raise exception 'pantia:bad_items' using errcode = '22023';
  end if;
  -- 支払い待ちを溜めて1点物を押さえ続ける使い方を止める
  if (select count(distinct o.group_id) from public.orders o where o.buyer_id = p_buyer and o.status = 'pending') >= 3 then
    raise exception 'pantia:too_many_pending';
  end if;
  if jsonb_typeof(p_address) <> 'object' or v_deliv not in ('home', 'post_office') then
    raise exception 'pantia:bad_address' using errcode = '22023';
  end if;
  -- 自宅などに届けるときは電話番号が要る（今までどおり）。郵便局留めは任意で、入れたら形を確かめる。
  -- 郵便局名は「〇〇郵便局」の形・30字まで（郵便局留めのときだけ）
  if char_length(v_name) not between 1 and 30 or v_postal !~ '^[0-9]{3}-?[0-9]{4}$' or char_length(v_pref) not between 2 and 4
     or char_length(v_addr1) not between 1 and 100 or char_length(v_addr2) > 100
     or (v_phone !~ '^0[0-9]{9,10}$' and not (v_deliv = 'post_office' and v_phone = ''))
     or (v_name || v_pref || v_addr1 || v_addr2 || v_office) ~ '[[:cntrl:]]'
     or (v_deliv = 'home' and v_office <> '')
     or (v_deliv = 'post_office' and (char_length(v_office) not between 4 and 30 or v_office !~ '郵便局$')) then
    raise exception 'pantia:bad_address' using errcode = '22023';
  end if;
  if v_postal !~ '-' then
    v_postal := substr(v_postal, 1, 3) || '-' || substr(v_postal, 4);
  end if;
  v_expires := now() + case when p_method in ('bank', 'transfer') then interval '72 hours' else interval '30 minutes' end;

  -- 1回目: 商品を確かめて値段を出し、箱に分ける
  for v_item in select value from jsonb_array_elements(p_items) loop
    if coalesce(v_item ->> 'listing_id', '') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
      raise exception 'pantia:bad_items' using errcode = '22023';
    end if;
    -- 配送方法は文字か、送らない（前の画面）か
    if coalesce(jsonb_typeof(v_item -> 'ship'), 'null') not in ('string', 'null') then
      raise exception 'pantia:bad_ship' using errcode = '22023';
    end if;
    -- 画面に出した箱の送料は 0 以上の整数か、送らない（前の画面）か（0035）
    v_shown := case when coalesce(jsonb_typeof(v_item -> 'ship_fee'), 'null') = 'null' then 'null'::jsonb else v_item -> 'ship_fee' end;
    if v_shown <> 'null'::jsonb and (jsonb_typeof(v_shown) <> 'number' or v_shown::text !~ '^[0-9]{1,6}$') then
      raise exception 'pantia:bad_ship' using errcode = '22023';
    end if;
    -- 画面に出した箱の区分と、お支払い合計（0035。送らない前の画面は null）
    v_cls := case when coalesce(jsonb_typeof(v_item -> 'proxy'), 'null') = 'null' then 'null'::jsonb else v_item -> 'proxy' end;
    if v_cls <> 'null'::jsonb and coalesce(v_cls #>> '{}', '') not in ('none', 'buyer', 'seller') then
      raise exception 'pantia:bad_ship' using errcode = '22023';
    end if;
    if v_n = 0 then
      v_expect := case when coalesce(jsonb_typeof(v_item -> 'shown_total'), 'null') = 'null' then 'null'::jsonb else v_item -> 'shown_total' end;
      if v_expect <> 'null'::jsonb and (jsonb_typeof(v_expect) <> 'number' or v_expect::text !~ '^[0-9]{1,8}$') then
        raise exception 'pantia:bad_ship' using errcode = '22023';
      end if;
    elsif coalesce(v_item -> 'shown_total', 'null'::jsonb) <> v_expect then
      raise exception 'pantia:bad_ship' using errcode = '22023';
    end if;
    select * into v_l from public.listings where id = (v_item ->> 'listing_id')::uuid for update;
    if not found or v_l.status <> 'published' or v_l.seller_id = p_buyer
       or not public.seller_is_public(v_l.seller_id) or public.blocked_between(p_buyer, v_l.seller_id)
       or (v_l.followers_only and not exists (select 1 from public.follows f where f.follower_id = p_buyer and f.seller_id = v_l.seller_id)) then
      raise exception 'pantia:unavailable';
    end if;
    -- リクエスト専用: 出品者がメッセージで返事をしてから買える
    if v_l.request_only and not exists (
      select 1 from public.messages m join public.threads t on t.id = m.thread_id
      where t.seller_id = v_l.seller_id and t.buyer_id = p_buyer and m.sender_id = v_l.seller_id and m.status = 'visible'
    ) then
      raise exception 'pantia:request_only';
    end if;
    -- 「代理配送のみ」の商品は、ここで代理配送になる（listing_quote。0035）
    v_q := public.listing_quote(v_l, v_item -> 'options', v_set.video_fee, v_set.extend_fee_per_day, v_set.anonymous_fee);
    -- 「代理配送で送る」の商品は、商品の値段だけで、今の率と代理配送料でも入金額が 0 以上のときだけ買える（listing_quote の proxy_ok・
    -- 出品の trigger と同じ。有料のオプションや同じ箱のほかの商品では救わない）。止めるときは、その商品の名前を detail で返す
    -- （同じ箱では箱の料金を小計の大きい物に付けるので、前はその物の名前を返し、外す物を取り違えた。7回目の再点検 P2）
    if (v_q ->> 'anonymous_by') = 'seller'
       and not public.proxy_price_ok(v_l.price, public.seller_fee_rate(v_l.seller_id), v_set.anonymous_fee) then
      raise exception 'pantia:proxy_net' using errcode = '22023', detail = coalesce(v_l.title, '');
    end if;
    v_ship := v_item ->> 'ship';
    v_n := v_n + 1;
    v_sub := (v_q ->> 'subtotal')::integer;
    v_k := v_l.seller_id::text || ':' || ((v_q ->> 'anonymous')::boolean)::text;
    if v_boxes ? v_k then
      -- 同じ箱の物は同じ配送方法・同じ送料の見せ方・同じ区分の見せ方
      if (v_boxes -> v_k ->> 'ship') is distinct from v_ship or (v_boxes -> v_k -> 'ship_fee') <> v_shown
         or (v_boxes -> v_k -> 'proxy') <> v_cls then
        raise exception 'pantia:bad_ship' using errcode = '22023';
      end if;
      -- 出品者が「代理配送で送る」を選んだ商品が1つでもあれば、その箱は出品者の負担
      if (v_q ->> 'anonymous_by') = 'seller' then
        v_boxes := jsonb_set(v_boxes, array[v_k, 'by'], '"seller"'::jsonb);
        -- 出品者の負担の商品の名前（下の入金額の確かめで止めたときに返す）
        if not (v_boxes -> v_k ? 'stitle') then
          v_boxes := jsonb_set(v_boxes, array[v_k, 'stitle'], to_jsonb(coalesce(v_l.title, '')));
        end if;
      end if;
      if v_sub > (v_boxes -> v_k ->> 'max_sub')::integer then
        v_boxes := jsonb_set(jsonb_set(v_boxes, array[v_k, 'max_i'], to_jsonb(v_n)), array[v_k, 'max_sub'], to_jsonb(v_sub));
      end if;
    else
      v_boxes := v_boxes || jsonb_build_object(v_k, jsonb_build_object(
        'id', gen_random_uuid(), 'ship', v_ship, 'ship_fee', v_shown, 'proxy', v_cls,
        'anon', (v_q ->> 'anonymous')::boolean, 'by', v_q -> 'anonymous_by',
        'first', v_n, 'max_i', v_n, 'max_sub', v_sub)
        || case when (v_q ->> 'anonymous_by') = 'seller' then jsonb_build_object('stitle', coalesce(v_l.title, '')) else '{}'::jsonb end);
    end if;
    v_ls := array_append(v_ls, v_l);
    v_qs := array_append(v_qs, v_q);
    v_ships := array_append(v_ships, v_ship);
    v_keys := array_append(v_keys, v_k);
  end loop;

  -- 箱ごとの配送方法の決まり（public.ship_method_allowed の1か所）と、画面に出した区分と送料（0035）
  for v_r in select key, value from jsonb_each(v_boxes) loop
    -- 区分が先（出品者が「代理配送で送る」を替えると、送料が同じでも届け方と負担が変わる）
    if (v_r.value -> 'proxy') <> 'null'::jsonb
       and (v_r.value ->> 'proxy') <> (case when (v_r.value ->> 'anon')::boolean then coalesce(v_r.value ->> 'by', 'buyer') else 'none' end) then
      raise exception 'pantia:ship_changed' using errcode = '22023';
    end if;
    if not coalesce(public.ship_method_allowed(v_r.value ->> 'ship', v_deliv = 'post_office',
                                                (v_r.value ->> 'anon')::boolean, false), false) then
      raise exception 'pantia:bad_ship' using errcode = '22023';
    end if;
    v_sfee := public.ship_box_fee(v_r.value ->> 'ship', (v_r.value ->> 'anon')::boolean, v_r.value ->> 'by');
    if (v_r.value -> 'ship_fee') = 'null'::jsonb then
      -- 前の画面は代理配送の送料を1枚分で見せていた。2枚分を取らないよう、その箱は受けない
      if (v_r.value ->> 'anon')::boolean and v_sfee > 0 then
        raise exception 'pantia:bad_ship' using errcode = '22023';
      end if;
    elsif (v_r.value ->> 'ship_fee')::integer <> v_sfee then
      raise exception 'pantia:ship_fee_changed' using errcode = '22023';
    end if;
  end loop;

  -- 2回目: 注文を作る。箱の料金（送料・運営の分・代理配送料・出品者の負担）は箱の1件にだけ付ける（0030・0032・0035）
  for i in 1 .. coalesce(array_length(v_ls, 1), 0) loop
    v_l := v_ls[i];
    v_q := v_qs[i];
    v_k := v_keys[i];
    v_box := v_boxes -> v_k;
    v_ship := v_ships[i];
    v_by := v_box ->> 'by';
    v_carry := case when v_by = 'seller' then (v_box ->> 'max_i')::integer else (v_box ->> 'first')::integer end;
    if i <> v_carry then
      v_sfee := 0;
      v_sop := 0;
      v_afee := 0;
      v_chg := 0;
    else
      v_sfee := public.ship_box_fee(v_ship, (v_box ->> 'anon')::boolean, v_by);
      v_sop := public.ship_operator_fee(v_ship, (v_box ->> 'anon')::boolean, v_by);
      -- 代理配送料: 購入者の負担なら購入者の決済に、出品者の負担なら出品者の負担（seller_charge）に入れる
      v_afee := case when (v_box ->> 'anon')::boolean and coalesce(v_by, 'buyer') = 'buyer' then v_set.anonymous_fee else 0 end;
      v_chg := public.ship_seller_charge(v_ship, (v_box ->> 'anon')::boolean, v_by, v_set.anonymous_fee);
    end if;
    v_sub := (v_q ->> 'subtotal')::integer;
    -- 手数料は出品者ごとの率（0034）。売上は送料のうち出品者の分を足し、出品者の負担を引く（代理配送料と運営の分の送料は入れない）
    v_rate := public.seller_fee_rate(v_l.seller_id);
    v_money := public.order_money(v_sub, v_sfee - v_sop, v_rate, public.shipping_fee_to());
    v_net := (v_money ->> 'seller_net')::integer - v_chg;
    if v_net < 0 then
      -- 上の商品ごとの確かめを通れば、ここには来ない（箱の料金を付ける物は、同じ箱の出品者の負担の商品より小計が大きい）。
      -- 来たときは、箱の出品者の負担の商品の名前を返す（箱の料金を付けた物ではない。7回目の再点検 P2）
      raise exception 'pantia:proxy_net' using errcode = '22023', detail = coalesce(v_box ->> 'stitle', v_l.title, '');
    end if;
    begin
      insert into public.orders (
        group_id, buyer_id, seller_id, listing_id, title, category, image_path, base_price, worn_days, worn_surcharge,
        options, video_fee, anonymous_fee, extras_fee, subtotal, total, fee_rate, fee, seller_net, anonymous, single_stock,
        payment_method, expires_at, delivery, shipment_id, ship_method, shipping_fee, shipping_fee_to, shipping_fee_operator,
        anonymous_by, seller_charge
      ) values (
        v_group, p_buyer, v_l.seller_id, v_l.id, v_l.title, v_l.category, v_l.image_paths[1], v_l.price,
        (v_q ->> 'worn_days')::smallint, (v_q ->> 'worn_surcharge')::integer,
        jsonb_build_object('worn_days', v_q -> 'worn_days', 'photo', v_q -> 'photo', 'letter', v_q -> 'letter',
                           'anonymous', v_q -> 'anonymous', 'video', v_q -> 'video', 'extras', v_q -> 'extras'),
        (v_q ->> 'video_fee')::integer, v_afee, (v_q ->> 'extras_fee')::integer,
        v_sub, v_sub + v_afee + v_sfee,
        v_rate, (v_money ->> 'fee')::integer, v_net,
        (v_q ->> 'anonymous')::boolean, v_l.stock_mode = 'single',
        p_method, v_expires, v_deliv, (v_box ->> 'id')::uuid, v_ship, v_sfee, public.shipping_fee_to(), v_sop,
        case when (v_q ->> 'anonymous')::boolean then coalesce(v_by, 'buyer') end, v_chg
      ) returning id, order_no into v_order, v_no;
    exception when unique_violation then
      raise exception 'pantia:reserved';
    end;
    insert into public.order_addresses (order_id, buyer_id, name, postal, prefecture, address1, address2, phone, delivery, post_office)
    values (v_order, p_buyer, v_name, v_postal, v_pref, v_addr1, v_addr2, v_phone, v_deliv, v_office);
    -- 振込の注文は、入金を確かめるまで売手に何も届かなかった（0026）。注文が入った時点で知らせ、発送はまだと書く。
    -- リンクはその注文のページ（0028。0026 は商品ページで、選ばれたオプションも合計も見えなかった）。
    -- 売手も入金前の注文ページを開け、オプション・金額の内訳・売上になる額が見える（発送の操作とお届け先は入金のあと）
    if p_method = 'transfer' then
      perform public.notify(v_l.seller_id, 'order', '新しい注文が入りました（入金待ち）',
        '注文 #' || v_no || '　' || v_l.title || '。入金の確認が済むまで発送しないでください。確認できたらお知らせします。',
        '/orders/' || v_order::text);
    end if;
    v_total := v_total + v_sub + v_afee + v_sfee;
    v_ids := v_ids || v_order;
  end loop;

  -- 画面に出したお支払い合計と違えば止める（値段・設定・箱の分け方が画面を開いたあとに変わった。作った注文は戻る）
  if v_expect <> 'null'::jsonb and (v_expect #>> '{}')::integer <> v_total then
    raise exception 'pantia:total_changed' using errcode = '22023';
  end if;

  if p_method = 'transfer' then
    -- 振込名義の番号（I と O は数字と見間違えるので使わない）。重なったら作り直す
    for v_try in 1..20 loop
      v_code := substr('ABCDEFGHJKLMNPQRSTUVWXYZ', 1 + floor(random() * 24)::integer, 1)
                || lpad(floor(random() * 100000)::integer::text, 5, '0');
      begin
        insert into public.bank_transfers (group_id, code, buyer_id, amount) values (v_group, v_code, p_buyer, v_total);
        exit;
      exception when unique_violation then
        v_code := null;
      end;
    end loop;
    if v_code is null then
      raise exception 'pantia:busy';
    end if;
    update public.orders set payment_ref = 'transfer:' || v_code where group_id = v_group;
    perform public.notify(p_buyer, 'order',
      'お振込のご案内（' || to_char(v_expires at time zone 'Asia/Tokyo', 'MM/DD HH24:MI') || ' まで）',
      -- 振込先は1行ずつ（0026。1行に続けると読みにくいと言われた）。本文は300字まで（最長の振込先でも収まる）
      left('金額：' || to_char(v_total, 'FM999,999,999') || '円' || chr(10)
      || '振込名義：' || v_code || '＋お名前（例：' || v_code || ' ヤマダタロウ）' || chr(10) || chr(10)
      || '▼振込先' || chr(10)
      || '銀行名：' || v_set.transfer_bank || chr(10)
      || '支店名：' || v_set.transfer_branch || chr(10)
      || '口座の種類：' || case v_set.transfer_type when 'checking' then '当座' else '普通' end || chr(10)
      || '口座番号：' || v_set.transfer_number || chr(10)
      || '口座名義：' || v_set.transfer_holder || chr(10) || chr(10)
      || '期限までにお振込が確認できないと、注文は取り消されます。', 300),
      '/checkout/transfer?group=' || v_group::text);
  end if;

  return jsonb_build_object('group_id', v_group, 'total', v_total, 'order_ids', to_jsonb(v_ids), 'expires_at', v_expires,
                            'transfer_code', v_code);
end;
$$;
revoke all on function public.create_checkout(uuid, jsonb, text, jsonb) from public, anon, authenticated;
grant execute on function public.create_checkout(uuid, jsonb, text, jsonb) to service_role;
