-- =============================================================================
-- 本番に migration を流した「あと」に読むだけの確認（何も変えない・行の中身は読まない。件数だけ）
--   SQL Editor は最後の結果しか見せないので、全部を1つの表で返す。NG が1つでもあればアプリを出さない。
--   このあと、ダッシュボードの Advisors → Security で ERROR が 0 件かも見る。
-- =============================================================================
with
  new_tables(name) as (values
    ('admin_users'), ('audit_logs'), ('bank_accounts'), ('blocks'), ('cart_items'), ('cron_runs'),
    ('favorites'), ('follows'), ('kyc_applications'), ('ledger_entries'), ('legacy_item_map'), ('listings'),
    ('mail_outbox'), ('messages'), ('notifications'), ('order_addresses'), ('orders'), ('payment_events'),
    ('payouts'), ('post_comments'), ('post_likes'), ('posts'), ('profiles'), ('rate_limit_hits'),
    ('reports'), ('reviews'), ('role_change_requests'), ('saved_addresses'), ('site_settings'), ('threads'),
    ('user_sanctions'),
    -- 0010 代理登録
    ('proxy_registrations'),
    -- 0011 銀行振込
    ('bank_transfers'),
    -- 0012 メッセージの同意
    ('message_consents'),
    -- 0016 手動の売り切れ
    ('listing_manual_sold'),
    -- 0017 キャラ
    ('character_accounts'),
    -- 0018 メールの文面
    ('mail_templates'),
    -- 0023 運営が会話を見る
    ('thread_view_grants'),
    -- 0027 週間ランキングの固定
    ('ranking_pins'),
    -- 0044 おすすめ
    ('recommendations'),
    -- 0039 運営あての知らせのメール
    ('admin_mail_queue')
  ),
  new_functions(name) as (values
    ('admin_cancel_order'), ('admin_dashboard'), ('admin_kyc_allow_resubmit'), ('admin_kyc_decide'), ('admin_kyc_start_review'), ('admin_ledger_adjust'),
    ('admin_moderate'), ('admin_payout_pay'), ('admin_payout_reject'), ('admin_report_update'), ('admin_role_change_decide'), ('admin_set_listing_status'),
    ('admin_set_user_status'), ('admin_update_settings'), ('admin_user_balance'), ('admin_warn_user'), ('admin_withdraw_user'), ('assert_admin'),
    ('attach_payment_ref'), ('audit'), ('auto_complete_orders'), ('blocked_between'), ('blocks_cleanup'), ('bump_listing_view'),
    ('cancel_expired_orders'), ('cancel_my_pending_group'), ('cart_items_guard'), ('claim_mail_batch'), ('cleanup_retention'), ('complete_order'),
    ('create_checkout'), ('delete_my_listing'), ('ensure_thread'), ('favorites_count'), ('file_report'), ('finish_order'),
    ('follows_count'), ('handle_new_user'), ('is_blocked_with'), ('is_end_user'), ('is_following'), ('is_verified'),
    ('kyc_apply_decision'), ('kyc_mark_purged'), ('kyc_provider_result'), ('kyc_set_provider_ref'), ('legacy_clean'), ('listing_quote'),
    ('listings_announce'), ('listings_guard'), ('looks_spammy'), ('mark_group_paid'), ('mark_refunded'), ('mark_thread_read'),
    ('migrate_legacy_data'), ('my_balance'), ('my_ledger'), ('my_profile'), ('my_threads'), ('my_unread_messages'), ('my_unread_by_owner'),
    ('notify'), ('open_thread'), ('paths_ok'), ('pin_post'), ('post_comments_after'), ('post_comments_guard'),
    ('post_likes_count'), ('post_review'), ('post_system_message'), ('posts_announce'), ('posts_guard'), ('prepare_order'),
    ('quote_listing'), ('rate_limit_take'), ('request_payout'), ('request_role_change'), ('san'), ('search_listings'),
    ('seller_can_leave'), ('seller_cancel_order'), ('seller_is_public'), ('seller_stats'), ('send_message'), ('set_thread_muted'),
    ('ship_order'), ('spam_hold'), ('submit_kyc'), ('suspend_internal'), ('toggle_message_heart'), ('touch_last_seen'),
    ('touch_updated_at'), ('trend_tags'), ('viewer_context'), ('weekly_ranking'), ('withdraw_account'), ('withdraw_internal'),
    -- 0010 代理登録
    ('admin_proxy_link_issued'), ('admin_proxy_register'), ('proxy_mark_handed_over'),
    -- 0011 銀行振込・有料オプション
    ('admin_confirm_transfer'), ('admin_mark_refunded_manual'), ('listing_reserved'), ('paid_options_ok'),
    -- 0012 禁止ワード・メッセージの同意・運営が会話を見る
    ('admin_view_thread'), ('agree_message_terms'), ('banned_word_in'), ('banned_word_key'), ('banned_words_ok'), ('withdraw_message_terms'),
    -- 0015 交渉中
    ('set_thread_negotiating'),
    -- 0016 手動の売り切れ
    ('admin_mark_sold'), ('admin_unmark_sold'), ('listings_manual_sold_cleanup'),
    -- 0017 キャラ
    ('admin_create_character_listing'), ('admin_mark_character'), ('admin_unmark_character'),
    -- 0018 メールの文面・キャラの口座・新しい注文
    ('admin_character_bank'), ('admin_new_orders'), ('admin_set_mail_template'),
    -- 0019 出品日の変更
    ('admin_set_listing_published_at'),
    -- 0020 キャラの作成
    ('admin_character_link_issued'), ('admin_create_character'), ('character_mark_password_set'),
    -- 0023 運営が会話を見る
    ('admin_list_user_threads'), ('admin_open_thread'), ('admin_view_any_thread'),
    -- 0027 週間ランキングの固定
    ('admin_pin_ranking'), ('admin_unpin_ranking'),
    -- 0044 おすすめ・運営用の並び
    ('admin_recommend'), ('admin_unrecommend'), ('weekly_ranking_rows'),
    -- 0039 運営あての知らせのメール
    ('admin_set_admin_mail_to'), ('claim_admin_mail_batch'), ('enqueue_admin_mail'), ('kyc_applications_admin_mail'),
    -- 0041 保留のメッセージの知らせ・つぶやきの URL
    ('contains_url'), ('messages_held_admin_mail'), ('posts_url_guard'),
    -- 0043 管理者が運営のキャラを代わりに操作する
    ('own_ids'), ('operated_character_ids'), ('operated_character_profile'), ('admin_create_managed_character'), ('admin_character_stats'), ('is_admin_character')
  ),
  new_buckets(id) as (values
    ('avatars'), ('chat-images'), ('kyc-documents'), ('listing-images'), ('post-images')
  ),
  missing_tables as (select name from new_tables where to_regclass('public.' || quote_ident(name)) is null),
  no_rls as (
    select c.relname::text as name from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relkind in ('r', 'p') and not c.relrowsecurity
      and c.relname in (select name from new_tables)),
  -- 前からある表で RLS が切れている物（今回の migration では触らない。記録だけ）
  old_no_rls as (
    select c.relname::text as name from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relkind in ('r', 'p') and not c.relrowsecurity
      and c.relname not in (select name from new_tables)),
  missing_functions as (
    select name from new_functions f
    where not exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                      where n.nspname = 'public' and p.proname = f.name)),
  open_definer as (
    select p.proname::text as name from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.prosecdef
      and not exists (select 1 from unnest(coalesce(p.proconfig, '{}'::text[])) c where c like 'search_path=%')),
  unvalidated as (
    select conrelid::regclass::text || '.' || conname::text as name from pg_constraint c
    join pg_namespace n on n.oid = c.connamespace
    where n.nspname = 'public' and not c.convalidated),
  missing_buckets as (select id from new_buckets b where not exists (select 1 from storage.buckets s where s.id = b.id))
select 1 as no, '新しい表が全部ある' as item,
  case when exists (select 1 from missing_tables) then 'NG' else 'OK' end as result,
  coalesce((select '無い: ' || string_agg(name, ', ' order by name) from missing_tables), '38 表') as detail
union all
select 2, '新しい表は全部 RLS が入っている',
  case when exists (select 1 from no_rls) then 'NG' else 'OK' end,
  coalesce((select string_agg(name, ', ' order by name) from no_rls), '')
union all
select 3, '関数が全部ある',
  case when exists (select 1 from missing_functions) then 'NG' else 'OK' end,
  coalesce((select '無い: ' || string_agg(name, ', ' order by name) from missing_functions), '126 個')
union all
select 4, 'SECURITY DEFINER の関数は search_path が固定',
  case when exists (select 1 from open_definer) then 'NG' else 'OK' end,
  coalesce((select string_agg(name, ', ' order by name) from open_definer), '')
union all
select 5, '未検証の制約が無い',
  case when exists (select 1 from unvalidated) then 'NG' else 'OK' end,
  coalesce((select string_agg(name, ', ' order by name) from unvalidated), '')
union all
select 6, '画像の箱が全部ある',
  case when exists (select 1 from missing_buckets) then 'NG' else 'OK' end,
  coalesce((select '無い: ' || string_agg(id, ', ' order by id) from missing_buckets), '')
union all
select 7, '会員登録の trigger（pantia_on_auth_user_created）がある',
  case when exists (select 1 from pg_trigger where tgrelid = 'auth.users'::regclass and tgname = 'pantia_on_auth_user_created') then 'OK' else 'NG' end, ''
union all
select 8, 'pg_trgm が extensions にある',
  case when exists (select 1 from pg_extension e join pg_namespace n on n.oid = e.extnamespace
                    where e.extname = 'pg_trgm' and n.nspname = 'extensions') then 'OK' else 'NG' end, ''
union all
select 9, '設定の行が1行（新規登録の受付）',
  case when (select count(*) from public.site_settings) = 1 then 'OK' else 'NG' end,
  coalesce((select 'registration_open=' || registration_open::text from public.site_settings limit 1), '行なし')
union all
select 10, '全員に profiles がある（auth.users と同じ数）',
  case when (select count(*) from auth.users) = (select count(*) from public.profiles) then 'OK' else 'NG' end,
  'auth.users=' || (select count(*) from auth.users) || ' / profiles=' || (select count(*) from public.profiles)
  || '（出品者 ' || (select count(*) from public.profiles where role = 'seller') || '）'
union all
select 11, '旧 items の引っ越し（下書きとして写す）', '記録',
  'items=' || (xpath('/row/c/text()', query_to_xml(format('select count(*) as c from %s', coalesce(to_regclass('public.items')::text, '(select 1 where false) x')), false, true, '')))[1]::text
  || ' / 写した=' || (select count(*) from public.legacy_item_map)
  || ' / 下書きの出品=' || (select count(*) from public.listings where status = 'draft')
union all
select 12, 'チャットの即時表示に載った表', '記録',
  coalesce((select string_agg(tablename::text, ', ' order by tablename) from pg_publication_tables
            where pubname = 'supabase_realtime' and schemaname = 'public'), 'なし')
union all
select 13, '旧表 sellers・items の鍵（新アプリを確かめたあと 10_lock_legacy.sql で閉じる）', '記録',
  coalesce((select string_agg(c.relname::text || ' RLS=' || case when c.relrowsecurity then 'on' else 'off' end, ', ' order by c.relname)
            from pg_class c join pg_namespace n on n.oid = c.relnamespace
            where n.nspname = 'public' and c.relname in ('sellers', 'items')), '表なし')
union all
select 14, '前からある表で RLS が切れている物（今回は触らない）', '記録',
  coalesce((select string_agg(name, ', ' order by name) from old_no_rls), 'なし')
union all
select 15, '代理で出した運営の列（kyc_applications.submitted_by）は利用者から読めない',
  case when not exists (select 1 from information_schema.columns
                        where table_schema = 'public' and table_name = 'kyc_applications' and column_name = 'submitted_by') then 'NG'
       when has_column_privilege('authenticated', 'public.kyc_applications', 'submitted_by', 'SELECT') then 'NG'
       else 'OK' end, ''
union all
select 16, '代理登録の台帳（proxy_registrations）は関数からしか書けない',
  case when to_regclass('public.proxy_registrations') is null then 'NG'
       when has_table_privilege('service_role', 'public.proxy_registrations', 'INSERT')
         or has_table_privilege('service_role', 'public.proxy_registrations', 'UPDATE')
         or has_table_privilege('authenticated', 'public.proxy_registrations', 'SELECT')
         or has_table_privilege('anon', 'public.proxy_registrations', 'SELECT') then 'NG'
       else 'OK' end, ''
union all
select 17, '振込先の口座の列（site_settings.transfer_*）は利用者から読めない',
  case when (select count(*) from information_schema.columns
             where table_schema = 'public' and table_name = 'site_settings' and column_name like 'transfer\_%') <> 6 then 'NG'
       when exists (select 1 from information_schema.columns c, unnest(array['anon', 'authenticated']) r
                    where c.table_schema = 'public' and c.table_name = 'site_settings' and c.column_name like 'transfer\_%'
                      and has_column_privilege(r, 'public.site_settings', c.column_name, 'SELECT')) then 'NG'
       else 'OK' end, ''
union all
select 18, '振込の台帳（bank_transfers）は関数からしか書けず、運営の列は購入者から読めない',
  case when to_regclass('public.bank_transfers') is null then 'NG'
       when has_table_privilege('service_role', 'public.bank_transfers', 'INSERT')
         or has_table_privilege('service_role', 'public.bank_transfers', 'UPDATE')
         or has_table_privilege('service_role', 'public.bank_transfers', 'DELETE')
         or has_table_privilege('anon', 'public.bank_transfers', 'SELECT')
         or has_table_privilege('authenticated', 'public.bank_transfers', 'SELECT')
         or has_column_privilege('authenticated', 'public.bank_transfers', 'confirmed_by', 'SELECT')
         or has_column_privilege('authenticated', 'public.bank_transfers', 'received_amount', 'SELECT') then 'NG'
       else 'OK' end, ''
union all
select 19, '振込の受付（社長が /admin/settings で口座を入れてオンにする）', '記録',
  coalesce((select 'transfer_enabled=' || transfer_enabled::text from public.site_settings limit 1), '行なし')
union all
select 20, '禁止ワードの列（site_settings.banned_words）は利用者から読めない',
  case when not exists (select 1 from information_schema.columns
                        where table_schema = 'public' and table_name = 'site_settings' and column_name = 'banned_words') then 'NG'
       when has_column_privilege('anon', 'public.site_settings', 'banned_words', 'SELECT')
         or has_column_privilege('authenticated', 'public.site_settings', 'banned_words', 'SELECT') then 'NG'
       else 'OK' end, ''
union all
select 21, 'メッセージの同意（message_consents）は関数からしか書けない',
  case when to_regclass('public.message_consents') is null then 'NG'
       when has_table_privilege('service_role', 'public.message_consents', 'INSERT')
         or has_table_privilege('service_role', 'public.message_consents', 'UPDATE')
         or has_table_privilege('service_role', 'public.message_consents', 'DELETE')
         or has_table_privilege('authenticated', 'public.message_consents', 'INSERT')
         or has_table_privilege('authenticated', 'public.message_consents', 'UPDATE')
         or has_table_privilege('authenticated', 'public.message_consents', 'DELETE')
         or has_table_privilege('anon', 'public.message_consents', 'SELECT') then 'NG'
       else 'OK' end, ''
union all
select 22, '代理で本人確認を出す関数（admin_proxy_submit_kyc）は消した（0013）',
  case when exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                    where n.nspname = 'public' and p.proname = 'admin_proxy_submit_kyc') then 'NG' else 'OK' end, ''
union all
select 23, '代理登録した人で、本人確認が未提出のまま残っている人（0013 で確認済みにした。利用中のみ）', '記録',
  (select count(*)::text from public.proxy_registrations r join public.profiles p on p.id = r.user_id
   where p.status = 'active' and p.kyc_status = 'unsubmitted') || ' 人'
