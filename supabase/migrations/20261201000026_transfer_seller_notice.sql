-- 0026 振込の注文: 注文が入った時点で売手に知らせる・期限切れの取り消しも売手に知らせる・振込先を1行ずつ（先方の声 ㉛㉟ 2026-12-01）
--
-- ㉛「商品が購入されたメール、支払いが完了したメールが届きませんでした」
--   本番の記録では入金の確認のあとのメールは送れていた。振込の注文では、入金を運営が確かめるまで売手に何も届かない作りだった。
--   ・create_checkout（0011 の定義のまま）: 振込の注文を1件作るごとに、その売手に「新しい注文が入りました（入金待ち）」
--     （本文に「入金の確認が済むまで発送しないでください」）。カード・PayPay は今までどおり支払いのあとの「新しい注文が入りました」
--   ・cancel_expired_orders（0004 の定義のまま）: 期限切れで取り消した振込の注文の売手に「入金がなく注文が取り消されました」。
--     返す行は変えない（lib/order-sweep.ts が使う）
--   ・cancel_my_pending_group（0009 の定義のまま）: 購入者が入金の前に自分で取り消した振込の注文の売手に「入金前に注文が取り消されました」。
--     「入金待ち」を受けた売手を待たせたままにしない。返す件数・エラーは変えない
-- ㉟「メールに届く振込先の記載が改行なく連続で続いており見づらかった」
--   ・振込のご案内の本文を、金額・振込名義・振込先（銀行名・支店名・口座の種類・口座番号・口座名義）の1行ずつにする
-- メールの目録（lib/mail-templates.ts）に題を3つ足す（tests/unit/mail-templates.test.ts が 1対1 を見張る）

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
  v_fee     integer;
  v_code    text;
  v_try     integer;
  v_name    text := btrim(coalesce(p_address ->> 'name', ''));
  v_postal  text := btrim(coalesce(p_address ->> 'postal', ''));
  v_pref    text := btrim(coalesce(p_address ->> 'prefecture', ''));
  v_addr1   text := btrim(coalesce(p_address ->> 'address1', ''));
  v_addr2   text := btrim(coalesce(p_address ->> 'address2', ''));
  v_phone   text := regexp_replace(coalesce(p_address ->> 'phone', ''), '[^0-9]', '', 'g');
begin
  select * into v_set from public.site_settings where id;
  if v_set.maintenance then
    raise exception 'pantia:maintenance';
  end if;
  select * into v_me from public.profiles where id = p_buyer;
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
  if char_length(v_name) not between 1 and 30 or v_postal !~ '^[0-9]{3}-?[0-9]{4}$' or char_length(v_pref) not between 2 and 4
     or char_length(v_addr1) not between 1 and 100 or char_length(v_addr2) > 100 or v_phone !~ '^0[0-9]{9,10}$'
     or (v_name || v_pref || v_addr1 || v_addr2) ~ '[[:cntrl:]]' then
    raise exception 'pantia:bad_address' using errcode = '22023';
  end if;
  if v_postal !~ '-' then
    v_postal := substr(v_postal, 1, 3) || '-' || substr(v_postal, 4);
  end if;
  v_expires := now() + case when p_method in ('bank', 'transfer') then interval '72 hours' else interval '30 minutes' end;

  for v_item in select value from jsonb_array_elements(p_items) loop
    if coalesce(v_item ->> 'listing_id', '') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
      raise exception 'pantia:bad_items' using errcode = '22023';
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
    v_q := public.listing_quote(v_l, v_item -> 'options', v_set.video_fee, v_set.extend_fee_per_day, v_set.anonymous_fee);
    v_sub := (v_q ->> 'subtotal')::integer;
    v_fee := round(v_sub * v_set.fee_rate)::integer;
    begin
      insert into public.orders (
        group_id, buyer_id, seller_id, listing_id, title, category, image_path, base_price, worn_days, worn_surcharge,
        options, video_fee, anonymous_fee, extras_fee, subtotal, total, fee_rate, fee, seller_net, anonymous, single_stock,
        payment_method, expires_at
      ) values (
        v_group, p_buyer, v_l.seller_id, v_l.id, v_l.title, v_l.category, v_l.image_paths[1], v_l.price,
        (v_q ->> 'worn_days')::smallint, (v_q ->> 'worn_surcharge')::integer,
        jsonb_build_object('worn_days', v_q -> 'worn_days', 'photo', v_q -> 'photo', 'letter', v_q -> 'letter',
                           'anonymous', v_q -> 'anonymous', 'video', v_q -> 'video', 'extras', v_q -> 'extras'),
        (v_q ->> 'video_fee')::integer, (v_q ->> 'anonymous_fee')::integer, (v_q ->> 'extras_fee')::integer,
        v_sub, (v_q ->> 'total')::integer,
        v_set.fee_rate, v_fee, v_sub - v_fee, (v_q ->> 'anonymous')::boolean, v_l.stock_mode = 'single',
        p_method, v_expires
      ) returning id, order_no into v_order, v_no;
    exception when unique_violation then
      raise exception 'pantia:reserved';
    end;
    insert into public.order_addresses (order_id, buyer_id, name, postal, prefecture, address1, address2, phone)
    values (v_order, p_buyer, v_name, v_postal, v_pref, v_addr1, v_addr2, v_phone);
    -- 振込の注文は、入金を確かめるまで売手に何も届かなかった（0026）。注文が入った時点で知らせ、発送はまだと書く。
    -- リンクは商品ページ（「取引中」が出る）。売手は入金前の注文ページを開けない（app/orders/[id] が 404 にする）
    if p_method = 'transfer' then
      perform public.notify(v_l.seller_id, 'order', '新しい注文が入りました（入金待ち）',
        '注文 #' || v_no || '　' || v_l.title || '。入金の確認が済むまで発送しないでください。確認できたらお知らせします。',
        '/items/' || v_l.id::text);
    end if;
    v_total := v_total + (v_q ->> 'total')::integer;
    v_ids := v_ids || v_order;
  end loop;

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

