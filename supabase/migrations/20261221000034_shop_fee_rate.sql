-- =============================================================================
-- 0034 shop fee rate — 「店舗」の出品者だけ、販売手数料の率を替える（2026-12-21）
-- -----------------------------------------------------------------------------
-- 先方の配送仕様書（2026-12-21）:
--   02 先行10社の店舗の販売手数料は、商品代金の 10%（4,000円の商品なら 400円）
--   03 個人登録の販売手数料は、商品代金の 15%（4,000円の商品なら 600円）
--   販売手数料は商品代金だけにかかる（送料・代理配送料にはかからない。式は 0035 で create_checkout・order_money に入れる）
--
-- 決まり
--   ・profiles.is_shop（既定 false）。店舗かどうかの印
--       - 本人は書けない。列の権限（update・insert）を画面の利用者に渡さない（0002 と同じ守り）
--       - それでも、列の権限をうっかり渡したときのために trigger profiles_guard_shop が止める（守りの二重。28 §A）
--         trigger の関数は security definer にしない（is_end_user() が definer の中では常に false になるため。0002 の注意）
--       - 画面の利用者には select の権限も渡さない（ほかの人が店舗かは見せない）。本人は my_profile() で読む
--       - 替えるのは管理者だけ: admin_set_shop(p_admin, p_user, p_is_shop, p_from, p_to)。service_role だけが呼べ、
--         p_from・p_to は確認の窓に出した「替わる前の率」と「替わったあとの率」。site_settings を押さえて今の本人の率・替わったあとの率と比べ、
--         どちらかが違えば pantia:fee_rate_changed で断る（窓を開いたあとでほかの管理者が率を変えたら、確かめていない引き上げ・引き下げを
--         しない・記録にも残さない。PR #43 の再点検 3・4回目の点検）。
--         assert_admin で管理者を確かめ直し、監査ログ user.shop_on / user.shop_off に残す（率も一緒に）
--         自分自身は替えない（自分の手数料を下げさせない）・退会済みは替えない・店舗にできるのは出品者だけ・
--         今と同じ値にはしない（bad_state。画面を読み込み直してもらう）
--   ・site_settings.shop_fee_rate（既定 0.100）。fee_rate と同じ形（numeric(4,3)・0 以上 0.5 未満）。誰でも読める（fee_rate と同じ）
--       変えるのは admin_update_settings だけ（0021 の定義に shop_fee_rate を1つ足した）
--   ・admin_update_settings の振込先は一組（PR #43 の点検 Codex P1）
--       画面は変えた項目だけを送る（P2 の直し）ので、そのままだと古い画面から口座番号だけ直すと、ほかの管理者が替えた銀行・支店と混ざる。
--       振込先（transfer_bank・transfer_branch・transfer_type・transfer_number・transfer_holder）は、どれかを送るなら5つ全部と、
--       画面を開いたときの振込先と受付の状態 transfer_expected（同じ5つの文字と transfer_enabled の真偽）を一緒に送る（足りなければ bad_request）。
--       受付をオンにする（transfer_enabled = true）ときも transfer_expected が要る（再点検 P2。確かめていない振込先で受付を始めない）。
--       transfer_expected があれば、行を for update で押さえてから今の振込先・受付の状態と比べ、違えば pantia:settings_conflict で断る
--       （再点検 P1: 受付オフのつもりで直した口座が、ほかの管理者が受付をオンにしたあとでそのまま購入者に出ないように）。
--       transfer_expected は監査ログに残さない（開いたときの口座番号が入っている）
--   ・seller_fee_rate(p_seller) は、店舗なら shop_fee_rate、ほかは fee_rate を返す（知らない id も fee_rate）
--       create_checkout などの security definer の関数の中から呼ぶ前提。画面（public・anon・authenticated）からは呼べない
--   ・前の注文の fee_rate・fee は書き換えない（注文は、買われたときの率を持っている）
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. 列
-- -----------------------------------------------------------------------------
alter table public.profiles add column is_shop boolean not null default false;
-- 画面の利用者には列の権限を渡さない（0002 の revoke all のあと、列ごとに渡した物に is_shop は入らない）
revoke insert (is_shop), update (is_shop), select (is_shop) on public.profiles from anon, authenticated;

alter table public.site_settings
  add column shop_fee_rate numeric(4, 3) not null default 0.100
    constraint site_settings_shop_fee_rate_check check (shop_fee_rate >= 0 and shop_fee_rate < 0.5);
grant select (shop_fee_rate) on public.site_settings to anon, authenticated;

-- -----------------------------------------------------------------------------
-- 2. 本人は店舗の印を書けない（列の権限に加えて trigger で止める）
-- -----------------------------------------------------------------------------
create or replace function public.profiles_guard_shop()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if public.is_end_user()
     and ((tg_op = 'INSERT' and new.is_shop) or (tg_op = 'UPDATE' and new.is_shop is distinct from old.is_shop)) then
    raise exception 'pantia:shop_admin_only' using errcode = '42501';
  end if;
  return new;