union all
select 24, '手動の売り切れの印（listing_manual_sold）は関数からしか書けず、利用者から読めない',
  case when to_regclass('public.listing_manual_sold') is null then 'NG'
       when has_table_privilege('service_role', 'public.listing_manual_sold', 'INSERT')
         or has_table_privilege('service_role', 'public.listing_manual_sold', 'UPDATE')
         or has_table_privilege('service_role', 'public.listing_manual_sold', 'DELETE')
         or has_table_privilege('anon', 'public.listing_manual_sold', 'SELECT')
         or has_table_privilege('authenticated', 'public.listing_manual_sold', 'SELECT') then 'NG'
       when not exists (select 1 from pg_trigger where tgname = 'listings_manual_sold_cleanup'
                          and tgrelid = 'public.listings'::regclass) then 'NG'
       else 'OK' end, ''
union all
select 25, 'キャラの印（character_accounts）は関数からしか書けず、利用者から読めない',
  case when to_regclass('public.character_accounts') is null then 'NG'
       when has_table_privilege('service_role', 'public.character_accounts', 'INSERT')
         or has_table_privilege('service_role', 'public.character_accounts', 'UPDATE')
         or has_table_privilege('service_role', 'public.character_accounts', 'DELETE')
         or has_table_privilege('anon', 'public.character_accounts', 'SELECT')
         or has_table_privilege('authenticated', 'public.character_accounts', 'SELECT') then 'NG'
       else 'OK' end, ''
union all
select 26, 'メールの文面（mail_templates）は関数からしか書けず、利用者から読めない',
  case when to_regclass('public.mail_templates') is null then 'NG'
       when has_table_privilege('service_role', 'public.mail_templates', 'INSERT')
         or has_table_privilege('service_role', 'public.mail_templates', 'UPDATE')
         or has_table_privilege('service_role', 'public.mail_templates', 'DELETE')
         or not has_table_privilege('service_role', 'public.mail_templates', 'SELECT')
         or has_table_privilege('anon', 'public.mail_templates', 'SELECT')
         or has_table_privilege('authenticated', 'public.mail_templates', 'SELECT') then 'NG'
       else 'OK' end, ''
union all
select 27, '会話を開く券（thread_view_grants）は関数からしか読み書きできない（0023）',
  case when to_regclass('public.thread_view_grants') is null then 'NG'
       when has_table_privilege('service_role', 'public.thread_view_grants', 'SELECT')
         or has_table_privilege('service_role', 'public.thread_view_grants', 'INSERT')
         or has_table_privilege('service_role', 'public.thread_view_grants', 'UPDATE')
         or has_table_privilege('service_role', 'public.thread_view_grants', 'DELETE')
         or has_table_privilege('authenticated', 'public.thread_view_grants', 'SELECT')
         or has_table_privilege('authenticated', 'public.thread_view_grants', 'INSERT')
         or has_table_privilege('anon', 'public.thread_view_grants', 'SELECT')
         or has_table_privilege('anon', 'public.thread_view_grants', 'INSERT') then 'NG'
       else 'OK' end, ''
union all
select 28, 'メッセージの同意の版の既定が 2（0023。版1の人は次に送る前に同意し直す）',
  case when (select column_default from information_schema.columns
             where table_schema = 'public' and table_name = 'message_consents' and column_name = 'version') = '2'
       then 'OK' else 'NG' end,
  '版1のまま: ' || (select count(*) from public.message_consents where version < 2) || ' 人'
union all
select 29, 'メッセージの同意の関数が、見せた文の版を受け取る（0023。引数なしの古い形が残っていない。匿名は呼べない）',
  case when to_regprocedure('public.agree_message_terms(integer)') is null then 'NG'
       when to_regprocedure('public.agree_message_terms()') is not null then 'NG'
       when has_function_privilege('anon', 'public.agree_message_terms(integer)', 'EXECUTE') then 'NG'
       when not has_function_privilege('authenticated', 'public.agree_message_terms(integer)', 'EXECUTE') then 'NG'
       else 'OK' end, ''
union all
select 30, 'キャラにする関数が 0024 の形（代理登録の人はメモ必須・記録に from_proxy）。匿名と画面からは呼べない',
  case when to_regprocedure('public.admin_mark_character(uuid,uuid,text)') is null then 'NG'
       when (select prosrc from pg_proc where oid = to_regprocedure('public.admin_mark_character(uuid,uuid,text)')) not like '%from_proxy%' then 'NG'
       when has_function_privilege('anon', 'public.admin_mark_character(uuid,uuid,text)', 'EXECUTE')
         or has_function_privilege('authenticated', 'public.admin_mark_character(uuid,uuid,text)', 'EXECUTE') then 'NG'
       when not has_function_privilege('service_role', 'public.admin_mark_character(uuid,uuid,text)', 'EXECUTE') then 'NG'
       else 'OK' end, ''
union all
select 31, '一覧の検索が「取引中」（reserved）を返す（0025）。匿名でも呼べる',
  case when (select prosrc from pg_proc where oid = to_regprocedure('public.search_listings(jsonb)')) not like '%''reserved''%' then 'NG'
       when not has_function_privilege('anon', 'public.search_listings(jsonb)', 'EXECUTE') then 'NG'
       else 'OK' end, ''
union all
select 32, '振込の注文で売手に「入金待ち」を知らせ、振込先を1行ずつ書く（0026）。期限切れ・購入者の取り消しも売手に知らせる。期限切れの取り消しは service_role だけ',
  case when (select prosrc from pg_proc where proname = 'create_checkout' and pronamespace = 'public'::regnamespace) not like '%新しい注文が入りました（入金待ち）%' then 'NG'
       when (select prosrc from pg_proc where proname = 'create_checkout' and pronamespace = 'public'::regnamespace) not like '%口座番号：%' then 'NG'
       when (select prosrc from pg_proc where oid = to_regprocedure('public.cancel_expired_orders()')) not like '%入金がなく注文が取り消されました%' then 'NG'
       when has_function_privilege('anon', 'public.cancel_expired_orders()', 'EXECUTE')
         or has_function_privilege('authenticated', 'public.cancel_expired_orders()', 'EXECUTE') then 'NG'
       when (select prosrc from pg_proc where oid = to_regprocedure('public.cancel_my_pending_group(uuid)')) not like '%入金前に注文が取り消されました%' then 'NG'
       when has_function_privilege('anon', 'public.cancel_my_pending_group(uuid)', 'EXECUTE')
         or not has_function_privilege('authenticated', 'public.cancel_my_pending_group(uuid)', 'EXECUTE') then 'NG'
       else 'OK' end, ''
union all
select 33, 'ランキングの固定（ranking_pins）は関数からしか書けず、利用者から読めない（0027）',
  case when to_regclass('public.ranking_pins') is null then 'NG'
       when has_table_privilege('service_role', 'public.ranking_pins', 'INSERT')
         or has_table_privilege('service_role', 'public.ranking_pins', 'UPDATE')
         or has_table_privilege('service_role', 'public.ranking_pins', 'DELETE')
         or has_table_privilege('anon', 'public.ranking_pins', 'SELECT')
         or has_table_privilege('authenticated', 'public.ranking_pins', 'SELECT')
         or has_table_privilege('authenticated', 'public.ranking_pins', 'INSERT') then 'NG'
       else 'OK' end,
  -- 当てる前に流しても止まらないよう、表が無いときは数えない（138 行の items と同じ書き方）
  '固定: ' || coalesce((xpath('/row/c/text()', query_to_xml(format('select count(*) as c from %s', coalesce(to_regclass('public.ranking_pins')::text, '(select 1 where false) x')), false, true, '')))[1]::text, '表なし') || ' 件'
union all
select 34, '週間ランキングが固定を使い、固定する・外す関数は管理（service_role）だけ（0027。0044 からは weekly_ranking_rows が固定を使い、公開の weekly_ranking はその並びを返す。返り値は 51 で見る）',
  case when (select prosrc from pg_proc where oid = coalesce(to_regprocedure('public.weekly_ranking_rows(text,integer)'), to_regprocedure('public.weekly_ranking(text,integer)'))) not like '%ranking_pins%' then 'NG'
       when to_regprocedure('public.weekly_ranking_rows(text,integer)') is not null
         and (select prosrc from pg_proc where oid = to_regprocedure('public.weekly_ranking(text,integer)')) not like '%weekly_ranking_rows%' then 'NG'
       when to_regprocedure('public.admin_pin_ranking(uuid,text,integer,uuid)') is null
         or to_regprocedure('public.admin_unpin_ranking(uuid,text,integer)') is null then 'NG'
       when has_function_privilege('anon', 'public.admin_pin_ranking(uuid,text,integer,uuid)', 'EXECUTE')
         or has_function_privilege('authenticated', 'public.admin_pin_ranking(uuid,text,integer,uuid)', 'EXECUTE')
         or has_function_privilege('anon', 'public.admin_unpin_ranking(uuid,text,integer)', 'EXECUTE')
         or has_function_privilege('authenticated', 'public.admin_unpin_ranking(uuid,text,integer)', 'EXECUTE') then 'NG'
       when not has_function_privilege('service_role', 'public.admin_pin_ranking(uuid,text,integer,uuid)', 'EXECUTE') then 'NG'
       else 'OK' end, ''
union all
select 35, '振込の注文の売手への「入金待ち」のお知らせのリンクが注文ページ（0028）。create_checkout は service_role だけ。商品ページのままの前のお知らせの件数',
  case when (select prosrc from pg_proc where proname = 'create_checkout' and pronamespace = 'public'::regnamespace) not like '%新しい注文が入りました（入金待ち）%' then 'NG'
       when (select prosrc from pg_proc where proname = 'create_checkout' and pronamespace = 'public'::regnamespace) not like '%''/orders/'' || v_order::text%' then 'NG'
       when (select prosrc from pg_proc where proname = 'create_checkout' and pronamespace = 'public'::regnamespace) like '%''/items/'' || v_l.id::text%' then 'NG'
       when has_function_privilege('anon', 'public.create_checkout(uuid,jsonb,text,jsonb)', 'EXECUTE')
         or has_function_privilege('authenticated', 'public.create_checkout(uuid,jsonb,text,jsonb)', 'EXECUTE') then 'NG'
       when not has_function_privilege('service_role', 'public.create_checkout(uuid,jsonb,text,jsonb)', 'EXECUTE') then 'NG'
       else 'OK' end,
  -- 0028 の update で書き換えられなかった物（注文番号・売手・商品が合う注文が無い）。0 でなくても止めない（行の中身は読まない）
  '商品ページのままの入金待ちのお知らせ: ' || (select count(*) from public.notifications
    where kind = 'order' and title = '新しい注文が入りました（入金待ち）' and link like '/items/%')::text || ' 件'
union all
select 36, 'テスト取引を戻す関数は管理（service_role）だけが呼べ、管理者を確かめ、search_path を固定。戻した印（order_test_reverts）は関数からしか書けない。レビューの投稿は注文を押さえる（0029）',
  case when to_regprocedure('public.admin_revert_test_order(uuid,uuid)') is null or to_regclass('public.order_test_reverts') is null then 'NG'
       when (select prosrc from pg_proc where oid = to_regprocedure('public.post_review(uuid,integer,text)')) not like '%for share%' then 'NG'
       when (select prosrc from pg_proc where oid = to_regprocedure('public.admin_revert_test_order(uuid,uuid)')) not like '%assert_admin%' then 'NG'
       when (select not prosecdef or coalesce(array_to_string(proconfig, ','), '') not like '%search_path=%'
             from pg_proc where oid = to_regprocedure('public.admin_revert_test_order(uuid,uuid)')) then 'NG'
       when has_function_privilege('anon', 'public.admin_revert_test_order(uuid,uuid)', 'EXECUTE')
         or has_function_privilege('authenticated', 'public.admin_revert_test_order(uuid,uuid)', 'EXECUTE') then 'NG'
       when not has_function_privilege('service_role', 'public.admin_revert_test_order(uuid,uuid)', 'EXECUTE') then 'NG'
       when has_table_privilege('service_role', 'public.order_test_reverts', 'INSERT')
         or has_table_privilege('service_role', 'public.order_test_reverts', 'UPDATE')
         or has_table_privilege('service_role', 'public.order_test_reverts', 'DELETE')
         or has_table_privilege('anon', 'public.order_test_reverts', 'SELECT')
         or has_table_privilege('authenticated', 'public.order_test_reverts', 'SELECT') then 'NG'
       else 'OK' end, ''
union all
select 37, '郵便局留めと配送方法（0030）。送料の値・送料の行き先・式の部品は search_path を固定して画面から呼べない。create_checkout が受け取り方と配送方法を確かめる。合計と売上の決まりが送料を含む',
  case when to_regprocedure('public.ship_method_fee(text)') is null or to_regprocedure('public.ship_method_allowed(text,boolean,boolean,boolean)') is null
         or to_regprocedure('public.shipping_fee_to()') is null or to_regprocedure('public.order_money(integer,integer,numeric,text)') is null
         or to_regprocedure('public.ship_method_cod(text)') is null then 'NG'
       -- 画面（lib/shipping.ts の SHIP_METHODS）と同じ送料か
       when public.ship_method_fee('yupack_cod') <> 0 or public.ship_method_fee('letterpack_plus') <> 600
         or public.ship_method_fee('letterpack_light') <> 430 or public.ship_method_fee('yamato_cod') <> 0
         or public.ship_method_fee('yamato_cool_cod') <> 0 then 'NG'
       when not public.ship_method_cod('yupack_cod') or not public.ship_method_cod('yamato_cool_cod') or public.ship_method_cod('letterpack_plus') then 'NG'
       -- 選べるかの決まり（lib/shipping.ts の shipAllowed と同じ。局留めはレターパックだけ）。
       -- 0035 からはレターパックプラス・ヤマトの2つを選べず、代理配送の着払いを選べ、クール便の決まりは無い（43 で見る）
       when not public.ship_method_allowed('letterpack_light', true, true, false) or public.ship_method_allowed('yupack_cod', true, false, false)
         or not public.ship_method_allowed('yupack_cod', false, false, false)
         or public.ship_method_allowed('letterpack_plus', false, false, true) or public.ship_method_allowed('sagawa', false, false, false) then 'NG'
       -- 画面（lib/price-estimate.ts の SHIPPING_FEE_TO）と同じ行き先か
       when public.shipping_fee_to() <> 'seller' then 'NG'
       when exists (select 1 from pg_proc p where p.oid in (to_regprocedure('public.ship_method_fee(text)'), to_regprocedure('public.ship_method_allowed(text,boolean,boolean,boolean)'),
                      to_regprocedure('public.shipping_fee_to()'), to_regprocedure('public.order_money(integer,integer,numeric,text)'),
                      to_regprocedure('public.ship_method_cod(text)'))
                    and coalesce(array_to_string(p.proconfig, ','), '') not like '%search_path=%') then 'NG'
       when has_function_privilege('anon', 'public.order_money(integer,integer,numeric,text)', 'EXECUTE')
         or has_function_privilege('authenticated', 'public.order_money(integer,integer,numeric,text)', 'EXECUTE')
         or has_function_privilege('authenticated', 'public.shipping_fee_to()', 'EXECUTE') then 'NG'
       when (select prosrc from pg_proc where oid = to_regprocedure('public.create_checkout(uuid,jsonb,text,jsonb)')) not like '%pantia:bad_ship%'
         or (select prosrc from pg_proc where oid = to_regprocedure('public.create_checkout(uuid,jsonb,text,jsonb)')) not like '%public.order_money(%'
         or (select prosrc from pg_proc where oid = to_regprocedure('public.create_checkout(uuid,jsonb,text,jsonb)')) not like '%ship_method_allowed(%' then 'NG'
       when (select count(*) from pg_constraint where conrelid = 'public.orders'::regclass
               and conname in ('orders_total_ok', 'orders_seller_net_ok', 'orders_ship_method_check', 'orders_shipping_needs_method')) <> 4 then 'NG'
       when exists (select 1 from pg_constraint where conrelid = 'public.orders'::regclass and contype = 'c'
                      and (pg_get_constraintdef(oid) like '%total = (subtotal + anonymous_fee))%'
                           or pg_get_constraintdef(oid) like '%seller_net = (subtotal - fee))%')) then 'NG'
       when (select count(*) from pg_constraint where conrelid = 'public.order_addresses'::regclass
               and conname in ('order_addresses_delivery_ok', 'order_addresses_phone_check', 'order_addresses_delivery_check', 'order_addresses_post_office_check')) <> 4 then 'NG'
       -- お届け先の読み方は今までどおり（購入者は自分の分・出品者は匿名配送でない支払い済み〜発送済みだけ）
       when (select count(*) from pg_policies where schemaname = 'public' and tablename = 'order_addresses') <> 2
         or (select qual from pg_policies where schemaname = 'public' and tablename = 'order_addresses' and policyname = 'order_addresses_seller') not like '%anonymous%'
         or has_table_privilege('authenticated', 'public.order_addresses', 'INSERT')
         or has_table_privilege('authenticated', 'public.order_addresses', 'UPDATE') then 'NG'
       when not has_column_privilege('authenticated', 'public.orders', 'ship_method', 'SELECT')
         or not has_column_privilege('authenticated', 'public.orders', 'shipping_fee', 'SELECT')
         or not has_column_privilege('authenticated', 'public.orders', 'delivery', 'SELECT') then 'NG'
       else 'OK' end, ''
