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
-- 社長の答え（2026-12-20）:
--   ・匿名配送は着払いを出さない（運営の転送先が送料を払うことになるため）。選べるのはレターパックの2つだけ
--   ・郵便局留めはレターパック（プラス・ライト）だけ。着払いゆうパックは出さない
--     （受け取られずに戻ったときの着払い・返送の運賃を誰が払うかが決まらないため）
--   ・クール便の商品（出品で「クール便で発送」= listings.cool_shipping）が入った箱は、クール ヤマト宅急便だけ。
--     クール便の商品は、匿名配送とも郵便局留めとも一緒に選べない（冷蔵・冷凍が要る物をレターパックで送らない）
--   ・カートで同じ出品者の物をまとめて買ったら、送料はまとめて1回（1つの箱で送る）
--   ・郵便局留めの注文の自動の取引完了は、発送から14日（局の保管は届いた翌日から原則7〜10日。戻る前に完了させない）
--
-- 決まり:
--   ・発送のまとまり（箱）= 1回の購入 × 出品者 × 匿名配送か。orders.shipment_id が同じ注文は同じ箱。
--     匿名配送の物は運営の転送先へ、そうでない物は購入者へ送るので、同じ出品者でも別の箱にする
--   ・配送方法は p_items の各物の "ship" で受ける。同じ箱の物は同じ配送方法（違えば pantia:bad_ship）。
--     クール便の商品が1点でも入った箱は、クール ヤマト宅急便だけ（同じ箱のクール便でない物も一緒に冷やして送る）。
--     選べるかの決まりは public.ship_method_allowed の1か所（画面は lib/shipping.ts の shipAllowed が同じ決まり）
--   ・送料は箱に1回。箱の最初の注文（並べた順 = order_no の順）にだけ付け、同じ箱のほかの注文は ¥0。
--     注文ごとの 合計・手数料・売上 の式はそのまま合うので、入金の照らし合わせ（mark_group_paid の sum(total)）・
--     返金（DB の total を読む）・取引の完了（台帳に seller_net）・テスト取引の戻し・振込申請は変えなくてよい
--   ・合計 = 小計 ＋ 匿名配送 ＋ 送料。手数料と売上は public.order_money（送料の行き先は注文に写した shipping_fee_to）。
--     送料の行き先は 'seller'（出品者の売上に入れ、販売手数料はかけない）に決定（2026-12-20 社長）。
--     替えるのは public.shipping_fee_to と lib/price-estimate.ts の SHIPPING_FEE_TO の2つの値だけ（式は両方とも3つの分かれ道を持つ）
--   ・返金する取り消し（needs_refund）で、送料の付いた注文を取り消したとき、同じ箱に取引中（支払い済み〜発送済み）の
--     注文が残れば、送料はその注文へ移す（箱はまだ送るので、送料は返さない）。残りが無い・残りが全部取引完了なら移さず、
--     送料も一緒に返金する（完了した売上は台帳に入っているので動かさない）。入金前の取り消しとテスト取引の戻しは移さない
--   ・郵便局留めの受取先は order_addresses に入れる（同じ RLS・同じ消す時期 = 取引の終わりから90日。28 §P1）。
--     受け取り方（delivery）と郵便局名（post_office）を足し、郵便局留めのときだけ電話番号を任意にする
--   ・配送方法を送らない呼び出し（migration を当ててからアプリを出すまでの前の画面）は、配送方法なし・送料 0 で通す。
--     新しい画面は必ず送る（lib/checkout-input.ts で必須）
--   ・create_checkout の引数と権限は 0028 と同じ（service_role だけ）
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