-- 期限切れの取り消し（cron。service_role だけ）。振込の注文は売手にも知らせる（0026）
create or replace function public.cancel_expired_orders()
returns table (order_id uuid, group_id uuid, payment_method text, payment_ref text)
language plpgsql
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_o public.orders;
begin
  for v_o in
    update public.orders o
    set status = 'cancelled', cancelled_at = now(), cancel_reason = 'expired'
    where o.status = 'pending' and o.expires_at < now()
    returning o.*
  loop
    if v_o.payment_method = 'transfer' then
      perform public.notify(v_o.seller_id, 'order', '入金がなく注文が取り消されました',
        '注文 #' || v_o.order_no || '　' || v_o.title || '。期限までにお振込が確認できなかったため、取り消しました。',
        '/orders/' || v_o.id::text);
    end if;
    order_id := v_o.id;
    group_id := v_o.group_id;
    payment_method := v_o.payment_method;
    payment_ref := v_o.payment_ref;
    return next;
  end loop;
end;
$$;
revoke all on function public.cancel_expired_orders() from public, anon, authenticated;
grant execute on function public.cancel_expired_orders() to service_role;

-- 購入者が入金の前に自分で取り消す（0009 の定義のまま）。振込の注文は売手にも知らせる（0026）
create or replace function public.cancel_my_pending_group(p_group uuid)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_me uuid := auth.uid();
  v_n  integer := 0;
  v_o  public.orders;
begin
  if v_me is null then
    raise exception 'pantia:not_allowed' using errcode = '42501';
  end if;
  perform 1 from public.orders where group_id = p_group and buyer_id = v_me for update;
  for v_o in
    update public.orders o
    set status = 'cancelled', cancelled_at = now(), cancel_reason = 'buyer_cancelled'
    where o.group_id = p_group and o.buyer_id = v_me and o.status = 'pending'
    returning o.*
  loop
    v_n := v_n + 1;
    if v_o.payment_method = 'transfer' then
      perform public.notify(v_o.seller_id, 'order', '入金前に注文が取り消されました',
        '注文 #' || v_o.order_no || '　' || v_o.title || '。購入者が入金の前に注文を取り消しました。発送は不要です。',
        '/orders/' || v_o.id::text);
    end if;
  end loop;
  if v_n = 0 then
    raise exception 'pantia:bad_state';
  end if;
  perform public.audit(v_me, 'order.buyer_cancel_pending', 'order_group', p_group::text, jsonb_build_object('count', v_n));
  return v_n;
end;
$$;
revoke all on function public.cancel_my_pending_group(uuid) from public, anon;
grant execute on function public.cancel_my_pending_group(uuid) to authenticated;
