-- 0032 匿名配送の料金は発送の箱に1回（0030・0031 の続き。2026-12-20）
--
-- 社長の答え（2026-12-20）: 「箱に1回（推奨）」。同じ出品者の商品を2点まとめて匿名配送で買ったとき、
--   匿名配送の料金（site_settings.anonymous_fee）は1回だけかかる（前は商品ごとで、2点だと2回）。
--   料金は購入者が払い、運営の受け取りになる（今のまま。手数料と売上の計算には入れない）
--
-- 決まり:
--   ・箱 = 1回の購入 × 出品者 × 匿名配送か（0030 の orders.shipment_id）。匿名配送の箱には匿名配送の注文だけが入る
--   ・匿名配送の料金は送料と同じく、箱の最初の注文（並べた順 = order_no の順）にだけ付け、同じ箱のほかの注文は ¥0。
--     注文ごとの 合計 = 小計 ＋ 匿名配送 ＋ 送料（orders_total_ok）はそのまま合うので、入金の照合（mark_group_paid の sum(total)）・
--     返金（注文ごとの total）・取引の完了（台帳に seller_net。匿名配送の料金は入らない）・集計（seller_stats は小計 ＋ 送料、
--     admin_dashboard の fee_month は fee ＋ anonymous_fee の足し算）は式を変えなくてよい
--   ・箱の料金（送料・匿名配送の料金）を移す決まりを1か所にまとめる（public.box_fee_target・public.box_fee_give）:
--       移す先 = 同じ箱の取引中（支払い済み〜発送済み）の注文のうち最初の1件（行を for update で押さえる）。
--       残りが無い・全部完了なら移さず、取り消した注文と一緒に返金する（完了した売上は台帳に入っているので動かさない）。
--       送料は全部移す。匿名配送の料金は、移す先が匿名配送の注文でまだ料金が無いときだけ移す
--       （0032 より前の注文は物ごとに料金が付いている。その箱で二重にしない。前の注文の行は書き換えない）。
--       送料の無い注文は、匿名配送の料金を受け取れる注文だけを移す先にする（前の決まりの箱で、互いの行を押さえ合わない）
--   ・移すのは2つの道:
--       1. 返金する取り消し（支払い済み〜発送済み → 取り消し・needs_refund）。trigger orders_shipping_on_cancel（0030 の中身を替える）
--       2. 入金前に取り消された（期限切れ・運営の取り消し）料金の付いた注文が、遅れて届いた入金で返金になり（mark_group_paid の
--          refund_needed）、同じ箱の残りが入金で支払い済みになったとき（点検の指摘 P2-1。前は箱の送料が消え、出品者がレターパックの
--          代金を受け取れなかった）。mark_group_paid の最後に移す。
--          pending → cancelled を trigger に足す形はとらない（cancel_expired_orders・cancel_my_pending_group は同じ箱の行を1つの UPDATE で
--          書き換えるので、trigger からほかの行を書き換えると "tuple to be updated was already modified" で止まる）
--     入金前の取り消しそのもの・テスト取引の戻し（needs_refund にならない取り消し）では移さない
--   ・移したら監査ログを残す: 送料は order.shipping_moved（今までどおり）、匿名配送の料金は order.anonymous_fee_moved。
--     detail の via は 'cancel'（取り消し）か 'late_payment'（遅れた入金）
--   ・create_checkout の引数と権限は 0030 と同じ（service_role だけ）。新しい関数は search_path を固定し、画面から呼べない
--   ・配送方法を送らない呼び出し（ship が null）の道は残す（試験の下ごしらえ・前の画面。閉じるのは別の PR）

-- -----------------------------------------------------------------------------
-- 1. 箱の料金を移す部品
-- -----------------------------------------------------------------------------
-- 移す先（同じ箱の取引中の最初の1件。行を押さえる）。無ければ全部の列が null の行を返す
create or replace function public.box_fee_target(p_from public.orders)
returns public.orders
language plpgsql
set search_path = ''
as $$
declare
  v_to public.orders;
begin
  select * into v_to from public.orders o
  where o.shipment_id = p_from.shipment_id and o.id <> p_from.id and o.status in ('paid', 'preparing', 'shipped')
    and (p_from.shipping_fee > 0 or (p_from.anonymous_fee > 0 and o.anonymous and o.anonymous_fee = 0))
  order by o.created_at, o.order_no
  limit 1
  for update;
  return v_to;
end;
$$;