union all
select 38, '発送のまとまり（0030）。同じ箱の注文の印・取り消しで送料を移す trigger・まとめて発送の関数は search_path を固定。trigger の関数は画面から呼べない',
  case when not exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'orders'
                          and column_name = 'shipment_id' and is_nullable = 'NO') then 'NG'
       when to_regclass('public.orders_shipment_idx') is null then 'NG'
       when not has_column_privilege('authenticated', 'public.orders', 'shipment_id', 'SELECT') then 'NG'
       when not exists (select 1 from pg_trigger where tgrelid = 'public.orders'::regclass and tgname = 'orders_shipping_on_cancel' and tgenabled <> 'D')
         or to_regprocedure('public.orders_shipping_on_cancel()') is null then 'NG'
       when (select prosrc from pg_proc where oid = to_regprocedure('public.orders_shipping_on_cancel()')) not like '%needs_refund%'
         -- 監査ログ order.shipping_moved は 0030 では trigger の中、0032 からは box_fee_give の中（40 で見る）
         or ((select prosrc from pg_proc where oid = to_regprocedure('public.orders_shipping_on_cancel()')) not like '%order.shipping_moved%'
             and (select prosrc from pg_proc where oid = to_regprocedure('public.orders_shipping_on_cancel()')) not like '%box_fee_give(%') then 'NG'
       when to_regprocedure('public.prepare_shipment(uuid)') is null or to_regprocedure('public.ship_shipment(uuid,text,text)') is null then 'NG'
       when exists (select 1 from pg_proc p where p.oid in (to_regprocedure('public.orders_shipping_on_cancel()'),
                      to_regprocedure('public.prepare_shipment(uuid)'), to_regprocedure('public.ship_shipment(uuid,text,text)'))
                    and (not p.prosecdef or coalesce(array_to_string(p.proconfig, ','), '') not like '%search_path=%')) then 'NG'
       when has_function_privilege('anon', 'public.prepare_shipment(uuid)', 'EXECUTE')
         or has_function_privilege('anon', 'public.ship_shipment(uuid,text,text)', 'EXECUTE')
         or not has_function_privilege('authenticated', 'public.prepare_shipment(uuid)', 'EXECUTE')
         or not has_function_privilege('authenticated', 'public.ship_shipment(uuid,text,text)', 'EXECUTE')
         or has_function_privilege('authenticated', 'public.orders_shipping_on_cancel()', 'EXECUTE') then 'NG'
       else 'OK' end, ''
union all
select 39, '送料を入れた集計と郵便局留めの自動の取引完了（0031）。局留めは発送から14日（画面の POST_OFFICE_AUTO_COMPLETE_DAYS と同じ）。出品者の売上は送料を含み、運営の手数料収入は運営の受け取りの送料を含む',
  case when to_regprocedure('public.post_office_auto_complete_days()') is null or public.post_office_auto_complete_days() <> 14 then 'NG'
       when (select prosrc from pg_proc where oid = to_regprocedure('public.auto_complete_orders()')) not like '%post_office_auto_complete_days()%' then 'NG'
       when (select prosrc from pg_proc where oid = to_regprocedure('public.seller_stats(text)')) not like '%shipping_fee_to%'
         or (select prosrc from pg_proc where oid = to_regprocedure('public.seller_stats(text)')) like '%sum(subtotal)%' then 'NG'
       when (select prosrc from pg_proc where oid = to_regprocedure('public.admin_dashboard(uuid,integer)')) not like '%shipping_fee_to = ''operator''%' then 'NG'
       when exists (select 1 from pg_proc p where p.oid in (to_regprocedure('public.auto_complete_orders()'), to_regprocedure('public.seller_stats(text)'),
                      to_regprocedure('public.admin_dashboard(uuid,integer)'), to_regprocedure('public.post_office_auto_complete_days()'))
                    and coalesce(array_to_string(p.proconfig, ','), '') not like '%search_path=%') then 'NG'
       when has_function_privilege('authenticated', 'public.auto_complete_orders()', 'EXECUTE')
         or has_function_privilege('authenticated', 'public.admin_dashboard(uuid,integer)', 'EXECUTE')
         or has_function_privilege('anon', 'public.seller_stats(text)', 'EXECUTE') then 'NG'
       else 'OK' end, ''
union all
select 40, '匿名配送の料金は箱に1回（0032）。create_checkout は箱の最初の注文にだけ付ける。箱の料金を移す部品（取り消しの trigger と遅れた入金の mark_group_paid が使う）は search_path を固定して画面から呼べない',
  case when to_regprocedure('public.box_fee_target(public.orders)') is null
         or to_regprocedure('public.box_fee_give(uuid,public.orders,public.orders,text)') is null then 'NG'
       when exists (select 1 from pg_proc p where p.oid in (to_regprocedure('public.box_fee_target(public.orders)'),
                      to_regprocedure('public.box_fee_give(uuid,public.orders,public.orders,text)'),
                      to_regprocedure('public.create_checkout(uuid,jsonb,text,jsonb)'), to_regprocedure('public.mark_group_paid(uuid,text,integer)'),
                      to_regprocedure('public.orders_shipping_on_cancel()'))
                    and coalesce(array_to_string(p.proconfig, ','), '') not like '%search_path=%') then 'NG'
       when has_function_privilege('anon', 'public.box_fee_target(public.orders)', 'EXECUTE')
         or has_function_privilege('authenticated', 'public.box_fee_target(public.orders)', 'EXECUTE')
         or has_function_privilege('anon', 'public.box_fee_give(uuid,public.orders,public.orders,text)', 'EXECUTE')
         or has_function_privilege('authenticated', 'public.box_fee_give(uuid,public.orders,public.orders,text)', 'EXECUTE')
         or has_function_privilege('authenticated', 'public.create_checkout(uuid,jsonb,text,jsonb)', 'EXECUTE')
         or has_function_privilege('authenticated', 'public.mark_group_paid(uuid,text,integer)', 'EXECUTE') then 'NG'
       -- 匿名配送の料金は箱の最初の注文にだけ（v_afee）。前の形（見積もりの料金をそのまま入れる）が残っていない
       when (select prosrc from pg_proc where oid = to_regprocedure('public.create_checkout(uuid,jsonb,text,jsonb)')) not like '%v_afee := 0;%'
         or (select prosrc from pg_proc where oid = to_regprocedure('public.create_checkout(uuid,jsonb,text,jsonb)')) like '%(v_q ->> ''anonymous_fee'')::integer, (v_q ->> ''extras_fee'')%' then 'NG'
       when (select prosrc from pg_proc where oid = to_regprocedure('public.orders_shipping_on_cancel()')) not like '%box_fee_give(%'
         or (select prosrc from pg_proc where oid = to_regprocedure('public.box_fee_give(uuid,public.orders,public.orders,text)')) not like '%order.anonymous_fee_moved%'
         or (select prosrc from pg_proc where oid = to_regprocedure('public.box_fee_give(uuid,public.orders,public.orders,text)')) not like '%order.shipping_moved%' then 'NG'
       when (select prosrc from pg_proc where oid = to_regprocedure('public.mark_group_paid(uuid,text,integer)')) not like '%box_fee_give(%late_payment%' then 'NG'
       when not exists (select 1 from pg_trigger where tgrelid = 'public.orders'::regclass and tgname = 'orders_shipping_on_cancel' and tgenabled <> 'D') then 'NG'
       else 'OK' end, ''
union all
select 41, '取り消しの返金の文は実際の返金額（0033）。seller_cancel_order・admin_cancel_order は「全額返金」と書かず、箱の料金を移したあとの額と「移りました」を refund_notice で書く（0035 からは中身は seller_cancel_order_run・admin_cancel_order_shown）。search_path を固定し、権限は前のまま（前の seller_cancel_order を画面の利用者から閉じるのは post-deploy の 20。43 で見る）',
  case when to_regprocedure('public.refund_notice(public.orders,public.orders)') is null
         or to_regprocedure('public.seller_cancel_order(uuid,text)') is null or to_regprocedure('public.admin_cancel_order(uuid,uuid,text)') is null then 'NG'
       when (select prosrc from pg_proc where oid = to_regprocedure('public.refund_notice(public.orders,public.orders)')) not like '%を返金します%'
         or (select prosrc from pg_proc where oid = to_regprocedure('public.refund_notice(public.orders,public.orders)')) not like '%同じ箱で届くほかの注文に移りました%' then 'NG'
       -- 2つの取り消しは「全額返金」と書かず、文を refund_notice で作る。取り消したあとの行（trigger が料金を移したあと）を returning で読む
       when exists (select 1 from pg_proc p where p.oid in (coalesce(to_regprocedure('public.seller_cancel_order_run(uuid,text,jsonb)'), to_regprocedure('public.seller_cancel_order_shown(uuid,text,jsonb)'), to_regprocedure('public.seller_cancel_order(uuid,text)')),
                                                            coalesce(to_regprocedure('public.admin_cancel_order_shown(uuid,uuid,text,jsonb)'), to_regprocedure('public.admin_cancel_order(uuid,uuid,text)')))
                    and (p.prosrc like '%全額返金%' or p.prosrc not like '%refund_notice(%' or p.prosrc not like '%returning * into%'
                         or not p.prosecdef or coalesce(array_to_string(p.proconfig, ','), '') not like '%search_path=%')) then 'NG'
       when coalesce(array_to_string((select proconfig from pg_proc where oid = to_regprocedure('public.refund_notice(public.orders,public.orders)')), ','), '')
              not like '%search_path=%' then 'NG'
       when has_function_privilege('anon', 'public.refund_notice(public.orders,public.orders)', 'EXECUTE')
         or has_function_privilege('authenticated', 'public.refund_notice(public.orders,public.orders)', 'EXECUTE')
         or has_function_privilege('anon', 'public.seller_cancel_order(uuid,text)', 'EXECUTE')
         or has_function_privilege('anon', 'public.admin_cancel_order(uuid,uuid,text)', 'EXECUTE')
         or has_function_privilege('authenticated', 'public.admin_cancel_order(uuid,uuid,text)', 'EXECUTE') then 'NG'
       else 'OK' end, ''