end;
$$;
revoke all on function public.profiles_guard_shop() from public, anon, authenticated;
drop trigger if exists profiles_guard_shop on public.profiles;
create trigger profiles_guard_shop
  before insert or update on public.profiles
  for each row execute function public.profiles_guard_shop();

-- -----------------------------------------------------------------------------
-- 3. 出品者ごとの販売手数料の率
-- -----------------------------------------------------------------------------
create or replace function public.seller_fee_rate(p_seller uuid)
returns numeric
language sql
stable
set search_path = ''
as $$
  select case when coalesce((select p.is_shop from public.profiles p where p.id = p_seller), false)
              then s.shop_fee_rate else s.fee_rate end
  from public.site_settings s
  where s.id;
$$;
revoke all on function public.seller_fee_rate(uuid) from public, anon, authenticated;
grant execute on function public.seller_fee_rate(uuid) to service_role;

-- -----------------------------------------------------------------------------
-- 4. 管理画面: 店舗の印を付ける・外す
-- -----------------------------------------------------------------------------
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

-- -----------------------------------------------------------------------------
-- 5. 管理画面: サイト設定に shop_fee_rate を足す（0021 の定義に1つ足した）。振込先は一組で、開いたときの振込先・受付の状態と比べる（PR #43 の点検 P1・再点検 P1・P2）
-- -----------------------------------------------------------------------------
create or replace function public.admin_update_settings(p_admin uuid, p_patch jsonb)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_key   text;
  v_cur   public.site_settings;
  v_log   jsonb;
  v_words text[];
  -- 振込先の一組（PR #43 の点検 P1）
  v_acct  constant text[] := array['transfer_bank', 'transfer_branch', 'transfer_type', 'transfer_number', 'transfer_holder'];
  v_exp   jsonb;