-- 着払い（受け取る人が送料を払う）か。匿名配送では選べない
create or replace function public.ship_method_cod(p_ship text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select p_ship in ('yupack_cod', 'yamato_cod', 'yamato_cool_cod');
$$;

-- その箱で選べる配送方法か（決まりはここの1か所。画面は lib/shipping.ts の shipAllowed が同じ決まり。tests/unit/shipping.test.ts）
--   ・知らない配送方法は選べない
--   ・クール便の商品が入った箱はクール ヤマト宅急便だけ。入っていない箱はクール ヤマト宅急便を選べない
--   ・郵便局留めはレターパック（プラス・ライト）だけ
--   ・匿名配送は着払いを選べない
--   ・配送方法を送らない前の画面（null）は、自宅などに届けるときだけ通す（送料 0）
create or replace function public.ship_method_allowed(p_ship text, p_post_office boolean, p_anonymous boolean, p_cool boolean)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select case
    when p_ship is null then not coalesce(p_post_office, false)
    else public.ship_method_fee(p_ship) is not null
         and (p_ship = 'yamato_cool_cod') = coalesce(p_cool, false)
         and (not coalesce(p_post_office, false) or p_ship in ('letterpack_plus', 'letterpack_light'))
         and not (coalesce(p_anonymous, false) and public.ship_method_cod(p_ship))
  end;
$$;

-- 自動の取引完了までの日数（郵便局留め）。設定の日数（auto_complete_days）がこれより長ければ設定の日数。
-- 画面の lib/shipping.ts の POST_OFFICE_AUTO_COMPLETE_DAYS と同じ値（postcheck 38）
create or replace function public.post_office_auto_complete_days()
returns integer
language sql
immutable
set search_path = ''
as $$
  select 14;
$$;

-- 送料の行き先（決定 2026-12-20 社長: 'seller'）。替えるときはここと lib/price-estimate.ts の SHIPPING_FEE_TO を同じ値にする
--   'seller'     出品者の売上に入れ、販売手数料はかけない（決定 2026-12-20 社長）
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

-- 手数料と売上（create_checkout・取り消しで送料を移すとき・画面の見込み lib/price-estimate.ts の orderMoney が同じ式）
--   小計 = 商品 ＋ 着用の延長 ＋ 動画 ＋ 有料オプション（匿名配送と送料は含まない）
--   p_to は注文に写した送料の行き先（あとで行き先を替えても、前の注文の式は崩れない）
create or replace function public.order_money(p_subtotal integer, p_shipping integer, p_fee_rate numeric, p_to text)
returns jsonb
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_fee integer;
begin
  if p_to = 'seller_fee' then
    v_fee := round((p_subtotal + p_shipping) * p_fee_rate)::integer;
    return jsonb_build_object('fee', v_fee, 'seller_net', p_subtotal + p_shipping - v_fee);
  end if;
  v_fee := round(p_subtotal * p_fee_rate)::integer;
  if p_to = 'operator' then
    return jsonb_build_object('fee', v_fee, 'seller_net', p_subtotal - v_fee);
  end if;
  return jsonb_build_object('fee', v_fee, 'seller_net', p_subtotal - v_fee + p_shipping);
end;
$$;
revoke all on function public.ship_method_fee(text) from public, anon, authenticated;
revoke all on function public.ship_method_cod(text) from public, anon, authenticated;
revoke all on function public.ship_method_allowed(text, boolean, boolean, boolean) from public, anon, authenticated;
revoke all on function public.post_office_auto_complete_days() from public, anon, authenticated;
revoke all on function public.shipping_fee_to() from public, anon, authenticated;
revoke all on function public.order_money(integer, integer, numeric, text) from public, anon, authenticated;

-- -----------------------------------------------------------------------------
-- 2. 注文: 受け取り方・発送のまとまり・配送方法・送料・送料の行き先（買った時点の写し）
--   今までの注文は1件ずつ別の箱（既定の gen_random_uuid は行ごとに別の値になる）
--   受け取り方（delivery）は個人情報でないので注文にも写す（お届け先は取引の終わりから90日で消えるが、受け取り方は残す。
--   自動の取引完了の日数・出品者の売上の見込みに使う。局名・住所・氏名は order_addresses だけ）
-- -----------------------------------------------------------------------------
alter table public.orders
  add column delivery text not null default 'home' constraint orders_delivery_check check (delivery in ('home', 'post_office')),
  add column shipment_id uuid not null default gen_random_uuid(),
  add column ship_method text
    constraint orders_ship_method_check
    check (ship_method in ('yupack_cod', 'letterpack_plus', 'letterpack_light', 'yamato_cod', 'yamato_cool_cod')),
  add column shipping_fee integer not null default 0 constraint orders_shipping_fee_check check (shipping_fee >= 0),
  add column shipping_fee_to text not null default 'seller'
    constraint orders_shipping_fee_to_check check (shipping_fee_to in ('seller', 'seller_fee', 'operator'));
alter table public.orders add constraint orders_shipping_needs_method check (ship_method is not null or shipping_fee = 0);
create index orders_shipment_idx on public.orders (shipment_id);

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
grant select (delivery, shipment_id, ship_method, shipping_fee, shipping_fee_to) on public.orders to authenticated;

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
-- 4. 買う: 受け取り方・郵便局留めの受取先・物ごとの配送方法を受ける（引数と権限は 0028 と同じ）
--   p_items:   [{"listing_id", "options", "ship": "letterpack_plus" など}]（ship を送らない前の画面は null）
--   p_address: {"delivery":"home"|"post_office","post_office":"〇〇郵便局","name","postal","prefecture","address1","address2","phone"}
--   1回目の通り過ぎで商品を確かめて箱を作り、箱ごとに配送方法を確かめる。2回目で注文を作る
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

  -- 2回目: 注文を作る。送料は箱の最初の注文にだけ付ける
  for i in 1 .. coalesce(array_length(v_ls, 1), 0) loop
    v_l := v_ls[i];
    v_q := v_qs[i];
    v_k := v_keys[i];
    v_box := v_boxes -> v_k;
    v_ship := v_ships[i];
    if (v_box ->> 'charged')::boolean then
      v_sfee := 0;
    else
      v_sfee := coalesce(public.ship_method_fee(v_ship), 0);
      v_boxes := jsonb_set(v_boxes, array[v_k, 'charged'], 'true'::jsonb);
    end if;
    v_sub := (v_q ->> 'subtotal')::integer;
    -- 手数料と売上（送料の行き先で分ける。0030）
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
        (v_q ->> 'video_fee')::integer, (v_q ->> 'anonymous_fee')::integer, (v_q ->> 'extras_fee')::integer,
        v_sub, (v_q ->> 'total')::integer + v_sfee,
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

-- -----------------------------------------------------------------------------
-- 5. 取り消しと送料: 返金する取り消しで、同じ箱に取引中の注文が残るなら、送料をその注文へ移す
--   取り消しの関数（出品者・運営・テスト取引の戻し・期限切れ・購入者の取り消し）を1つずつ直さず、
--   status の書き換えに付けた trigger の1か所で扱う。移す先はほかの注文の行を for update で押さえる
--   （送料が付いているのは箱の1件だけなので、同じ箱を同時に取り消しても行の取り合いは回り込まない）
-- -----------------------------------------------------------------------------
create or replace function public.orders_shipping_on_cancel()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_to    public.orders;
  v_money jsonb;
begin
  if new.status = 'cancelled' and old.status in ('paid', 'preparing', 'shipped') and new.needs_refund
     and old.shipping_fee > 0 then
    select * into v_to from public.orders o
    where o.shipment_id = new.shipment_id and o.id <> new.id and o.status in ('paid', 'preparing', 'shipped')
    order by o.created_at, o.order_no
    limit 1
    for update;
    if found then
      -- 取り消す注文: 送料を除いた額を返金する
      v_money := public.order_money(new.subtotal, 0, new.fee_rate, new.shipping_fee_to);
      new.shipping_fee := 0;
      new.total := new.subtotal + new.anonymous_fee;
      new.fee := (v_money ->> 'fee')::integer;
      new.seller_net := (v_money ->> 'seller_net')::integer;
      -- 残る注文: 送料を足し、手数料と売上を出し直す
      v_money := public.order_money(v_to.subtotal, v_to.shipping_fee + old.shipping_fee, v_to.fee_rate, v_to.shipping_fee_to);
      update public.orders
      set shipping_fee = shipping_fee + old.shipping_fee, total = total + old.shipping_fee,
          fee = (v_money ->> 'fee')::integer, seller_net = (v_money ->> 'seller_net')::integer
      where id = v_to.id;
      perform public.audit((select auth.uid()), 'order.shipping_moved', 'order', new.id::text,
        jsonb_build_object('order_no', new.order_no, 'to_order', v_to.id, 'to_order_no', v_to.order_no,
                           'shipping_fee', old.shipping_fee));
    end if;
  end if;
  return new;
end;
$$;
revoke all on function public.orders_shipping_on_cancel() from public, anon, authenticated;
create trigger orders_shipping_on_cancel before update of status on public.orders
  for each row execute function public.orders_shipping_on_cancel();

-- -----------------------------------------------------------------------------
-- 6. まとめて発送: 同じ箱の本人の注文に、発送の準備・発送（追跡番号は1つ）を順にかける
--   中身は prepare_order・ship_order のまま（お知らせ・チャットの発送の知らせも注文ごと）
-- -----------------------------------------------------------------------------
create or replace function public.prepare_shipment(p_order uuid)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_box uuid;
  v_id  uuid;
  v_n   integer := 0;
begin
  select o.shipment_id into v_box from public.orders o where o.id = p_order and o.seller_id = (select auth.uid());
  for v_id in
    select o.id from public.orders o
    where v_box is not null and o.shipment_id = v_box and o.seller_id = (select auth.uid()) and o.status = 'paid'
    order by o.created_at, o.order_no
    for update
  loop
    perform public.prepare_order(v_id);
    v_n := v_n + 1;
  end loop;
  if v_n = 0 then
    raise exception 'pantia:bad_state';
  end if;
  return v_n;
end;
$$;
revoke all on function public.prepare_shipment(uuid) from public, anon;
grant execute on function public.prepare_shipment(uuid) to authenticated;

create or replace function public.ship_shipment(p_order uuid, p_carrier text, p_tracking text)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_box uuid;
  v_id  uuid;
  v_n   integer := 0;
begin
  if p_carrier is null or p_carrier not in ('yamato', 'sagawa', 'japanpost', 'other')
     or upper(btrim(coalesce(p_tracking, ''))) !~ '^[0-9A-Z-]{4,30}$' then
    raise exception 'pantia:bad_tracking' using errcode = '22023';
  end if;
  select o.shipment_id into v_box from public.orders o where o.id = p_order and o.seller_id = (select auth.uid());
  for v_id in
    select o.id from public.orders o
    where v_box is not null and o.shipment_id = v_box and o.seller_id = (select auth.uid()) and o.status in ('paid', 'preparing')
    order by o.created_at, o.order_no
    for update
  loop
    perform public.ship_order(v_id, p_carrier, p_tracking);
    v_n := v_n + 1;
  end loop;
  if v_n = 0 then
    raise exception 'pantia:bad_state';
  end if;
  return v_n;
end;
$$;
revoke all on function public.ship_shipment(uuid, text, text) from public, anon;
grant execute on function public.ship_shipment(uuid, text, text) to authenticated;