union all
select 45, '店舗プラン（0037）。shops・shop_casts は RLS あり・画面の利用者は読めず書けない（service_role も書けない）。上限の trigger と代理の記録の trigger がある。acting_ids・acts_for と新しい関数は search_path を固定し、管理の関数・shop_create_cast は画面から呼べない。listings・posts・profiles の本人の RLS は acting_ids を使う。claim_mail_batch はキャラ宛てを店のメールへ。止め（0037 の 3b）: 店のキャラの公開・つぶやき・カート・お気に入りを断る trigger と、seller_is_public・プロフィールの行の式（shop_cast_held）がある（第2段の 0040 で shop_cast_held を false にして外した。48 番）',
  case when to_regclass('public.shops') is null or to_regclass('public.shop_casts') is null then 'NG'
       when not (select relrowsecurity from pg_class where oid = 'public.shops'::regclass)
         or not (select relrowsecurity from pg_class where oid = 'public.shop_casts'::regclass) then 'NG'
       -- 画面の利用者（anon・authenticated）は表を読めない・書けない。service_role も書けない（書くのは definer の関数だけ）
       when exists (select 1 from (values ('anon'), ('authenticated')) r(role), (values ('public.shops'), ('public.shop_casts')) t(tbl),
                      (values ('SELECT'), ('INSERT'), ('UPDATE'), ('DELETE')) pr(priv)
                    where has_table_privilege(r.role, t.tbl, pr.priv)) then 'NG'
       when exists (select 1 from (values ('public.shops'), ('public.shop_casts')) t(tbl), (values ('INSERT'), ('UPDATE'), ('DELETE')) pr(priv)
                    where has_table_privilege('service_role', t.tbl, pr.priv)) then 'NG'
       when not exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'shops'
                          and column_name = 'cast_limit' and column_default = '5') then 'NG'
       when exists (select 1 from (values ('public.shop_casts', 'shop_casts_limit'), ('public.listings', 'listings_shop_act'),
                                          ('public.posts', 'posts_shop_act'), ('public.profiles', 'profiles_shop_act'),
                                          ('public.listings', 'listings_shop_hold'), ('public.posts', 'posts_shop_hold'),
                                          ('public.cart_items', 'cart_items_shop_hold'), ('public.favorites', 'favorites_shop_hold')) x(tbl, tg)
                    where not exists (select 1 from pg_trigger where tgrelid = x.tbl::regclass and tgname = x.tg and tgenabled <> 'D')) then 'NG'
       -- 関数: 有るか・search_path の固定・definer
       when exists (select 1 from unnest(array[
                      'public.shop_ok(uuid)', 'public.acting_ids()', 'public.acts_for(uuid)', 'public.seller_is_public(uuid)',
                      'public.shop_act_log()', 'public.shop_apply(text,text,text,text,text,text)', 'public.my_shop()',
                      'public.shop_casts_list()', 'public.shop_cast_profile(uuid)', 'public.shop_update_legal(jsonb)',
                      'public.shop_create_cast(uuid,uuid,date,text,text)', 'public.shop_legal(uuid)', 'public.seller_shop(uuid)',
                      'public.admin_approve_shop(uuid,uuid)', 'public.admin_reject_shop(uuid,uuid,text)', 'public.admin_revoke_shop(uuid,uuid,text)',
                      'public.admin_set_shop_limit(uuid,uuid,integer)', 'public.admin_create_shop(uuid,uuid,jsonb,integer)',
                      'public.admin_update_shop(uuid,uuid,jsonb)', 'public.admin_shop_event(uuid,uuid,text)',
                      'public.admin_mark_character(uuid,uuid,text)', 'public.claim_mail_batch(integer)', 'public.delete_my_listing(uuid)',
                      'public.shop_cast_held(uuid)', 'public.shop_cast_hold_guard()']) f(sig)
                    where to_regprocedure(f.sig) is null
                       or not (select prosecdef from pg_proc where oid = to_regprocedure(f.sig))
                       or coalesce(array_to_string((select proconfig from pg_proc where oid = to_regprocedure(f.sig)), ','), '') not like '%search_path=%') then 'NG'
       -- 中の関数（trigger と整える関数。invoker）も search_path を固定
       when exists (select 1 from unnest(array['public.shop_casts_limit()', 'public.shop_clean_info(jsonb,boolean)', 'public.shop_clean_reason(text)']) f(sig)
                    where to_regprocedure(f.sig) is null
                       or coalesce(array_to_string((select proconfig from pg_proc where oid = to_regprocedure(f.sig)), ','), '') not like '%search_path=%') then 'NG'
       -- 管理の関数・キャラを結ぶ関数・中の関数は、画面の利用者から呼べない
       when exists (select 1 from unnest(array[
                      'public.shop_ok(uuid)', 'public.shop_create_cast(uuid,uuid,date,text,text)',
                      'public.admin_approve_shop(uuid,uuid)', 'public.admin_reject_shop(uuid,uuid,text)', 'public.admin_revoke_shop(uuid,uuid,text)',
                      'public.admin_set_shop_limit(uuid,uuid,integer)', 'public.admin_create_shop(uuid,uuid,jsonb,integer)',
                      'public.admin_update_shop(uuid,uuid,jsonb)', 'public.admin_shop_event(uuid,uuid,text)', 'public.claim_mail_batch(integer)',
                      'public.shop_clean_info(jsonb,boolean)', 'public.shop_clean_reason(text)', 'public.shop_fresh_seller(uuid)',
                      'public.shop_cast_hold_guard()']) f(sig)
                    where to_regprocedure(f.sig) is null
                       or has_function_privilege('anon', f.sig, 'EXECUTE') or has_function_privilege('authenticated', f.sig, 'EXECUTE')) then 'NG'
       when exists (select 1 from unnest(array['public.admin_approve_shop(uuid,uuid)', 'public.admin_reject_shop(uuid,uuid,text)',
                      'public.admin_revoke_shop(uuid,uuid,text)', 'public.admin_set_shop_limit(uuid,uuid,integer)', 'public.admin_create_shop(uuid,uuid,jsonb,integer)',
                      'public.admin_update_shop(uuid,uuid,jsonb)', 'public.admin_shop_event(uuid,uuid,text)']) f(sig)
                    where (select prosrc from pg_proc where oid = to_regprocedure(f.sig)) not like '%assert_admin(p_admin)%') then 'NG'
       -- 店舗の本人の関数はログインした人だけ。公開の表記は誰でも
       when exists (select 1 from unnest(array['public.shop_apply(text,text,text,text,text,text)', 'public.my_shop()', 'public.shop_casts_list()',
                      'public.shop_cast_profile(uuid)', 'public.shop_update_legal(jsonb)']) f(sig)
                    where has_function_privilege('anon', f.sig, 'EXECUTE') or not has_function_privilege('authenticated', f.sig, 'EXECUTE')) then 'NG'
       when not has_function_privilege('anon', 'public.shop_legal(uuid)', 'EXECUTE') or not has_function_privilege('anon', 'public.seller_shop(uuid)', 'EXECUTE') then 'NG'
       -- 本人の行の RLS は acting_ids（本人か、承認済みの自分の店のキャラ）
       when exists (select 1 from (values ('listings', 'listings_read'), ('listings', 'listings_insert_own'), ('listings', 'listings_update_own'),
                                          ('posts', 'posts_read'), ('posts', 'posts_insert_own'), ('posts', 'posts_update_own'), ('posts', 'posts_delete_own'),
                                          ('profiles', 'profiles_update_own'), ('profiles', 'profiles_read')) x(tbl, pol)
                    where not exists (select 1 from pg_policies p where p.schemaname = 'public' and p.tablename = x.tbl and p.policyname = x.pol
                                        and (coalesce(p.qual, '') || coalesce(p.with_check, '')) like '%acting_ids%')) then 'NG'
       when (select prosrc from pg_proc where oid = to_regprocedure('public.own_ids()')) not like '%shop_ok%'
         or (select prosrc from pg_proc where oid = to_regprocedure('public.seller_is_public(uuid)')) not like '%shop_ok%'
         or (select prosrc from pg_proc where oid = to_regprocedure('public.seller_is_public(uuid)')) not like '%shop_cast_held%'
         or not exists (select 1 from pg_policies p where p.schemaname = 'public' and p.tablename = 'profiles' and p.policyname = 'profiles_read' and p.qual like '%shop_cast_held%')
         or (select prosrc from pg_proc where oid = to_regprocedure('public.claim_mail_batch(integer)')) not like '%shop_casts%'
         or (select prosrc from pg_proc where oid = to_regprocedure('public.shop_apply(text,text,text,text,text,text)')) not like '%admin_users%' then 'NG'
       -- #48 の点検の直し: 上限は 1〜10・キャラの記録は消せない（restrict）・上限の trigger が店の状態を見直す・
       --   ログインのメールは運営が直接作った店だけ・承認は購入者の進行中の注文で断る・admin_set_shop は店とキャラに使えない・my_shop が shop_ok を返す
       when coalesce((select pg_get_constraintdef(c.oid) from pg_constraint c where c.conrelid = 'public.shops'::regclass and c.contype = 'c'
                        and pg_get_constraintdef(c.oid) like '%cast_limit%'), '') not like '%10%'
         or not exists (select 1 from pg_constraint c where c.conrelid = 'public.shop_casts'::regclass and c.contype = 'f'
                          and c.confrelid = 'public.profiles'::regclass and c.confdeltype = 'r' and c.conkey = array[(select attnum from pg_attribute where attrelid = 'public.shop_casts'::regclass and attname = 'cast_id')]::smallint[])
         or (select prosrc from pg_proc where oid = to_regprocedure('public.shop_casts_limit()')) not like '%shop_not_approved%'
         or (select prosrc from pg_proc where oid = to_regprocedure('public.admin_shop_event(uuid,uuid,text)')) not like '%email_failed%'
         -- 再点検（Codex）の直し: メールの変更の記録は、替える前（try）・替えたあと（email_done）・失敗の3つ。
         --   却下・取り消しの店の印は admin_set_shop で外せる。注文の作成は購入者の profile を for key share で読む（承認とぶつけ、入金の確定とはぶつけない）
         or (select prosrc from pg_proc where oid = to_regprocedure('public.admin_shop_event(uuid,uuid,text)')) not like '%email_change_try%'
         or (select prosrc from pg_proc where oid = to_regprocedure('public.admin_shop_event(uuid,uuid,text)')) not like '%email_done%'
         or (select prosrc from pg_proc where oid = to_regprocedure('public.admin_set_shop(uuid,uuid,boolean,numeric,numeric)')) not like '%''rejected'', ''revoked''%'
         or (select prosrc from pg_proc where oid = to_regprocedure('public.create_checkout(uuid,jsonb,text,jsonb)')) !~ 'from public\.profiles where id = p_buyer for key share;'
         or (select prosrc from pg_proc where oid = to_regprocedure('public.admin_approve_shop(uuid,uuid)')) not like '%open_orders%'
         or (select prosrc from pg_proc where oid = to_regprocedure('public.admin_set_shop(uuid,uuid,boolean,numeric,numeric)')) not like '%shop_casts%'
         or not exists (select 1 from pg_proc where oid = to_regprocedure('public.my_shop()') and pg_get_function_result(oid) like '%shop_ok boolean%') then 'NG'
       else 'OK' end,
  -- 店の数（記録。行の中身は読まない）
  '店 ' || coalesce((select count(*)::text from public.shops), '?') || ' 件（承認済み '
    || coalesce((select count(*)::text from public.shops where status = 'approved'), '?') || '）・キャラ '
    || coalesce((select count(*)::text from public.shop_casts), '?') || ' 人'
union all
select 42, '店舗の販売手数料（0034）。profiles.is_shop は本人が書けない（列の権限なし＋trigger）・読めない。店舗の率 shop_fee_rate は誰でも読める。率の関数 seller_fee_rate と印を替える admin_set_shop は search_path を固定して画面から呼べない。印を替えるときは確認した前と後の率を今の率と比べる（違えば fee_rate_changed）。設定の保存が shop_fee_rate を受け、振込先の5つは文字だけで受け、振込先は5つまとめて、開いたときの振込先と受付の状態（transfer_expected）と比べる。受付をオンにするときも求める（違えば settings_conflict・記録に残さない）',
  case when not exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'profiles'
                          and column_name = 'is_shop' and is_nullable = 'NO' and column_default = 'false') then 'NG'
       when not exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'site_settings'
                          and column_name = 'shop_fee_rate' and is_nullable = 'NO') then 'NG'
       -- 本人（authenticated）も匿名も、is_shop を書けない・読めない
       when has_column_privilege('authenticated', 'public.profiles', 'is_shop', 'UPDATE')
         or has_column_privilege('authenticated', 'public.profiles', 'is_shop', 'INSERT')
         or has_column_privilege('authenticated', 'public.profiles', 'is_shop', 'SELECT')
         or has_column_privilege('anon', 'public.profiles', 'is_shop', 'UPDATE')
         or has_column_privilege('anon', 'public.profiles', 'is_shop', 'INSERT')
         or has_column_privilege('anon', 'public.profiles', 'is_shop', 'SELECT') then 'NG'
       when not has_column_privilege('anon', 'public.site_settings', 'shop_fee_rate', 'SELECT')
         or has_column_privilege('authenticated', 'public.site_settings', 'shop_fee_rate', 'UPDATE') then 'NG'
       -- 守りの二重: 列の権限をうっかり渡しても trigger が止める
       when not exists (select 1 from pg_trigger where tgrelid = 'public.profiles'::regclass and tgname = 'profiles_guard_shop' and tgenabled <> 'D')
         or to_regprocedure('public.profiles_guard_shop()') is null
         or (select prosrc from pg_proc where oid = to_regprocedure('public.profiles_guard_shop()')) not like '%is_end_user()%'
         or (select prosecdef from pg_proc where oid = to_regprocedure('public.profiles_guard_shop()')) then 'NG'
       when to_regprocedure('public.seller_fee_rate(uuid)') is null or to_regprocedure('public.admin_set_shop(uuid,uuid,boolean,numeric,numeric)') is null then 'NG'
       when exists (select 1 from pg_proc p where p.oid in (to_regprocedure('public.seller_fee_rate(uuid)'), to_regprocedure('public.admin_set_shop(uuid,uuid,boolean,numeric,numeric)'),
                      to_regprocedure('public.profiles_guard_shop()'), to_regprocedure('public.admin_update_settings(uuid,jsonb)'))
                    and coalesce(array_to_string(p.proconfig, ','), '') not like '%search_path=%') then 'NG'
       when not (select prosecdef from pg_proc where oid = to_regprocedure('public.admin_set_shop(uuid,uuid,boolean,numeric,numeric)'))
         or (select prosrc from pg_proc where oid = to_regprocedure('public.admin_set_shop(uuid,uuid,boolean,numeric,numeric)')) not like '%assert_admin(p_admin)%'
         or (select prosrc from pg_proc where oid = to_regprocedure('public.admin_set_shop(uuid,uuid,boolean,numeric,numeric)')) not like '%user.shop_on%'
         -- 確認の窓に出した前と後の率を今の率と比べる（再点検 3・4回目の点検）
         or (select prosrc from pg_proc where oid = to_regprocedure('public.admin_set_shop(uuid,uuid,boolean,numeric,numeric)')) not like '%pantia:fee_rate_changed%'
         or (select prosrc from pg_proc where oid = to_regprocedure('public.admin_set_shop(uuid,uuid,boolean,numeric,numeric)')) not like '%is distinct from p_from%' then 'NG'
       when has_function_privilege('anon', 'public.seller_fee_rate(uuid)', 'EXECUTE')
         or has_function_privilege('authenticated', 'public.seller_fee_rate(uuid)', 'EXECUTE')
         or has_function_privilege('anon', 'public.admin_set_shop(uuid,uuid,boolean,numeric,numeric)', 'EXECUTE')
         or has_function_privilege('authenticated', 'public.admin_set_shop(uuid,uuid,boolean,numeric,numeric)', 'EXECUTE')
         or has_function_privilege('authenticated', 'public.profiles_guard_shop()', 'EXECUTE')
         or has_function_privilege('authenticated', 'public.admin_update_settings(uuid,jsonb)', 'EXECUTE') then 'NG'
       when (select prosrc from pg_proc where oid = to_regprocedure('public.admin_update_settings(uuid,jsonb)')) not like '%shop_fee_rate%' then 'NG'
       -- 振込先は一組（PR #43 の点検 P1）: 5つまとめて送らせ、開いたときの振込先と比べ、記録には残さない
       when (select prosrc from pg_proc where oid = to_regprocedure('public.admin_update_settings(uuid,jsonb)')) not like '%pantia:settings_conflict%'
         or (select prosrc from pg_proc where oid = to_regprocedure('public.admin_update_settings(uuid,jsonb)')) not like '%p_patch ?& v_acct%'
         or (select prosrc from pg_proc where oid = to_regprocedure('public.admin_update_settings(uuid,jsonb)')) not like '%- ''transfer_expected''%'
         or (select prosrc from pg_proc where oid = to_regprocedure('public.admin_update_settings(uuid,jsonb)')) not like '%e.key = any (v_acct) and jsonb_typeof(e.value) <> ''string''%'
         or (select prosrc from pg_proc where oid = to_regprocedure('public.admin_update_settings(uuid,jsonb)')) not like '%(v_exp ->> ''transfer_enabled'')::boolean%'
         or (select prosrc from pg_proc where oid = to_regprocedure('public.admin_update_settings(uuid,jsonb)'))
              not like '%coalesce((p_patch ->> ''transfer_enabled'')::boolean, false) and not p_patch ? ''transfer_expected''%' then 'NG'
       else 'OK' end,
  -- 店舗の数（記録。行の中身は読まない）。0034 の前でも全体が走るよう、列があるときだけ文にして数える（47 と同じ形。再点検 5）
  '店舗 ' || coalesce((xpath('/row/c/text()', query_to_xml(
    case when exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'profiles' and column_name = 'is_shop')
         then 'select count(*) as c from public.profiles where is_shop' else 'select null::bigint as c' end, false, true, '')))[1]::text, '?') || ' 人'