-- 移す先に料金を足し（合計・手数料・売上を出し直す）、監査ログを残す。移した額 {shipping, anonymous} を返す。
-- 移す元の行は呼ぶ側が直す（trigger は new を書き換え、mark_group_paid は行を書き換える）
create or replace function public.box_fee_give(p_actor uuid, p_from public.orders, p_to public.orders, p_via text)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  v_ship  integer := greatest(coalesce(p_from.shipping_fee, 0), 0);
  v_anon  integer := case when p_to.anonymous and p_to.anonymous_fee = 0 then greatest(coalesce(p_from.anonymous_fee, 0), 0) else 0 end;
  v_money jsonb;
begin
  if p_to.id is null or p_to.shipment_id is distinct from p_from.shipment_id or p_to.id = p_from.id then
    return jsonb_build_object('shipping', 0, 'anonymous', 0);
  end if;
  if v_ship > 0 or v_anon > 0 then
    v_money := public.order_money(p_to.subtotal, p_to.shipping_fee + v_ship, p_to.fee_rate, p_to.shipping_fee_to);
    update public.orders
    set shipping_fee = shipping_fee + v_ship, anonymous_fee = anonymous_fee + v_anon, total = total + v_ship + v_anon,
        fee = (v_money ->> 'fee')::integer, seller_net = (v_money ->> 'seller_net')::integer
    where id = p_to.id;
    if v_ship > 0 then
      perform public.audit(p_actor, 'order.shipping_moved', 'order', p_from.id::text,
        jsonb_build_object('order_no', p_from.order_no, 'to_order', p_to.id, 'to_order_no', p_to.order_no,
                           'shipping_fee', v_ship, 'via', p_via));
    end if;
    if v_anon > 0 then
      perform public.audit(p_actor, 'order.anonymous_fee_moved', 'order', p_from.id::text,
        jsonb_build_object('order_no', p_from.order_no, 'to_order', p_to.id, 'to_order_no', p_to.order_no,
                           'anonymous_fee', v_anon, 'via', p_via));
    end if;
  end if;
  return jsonb_build_object('shipping', v_ship, 'anonymous', v_anon);
end;
$$;
revoke all on function public.box_fee_target(public.orders) from public, anon, authenticated;
revoke all on function public.box_fee_give(uuid, public.orders, public.orders, text) from public, anon, authenticated;

-- -----------------------------------------------------------------------------
-- 2. 取り消しと箱の料金（0030 の trigger の中身を替える。trigger そのものはそのまま）
-- -----------------------------------------------------------------------------
create or replace function public.orders_shipping_on_cancel()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_to    public.orders;
  v_mv    jsonb;
  v_money jsonb;
begin
  if new.status = 'cancelled' and old.status in ('paid', 'preparing', 'shipped') and new.needs_refund
     and (old.shipping_fee > 0 or old.anonymous_fee > 0) then
    v_to := public.box_fee_target(old);
    if v_to.id is not null then
      v_mv := public.box_fee_give((select auth.uid()), old, v_to, 'cancel');
      -- 取り消す注文: 移した料金を除いた額を返金する
      new.shipping_fee := old.shipping_fee - (v_mv ->> 'shipping')::integer;
      new.anonymous_fee := old.anonymous_fee - (v_mv ->> 'anonymous')::integer;
      new.total := new.subtotal + new.anonymous_fee + new.shipping_fee;
      v_money := public.order_money(new.subtotal, new.shipping_fee, new.fee_rate, new.shipping_fee_to);
      new.fee := (v_money ->> 'fee')::integer;
      new.seller_net := (v_money ->> 'seller_net')::integer;
    end if;
  end if;
  return new;
end;
$$;
revoke all on function public.orders_shipping_on_cancel() from public, anon, authenticated;