begin
  perform public.assert_admin(p_admin);
  if jsonb_typeof(p_patch) <> 'object' then
    raise exception 'pantia:bad_request' using errcode = '22023';
  end if;
  for v_key in select jsonb_object_keys(p_patch) loop
    if v_key not in ('fee_rate', 'shop_fee_rate', 'anonymous_fee', 'min_payout', 'payout_fee', 'auto_complete_days', 'video_fee', 'extend_fee_per_day',
                     'registration_open', 'maintenance', 'notice', 'mail_order', 'mail_kyc', 'mail_payout', 'mod_spam_filter', 'show_presence',
                     'forwarding_address', 'transfer_enabled', 'transfer_bank', 'transfer_branch', 'transfer_type',
                     'transfer_number', 'transfer_holder', 'transfer_expected', 'banned_words') then
      raise exception 'pantia:bad_request' using errcode = '22023';
    end if;
  end loop;
  -- 振込先はどれかを送るなら5つ全部と、開いたときの振込先を一緒に（項目ごとに送ると、ほかの管理者の振込先と混ざる）
  if p_patch ?| v_acct and not (p_patch ?& v_acct and p_patch ? 'transfer_expected') then
    raise exception 'pantia:bad_request' using errcode = '22023';
  end if;
  -- 5つは文字だけ（キーがあるかだけを見ると、JSON の null が通り、前の値が残って混ざる。PR #43 の再点検 4）
  if exists (select 1 from jsonb_each(p_patch) e where e.key = any (v_acct) and jsonb_typeof(e.value) <> 'string') then
    raise exception 'pantia:bad_request' using errcode = '22023';
  end if;
  -- 受付をオンにするときも、開いたときの振込先が要る（オフにするだけなら要らない）
  if coalesce((p_patch ->> 'transfer_enabled')::boolean, false) and not p_patch ? 'transfer_expected' then
    raise exception 'pantia:bad_request' using errcode = '22023';
  end if;
  -- 開いたときの振込先は、5つの項目の文字と受付の状態（transfer_enabled）の真偽だけ（ほかの項目・違う形の値は断る）
  if p_patch ? 'transfer_expected' then
    v_exp := p_patch -> 'transfer_expected';
    if jsonb_typeof(v_exp) <> 'object'
       or not (v_exp ?& v_acct)
       or jsonb_typeof(v_exp -> 'transfer_enabled') is distinct from 'boolean'
       or exists (select 1 from jsonb_each(v_exp) e
                  where e.key <> 'transfer_enabled' and (e.key <> all (v_acct) or jsonb_typeof(e.value) <> 'string')) then
      raise exception 'pantia:bad_request' using errcode = '22023';
    end if;
  end if;
  if p_patch ? 'banned_words' then
    if jsonb_typeof(p_patch -> 'banned_words') <> 'array'
       or exists (select 1 from jsonb_array_elements(p_patch -> 'banned_words') e where jsonb_typeof(e) <> 'string') then
      raise exception 'pantia:bad_request' using errcode = '22023';
    end if;
    v_words := array(select e.v from jsonb_array_elements_text(p_patch -> 'banned_words') with ordinality as e(v, i) order by e.i);
  end if;
  select * into v_cur from public.site_settings where id for update;
  -- 開いたあとで、ほかの管理者が振込先か受付の状態を変えていたら断る（画面を読み込み直してもらう）
  if v_exp is not null
     and ((v_exp ->> 'transfer_enabled')::boolean, v_exp ->> 'transfer_bank', v_exp ->> 'transfer_branch', v_exp ->> 'transfer_type',
          v_exp ->> 'transfer_number', v_exp ->> 'transfer_holder')
         is distinct from (v_cur.transfer_enabled, v_cur.transfer_bank, v_cur.transfer_branch, v_cur.transfer_type,
                           v_cur.transfer_number, v_cur.transfer_holder) then
    raise exception 'pantia:settings_conflict';
  end if;
  -- 受付をオンにするなら振込先が全部そろっていること（制約の 23514 より先に、わかる文で止める）
  if coalesce((p_patch ->> 'transfer_enabled')::boolean, v_cur.transfer_enabled)
     and (coalesce(p_patch ->> 'transfer_bank', v_cur.transfer_bank) = ''
          or coalesce(p_patch ->> 'transfer_branch', v_cur.transfer_branch) = ''
          or coalesce(p_patch ->> 'transfer_number', v_cur.transfer_number) = ''
          or coalesce(p_patch ->> 'transfer_holder', v_cur.transfer_holder) = '') then
    raise exception 'pantia:transfer_incomplete' using errcode = '22023';
  end if;
  update public.site_settings s set
    fee_rate           = coalesce((p_patch ->> 'fee_rate')::numeric, s.fee_rate),
    shop_fee_rate      = coalesce((p_patch ->> 'shop_fee_rate')::numeric, s.shop_fee_rate),
    anonymous_fee      = coalesce((p_patch ->> 'anonymous_fee')::integer, s.anonymous_fee),
    min_payout         = coalesce((p_patch ->> 'min_payout')::integer, s.min_payout),
    payout_fee         = coalesce((p_patch ->> 'payout_fee')::integer, s.payout_fee),
    auto_complete_days = coalesce((p_patch ->> 'auto_complete_days')::integer, s.auto_complete_days),
    video_fee          = coalesce((p_patch ->> 'video_fee')::integer, s.video_fee),
    extend_fee_per_day = coalesce((p_patch ->> 'extend_fee_per_day')::integer, s.extend_fee_per_day),
    registration_open  = coalesce((p_patch ->> 'registration_open')::boolean, s.registration_open),
    maintenance        = coalesce((p_patch ->> 'maintenance')::boolean, s.maintenance),
    notice             = coalesce(p_patch ->> 'notice', s.notice),
    mail_order         = coalesce((p_patch ->> 'mail_order')::boolean, s.mail_order),
    mail_kyc           = coalesce((p_patch ->> 'mail_kyc')::boolean, s.mail_kyc),
    mail_payout        = coalesce((p_patch ->> 'mail_payout')::boolean, s.mail_payout),
    mod_spam_filter    = coalesce((p_patch ->> 'mod_spam_filter')::boolean, s.mod_spam_filter),
    show_presence      = coalesce((p_patch ->> 'show_presence')::boolean, s.show_presence),
    forwarding_address = coalesce(p_patch ->> 'forwarding_address', s.forwarding_address),
    transfer_enabled   = coalesce((p_patch ->> 'transfer_enabled')::boolean, s.transfer_enabled),
    transfer_bank      = coalesce(p_patch ->> 'transfer_bank', s.transfer_bank),
    transfer_branch    = coalesce(p_patch ->> 'transfer_branch', s.transfer_branch),
    transfer_type      = coalesce(p_patch ->> 'transfer_type', s.transfer_type),
    transfer_number    = coalesce(p_patch ->> 'transfer_number', s.transfer_number),
    transfer_holder    = coalesce(p_patch ->> 'transfer_holder', s.transfer_holder),
    banned_words       = coalesce(v_words, s.banned_words),
    updated_by         = p_admin
  where s.id;
  v_log := p_patch - 'transfer_number' - 'transfer_expected' - 'banned_words';
  if p_patch ? 'transfer_number' then
    -- 振込先は5つまとめて届くので、番号を変えたか（changed）・前のままか（same）だけを残す
    v_log := v_log || jsonb_build_object('transfer_number',
      case when (p_patch ->> 'transfer_number') is distinct from v_cur.transfer_number then 'changed' else 'same' end);
  end if;
  if p_patch ? 'banned_words' then
    v_log := v_log || jsonb_build_object('banned_words', cardinality(v_words));
  end if;
  perform public.audit(p_admin, 'settings.update', 'settings', 'site', v_log);
end;
$$;
revoke all on function public.admin_update_settings(uuid, jsonb) from public, anon, authenticated;
grant execute on function public.admin_update_settings(uuid, jsonb) to service_role;
