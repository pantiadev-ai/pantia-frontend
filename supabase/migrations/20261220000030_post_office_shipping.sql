-- 0030 郵便局留めと配送方法（先方の依頼 2026-12-20）
--
-- 先方の依頼:
--   ・受け取り方に「郵便局留め（自宅住所を出品者に知らせず、指定の郵便局で受け取る）」を足す。
--     受取郵便局名・局の郵便番号と住所・受取人の氏名（フルネーム）は必須、電話番号は任意
--   ・配送方法を選ばせ、金額の計算に入れる:
--       日本郵便 送料着払いゆうパック ¥0（受け取りのときに送料を払う）／レターパックプラス ¥600／レターパックライト ¥430／
--       ヤマト 送料着払い ヤマト宅急便 ¥0／ヤマト 送料着払い クール ヤマト宅急便 ¥0
--     郵便局留めは日本郵便の3つだけ
--   ・郵便局留めの注文では、出品者に自宅住所ではなく「局の住所・〇〇郵便局留・購入者の氏名」を見せる
--
-- 決まり:
--   ・送料は注文ごと（1点ずつ）。1回の購入の配送方法は1つで、まとめ買いの各注文に同じ配送方法と送料を付ける
--     （注文は出品ごとに発送・追跡・取り消しをするため。まとめて1つの箱で送る作りは今は無い）
--   ・合計 = 小計 ＋ 匿名配送 ＋ 送料。手数料と売上は public.order_money（送料の行き先は public.shipping_fee_to の1か所で分ける）
--     送料の行き先は社長の答えまで仮に 'seller'（出品者の売上に入れ、販売手数料はかけない）。
--     画面の見込み（lib/price-estimate.ts の SHIPPING_FEE_TO と orderMoney）と同じ分かれ道にしてある
--   ・注文ごとに送料の行き先を写す（orders.shipping_fee_to）。あとで行き先を替えても、前の注文の売上の式は崩れない
--   ・郵便局留めの受取先は order_addresses に入れる（同じ RLS・同じ消す時期 = 取引の終わりから90日。28 §P1）。
--     受け取り方（delivery）と郵便局名（post_office）を足し、郵便局留めのときだけ電話番号を任意にする
--   ・配送方法を送らない呼び出し（migration を当ててからアプリを出すまでの前の画面）は、配送方法なし・送料 0 で通す。
--     新しい画面は必ず送る（lib/checkout-input.ts で必須）
--   ・create_checkout の引数と権限は 0028 と同じ（service_role だけ）。配送方法は p_address の "ship" で受ける
-- RLS は変えない: 出品者は「匿名配送でない・支払い済み〜発送済み」の間だけ order_addresses を読める（郵便局留めも同じ）

-- -----------------------------------------------------------------------------
-- 1. 配送方法と送料（画面の lib/shipping.ts の SHIP_METHODS と同じ値。postcheck 37 で確かめる）
-- -----------------------------------------------------------------------------
create or replace function public.ship_method_fee(p_ship text)
returns integer
language sql
immutable
set search_path = ''
as $$
  select case p_ship
    when 'yupack_cod'       then 0    -- 日本郵便 送料着払いゆうパック（受け取りのときに払う）
    when 'letterpack_plus'  then 600  -- 日本郵便 レターパックプラス（4kg以内）
    when 'letterpack_light' then 430  -- 日本郵便 レターパックライト（厚さ3cm以内・4kg以内）
    when 'yamato_cod'       then 0    -- ヤマト 送料着払い ヤマト宅急便
    when 'yamato_cool_cod'  then 0    -- ヤマト 送料着払い クール ヤマト宅急便
  end;
$$;

