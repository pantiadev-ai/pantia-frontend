-- 0028 振込の注文の売手へのお知らせのリンクを、その注文のページにする（先方の声 ㊳ 2026-12-04）
--
-- ㊳「購入者がオプションを付けて購入しましたが、売り手のお知らせに届いたページを見ますとオプションが追加されてませんでした」
--   0026 の「新しい注文が入りました（入金待ち）」のリンクは商品ページだった（売手は入金前の注文ページを開けなかったため）。
--   商品ページは商品の値段しか出さないので、選ばれたオプションも、購入者が払う合計も見えなかった。
--   ・create_checkout（0026 の定義のまま）: リンクを '/orders/' || 注文の id にする。変えるのはその所とコメントだけ
--     （app/orders/[id] は、売手にも入金前の注文を見せるようにした。発送の操作・お届け先・購入者の名前・メッセージは入金のあとだけ）
--   ・もう出ている「新しい注文が入りました（入金待ち）」のリンク（/items/…）を、本文の「注文 #番号」から引いた注文ページへ書き換える。
--     注文番号・売手・商品の3つが合う注文だけ。合わない行はそのまま残す。行は消さない
--   ・権限は 0026 と同じ（service_role だけが呼べる）
-- RLS は変えない: 売手は orders_party_read で入金前の注文も読める。お届け先（order_addresses_seller）は paid〜shipped だけのまま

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
    -- リンクはその注文のページ（0028。0026 は商品ページで、選ばれたオプションも合計も見えなかった）。
    -- 売手も入金前の注文ページを開け、オプション・金額の内訳・売上になる額が見える（発送の操作とお届け先は入金のあと）
    if p_method = 'transfer' then
      perform public.notify(v_l.seller_id, 'order', '新しい注文が入りました（入金待ち）',
        '注文 #' || v_no || '　' || v_l.title || '。入金の確認が済むまで発送しないでください。確認できたらお知らせします。',
        '/orders/' || v_order::text);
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

-- 期限切れの取り消し（cancel_expired_orders）と購入者の取り消し（cancel_my_pending_group）は 0026 のまま（リンクはもとから注文ページ）

-- もう出ている「入金待ち」のお知らせのリンクを、商品ページから注文ページへ（0028）
--   本文は '注文 #' || 注文番号 || '　' || 商品名 || '。…'（0026）。リンクは '/items/' || 商品の id
--   注文番号・売手（お知らせの宛先）・商品の3つが合う注文だけを書き換える。合わない行・ほかのお知らせは触らない
update public.notifications n
set link = '/orders/' || o.id::text
from public.orders o
where n.kind = 'order'
  and n.title = '新しい注文が入りました（入金待ち）'
  and n.link like '/items/%'
  and n.body ~ '^注文 #[0-9]+　'
  and o.order_no = (substring(n.body from '^注文 #([0-9]+)　'))::bigint
  and o.seller_id = n.user_id
  and o.listing_id::text = substr(n.link, char_length('/items/') + 1);