-- -----------------------------------------------------------------------------
-- 3. 買う: 匿名配送の料金を箱の最初の注文にだけ付ける（ほかは 0030 のまま）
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
  v_boxes   jsonb := '{}'::jsonb;  -- 箱の鍵（出品者:匿名配送か）→ {id, ship, cool, anon, charged}
  v_box     jsonb;
  v_r       record;
  v_k       text;
  v_ship    text;
  v_sfee    integer;
  v_afee    integer;
  i         integer;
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
    v_ship := v_item ->> 'ship';
    v_k := v_l.seller_id::text || ':' || ((v_q ->> 'anonymous')::boolean)::text;
    if v_boxes ? v_k then
      -- 同じ箱の物は同じ配送方法
      if (v_boxes -> v_k ->> 'ship') is distinct from v_ship then
        raise exception 'pantia:bad_ship' using errcode = '22023';
      end if;
      if v_l.cool_shipping then
        v_boxes := jsonb_set(v_boxes, array[v_k, 'cool'], 'true'::jsonb);
      end if;
    else
      v_boxes := v_boxes || jsonb_build_object(v_k, jsonb_build_object(
        'id', gen_random_uuid(), 'ship', v_ship, 'cool', v_l.cool_shipping,
        'anon', (v_q ->> 'anonymous')::boolean, 'charged', false));
    end if;
    v_ls := array_append(v_ls, v_l);
    v_qs := array_append(v_qs, v_q);
    v_ships := array_append(v_ships, v_ship);
    v_keys := array_append(v_keys, v_k);
  end loop;

  -- 箱ごとの配送方法の決まり（public.ship_method_allowed の1か所）
  for v_r in select key, value from jsonb_each(v_boxes) loop
    if not coalesce(public.ship_method_allowed(v_r.value ->> 'ship', v_deliv = 'post_office',
                                                (v_r.value ->> 'anon')::boolean, (v_r.value ->> 'cool')::boolean), false) then
      raise exception 'pantia:bad_ship' using errcode = '22023';
    end if;
  end loop;

  -- 2回目: 注文を作る。送料と匿名配送の料金は箱の最初の注文にだけ付ける（0032: 匿名配送の料金も箱に1回）
  for i in 1 .. coalesce(array_length(v_ls, 1), 0) loop
    v_l := v_ls[i];
    v_q := v_qs[i];
    v_k := v_keys[i];
    v_box := v_boxes -> v_k;
    v_ship := v_ships[i];
    if (v_box ->> 'charged')::boolean then
      v_sfee := 0;
      v_afee := 0;
    else
      v_sfee := coalesce(public.ship_method_fee(v_ship), 0);
      v_afee := (v_q ->> 'anonymous_fee')::integer;
      v_boxes := jsonb_set(v_boxes, array[v_k, 'charged'], 'true'::jsonb);
    end if;
    v_sub := (v_q ->> 'subtotal')::integer;
    -- 手数料と売上（送料の行き先で分ける。0030）。匿名配送の料金は入れない
    v_money := public.order_money(v_sub, v_sfee, v_set.fee_rate, public.shipping_fee_to());
    begin
      insert into public.orders (
        group_id, buyer_id, seller_id, listing_id, title, category, image_path, base_price, worn_days, worn_surcharge,
        options, video_fee, anonymous_fee, extras_fee, subtotal, total, fee_rate, fee, seller_net, anonymous, single_stock,
        payment_method, expires_at, delivery, shipment_id, ship_method, shipping_fee, shipping_fee_to
      ) values (
        v_group, p_buyer, v_l.seller_id, v_l.id, v_l.title, v_l.category, v_l.image_paths[1], v_l.price,
        (v_q ->> 'worn_days')::smallint, (v_q ->> 'worn_surcharge')::integer,
        jsonb_build_object('worn_days', v_q -> 'worn_days', 'photo', v_q -> 'photo', 'letter', v_q -> 'letter',
                           'anonymous', v_q -> 'anonymous', 'video', v_q -> 'video', 'extras', v_q -> 'extras'),
        (v_q ->> 'video_fee')::integer, v_afee, (v_q ->> 'extras_fee')::integer,
        v_sub, v_sub + v_afee + v_sfee,
        v_set.fee_rate, (v_money ->> 'fee')::integer, (v_money ->> 'seller_net')::integer,
        (v_q ->> 'anonymous')::boolean, v_l.stock_mode = 'single',
        p_method, v_expires, v_deliv, (v_box ->> 'id')::uuid, v_ship, v_sfee, public.shipping_fee_to()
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

-- -----------------------------------------------------------------------------
-- 4. 入金: 遅れた入金で返金になった注文の箱の料金を、同じ箱の支払い済みになった注文へ移す（点検の指摘 P2-1）
--   中身は 0011 のまま。最後に移す通り過ぎを足した（引数・権限も同じ）。
--   移す元の合計から引き、移す先の合計・手数料・売上に足すので、購入全体の sum(total)（照合した入金の額）は変わらない
-- -----------------------------------------------------------------------------
create or replace function public.mark_group_paid(p_group uuid, p_ref text, p_amount integer)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_sum    integer;
  v_o      public.orders;
  v_result text := 'paid';
  v_free   boolean;
  v_to     public.orders;
  v_mv     jsonb;
  v_money  jsonb;
  v_ship   integer;
  v_anon   integer;
begin
  perform 1 from public.orders where group_id = p_group for update;
  if not found then
    return 'not_found';
  end if;
  select sum(total) into v_sum from public.orders where group_id = p_group;
  if p_amount is distinct from v_sum then
    perform public.audit(null, 'payment.amount_mismatch', 'order_group', p_group::text,
      jsonb_build_object('expected', v_sum, 'received', p_amount));
    return 'amount_mismatch';
  end if;
  if not exists (select 1 from public.orders where group_id = p_group and (status = 'pending' or (status = 'cancelled' and paid_at is null and not needs_refund and refunded_at is null))) then
    return 'already';
  end if;

  for v_o in
    select * from public.orders
    where group_id = p_group and (status = 'pending' or (status = 'cancelled' and paid_at is null and not needs_refund and refunded_at is null))
    order by order_no
  loop
    if v_o.status = 'cancelled' then
      v_free := v_o.cancel_reason = 'expired'
        and exists (select 1 from public.listings l where l.id = v_o.listing_id and l.status in ('published', 'private'))
        and (not v_o.single_stock or not exists (
              select 1 from public.orders o2
              where o2.listing_id = v_o.listing_id and o2.single_stock and o2.status <> 'cancelled' and o2.id <> v_o.id));
      if not v_free then
        update public.orders set needs_refund = true, payment_ref = coalesce(left(p_ref, 200), payment_ref) where id = v_o.id;
        perform public.audit(null, 'payment.late_refund_needed', 'order', v_o.id::text, jsonb_build_object('order_no', v_o.order_no));
        v_result := 'refund_needed';
        continue;
      end if;
      if v_result = 'paid' then
        v_result := 'revived';
      end if;
    end if;

    update public.orders
    set status = 'paid', paid_at = now(), cancelled_at = null, cancel_reason = null,
        payment_ref = coalesce(left(p_ref, 200), payment_ref)
    where id = v_o.id;
    update public.listings
    set sales_count = sales_count + 1, status = case when v_o.single_stock then 'sold' else status end
    where id = v_o.listing_id;
    update public.profiles set purchase_count = purchase_count + 1 where id = v_o.buyer_id;
    delete from public.cart_items where user_id = v_o.buyer_id and listing_id = v_o.listing_id;
    if v_o.payment_method = 'transfer' then
      perform public.notify(v_o.seller_id, 'order', '入金が確認できました。発送してください', '注文 #' || v_o.order_no || '　' || v_o.title,
        '/orders/' || v_o.id::text);
      perform public.notify(v_o.buyer_id, 'order', 'お振込を確認しました', '注文 #' || v_o.order_no || '　' || v_o.title,
        '/orders/' || v_o.id::text);
      perform public.post_system_message(v_o.seller_id, v_o.buyer_id, 'system',
        '🏦 注文 #' || v_o.order_no || ' の入金を確認しました', v_o.id, v_o.listing_id);
    else
      perform public.notify(v_o.seller_id, 'order', '新しい注文が入りました', '注文 #' || v_o.order_no || '　' || v_o.title,
        '/orders/' || v_o.id::text);
      perform public.notify(v_o.buyer_id, 'order', 'お支払いが完了しました', '注文 #' || v_o.order_no || '　' || v_o.title,
        '/orders/' || v_o.id::text);
      perform public.post_system_message(v_o.seller_id, v_o.buyer_id, 'system',
        '💳 注文 #' || v_o.order_no || ' の決済が完了しました', v_o.id, v_o.listing_id);
    end if;
    perform public.audit(v_o.buyer_id, 'order.paid', 'order', v_o.id::text,
      jsonb_build_object('order_no', v_o.order_no, 'total', v_o.total, 'method', v_o.payment_method));
  end loop;

  -- 0032: 遅れた入金で返金になった（入金前に取り消し済みの）注文に箱の料金が付いていて、同じ箱に入金で支払い済みになった
  -- 注文があれば、料金をそちらへ移す（返金はその分だけ減る）。移す先が無ければ、料金ごと返金する（今までどおり）
  if v_result = 'refund_needed' then
    for v_o in
      select * from public.orders
      where group_id = p_group and status = 'cancelled' and needs_refund and paid_at is null and refunded_at is null
        and (shipping_fee > 0 or anonymous_fee > 0)
      order by order_no
    loop
      v_to := public.box_fee_target(v_o);
      if v_to.id is not null then
        v_mv := public.box_fee_give(null, v_o, v_to, 'late_payment');
        v_ship := (v_mv ->> 'shipping')::integer;
        v_anon := (v_mv ->> 'anonymous')::integer;
        if v_ship > 0 or v_anon > 0 then
          v_money := public.order_money(v_o.subtotal, v_o.shipping_fee - v_ship, v_o.fee_rate, v_o.shipping_fee_to);
          update public.orders
          set shipping_fee = shipping_fee - v_ship, anonymous_fee = anonymous_fee - v_anon, total = total - v_ship - v_anon,
              fee = (v_money ->> 'fee')::integer, seller_net = (v_money ->> 'seller_net')::integer
          where id = v_o.id;
        end if;
      end if;
    end loop;
  end if;
  return v_result;
end;
$$;
revoke all on function public.mark_group_paid(uuid, text, integer) from public, anon, authenticated;
grant execute on function public.mark_group_paid(uuid, text, integer) to service_role;