-- 郵便局留めで選べる（日本郵便の）配送方法か
create or replace function public.ship_method_japanpost(p_ship text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select p_ship in ('yupack_cod', 'letterpack_plus', 'letterpack_light');
$$;

-- 送料の行き先（社長の答えまで仮）。替えるときはここと lib/price-estimate.ts の SHIPPING_FEE_TO を同じ値にする
--   'seller'     出品者の売上に入れ、販売手数料はかけない（仮）
--   'seller_fee' 出品者の売上に入れ、商品と同じ率の販売手数料をかける
--   'operator'   運営が受け取る（出品者の売上に入れない）
create or replace function public.shipping_fee_to()
returns text
language sql
immutable
set search_path = ''
as $$
  select 'seller'::text;
$$;

-- 手数料と売上（create_checkout と画面の見込み lib/price-estimate.ts の orderMoney が同じ式）
--   小計 = 商品 ＋ 着用の延長 ＋ 動画 ＋ 有料オプション（匿名配送と送料は含まない）
create or replace function public.order_money(p_subtotal integer, p_shipping integer, p_fee_rate numeric)
returns jsonb
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_to  text := public.shipping_fee_to();
  v_fee integer;
begin
  if v_to = 'seller_fee' then
    v_fee := round((p_subtotal + p_shipping) * p_fee_rate)::integer;
    return jsonb_build_object('fee', v_fee, 'seller_net', p_subtotal + p_shipping - v_fee);
  end if;
  v_fee := round(p_subtotal * p_fee_rate)::integer;
  if v_to = 'operator' then
    return jsonb_build_object('fee', v_fee, 'seller_net', p_subtotal - v_fee);
  end if;
  return jsonb_build_object('fee', v_fee, 'seller_net', p_subtotal - v_fee + p_shipping);
end;
$$;
revoke all on function public.ship_method_fee(text) from public, anon, authenticated;
revoke all on function public.ship_method_japanpost(text) from public, anon, authenticated;
revoke all on function public.shipping_fee_to() from public, anon, authenticated;
revoke all on function public.order_money(integer, integer, numeric) from public, anon, authenticated;

-- -----------------------------------------------------------------------------
-- 2. 注文: 配送方法・送料・送料の行き先（買った時点の写し）
-- -----------------------------------------------------------------------------
alter table public.orders
  add column ship_method text
    constraint orders_ship_method_check
    check (ship_method in ('yupack_cod', 'letterpack_plus', 'letterpack_light', 'yamato_cod', 'yamato_cool_cod')),
  add column shipping_fee integer not null default 0 constraint orders_shipping_fee_check check (shipping_fee >= 0),
  add column shipping_fee_to text not null default 'seller'
    constraint orders_shipping_fee_to_check check (shipping_fee_to in ('seller', 'seller_fee', 'operator'));
alter table public.orders add constraint orders_shipping_needs_method check (ship_method is not null or shipping_fee = 0);

-- 合計と売上の決まりを、送料を入れた形に替える（0004 の名前の無い check を、中身で見つけて外す）
do $$
declare r record;
begin
  for r in
    select c.conname from pg_constraint c
    where c.conrelid = 'public.orders'::regclass and c.contype = 'c'
      and (pg_get_constraintdef(c.oid) like '%total = (subtotal + anonymous_fee)%'
           or pg_get_constraintdef(c.oid) like '%seller_net = (subtotal - fee)%')
  loop
    execute format('alter table public.orders drop constraint %I', r.conname);
  end loop;
end $$;
alter table public.orders
  add constraint orders_total_ok check (total = subtotal + anonymous_fee + shipping_fee),
  add constraint orders_seller_net_ok
    check (seller_net = subtotal - fee + case when shipping_fee_to = 'operator' then 0 else shipping_fee end);
grant select (ship_method, shipping_fee, shipping_fee_to) on public.orders to authenticated;

-- -----------------------------------------------------------------------------
-- 3. お届け先: 受け取り方と郵便局名。郵便局留めのときだけ電話番号は任意
--   局の郵便番号・住所は postal・prefecture・address1（・address2）、受取人の氏名は name に入れる
-- -----------------------------------------------------------------------------
alter table public.order_addresses
  add column delivery text not null default 'home'
    constraint order_addresses_delivery_check check (delivery in ('home', 'post_office')),
  add column post_office text not null default ''
    constraint order_addresses_post_office_check check (char_length(post_office) <= 30 and post_office !~ '[[:cntrl:]]');
do $$
declare r record;
begin
  for r in
    select c.conname from pg_constraint c
    where c.conrelid = 'public.order_addresses'::regclass and c.contype = 'c'
      and pg_get_constraintdef(c.oid) like '%phone ~ %' and pg_get_constraintdef(c.oid) not like '%phone = %'
  loop
    execute format('alter table public.order_addresses drop constraint %I', r.conname);
  end loop;
end $$;
alter table public.order_addresses
  add constraint order_addresses_phone_check check (phone = '' or phone ~ '^0[0-9]{9,10}$'),
  add constraint order_addresses_delivery_ok check (
    (delivery = 'home' and post_office = '' and phone <> '')
    or (delivery = 'post_office' and char_length(post_office) >= 4 and post_office ~ '郵便局$')
  );

-- -----------------------------------------------------------------------------
-- 4. 買う: 受け取り方・郵便局留めの受取先・配送方法を受ける（引数と権限は 0028 と同じ）
--   p_address: {"delivery":"home"|"post_office","post_office":"〇〇郵便局","name","postal","prefecture","address1","address2","phone","ship"}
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
  v_ship    text := p_address ->> 'ship';
  v_sfee    integer := 0;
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
  -- 配送方法（送らない前の画面は null・送料 0）。郵便局留めは日本郵便の3つだけ
  if coalesce(jsonb_typeof(p_address -> 'ship'), 'null') not in ('string', 'null')
     or (v_ship is not null and public.ship_method_fee(v_ship) is null)
     or (v_deliv = 'post_office' and not coalesce(public.ship_method_japanpost(v_ship), false)) then
    raise exception 'pantia:bad_ship' using errcode = '22023';
  end if;
  v_sfee := coalesce(public.ship_method_fee(v_ship), 0);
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
    -- 手数料と売上（送料の行き先で分ける。0030）
    v_money := public.order_money(v_sub, v_sfee, v_set.fee_rate);
    begin
      insert into public.orders (
        group_id, buyer_id, seller_id, listing_id, title, category, image_path, base_price, worn_days, worn_surcharge,
        options, video_fee, anonymous_fee, extras_fee, subtotal, total, fee_rate, fee, seller_net, anonymous, single_stock,
        payment_method, expires_at, ship_method, shipping_fee, shipping_fee_to
      ) values (
        v_group, p_buyer, v_l.seller_id, v_l.id, v_l.title, v_l.category, v_l.image_paths[1], v_l.price,
        (v_q ->> 'worn_days')::smallint, (v_q ->> 'worn_surcharge')::integer,
        jsonb_build_object('worn_days', v_q -> 'worn_days', 'photo', v_q -> 'photo', 'letter', v_q -> 'letter',
                           'anonymous', v_q -> 'anonymous', 'video', v_q -> 'video', 'extras', v_q -> 'extras'),
        (v_q ->> 'video_fee')::integer, (v_q ->> 'anonymous_fee')::integer, (v_q ->> 'extras_fee')::integer,
        v_sub, (v_q ->> 'total')::integer + v_sfee,
        v_set.fee_rate, (v_money ->> 'fee')::integer, (v_money ->> 'seller_net')::integer,
        (v_q ->> 'anonymous')::boolean, v_l.stock_mode = 'single',
        p_method, v_expires, v_ship, v_sfee, public.shipping_fee_to()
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
    v_total := v_total + (v_q ->> 'total')::integer + v_sfee;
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