union all
select 43, '配送仕様書 1221（0035）。選べる配送方法はゆうパック着払いとレターパックライトだけ（クール便の決まりは無い）。代理配送の負担は箱ごと（購入者: 代理配送料＋ライト2枚分、出品者: 代理配送料と2枚目を入金額から引く）。値は画面（lib/shipping.ts）と同じ。足した列と売上の決まり。出品者の負担で売上が 0 を下回る値段は出品で止める。出品者と運営の取り消しは、確認で見せた額（移す先・注文ごとの額）を DB で照らし（画面の入口は見せた額を必ず求める。前の呼び方は post-deploy の 20 で閉じる）、同じ箱の注文を作った順（created_at・order_no。発送の関数と同じ）に押さえる。部品は search_path を固定して画面から呼べない',
  case when to_regprocedure('public.ship_method_offered(text)') is null or to_regprocedure('public.ship_box_fee(text,boolean,text)') is null
         or to_regprocedure('public.ship_operator_fee(text,boolean,text)') is null
         or to_regprocedure('public.ship_seller_charge(text,boolean,text,integer)') is null
         or to_regprocedure('public.proxy_price_ok(integer,numeric,integer)') is null
         or to_regprocedure('public.listings_proxy_price()') is null then 'NG'
       -- 画面（lib/shipping.ts の SHIP_METHODS・boxShipFee・operatorShipFee・sellerCharge・proxyPriceOk）と同じ値
       when public.ship_method_offered('letterpack_plus') or not public.ship_method_offered('letterpack_light')
         or not public.ship_method_offered('yupack_cod') or public.ship_method_offered('yamato_cod')
         or public.ship_method_offered('yamato_cool_cod') or public.ship_method_offered('sagawa') or public.ship_method_offered(null) then 'NG'
       when public.ship_box_fee('letterpack_light', false, null) <> 430 or public.ship_box_fee('letterpack_light', true, 'buyer') <> 860
         or public.ship_box_fee('letterpack_light', true, 'seller') <> 430
         or public.ship_box_fee('yupack_cod', true, 'buyer') <> 0 or public.ship_box_fee(null, true, 'buyer') <> 0 then 'NG'
       when public.ship_operator_fee('letterpack_light', false, null) <> 0 or public.ship_operator_fee('letterpack_light', true, 'buyer') <> 430
         or public.ship_operator_fee('letterpack_light', true, 'seller') <> 0 or public.ship_operator_fee('yupack_cod', true, 'buyer') <> 0 then 'NG'
       when public.ship_seller_charge('letterpack_light', true, 'seller', 600) <> 1030 or public.ship_seller_charge('yupack_cod', true, 'seller', 600) <> 600
         or public.ship_seller_charge('letterpack_light', true, 'buyer', 600) <> 0 or public.ship_seller_charge('letterpack_light', false, null, 600) <> 0 then 'NG'
       when not public.proxy_price_ok(706, 0.15, 600) or public.proxy_price_ok(705, 0.15, 600) or not public.proxy_price_ok(667, 0.10, 600)
         or public.proxy_price_ok(666, 0.10, 600) then 'NG'
       -- 選べるかの決まり（lib/shipping.ts の shipAllowed と同じ。クール便の印は読まない）
       when public.ship_method_allowed('letterpack_plus', false, false, false) or public.ship_method_allowed('letterpack_plus', true, true, false)
         or not public.ship_method_allowed('yupack_cod', false, true, false) or public.ship_method_allowed('yamato_cod', false, false, false)
         or public.ship_method_allowed('yamato_cool_cod', false, false, true) or not public.ship_method_allowed('yupack_cod', false, false, true)
         or not public.ship_method_allowed('letterpack_light', false, true, true)
         or public.ship_method_allowed('yupack_cod', true, true, false) or not public.ship_method_allowed('letterpack_light', true, true, false) then 'NG'
       when not exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'orders'
                          and column_name = 'shipping_fee_operator' and is_nullable = 'NO' and column_default = '0')
         or not exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'orders'
                          and column_name = 'seller_charge' and is_nullable = 'NO' and column_default = '0')
         or not exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'orders'
                          and column_name = 'anonymous_by' and is_nullable = 'YES')
         or not exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'listings'
                          and column_name = 'anonymous_only' and is_nullable = 'NO' and column_default = 'false') then 'NG'
       when (select count(*) from pg_constraint where conrelid = 'public.orders'::regclass
               and conname in ('orders_shipping_fee_operator_check', 'orders_seller_net_ok', 'orders_anonymous_by_check', 'orders_seller_charge_check')) <> 4
         or (select pg_get_constraintdef(oid) from pg_constraint where conrelid = 'public.orders'::regclass and conname = 'orders_seller_net_ok')
              not like '%shipping_fee_operator%'
         or (select pg_get_constraintdef(oid) from pg_constraint where conrelid = 'public.orders'::regclass and conname = 'orders_seller_net_ok')
              not like '%seller_charge%'
         -- 前に考えた「代理配送のみ × クール便」の check は入れない（社長「クール便をやめる」）
         or exists (select 1 from pg_constraint where conrelid = 'public.listings'::regclass and conname = 'listings_anonymous_only_cool') then 'NG'
       when not exists (select 1 from pg_trigger where tgrelid = 'public.listings'::regclass and tgname = 'listings_proxy_price' and tgenabled <> 'D') then 'NG'
       -- 古い注文は書き換えていない（運営の分・出品者の負担は 0、負担の印は null か代理配送の物だけ）。売上は 0 以上
       when exists (select 1 from public.orders where shipping_fee_operator > shipping_fee or shipping_fee_operator < 0
                      or seller_charge < 0 or seller_net < 0 or (anonymous_by is not null and not anonymous)) then 'NG'
       when not has_column_privilege('authenticated', 'public.orders', 'shipping_fee_operator', 'SELECT')
         or not has_column_privilege('authenticated', 'public.orders', 'anonymous_by', 'SELECT')
         or has_column_privilege('authenticated', 'public.orders', 'shipping_fee_operator', 'UPDATE')
         or has_column_privilege('authenticated', 'public.orders', 'seller_charge', 'UPDATE')
         or has_column_privilege('authenticated', 'public.orders', 'anonymous_by', 'UPDATE')
         or not has_column_privilege('authenticated', 'public.listings', 'anonymous_only', 'UPDATE')
         or not has_column_privilege('authenticated', 'public.listings', 'anonymous_only', 'INSERT') then 'NG'
       when exists (select 1 from pg_proc p where p.oid in (to_regprocedure('public.ship_method_offered(text)'), to_regprocedure('public.ship_box_fee(text,boolean,text)'),
                      to_regprocedure('public.ship_operator_fee(text,boolean,text)'), to_regprocedure('public.ship_seller_charge(text,boolean,text,integer)'),
                      to_regprocedure('public.proxy_price_ok(integer,numeric,integer)'), to_regprocedure('public.listings_proxy_price()'),
                      to_regprocedure('public.ship_method_allowed(text,boolean,boolean,boolean)'), to_regprocedure('public.box_fee_target(public.orders)'),
                      to_regprocedure('public.listing_quote(public.listings,jsonb,integer,integer,integer)'))
                    and coalesce(array_to_string(p.proconfig, ','), '') not like '%search_path=%') then 'NG'
       when has_function_privilege('anon', 'public.ship_box_fee(text,boolean,text)', 'EXECUTE')
         or has_function_privilege('authenticated', 'public.ship_box_fee(text,boolean,text)', 'EXECUTE')
         or has_function_privilege('authenticated', 'public.ship_operator_fee(text,boolean,text)', 'EXECUTE')
         or has_function_privilege('authenticated', 'public.ship_seller_charge(text,boolean,text,integer)', 'EXECUTE')
         or has_function_privilege('authenticated', 'public.proxy_price_ok(integer,numeric,integer)', 'EXECUTE')
         or has_function_privilege('authenticated', 'public.listings_proxy_price()', 'EXECUTE')
         or has_function_privilege('authenticated', 'public.ship_method_offered(text)', 'EXECUTE') then 'NG'
       -- create_checkout が箱の料金を付け、画面に出した送料を確かめ、出品者ごとの率で手数料を出す。取り消し・遅れた入金で運営の分と出品者の負担も移す
       when (select prosrc from pg_proc where oid = to_regprocedure('public.create_checkout(uuid,jsonb,text,jsonb)')) not like '%ship_box_fee(%'
         or (select prosrc from pg_proc where oid = to_regprocedure('public.create_checkout(uuid,jsonb,text,jsonb)')) not like '%ship_seller_charge(%'
         or (select prosrc from pg_proc where oid = to_regprocedure('public.create_checkout(uuid,jsonb,text,jsonb)')) not like '%seller_fee_rate(%'
         or (select prosrc from pg_proc where oid = to_regprocedure('public.create_checkout(uuid,jsonb,text,jsonb)')) not like '%pantia:proxy_net%'
         or (select prosrc from pg_proc where oid = to_regprocedure('public.create_checkout(uuid,jsonb,text,jsonb)')) not like '%pantia:ship_fee_changed%'
         or (select prosrc from pg_proc where oid = to_regprocedure('public.create_checkout(uuid,jsonb,text,jsonb)')) not like '%pantia:ship_changed%'
         or (select prosrc from pg_proc where oid = to_regprocedure('public.create_checkout(uuid,jsonb,text,jsonb)')) not like '%pantia:total_changed%' then 'NG'
       -- 出品者の負担は代理配送の出品者の負担の注文だけ（負担の印が null の直接配送も断る。is not distinct from は
       -- 「NOT (anonymous_by IS DISTINCT FROM 'seller'::text)」と書き出される）
       when (select pg_get_constraintdef(oid) from pg_constraint where conrelid = 'public.orders'::regclass and conname = 'orders_seller_charge_check')
              not like '%NOT (anonymous_by IS DISTINCT FROM%' then 'NG'
       -- 入金額が 0 円の注文の完了・テスト取引の戻しで、台帳に 0 円の行を入れない
       when (select prosrc from pg_proc where oid = to_regprocedure('public.finish_order(uuid,boolean)')) not like '%seller_net <> 0%'
         or (select prosrc from pg_proc where oid = to_regprocedure('public.admin_revert_test_order(uuid,uuid)')) not like '%v_ledger <> 0%'
         or has_function_privilege('authenticated', 'public.finish_order(uuid,boolean)', 'EXECUTE')
         or has_function_privilege('authenticated', 'public.admin_revert_test_order(uuid,uuid)', 'EXECUTE')
         or not has_function_privilege('service_role', 'public.admin_revert_test_order(uuid,uuid)', 'EXECUTE') then 'NG'
       when (select prosrc from pg_proc where oid = to_regprocedure('public.box_fee_give(uuid,public.orders,public.orders,text)')) not like '%seller_charge%'
         or (select prosrc from pg_proc where oid = to_regprocedure('public.box_fee_target(public.orders)')) not like '%seller_charge%'
         or (select prosrc from pg_proc where oid = to_regprocedure('public.orders_shipping_on_cancel()')) not like '%seller_charge%'
         or (select prosrc from pg_proc where oid = to_regprocedure('public.mark_group_paid(uuid,text,integer)')) not like '%seller_charge%' then 'NG'
       -- 出品者の負担の残りは、同じ箱の完了した注文の売上まで台帳から引く（clawed）。取り消しと遅れた入金の両方で数える
       when (select prosrc from pg_proc where oid = to_regprocedure('public.box_fee_give(uuid,public.orders,public.orders,text)')) not like '%clawed%'
         or (select prosrc from pg_proc where oid = to_regprocedure('public.box_fee_give(uuid,public.orders,public.orders,text)')) not like '%pantia.payout:%'
         or (select prosrc from pg_proc where oid = to_regprocedure('public.orders_shipping_on_cancel()')) not like '%clawed%'
         or (select prosrc from pg_proc where oid = to_regprocedure('public.mark_group_paid(uuid,text,integer)')) not like '%clawed%'
         -- 引く分は完了した注文へ移す（その注文の入金額を減らし、その注文の行として台帳に入れる。集計とテスト取引の戻しが合う）
         or (select prosrc from pg_proc where oid = to_regprocedure('public.box_fee_give(uuid,public.orders,public.orders,text)')) not like '%o.status = ''completed''%' then 'NG'
       -- 出品者の手数料の率・手数料・入金額は seller_order_money で出品者だけが読む（列の許可を外すのは post-deploy/20 で、アプリのあと）
       when to_regprocedure('public.seller_order_money(uuid[])') is null then 'NG'
       when not (select p.prosecdef and 'search_path=""' = any (p.proconfig) from pg_proc p where p.oid = to_regprocedure('public.seller_order_money(uuid[])'))
         or has_function_privilege('anon', 'public.seller_order_money(uuid[])', 'EXECUTE')
         or not has_function_privilege('authenticated', 'public.seller_order_money(uuid[])', 'EXECUTE')
         or pg_get_function_result(to_regprocedure('public.seller_order_money(uuid[])')) not like '%seller_charge%' then 'NG'
       -- 出品者の負担は表から読ませない（率と店舗が分かる）。カートの行には見せた配送の区分を残す
       when has_column_privilege('authenticated', 'public.orders', 'seller_charge', 'SELECT') then 'NG'
       when not exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'cart_items' and column_name = 'shown_proxy')
         or not exists (select 1 from pg_constraint where conname = 'cart_items_shown_proxy_check')
         or not has_column_privilege('authenticated', 'public.cart_items', 'shown_proxy', 'INSERT')
         or not has_column_privilege('authenticated', 'public.cart_items', 'shown_proxy', 'UPDATE') then 'NG'
       -- 出品者の取り消しは、確認で見せた額と実際に動く額を照らす（14）。中身は seller_cancel_order_run（画面から呼べない）。
       -- 画面の入口 seller_cancel_order_shown は見せた額を必ず求める（null を断る）。前の呼び方は照らさずに中身を呼ぶ（6回目の再点検 P2）
       when to_regprocedure('public.seller_cancel_order_shown(uuid,text,jsonb)') is null or to_regprocedure('public.seller_cancel_order_run(uuid,text,jsonb)') is null then 'NG'
       when not (select p.prosecdef and 'search_path=""' = any (p.proconfig) from pg_proc p where p.oid = to_regprocedure('public.seller_cancel_order_shown(uuid,text,jsonb)'))
         or not (select p.prosecdef and 'search_path=""' = any (p.proconfig) from pg_proc p where p.oid = to_regprocedure('public.seller_cancel_order_run(uuid,text,jsonb)'))
         or has_function_privilege('anon', 'public.seller_cancel_order_shown(uuid,text,jsonb)', 'EXECUTE')
         or not has_function_privilege('authenticated', 'public.seller_cancel_order_shown(uuid,text,jsonb)', 'EXECUTE')
         or has_function_privilege('anon', 'public.seller_cancel_order_run(uuid,text,jsonb)', 'EXECUTE')
         or has_function_privilege('authenticated', 'public.seller_cancel_order_run(uuid,text,jsonb)', 'EXECUTE')
         or (select prosrc from pg_proc where oid = to_regprocedure('public.seller_cancel_order_shown(uuid,text,jsonb)')) not like '%p_shown is null%'
         or (select prosrc from pg_proc where oid = to_regprocedure('public.seller_cancel_order_shown(uuid,text,jsonb)')) not like '%seller_cancel_order_run(%'
         -- 止める文（pantia:cancel_changed）は照らす部品 cancel_shown_check の中（下で見る）
         or (select prosrc from pg_proc where oid = to_regprocedure('public.seller_cancel_order(uuid,text)')) not like '%seller_cancel_order_run(%'
         or (select prosrc from pg_proc where oid = to_regprocedure('public.orders_shipping_on_cancel()')) not like '%pantia.cancel_move%' then 'NG'
       -- 管理の取り消しも、確認で見せた額を照らす（5回目の再点検 P1）。前の呼び方はここを呼ぶ。照らす部品は画面から呼べない
       when to_regprocedure('public.admin_cancel_order_shown(uuid,uuid,text,jsonb)') is null
         or to_regprocedure('public.cancel_shown_check(jsonb,integer)') is null or to_regprocedure('public.cancel_shown_norm(jsonb)') is null then 'NG'
       when not (select p.prosecdef and 'search_path=""' = any (p.proconfig) from pg_proc p where p.oid = to_regprocedure('public.admin_cancel_order_shown(uuid,uuid,text,jsonb)'))
         or has_function_privilege('anon', 'public.admin_cancel_order_shown(uuid,uuid,text,jsonb)', 'EXECUTE')
         or has_function_privilege('authenticated', 'public.admin_cancel_order_shown(uuid,uuid,text,jsonb)', 'EXECUTE')
         or not has_function_privilege('service_role', 'public.admin_cancel_order_shown(uuid,uuid,text,jsonb)', 'EXECUTE')
         or (select prosrc from pg_proc where oid = to_regprocedure('public.admin_cancel_order_shown(uuid,uuid,text,jsonb)')) not like '%cancel_shown_check(p_shown%'
         or (select prosrc from pg_proc where oid = to_regprocedure('public.seller_cancel_order_run(uuid,text,jsonb)')) not like '%cancel_shown_check(p_shown%'
         or (select prosrc from pg_proc where oid = to_regprocedure('public.admin_cancel_order(uuid,uuid,text)')) not like '%admin_cancel_order_shown%' then 'NG'
       -- post-deploy の 20 を当てたあと（手数料の率の列を画面の利用者が読めない）は、前の出品者の取り消しも画面の利用者から呼べない
       when not has_column_privilege('authenticated', 'public.orders', 'fee_rate', 'SELECT')
        and (has_function_privilege('authenticated', 'public.seller_cancel_order(uuid,text)', 'EXECUTE')
             or has_function_privilege('anon', 'public.seller_cancel_order(uuid,text)', 'EXECUTE')) then 'NG'
       when exists (select 1 from pg_proc p where p.oid in (to_regprocedure('public.cancel_shown_check(jsonb,integer)'), to_regprocedure('public.cancel_shown_norm(jsonb)'))
                    and (has_function_privilege('anon', p.oid, 'EXECUTE') or has_function_privilege('authenticated', p.oid, 'EXECUTE')
                         or not ('search_path=""' = any (p.proconfig))))
         or (select prosrc from pg_proc where oid = to_regprocedure('public.cancel_shown_check(jsonb,integer)')) not like '%pantia:cancel_changed%'
         or (select prosrc from pg_proc where oid = to_regprocedure('public.cancel_shown_check(jsonb,integer)')) not like '%''claws''%' then 'NG'
       -- 取り消す注文を押さえる前に、同じ箱の注文を押さえる（箱ごとに一列。5回目の再点検 P2）。遅れた入金も同じ。
       -- 順は箱を押さえるほかの関数（0030 の prepare_shipment・ship_shipment、0036 の到着・再発送）と同じ created_at・order_no
       -- （id の順だと、発送と取り消しが互いに待って片方が落ちる。6回目の再点検 P2）。照らすのは移す先と注文ごとの額も（box_fee_give が返す）
       when position('order by o.created_at, o.order_no' in (select prosrc from pg_proc where oid = to_regprocedure('public.seller_cancel_order_run(uuid,text,jsonb)'))) = 0
         or position('order by o.created_at, o.order_no' in (select prosrc from pg_proc where oid = to_regprocedure('public.seller_cancel_order_run(uuid,text,jsonb)'))) > position('select * into v_was' in (select prosrc from pg_proc where oid = to_regprocedure('public.seller_cancel_order_run(uuid,text,jsonb)')))
         or position('order by o.created_at, o.order_no' in (select prosrc from pg_proc where oid = to_regprocedure('public.admin_cancel_order_shown(uuid,uuid,text,jsonb)'))) = 0
         or position('order by o.created_at, o.order_no' in (select prosrc from pg_proc where oid = to_regprocedure('public.admin_cancel_order_shown(uuid,uuid,text,jsonb)'))) > position('select * into v_o' in (select prosrc from pg_proc where oid = to_regprocedure('public.admin_cancel_order_shown(uuid,uuid,text,jsonb)')))
         or (select prosrc from pg_proc where oid = to_regprocedure('public.mark_group_paid(uuid,text,integer)')) not like '%order by created_at, order_no for update%'
         or exists (select 1 from pg_proc p where p.oid in (to_regprocedure('public.seller_cancel_order_run(uuid,text,jsonb)'), to_regprocedure('public.admin_cancel_order_shown(uuid,uuid,text,jsonb)'),
                                                            to_regprocedure('public.box_fee_give(uuid,public.orders,public.orders,text)'), to_regprocedure('public.mark_group_paid(uuid,text,integer)'))
                    and (p.prosrc like '%order by o.id%' or p.prosrc like '%order by id%'))
         or (select prosrc from pg_proc where oid = to_regprocedure('public.box_fee_give(uuid,public.orders,public.orders,text)')) not like '%''claws''%'
         or (select prosrc from pg_proc where oid = to_regprocedure('public.box_fee_give(uuid,public.orders,public.orders,text)')) not like '%''charges''%' then 'NG'
       -- box_fee_give は、完了した注文の行を押さえてから振込の鍵（admin_revert_test_order と同じ順。逆だと互いに待つ）
       when position('order by o.created_at, o.order_no' in (select prosrc from pg_proc where oid = to_regprocedure('public.box_fee_give(uuid,public.orders,public.orders,text)'))) = 0
         or position('order by o.created_at, o.order_no' in (select prosrc from pg_proc where oid = to_regprocedure('public.box_fee_give(uuid,public.orders,public.orders,text)')))
            > position('pantia.payout:' in (select prosrc from pg_proc where oid = to_regprocedure('public.box_fee_give(uuid,public.orders,public.orders,text)'))) then 'NG'
       when (select prosrc from pg_proc where oid = to_regprocedure('public.seller_stats(text)')) not like '%shipping_fee_operator%'
         or (select prosrc from pg_proc where oid = to_regprocedure('public.admin_dashboard(uuid,integer)')) not like '%seller_charge%' then 'NG'
       when (select prosrc from pg_proc where oid = to_regprocedure('public.listing_quote(public.listings,jsonb,integer,integer,integer)')) not like '%anonymous_only%'
         or (select prosrc from pg_proc where oid = to_regprocedure('public.listing_quote(public.listings,jsonb,integer,integer,integer)')) like '%anonymous_ok%'
         or (select prosrc from pg_proc where oid = to_regprocedure('public.listing_quote(public.listings,jsonb,integer,integer,integer)')) like '%cool_shipping%' then 'NG'
       -- 「代理配送で送る」の商品が買えるかは、商品の値段だけで見る（見積もり・購入の確定とも。有料のオプションで救わない。7回目の再点検 P2）
       when (select prosrc from pg_proc where oid = to_regprocedure('public.listing_quote(public.listings,jsonb,integer,integer,integer)')) not like '%proxy_price_ok(p_listing.price,%'
         or (select prosrc from pg_proc where oid = to_regprocedure('public.create_checkout(uuid,jsonb,text,jsonb)')) not like '%proxy_price_ok(v_l.price,%'
         or (select prosrc from pg_proc where oid = to_regprocedure('public.create_checkout(uuid,jsonb,text,jsonb)')) not like '%stitle%' then 'NG'
       when (select prosrc from pg_proc where oid = to_regprocedure('public.refund_notice(public.orders,public.orders)')) like '%匿名配送%'
         or (select prosrc from pg_proc where oid = to_regprocedure('public.ship_order(uuid,text,text)')) like '%匿名配送%'
         or (select prosrc from pg_proc where oid = to_regprocedure('public.ship_order(uuid,text,text)')) not like '%代理配送のため%'
         or not has_function_privilege('authenticated', 'public.ship_order(uuid,text,text)', 'EXECUTE')
         or has_function_privilege('anon', 'public.ship_order(uuid,text,text)', 'EXECUTE') then 'NG'
       else 'OK' end,
  -- 出品者の負担の代理配送の注文の数（記録）
  '出品者の負担の代理配送 ' || coalesce((select count(*)::text from public.orders where anonymous_by = 'seller'), '?') || ' 件・post-deploy の 20 は '
    || case when has_column_privilege('authenticated', 'public.orders', 'fee_rate', 'SELECT') then 'まだ' else '当てた' end
    || '（前の出品者の取り消しは画面から' || case when has_function_privilege('authenticated', 'public.seller_cancel_order(uuid,text)', 'EXECUTE') then '呼べる' else '呼べない' end || '）'
union all
select 46, 'つぶやきの動画と、管理画面のキャラとしてのつぶやき（0038）。箱は 50MB・MP4 と MOV だけ（WebM は受けない。アプリの VIDEO_MAX_BYTES・VIDEO_MIME と同じ）で、incoming は非公開・storage.objects に方針を足していない。列の check と trigger があり、関数は search_path を固定。管理と掃除の関数は service_role だけ。退会では動画と poster も消す対象に入れる。新しく付ける動画・poster・写真は、置き場にあり、置いてから 20 時間以内で、消す予定の印が無い物だけ（post_media_fresh・post_media_retired・post_media_retire）',
  case when to_regprocedure('public.admin_create_character_post(uuid,uuid,text,text[],text,text,uuid)') is null
         or to_regprocedure('public.admin_delete_character_post(uuid,uuid,text)') is null
         or to_regprocedure('public.post_media_orphans(integer)') is null
         or to_regprocedure('public.post_video_stored(text)') is null
         or to_regprocedure('public.posts_video_guard()') is null
         or to_regprocedure('public.post_media_fresh(text,text)') is null
         or to_regprocedure('public.post_media_retire(uuid,text[],text[])') is null
         or to_regclass('public.post_media_retired') is null then 'NG'
       -- 消す予定の印の表は RLS つきで、画面の利用者は読めも書けもしない
       when not (select c.relrowsecurity from pg_class c where c.oid = to_regclass('public.post_media_retired'))
         or has_table_privilege('authenticated', 'public.post_media_retired', 'SELECT')
         or has_table_privilege('anon', 'public.post_media_retired', 'SELECT')
         or has_table_privilege('authenticated', 'public.post_media_retired', 'INSERT') then 'NG'
       when (select count(*) from storage.buckets
             where (id = 'post-videos' and public) or (id = 'post-videos-incoming' and not public)) <> 2 then 'NG'
       when exists (select 1 from storage.buckets where id in ('post-videos', 'post-videos-incoming')
                    and (file_size_limit is distinct from 52428800
                         or allowed_mime_types is distinct from array['video/mp4', 'video/quicktime'])) then 'NG'
       when exists (select 1 from pg_policies where schemaname = 'storage' and tablename = 'objects'
                    and (qual like '%post-videos%' or with_check like '%post-videos%')) then 'NG'
       when (select count(*) from pg_constraint where conrelid = 'public.posts'::regclass
             and conname in ('posts_video_path_ok', 'posts_video_poster_ok', 'posts_video_alone') and convalidated) <> 3 then 'NG'
       when not exists (select 1 from pg_trigger where tgrelid = 'public.posts'::regclass and tgname = 'posts_video_guard' and tgenabled <> 'D') then 'NG'
       when not has_column_privilege('authenticated', 'public.posts', 'video_path', 'INSERT')
         or not has_column_privilege('authenticated', 'public.posts', 'video_poster_path', 'UPDATE') then 'NG'
       when exists (select 1 from pg_proc p where p.oid in (to_regprocedure('public.admin_create_character_post(uuid,uuid,text,text[],text,text,uuid)'),
                      to_regprocedure('public.admin_delete_character_post(uuid,uuid,text)'), to_regprocedure('public.post_media_orphans(integer)'),
                      to_regprocedure('public.post_video_stored(text)'), to_regprocedure('public.posts_video_guard()'),
                      to_regprocedure('public.post_media_fresh(text,text)'), to_regprocedure('public.post_media_retire(uuid,text[],text[])'))
                    and coalesce(array_to_string(p.proconfig, ','), '') not like '%search_path=%') then 'NG'
       when (select prosrc from pg_proc where oid = to_regprocedure('public.admin_create_character_post(uuid,uuid,text,text[],text,text,uuid)')) not like '%assert_admin(p_admin)%'
         or (select prosrc from pg_proc where oid = to_regprocedure('public.admin_create_character_post(uuid,uuid,text,text[],text,text,uuid)')) not like '%character_accounts%'
         or (select prosrc from pg_proc where oid = to_regprocedure('public.admin_create_character_post(uuid,uuid,text,text[],text,text,uuid)')) not like '%post.character_create%'
         or (select prosrc from pg_proc where oid = to_regprocedure('public.admin_delete_character_post(uuid,uuid,text)')) not like '%post.character_delete%'
         -- 消すパスは、ほかのつぶやきが使っていない物だけ返す（PR #47 の点検 P1-2。照らすのは post_media_retire）
         or (select prosrc from pg_proc where oid = to_regprocedure('public.post_media_retire(uuid,text[],text[])')) not like '%p.author_id = p_author%'
         -- 使っているパスはまとめて集めて照らす（P2-7）
         or (select prosrc from pg_proc where oid = to_regprocedure('public.post_media_orphans(integer)')) not like '%used_images as materialized%'
         -- 掃除が拾ってから消すまでの間に古い下書きで投稿されないよう、20 時間を超えた物は付けない（PR #47 の点検・3回目の 6）
         or (select prosrc from pg_proc where oid = to_regprocedure('public.posts_video_guard()')) not like '%pantia:media_expired%'
         -- 置き場に無い物・消す予定の印のある物も付けない。付ける側と消す側は同じ鍵で順番を決める（3回目の 3・6）
         or (select prosrc from pg_proc where oid = to_regprocedure('public.post_media_fresh(text,text)')) not like '%post_media_retired%'
         or (select prosrc from pg_proc where oid = to_regprocedure('public.post_media_fresh(text,text)')) not like '%pg_advisory_xact_lock%'
         or (select prosrc from pg_proc where oid = to_regprocedure('public.post_media_retire(uuid,text[],text[])')) not like '%pg_advisory_xact_lock%'
         or (select prosrc from pg_proc where oid = to_regprocedure('public.admin_delete_character_post(uuid,uuid,text)')) not like '%post_media_retire(%'
         or not exists (select 1 from pg_trigger t join pg_attribute a on a.attrelid = t.tgrelid and a.attnum = any (t.tgattr::int2[])
                        where t.tgrelid = 'public.posts'::regclass and t.tgname = 'posts_video_guard' and a.attname = 'image_paths')
         -- 退会で動画も消す対象に入れる（0038 の 6）
         or (select prosrc from pg_proc where oid = to_regprocedure('public.withdraw_internal(uuid,uuid,text,boolean)')) not like '%''post-videos'', to_jsonb(v_videos)%'
         or has_function_privilege('authenticated', 'public.withdraw_internal(uuid,uuid,text,boolean)', 'EXECUTE') then 'NG'
       when has_function_privilege('anon', 'public.admin_create_character_post(uuid,uuid,text,text[],text,text,uuid)', 'EXECUTE')
         or has_function_privilege('authenticated', 'public.admin_create_character_post(uuid,uuid,text,text[],text,text,uuid)', 'EXECUTE')
         or has_function_privilege('authenticated', 'public.admin_delete_character_post(uuid,uuid,text)', 'EXECUTE')
         or has_function_privilege('authenticated', 'public.post_media_orphans(integer)', 'EXECUTE')
         or has_function_privilege('anon', 'public.post_video_stored(text)', 'EXECUTE')
         or has_function_privilege('anon', 'public.post_media_fresh(text,text)', 'EXECUTE')
         or has_function_privilege('authenticated', 'public.post_media_retire(uuid,text[],text[])', 'EXECUTE') then 'NG'
       else 'OK' end, ''
union all
select 47, '年齢確認の申請で運営あての知らせを積む（0039）。kyc_applications の trigger が申請（pending）ごとに enqueue_admin_mail で1通（ニックネームは「. : / @」を全角に）。拾うのは同じ種類を1時間に1回分。表は RLS つきで利用者も service_role も直には触れない。宛先 site_settings.admin_mail_to は利用者に読ませない。関数は search_path を固定し、anon・authenticated は呼べない',
  case when to_regclass('public.admin_mail_queue') is null
         or to_regprocedure('public.enqueue_admin_mail(text,text,text,text,text)') is null
         or to_regprocedure('public.claim_admin_mail_batch(integer)') is null
         or to_regprocedure('public.admin_set_admin_mail_to(uuid,text)') is null
         or to_regprocedure('public.kyc_applications_admin_mail()') is null then 'NG'
       when not exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'site_settings' and column_name = 'admin_mail_to') then 'NG'
       when not exists (select 1 from pg_trigger where tgrelid = 'public.kyc_applications'::regclass and tgname = 'kyc_applications_admin_mail' and tgenabled <> 'D') then 'NG'
       when (select prosrc from pg_proc where oid = to_regprocedure('public.kyc_applications_admin_mail()')) not like '%enqueue_admin_mail(%'
         or (select prosrc from pg_proc where oid = to_regprocedure('public.kyc_applications_admin_mail()')) not like '%exception when others%'
         or (select prosrc from pg_proc where oid = to_regprocedure('public.kyc_applications_admin_mail()')) like '%birth_date%'
         or (select prosrc from pg_proc where oid = to_regprocedure('public.kyc_applications_admin_mail()')) like '%document_paths%'
         -- ニックネームの「. : / @」を全角にしてから載せる（リンクにさせない）
         or (select prosrc from pg_proc where oid = to_regprocedure('public.kyc_applications_admin_mail()')) not like '%translate(%' then 'NG'
       -- 同じ種類は1時間に1回分だけ拾う（運営あての通数の上限）。30日より前の行は消す
       when (select prosrc from pg_proc where oid = to_regprocedure('public.claim_admin_mail_batch(integer)')) not like '%interval ''1 hour''%'
         or (select prosrc from pg_proc where oid = to_regprocedure('public.claim_admin_mail_batch(integer)')) not like '%interval ''30 days''%' then 'NG'
       when not coalesce((select c.relrowsecurity from pg_class c where c.oid = to_regclass('public.admin_mail_queue')), false) then 'NG'
       when has_table_privilege('anon', 'public.admin_mail_queue', 'SELECT') or has_table_privilege('authenticated', 'public.admin_mail_queue', 'SELECT')
         or has_table_privilege('authenticated', 'public.admin_mail_queue', 'INSERT')
         -- service_role も直には触れない（関数だけ。SECURITY.md）
         or has_table_privilege('service_role', 'public.admin_mail_queue', 'SELECT')
         or has_table_privilege('service_role', 'public.admin_mail_queue', 'INSERT')
         or has_table_privilege('service_role', 'public.admin_mail_queue', 'UPDATE')
         or has_column_privilege('anon', 'public.site_settings', 'admin_mail_to', 'SELECT')
         or has_column_privilege('authenticated', 'public.site_settings', 'admin_mail_to', 'SELECT') then 'NG'
       when exists (select 1 from pg_proc p where p.oid in (to_regprocedure('public.enqueue_admin_mail(text,text,text,text,text)'),
                      to_regprocedure('public.claim_admin_mail_batch(integer)'), to_regprocedure('public.admin_set_admin_mail_to(uuid,text)'),
                      to_regprocedure('public.kyc_applications_admin_mail()'))
                    and (not p.prosecdef or coalesce(array_to_string(p.proconfig, ','), '') not like '%search_path=%')) then 'NG'
       when has_function_privilege('anon', 'public.enqueue_admin_mail(text,text,text,text,text)', 'EXECUTE')
         or has_function_privilege('authenticated', 'public.enqueue_admin_mail(text,text,text,text,text)', 'EXECUTE')
         or has_function_privilege('anon', 'public.claim_admin_mail_batch(integer)', 'EXECUTE')
         or has_function_privilege('authenticated', 'public.claim_admin_mail_batch(integer)', 'EXECUTE')
         or not has_function_privilege('service_role', 'public.claim_admin_mail_batch(integer)', 'EXECUTE')
         or has_function_privilege('anon', 'public.admin_set_admin_mail_to(uuid,text)', 'EXECUTE')
         or has_function_privilege('authenticated', 'public.admin_set_admin_mail_to(uuid,text)', 'EXECUTE')
         or has_function_privilege('anon', 'public.kyc_applications_admin_mail()', 'EXECUTE')
         or has_function_privilege('authenticated', 'public.kyc_applications_admin_mail()', 'EXECUTE') then 'NG'
       else 'OK' end,
  -- 宛先が入っているか（アドレスは出さない）と、待っている知らせの数。0039 の前でも止まらないように、文にしてから流す
  coalesce((xpath('/row/c/text()', query_to_xml(
    case when to_regclass('public.admin_mail_queue') is not null
              and exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'site_settings' and column_name = 'admin_mail_to')
         then 'select (case when (select admin_mail_to from public.site_settings limit 1) = '''' then ''宛先なし（管理画面のサイト設定で入れる）'' else ''宛先あり'' end)'
              || ' || '' / 待ち '' || (select count(*) from public.admin_mail_queue where mailed_at is null and created_at > now() - interval ''3 days'') || '' 件'' as c'
         else 'select ''0039 が未適用'' as c' end, false, true, '')))[1]::text, '')
union all
select 44, '代理配送の到着と再発送（0036）。記録の表 proxy_reships は RLS で購入者本人だけ（照合のメモ・登録した管理者の列は許さない・出品者は読めない・service_role も直に書けない）。管理の4つの関数は service_role だけで search_path を固定。自動の取引完了と受け取りは再発送のあと（移行前の注文は今までどおり）',
  case when to_regclass('public.proxy_reships') is null then 'NG'
       when not (select c.relrowsecurity from pg_class c where c.oid = to_regclass('public.proxy_reships')) then 'NG'
       -- 方針は購入者本人だけ（出品者の条件を足していない）
       when (select count(*) from pg_policies where schemaname = 'public' and tablename = 'proxy_reships') <> 1
         or not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'proxy_reships' and cmd = 'SELECT'
                          and qual like '%buyer_id = %auth.uid()%' and qual not like '%seller_id%') then 'NG'
       when has_table_privilege('anon', 'public.proxy_reships', 'SELECT')
         or has_table_privilege('authenticated', 'public.proxy_reships', 'INSERT')
         or has_table_privilege('authenticated', 'public.proxy_reships', 'UPDATE')
         or has_table_privilege('authenticated', 'public.proxy_reships', 'DELETE')
         or has_column_privilege('authenticated', 'public.proxy_reships', 'check_note', 'SELECT')
         or has_column_privilege('authenticated', 'public.proxy_reships', 'arrived_by', 'SELECT')
         or has_column_privilege('authenticated', 'public.proxy_reships', 'reshipped_by', 'SELECT')
         or not has_column_privilege('authenticated', 'public.proxy_reships', 'tracking_no', 'SELECT') then 'NG'
       when has_table_privilege('service_role', 'public.proxy_reships', 'INSERT')
         or has_table_privilege('service_role', 'public.proxy_reships', 'UPDATE')
         or has_table_privilege('service_role', 'public.proxy_reships', 'DELETE')
         or not has_table_privilege('service_role', 'public.proxy_reships', 'SELECT') then 'NG'
       -- 注文の表（出品者が行ごと読める）に再発送の列を足していない
       when exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'orders'
                      and (column_name like '%reship%' or column_name like '%arrived%' or column_name like '%check_note%')) then 'NG'
       when to_regprocedure('public.admin_proxy_arrived(uuid,uuid,text)') is null
         or to_regprocedure('public.admin_proxy_reship(uuid,uuid,text,text)') is null
         or to_regprocedure('public.admin_proxy_address(uuid,uuid)') is null
         or to_regprocedure('public.admin_proxy_orders(uuid,text,integer)') is null then 'NG'
       when exists (select 1 from pg_proc p where p.oid in (to_regprocedure('public.admin_proxy_arrived(uuid,uuid,text)'),
                      to_regprocedure('public.admin_proxy_reship(uuid,uuid,text,text)'), to_regprocedure('public.admin_proxy_address(uuid,uuid)'),
                      to_regprocedure('public.admin_proxy_orders(uuid,text,integer)'))
                    and (not p.prosecdef or p.prosrc not like '%assert_admin(p_admin)%'
                         or coalesce(array_to_string(p.proconfig, ','), '') not like '%search_path=%')) then 'NG'
       when exists (select 1 from unnest(array['public.admin_proxy_arrived(uuid,uuid,text)', 'public.admin_proxy_reship(uuid,uuid,text,text)',
                                               'public.admin_proxy_address(uuid,uuid)', 'public.admin_proxy_orders(uuid,text,integer)']) f
                    where has_function_privilege('anon', f, 'EXECUTE') or has_function_privilege('authenticated', f, 'EXECUTE')
                       or not has_function_privilege('service_role', f, 'EXECUTE')) then 'NG'
       -- 再発送のお知らせは購入者だけ。チャット（出品者も見る）に書かない
       when (select prosrc from pg_proc where oid = to_regprocedure('public.admin_proxy_reship(uuid,uuid,text,text)')) not like '%運営から商品を発送しました%'
         or (select prosrc from pg_proc where oid = to_regprocedure('public.admin_proxy_reship(uuid,uuid,text,text)')) like '%post_system_message%' then 'NG'
       -- 到着は同じ荷物（追跡番号が同じ）の注文だけ（箱を別々の荷物で送ったとき、届いていない方を到着にしない）
       when (select prosrc from pg_proc where oid = to_regprocedure('public.admin_proxy_arrived(uuid,uuid,text)')) not like '%tracking_no is not distinct from%' then 'NG'
       -- 自動の取引完了（0031 の郵便局留めの日数を残したまま）と受け取りは、代理配送なら再発送のあと
       when (select prosrc from pg_proc where oid = to_regprocedure('public.auto_complete_orders()')) not like '%proxy_reships%'
         or (select prosrc from pg_proc where oid = to_regprocedure('public.auto_complete_orders()')) not like '%reshipped_at%'
         or (select prosrc from pg_proc where oid = to_regprocedure('public.auto_complete_orders()')) not like '%post_office_auto_complete_days()%' then 'NG'
       when (select prosrc from pg_proc where oid = to_regprocedure('public.complete_order(uuid)')) not like '%pantia:not_reshipped%' then 'NG'
       when exists (select 1 from pg_proc p where p.oid in (to_regprocedure('public.auto_complete_orders()'), to_regprocedure('public.complete_order(uuid)'))
                    and (not p.prosecdef or coalesce(array_to_string(p.proconfig, ','), '') not like '%search_path=%')) then 'NG'
       when has_function_privilege('authenticated', 'public.auto_complete_orders()', 'EXECUTE')
         or has_function_privilege('anon', 'public.complete_order(uuid)', 'EXECUTE')
         or not has_function_privilege('authenticated', 'public.complete_order(uuid)', 'EXECUTE') then 'NG'
       else 'OK' end,
  -- 移行前に発送済みだった代理配送の注文（今までどおり発送から数える）の件数。0 でもよい（行の中身は読まない）
  '移行前の印: ' || coalesce((xpath('/row/c/text()', query_to_xml(format('select count(*) as c from %s where legacy',
    coalesce(to_regclass('public.proxy_reships')::text, '(select false as legacy where false) x')), false, true, '')))[1]::text, '表なし') || ' 件'
union all
select 48, '店舗プランの第2段（0040）。止めを外した（shop_cast_held は使えない店のキャラだけ true＝shop_ok を見る。trigger と式は残す）。注文の読み・お届け先・カート・お気に入り・コメントの削除の方針は acting_ids を使い、お届け先は代理配送を見る。注文の操作の6つの関数・shop_sales・shop_request_payout・request_payout は search_path を固定した definer で、acts_for か shop_ok を使う（キャラは request_payout を使えない）。seller_fee_rate は店のキャラも見る。台帳の種類に shop_sweep。申込みを運営へ知らせる trigger。店のキャラとのメッセージ: 会話・メッセージ・お知らせの方針と、送る・既読・ミュート・ハート・交渉中・一覧・通報の関数は acting_ids／acts_for を使い、案A の止め（trigger messages_shop_cast と open_thread の断り）は無い。店から開く shop_open_thread。follows_insert は acting_ids。claim_mail_batch は shop_ok の店だけ。再点検 #49: request_payout は承認済みの店も断る（shop_ok）。一括の申請は payouts.shop_name・shop_payee_name に申請の時の店名と名義を残す。withdraw_internal は店のキャラの注文と残高も見る。seller_can_leave は承認済みの店を断る（shop_role）。seller_cancel_order_run は seller_active を見る。中の関数は画面から呼べない',
  case when to_regprocedure('public.shop_cast_held(uuid)') is null
         or (select prosrc from pg_proc where oid = to_regprocedure('public.shop_cast_held(uuid)')) not like '%shop_ok(%' then 'NG'
       when exists (select 1 from (values ('orders', 'orders_party_read'), ('order_addresses', 'order_addresses_seller'), ('post_comments', 'post_comments_delete')) x(tbl, pol)
                    where not exists (select 1 from pg_policies p where p.schemaname = 'public' and p.tablename = x.tbl and p.policyname = x.pol
                                        and (coalesce(p.qual, '') || coalesce(p.with_check, '')) like '%acting_ids%')) then 'NG'
       when (select qual from pg_policies where schemaname = 'public' and tablename = 'order_addresses' and policyname = 'order_addresses_seller') not like '%anonymous%' then 'NG'
       when exists (select 1 from unnest(array[
                      'public.prepare_order(uuid)', 'public.ship_order(uuid,text,text)', 'public.prepare_shipment(uuid)', 'public.ship_shipment(uuid,text,text)',
                      'public.seller_cancel_order_run(uuid,text,jsonb)', 'public.seller_order_money(uuid[])', 'public.shop_sales()',
                      'public.shop_request_payout(integer)', 'public.request_payout(integer)', 'public.seller_active(uuid)', 'public.shops_admin_mail()']) f(sig)
                    where to_regprocedure(f.sig) is null
                       or not (select prosecdef from pg_proc where oid = to_regprocedure(f.sig))
                       or coalesce(array_to_string((select proconfig from pg_proc where oid = to_regprocedure(f.sig)), ','), '') not like '%search_path=%') then 'NG'
       when exists (select 1 from unnest(array['public.prepare_order(uuid)', 'public.ship_order(uuid,text,text)', 'public.prepare_shipment(uuid)',
                      'public.ship_shipment(uuid,text,text)', 'public.seller_cancel_order_run(uuid,text,jsonb)']) f(sig)
                    where (select prosrc from pg_proc where oid = to_regprocedure(f.sig)) not like '%acts_for(%'
                       or (select prosrc from pg_proc where oid = to_regprocedure(f.sig)) like '%seller_id = (select auth.uid())%') then 'NG'
       when (select prosrc from pg_proc where oid = to_regprocedure('public.seller_order_money(uuid[])')) not like '%acting_ids%'
         or (select prosrc from pg_proc where oid = to_regprocedure('public.shop_sales()')) not like '%shop_ok(%'
         or (select prosrc from pg_proc where oid = to_regprocedure('public.shop_request_payout(integer)')) not like '%shop_ok(%'
         or (select prosrc from pg_proc where oid = to_regprocedure('public.request_payout(integer)')) not like '%shop_casts%'
         or (select prosrc from pg_proc where oid = to_regprocedure('public.request_payout(integer)')) not like '%shop_ok(%'
         or (select prosrc from pg_proc where oid = to_regprocedure('public.seller_fee_rate(uuid)')) not like '%shop_casts%' then 'NG'
       when has_function_privilege('anon', 'public.shop_sales()', 'EXECUTE') or not has_function_privilege('authenticated', 'public.shop_sales()', 'EXECUTE')
         or has_function_privilege('anon', 'public.shop_request_payout(integer)', 'EXECUTE')
         or not has_function_privilege('authenticated', 'public.shop_request_payout(integer)', 'EXECUTE') then 'NG'
       when exists (select 1 from unnest(array['public.seller_active(uuid)', 'public.shops_admin_mail()', 'public.seller_cancel_order_run(uuid,text,jsonb)']) f(sig)
                    where has_function_privilege('anon', f.sig, 'EXECUTE') or has_function_privilege('authenticated', f.sig, 'EXECUTE')) then 'NG'
       when coalesce((select pg_get_constraintdef(c.oid) from pg_constraint c
                      where c.conrelid = 'public.ledger_entries'::regclass and c.conname = 'ledger_entries_kind_check'), '') not like '%shop_sweep%' then 'NG'
       when not exists (select 1 from pg_trigger where tgrelid = 'public.shops'::regclass and tgname = 'shops_admin_mail' and tgenabled <> 'D') then 'NG'
       -- 店のキャラとのメッセージ（店がキャラとして読み・返す）
       when exists (select 1 from pg_trigger where tgrelid = 'public.messages'::regclass and tgname = 'messages_shop_cast')
         or to_regprocedure('public.messages_shop_cast()') is not null
         or (select prosrc from pg_proc where oid = to_regprocedure('public.open_thread(uuid)')) like '%shop_cast_messages%' then 'NG'
       when exists (select 1 from (values ('threads', 'threads_party_read'), ('messages', 'messages_party_read')) x(tbl, pol)
                    where not exists (select 1 from pg_policies p where p.schemaname = 'public' and p.tablename = x.tbl and p.policyname = x.pol
                                        and (coalesce(p.qual, '') || coalesce(p.with_check, '')) like '%acting_ids%')) then 'NG'
       when exists (select 1 from unnest(array['public.send_message(uuid,text,text[],uuid)', 'public.mark_thread_read(uuid)', 'public.set_thread_muted(uuid,boolean)',
                                               'public.toggle_message_heart(uuid)', 'public.set_thread_negotiating(uuid,boolean)', 'public.file_report(text,uuid,text,text)',
                                               'public.shop_open_thread(uuid,uuid)']) f(sig)
                    where to_regprocedure(f.sig) is null
                       or (select prosrc from pg_proc where oid = to_regprocedure(f.sig)) not like '%acts_for%'
                       or not (select prosecdef from pg_proc where oid = to_regprocedure(f.sig))
                       or not coalesce((select 'search_path=""' = any (p.proconfig) from pg_proc p where p.oid = to_regprocedure(f.sig)), false)
                       or has_function_privilege('anon', f.sig, 'EXECUTE')
                       or not has_function_privilege('authenticated', f.sig, 'EXECUTE')) then 'NG'
       when to_regprocedure('public.my_threads()') is not null
         or (select prosrc from pg_proc where oid = to_regprocedure('public.my_threads(uuid)')) not like '%own_ids%'
         or (select prosrc from pg_proc where oid = to_regprocedure('public.my_threads(uuid)')) not like '%acts_for(p_as)%'
         or not exists (select 1 from pg_proc where oid = to_regprocedure('public.my_threads(uuid)') and pg_get_function_result(oid) like '%as_id uuid, as_name text%')
         or has_function_privilege('anon', 'public.my_threads(uuid)', 'EXECUTE')
         or (select prosrc from pg_proc where oid = to_regprocedure('public.claim_mail_batch(integer)')) not like '%shop_ok%' then 'NG'
       -- 再点検 #49（一括の申請の名義・退会・ロール・利用停止のキャラの取り消し）
       when (select count(*) from information_schema.columns
             where table_schema = 'public' and table_name = 'payouts' and column_name in ('shop_name', 'shop_payee_name')) <> 2 then 'NG'
       -- 列があると分かってから権限を見る（列が無いと has_column_privilege が止まる）
       when has_column_privilege('authenticated', 'public.payouts', 'shop_name', 'SELECT')
         or has_column_privilege('authenticated', 'public.payouts', 'shop_payee_name', 'SELECT')
         or (select prosrc from pg_proc where oid = to_regprocedure('public.shop_request_payout(integer)')) not like '%shop_payee_name%'
         or (select prosrc from pg_proc where oid = to_regprocedure('public.shop_request_payout(integer)')) not like '%from public.shops where user_id = v_uid for share%'
         or (select prosrc from pg_proc where oid = to_regprocedure('public.withdraw_internal(uuid,uuid,text,boolean)')) not like '%shop_casts%'
         or (select prosrc from pg_proc where oid = to_regprocedure('public.seller_can_leave(uuid)')) not like '%shop_role%'
         or has_function_privilege('authenticated', 'public.seller_can_leave(uuid)', 'EXECUTE')
         or (select prosrc from pg_proc where oid = to_regprocedure('public.seller_cancel_order_run(uuid,text,jsonb)')) not like '%seller_active(%' then 'NG'
       else 'OK' end,
  -- 店の一括の振込申請の件数（記録。行の中身は読まない）。0040 の前でも止まらないように、列があるときだけ文にしてから流す
  '店の一括の振込申請: ' || coalesce((xpath('/row/c/text()', query_to_xml(
    case when exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'payouts' and column_name = 'shop_name')
         then 'select count(*)::text || '' 件'' as c from public.payouts where shop_name is not null'
         else 'select ''0040 が未適用'' as c' end, false, true, '')))[1]::text, '?')
union all
select 49, '保留のメッセージの知らせ・つぶやきの URL を断る（0041）',
  case when to_regprocedure('public.contains_url(text)') is null
         or to_regprocedure('public.messages_held_admin_mail()') is null
         or to_regprocedure('public.posts_url_guard()') is null then 'NG'
       when (select count(*) from pg_trigger t where not t.tgisinternal and t.tgenabled = 'O' and (
               (t.tgrelid = 'public.messages'::regclass and t.tgname in ('messages_held_admin_mail_ins', 'messages_held_admin_mail_upd'))
               or (t.tgrelid = 'public.posts'::regclass and t.tgname = 'posts_url_guard'))) <> 3
         or has_function_privilege('anon', to_regprocedure('public.contains_url(text)'), 'EXECUTE')
         or not has_function_privilege('authenticated', to_regprocedure('public.contains_url(text)'), 'EXECUTE')
         or has_function_privilege('authenticated', to_regprocedure('public.messages_held_admin_mail()'), 'EXECUTE') then 'NG'
       else 'OK' end,
  'trigger 3本（messages 2・posts 1）と関数の権限'
union all
select 50, 'カテゴリ「画像・動画」（0042）',
  case when to_regprocedure('public.deliver_media_order(uuid)') is null
         or to_regprocedure('public.listings_media()') is null then 'NG'
       when not exists (select 1 from pg_trigger t where t.tgrelid = 'public.listings'::regclass and t.tgname = 'listings_media' and t.tgenabled = 'O')
         or (select count(*) from pg_constraint c where c.conrelid = 'public.listings'::regclass and c.convalidated
               and c.conname in ('listings_category_check', 'listings_complete') and pg_get_constraintdef(c.oid) like '%media%') <> 2
         or (select prosrc from pg_proc where oid = to_regprocedure('public.create_checkout(uuid,jsonb,text,jsonb)')) not like '%v_phys%'
         or (select prosrc from pg_proc where oid = to_regprocedure('public.prepare_order(uuid)')) not like '%<> ''media''%'
         or (select prosrc from pg_proc where oid = to_regprocedure('public.ship_order(uuid,text,text)')) not like '%<> ''media''%'
         or not (select prosecdef from pg_proc where oid = to_regprocedure('public.deliver_media_order(uuid)'))
         or not coalesce((select 'search_path=""' = any (p.proconfig) from pg_proc p where p.oid = to_regprocedure('public.deliver_media_order(uuid)')), false)
         or has_function_privilege('anon', to_regprocedure('public.deliver_media_order(uuid)'), 'EXECUTE')
         or not has_function_privilege('authenticated', to_regprocedure('public.deliver_media_order(uuid)'), 'EXECUTE')
         or has_function_privilege('authenticated', to_regprocedure('public.listings_media()'), 'EXECUTE') then 'NG'
       else 'OK' end,
  '画像・動画の出品: ' || (select count(*)::text from public.listings where category = 'media') || ' 件'
union all
select 52, '管理者が運営のキャラを代わりに操作する（0043）',
  case when exists (select 1 from unnest(array['public.own_ids()', 'public.operated_character_ids()', 'public.acting_ids()', 'public.operated_character_profile(uuid)',
                      'public.admin_create_managed_character(uuid,uuid,text)', 'public.admin_character_stats(uuid,uuid[])', 'public.is_admin_character(uuid,uuid)']) f(sig)
                    where to_regprocedure(f.sig) is null
                       or not (select prosecdef from pg_proc where oid = to_regprocedure(f.sig))
                       or not coalesce((select 'search_path=""' = any (p.proconfig) from pg_proc p where p.oid = to_regprocedure(f.sig)), false)) then 'NG'
       -- 広げるのは、二段階認証まで済んだ管理者と、店舗・店のキャストでないキャラだけ
       when exists (select 1 from unnest(array['%aal2%', '%admin_users%', '%shop_casts%', '%public.shops%']) w(pat)
                    where (select prosrc from pg_proc where oid = to_regprocedure('public.operated_character_ids()')) not like w.pat)
         or (select prosrc from pg_proc where oid = to_regprocedure('public.acting_ids()')) not like '%operated_character_ids%'
         or (select prosrc from pg_proc where oid = to_regprocedure('public.acting_ids()')) not like '%own_ids%' then 'NG'
       -- 管理者自身の用事（お知らせ・買い物・フォロー）には混ぜない
       when exists (select 1 from (values ('notifications', 'notifications_own_read'), ('notifications', 'notifications_own_update'), ('notifications', 'notifications_own_delete'),
                                          ('cart_items', 'cart_own_insert'), ('favorites', 'favorites_own_insert'), ('follows', 'follows_insert')) x(tbl, pol)
                    where not exists (select 1 from pg_policies p where p.schemaname = 'public' and p.tablename = x.tbl and p.policyname = x.pol
                                        and (coalesce(p.qual, '') || coalesce(p.with_check, '')) like '%own_ids%')) then 'NG'
       when has_function_privilege('anon', 'public.operated_character_ids()', 'EXECUTE')
         or has_function_privilege('anon', 'public.operated_character_profile(uuid)', 'EXECUTE')
         or not has_function_privilege('authenticated', 'public.operated_character_profile(uuid)', 'EXECUTE')
         or exists (select 1 from unnest(array['public.admin_create_managed_character(uuid,uuid,text)', 'public.admin_character_stats(uuid,uuid[])', 'public.is_admin_character(uuid,uuid)']) f(sig)
                    where has_function_privilege('anon', f.sig, 'EXECUTE') or has_function_privilege('authenticated', f.sig, 'EXECUTE')) then 'NG'
       when (select prosrc from pg_proc where oid = to_regprocedure('public.claim_mail_batch(integer)')) not like '%enqueue_admin_mail%' then 'NG'
       else 'OK' end,
  'メール無しのキャラ: ' || (select count(*)::text from public.character_accounts where created_via = 'managed') || ' 人'
union all
select 51, 'おすすめ（recommendations）と、公開のランキングに件数・固定の印を出さない（0044）',
  case when to_regclass('public.recommendations') is null
         or to_regprocedure('public.weekly_ranking_rows(text,integer)') is null
         or to_regprocedure('public.admin_recommend(uuid,text,uuid)') is null
         or to_regprocedure('public.admin_unrecommend(uuid,text,uuid)') is null then 'NG'
       when has_table_privilege('anon', to_regclass('public.recommendations'), 'SELECT')
         or has_table_privilege('authenticated', to_regclass('public.recommendations'), 'SELECT')
         or has_table_privilege('service_role', to_regclass('public.recommendations'), 'INSERT')
         or has_table_privilege('service_role', to_regclass('public.recommendations'), 'DELETE')
         or has_function_privilege('anon', to_regprocedure('public.weekly_ranking_rows(text,integer)'), 'EXECUTE')
         or has_function_privilege('authenticated', to_regprocedure('public.weekly_ranking_rows(text,integer)'), 'EXECUTE')
         or not has_function_privilege('service_role', to_regprocedure('public.weekly_ranking_rows(text,integer)'), 'EXECUTE')
         or not has_function_privilege('anon', to_regprocedure('public.weekly_ranking(text,integer)'), 'EXECUTE')
         or has_function_privilege('authenticated', to_regprocedure('public.admin_recommend(uuid,text,uuid)'), 'EXECUTE')
         or has_function_privilege('authenticated', to_regprocedure('public.admin_unrecommend(uuid,text,uuid)'), 'EXECUTE') then 'NG'
       -- 実際の返り値で見る（関数が無いときも全体が走るよう、文にして実行する）。NG の行の数を数える:
       --   ・公開の並びが運営用の並びと違う ・公開の項目が決めた物以外にある（件数・固定の印） ・出ている固定が、決めた順位より下にある
       when coalesce((xpath('/row/c/text()', query_to_xml($q$
         with k(kind) as (values ('sellers'), ('listings')),
           pub as (select k.kind, e.x, e.ord from k, jsonb_array_elements(public.weekly_ranking(k.kind, 50)) with ordinality as e(x, ord)),
           adm as (select k.kind, e.x, e.ord from k, jsonb_array_elements(public.weekly_ranking_rows(k.kind, 50)) with ordinality as e(x, ord))
         select (select count(*) from pub full join adm using (kind, ord) where pub.x ->> 'id' is distinct from adm.x ->> 'id')
              + (select count(*) from pub, jsonb_object_keys(pub.x) as f(name) where f.name <> all (case when pub.kind = 'listings'
                  then array['id','title','price','category','image_path','like_count','seller_id','seller_name','status','recommended']
                  else array['id','public_name','avatar_path','age','occupation','follower_count','last_seen_at','rating','rating_count','recommended'] end))
              + (select count(*) from public.ranking_pins p join adm on adm.kind = p.kind and adm.x ->> 'id' = p.target_id::text
                  where adm.ord > p.position or (adm.x ->> 'pinned') is distinct from 'true') as c
         $q$, false, true, '')))[1]::text, '1') <> '0' then 'NG'
       else 'OK' end, ''
union all
select 54, '店舗の発送の連絡（追跡番号なし）・登録の項目・受付の既定（0046）',
  case when to_regprocedure('public.ship_tracking_optional(uuid)') is null then 'NG'
       when has_function_privilege('authenticated', to_regprocedure('public.ship_tracking_optional(uuid)'), 'EXECUTE')
         or has_function_privilege('anon', to_regprocedure('public.ship_tracking_optional(uuid)'), 'EXECUTE')
         or not (select prosecdef from pg_proc where oid = to_regprocedure('public.ship_tracking_optional(uuid)'))
         or (select prosrc from pg_proc where oid = to_regprocedure('public.ship_order(uuid,text,text)')) not like '%ship_tracking_optional(%'
         or (select prosrc from pg_proc where oid = to_regprocedure('public.ship_shipment(uuid,text,text)')) not like '%ship_tracking_optional(%'
         or (select prosrc from pg_proc where oid = to_regprocedure('public.admin_proxy_arrived(uuid,uuid,text)')) not like '%o.shipped_at is not distinct from v_o.shipped_at%'
         or (select prosrc from pg_proc where oid = to_regprocedure('public.shop_create_cast(uuid,uuid,date,text,text)')) not like '%accept_messages = true%'
         or (select count(*) from pg_constraint c where c.conrelid = 'public.shops'::regclass and c.convalidated
               and c.conname in ('shops_rep_name_check', 'shops_payee_name_check') and pg_get_constraintdef(c.oid) not like '%>= 1%') <> 2 then 'NG'
       else 'OK' end,
  '受付を ON にしたキャスト: ' || (select count(*)::text from public.audit_logs where action = 'shop.cast_messages_on') || ' 人'
union all
-- 番号は 0045 に合わせて飛ばしてある（ほかの枝の 51〜 とぶつけない）
select 60, 'フォロー・いいねの通知（0045）',
  case when to_regclass('public.reactions') is null then 'NG'
       when not (select relrowsecurity from pg_class where oid = to_regclass('public.reactions'))
         or has_table_privilege('anon', to_regclass('public.reactions'), 'SELECT')
         or has_table_privilege('authenticated', to_regclass('public.reactions'), 'SELECT')
         or has_table_privilege('service_role', to_regclass('public.reactions'), 'SELECT, INSERT, UPDATE, DELETE')
         or (select count(*) from pg_trigger t where t.tgenabled = 'O' and not t.tgisinternal
               and t.tgname in ('follows_reaction', 'post_likes_reaction', 'favorites_reaction', 'blocks_reactions', 'profiles_withdrawn_reactions', 'listings_deleted_reactions')) <> 6
         or (select prosrc from pg_proc where oid = to_regprocedure('public.follows_count()')) like '%notify(%'
         or (select prosrc from pg_proc where oid = to_regprocedure('public.cleanup_retention()')) not like '%public.reactions%'
         or has_function_privilege('anon', to_regprocedure('public.my_reactions(uuid,integer,integer)'), 'EXECUTE')
         or not has_function_privilege('authenticated', to_regprocedure('public.my_reactions(uuid,integer,integer)'), 'EXECUTE')
         or not has_function_privilege('authenticated', to_regprocedure('public.my_reactions_unread()'), 'EXECUTE')
         or not has_function_privilege('authenticated', to_regprocedure('public.my_reactions_mark_read(uuid,timestamp with time zone)'), 'EXECUTE')
         or has_function_privilege('authenticated', to_regprocedure('public.reactions_grouped(uuid[],integer,integer)'), 'EXECUTE')
         or has_function_privilege('authenticated', to_regprocedure('public.admin_reactions(uuid,uuid,integer,integer)'), 'EXECUTE')
         or has_function_privilege('authenticated', to_regprocedure('public.admin_reactions_unread(uuid)'), 'EXECUTE')
         or has_function_privilege('authenticated', to_regprocedure('public.admin_reactions_mark_read(uuid,uuid,timestamp with time zone)'), 'EXECUTE') then 'NG'
       else 'OK' end,
  '表の権限・trigger 6本・関数の権限'
union all
select 61, '代理配送の作業の知らせ（0047）',
  case when (select count(*) from pg_trigger t where t.tgenabled = 'O' and not t.tgisinternal and t.tgname = 'orders_proxy_admin_mail'
               and t.tgrelid = 'public.orders'::regclass) <> 1
         or has_function_privilege('authenticated', to_regprocedure('public.orders_proxy_admin_mail()'), 'EXECUTE')
         or (select prosrc from pg_proc where oid = to_regprocedure('public.admin_proxy_reship(uuid,uuid,text,text)')) not like '%v_o.seller_id, ''order''%'
         or (select prosrc from pg_proc where oid = to_regprocedure('public.admin_proxy_orders(uuid,text,integer)')) not like '%seller_tracking%'
         or not has_function_privilege('service_role', to_regprocedure('public.admin_proxy_counts(uuid)'), 'EXECUTE')
         or has_function_privilege('authenticated', to_regprocedure('public.admin_proxy_counts(uuid)'), 'EXECUTE')
         or has_function_privilege('authenticated', to_regprocedure('public.admin_proxy_orders(uuid,text,integer)'), 'EXECUTE')
         or has_function_privilege('authenticated', to_regprocedure('public.admin_proxy_reship(uuid,uuid,text,text)'), 'EXECUTE') then 'NG'
       else 'OK' end,
  '代理配送の送り先: ' || (select case when coalesce(forwarding_address, '') = '' then '空（設定が要る）' else '設定あり' end from public.site_settings where id)
order by no;
