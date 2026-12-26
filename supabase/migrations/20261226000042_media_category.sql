-- 0042 カテゴリ「画像・動画」（先方の追加の依頼 ㊴㊵㊷。2026-12-26）
--
--   ㊴ カテゴリに「画像・動画」（media）を足す: 出品・検索の絞り込みと件数
--   ㊵ 画像・動画は着用日数なしで出品できる（ほかのカテゴリは今までどおり必須）
--   ㊷ 画像・動画は送る物が無い: 送料 0・代理配送なし・配送方法なし
--
-- 決めたこと:
--   ・物に付ける設定（着用日数・素材・サイズ・色・写真／手紙／ジップロック／カード・着用動画・日数延長・即日発送・代理配送）は、
--     出品の trigger（listings_media）が落とす。画面・店舗・キャラの出品のどの道から入っても同じ
--   ・注文の worn_days は 0（列は not null のまま）、ship_method は null、送料 0、shipment_id は1件ずつ
--   ・画像・動画だけの購入は、お届け先を取らない。物と一緒に買ったときも、画像・動画の注文にはお届け先を残さない
--   ・画面に出した区分（"proxy"）に 'media' を足した。画面を開いたあとにカテゴリが替わったら pantia:ship_changed で止める
--   ・「発送」の代わりに deliver_media_order（送ったことを連絡する）。追跡番号は無い。受け取り・自動の取引完了は今までどおり
-- 関数は、それぞれの最新（search_listings 0025・listing_quote 0035・mark_group_paid 0035・create_checkout 0037・
-- prepare_order と ship_order 0040）の本文に差し込んだ。消す・書き換えるデータは無い

-- 1. 出品の決まり
alter table public.listings drop constraint listings_category_check;
alter table public.listings add constraint listings_category_check
  check (category in ('panty', 'bra', 'set', 'fluid', 'clothes', 'media', 'other'));
alter table public.listings drop constraint listings_complete;
alter table public.listings add constraint listings_complete check (
  status in ('draft', 'deleted')
  or (char_length(title) >= 1 and char_length(description) >= 1 and category is not null
      and (worn_days is not null or category = 'media') and price is not null and cardinality(image_paths) between 1 and 5)
);

-- 名前の順で listings_proxy_price より先に走る（代理配送の印を落としてから、値段の決まりを見る）
create or replace function public.listings_media()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.category = 'media' then
    new.worn_days := null;
    new.max_worn_days := null;
    new.material := null;
    new.color := null;
    new.size := null;
    new.opt_photo := false;
    new.opt_letter := false;
    new.opt_ziplock := false;
    new.opt_card := false;
    new.opt_video := false;
    new.opt_extend := false;
    new.same_day := false;
    new.cool_shipping := false;
    new.anonymous_only := false;
  end if;
  return new;
end;
$$;
revoke all on function public.listings_media() from public, anon, authenticated;
drop trigger if exists listings_media on public.listings;
create trigger listings_media before insert or update on public.listings
  for each row execute function public.listings_media();

-- 2. 検索（絞り込みと件数に media を足す）
create or replace function public.search_listings(p jsonb)
returns jsonb
language plpgsql
stable
set search_path = ''
as $$
declare
  v_q        text := nullif(btrim(left(coalesce(p ->> 'q', ''), 50)), '');
  v_like     text;
  v_cats     text[];
  v_worn     text[];
  v_min      integer := greatest(coalesce((p ->> 'price_min')::integer, 0), 0);
  v_max      integer := least(coalesce((p ->> 'price_max')::integer, 100000), 100000);
  v_same_day boolean := coalesce((p ->> 'same_day')::boolean, false);
  v_photo    boolean := coalesce((p ->> 'photo')::boolean, false);
  v_anon     boolean := coalesce((p ->> 'anonymous')::boolean, false);
  v_letter   boolean := coalesce((p ->> 'letter')::boolean, false);
  v_nego     boolean := coalesce((p ->> 'negotiable')::boolean, false);
  v_online   boolean := coalesce((p ->> 'online')::boolean, false);
  v_rating4  boolean := coalesce((p ->> 'rating4')::boolean, false);
  v_sales10  boolean := coalesce((p ->> 'sales10')::boolean, false);
  v_seller   uuid := nullif(p ->> 'seller', '')::uuid;
  v_sort     text := coalesce(p ->> 'sort', 'new');
  v_limit    integer := least(greatest(coalesce((p ->> 'limit')::integer, 24), 1), 60);
  v_offset   integer := least(greatest(coalesce((p ->> 'offset')::integer, 0), 0), 10000);
  v_presence boolean;
  v_result   jsonb;
begin
  -- 運営が「ログイン中の表示を出す」にしていないあいだは、オンラインの絞り込み・印・件数を全部止める（0021。そのまま残す）
  select coalesce(st.show_presence, false) into v_presence from public.site_settings st where st.id;
  v_presence := coalesce(v_presence, false);
  if not v_presence then
    v_online := false;
  end if;
  if v_q is not null then
    v_like := '%' || replace(replace(replace(v_q, '\', '\\'), '%', '\%'), '_', '\_') || '%';
  end if;
  select coalesce(array_agg(x), '{}') into v_cats
  from jsonb_array_elements_text(case when jsonb_typeof(p -> 'categories') = 'array' then p -> 'categories' else '[]'::jsonb end) x
  where x in ('panty', 'bra', 'set', 'fluid', 'clothes', 'media', 'other');
  select coalesce(array_agg(x), '{}') into v_worn
  from jsonb_array_elements_text(case when jsonb_typeof(p -> 'worn') = 'array' then p -> 'worn' else '[]'::jsonb end) x
  where x in ('1', '2', '3', '4-5', '6+');
  if v_sort not in ('new', 'pop', 'price_asc', 'price_desc', 'review') then
    v_sort := 'new';
  end if;

  with base as (
    select l.id, l.title, l.category, l.price, l.worn_days, l.image_paths[1] as image_path,
           l.same_day, l.opt_photo, l.opt_letter, l.anonymous_ok, l.pre_message_ok, l.cool_shipping, l.followers_only,
           l.like_count, l.sales_count, l.published_at, l.status,
           l.seller_id, s.public_name as seller_name, s.avatar_path as seller_avatar, s.last_seen_at as seller_last_seen,
           s.rating_sum, s.rating_count, s.sales_count as seller_sales,
           (v_presence and s.last_seen_at > now() - interval '10 minutes') as seller_online
    from public.listings l
    join public.profiles s on s.id = l.seller_id
    -- 売り切れも一覧に残す（0022）。非公開・下書き・削除・運営の非公開は出さない。見えるかは listings_read（RLS）でも確かめる
    where l.status in ('published', 'sold')
      -- 検索欄は「商品・出品者を検索」なので、出品者の公開名も探す
      and (v_like is null or l.title ilike v_like escape '\' or l.description ilike v_like escape '\' or s.public_name ilike v_like escape '\')
      and l.price between v_min and v_max
      and (cardinality(v_worn) = 0
           or (l.worn_days = 1 and '1' = any (v_worn))
           or (l.worn_days = 2 and '2' = any (v_worn))
           or (l.worn_days = 3 and '3' = any (v_worn))
           or (l.worn_days in (4, 5) and '4-5' = any (v_worn))
           or (l.worn_days >= 6 and '6+' = any (v_worn)))
      and (v_seller is null or l.seller_id = v_seller)
  ),
  opt as (
    select * from base b
    where (not v_same_day or b.same_day)
      and (not v_photo or b.opt_photo)
      and (not v_anon or b.anonymous_ok)
      and (not v_letter or b.opt_letter)
      and (not v_nego or b.pre_message_ok)
      and (not v_online or coalesce(b.seller_online, false))
      and (not v_rating4 or (b.rating_count > 0 and b.rating_sum::numeric / b.rating_count >= 4))
      and (not v_sales10 or b.seller_sales >= 10)
  ),
  hits as (
    select * from opt o where cardinality(v_cats) = 0 or o.category = any (v_cats)
  ),
  page as (
    select h.* from hits h
    order by
      -- 売り切れは、どの並び順でも買える物の後ろ（0022）
      (h.status = 'sold') asc,
      case when v_sort = 'price_asc' then h.price end asc,
      case when v_sort = 'price_desc' then h.price end desc,
      case when v_sort = 'pop' then h.like_count + h.sales_count * 3 + (case when h.same_day then 1 else 0 end) end desc,
      case when v_sort = 'review' then h.rating_sum::numeric / nullif(h.rating_count, 0) end desc nulls last,
      h.published_at desc, h.id
    limit v_limit offset v_offset
  )
  select jsonb_build_object(
    'total', (select count(*) from hits),
    'items', coalesce((select jsonb_agg(jsonb_build_object(
        'id', pg.id, 'title', pg.title, 'category', pg.category, 'price', pg.price, 'worn_days', pg.worn_days,
        'image_path', pg.image_path, 'same_day', pg.same_day, 'opt_photo', pg.opt_photo, 'opt_letter', pg.opt_letter,
        'anonymous_ok', pg.anonymous_ok, 'pre_message_ok', pg.pre_message_ok, 'cool_shipping', pg.cool_shipping,
        'followers_only', pg.followers_only, 'like_count', pg.like_count, 'published_at', pg.published_at,
        'seller_id', pg.seller_id, 'seller_name', pg.seller_name, 'seller_avatar', pg.seller_avatar,
        'seller_online', coalesce(pg.seller_online, false), 'status', pg.status,
        -- 入金待ちの注文が押さえている1点物（0025。詳細の「取引中」と同じ判定）
        'reserved', (pg.status = 'published' and public.listing_reserved(pg.id)))
        order by
          (pg.status = 'sold') asc,
          case when v_sort = 'price_asc' then pg.price end asc,
          case when v_sort = 'price_desc' then pg.price end desc,
          case when v_sort = 'pop' then pg.like_count + pg.sales_count * 3 + (case when pg.same_day then 1 else 0 end) end desc,
          case when v_sort = 'review' then pg.rating_sum::numeric / nullif(pg.rating_count, 0) end desc nulls last,
          pg.published_at desc, pg.id)
      from page pg), '[]'::jsonb),
    'facets', jsonb_build_object(
      'categories', (select jsonb_build_object(
          'all', count(*),
          'panty', count(*) filter (where o.category = 'panty'),
          'bra', count(*) filter (where o.category = 'bra'),
          'set', count(*) filter (where o.category = 'set'),
          'fluid', count(*) filter (where o.category = 'fluid'),
          'clothes', count(*) filter (where o.category = 'clothes'),
          'media', count(*) filter (where o.category = 'media'),
          'other', count(*) filter (where o.category = 'other'))
        from opt o),
      'options', (select jsonb_build_object(
          'same_day', count(*) filter (where h.same_day),
          'photo', count(*) filter (where h.opt_photo),
          'anonymous', count(*) filter (where h.anonymous_ok),
          'letter', count(*) filter (where h.opt_letter),
          'negotiable', count(*) filter (where h.pre_message_ok),
          'online', count(*) filter (where coalesce(h.seller_online, false)),
          'rating4', count(*) filter (where h.rating_count > 0 and h.rating_sum::numeric / h.rating_count >= 4),
          'sales10', count(*) filter (where h.seller_sales >= 10))
        from hits h),
      -- 買える物だけの数（トップの「公開中の商品」・出品者ページの「出品中」）。total と上の件数は売り切れを含む（0022）
      'available', (select jsonb_build_object(
          'all', count(*) filter (where h.status = 'published'),
          'same_day', count(*) filter (where h.status = 'published' and h.same_day))
        from hits h)
    )
  ) into v_result;
  return v_result;
end;
$$;
revoke all on function public.search_listings(jsonb) from public;
grant execute on function public.search_listings(jsonb) to anon, authenticated;

-- 3. 値段の計算
create or replace function public.listing_quote(p_listing public.listings, p_opts jsonb, p_video_fee integer, p_extend_fee integer, p_anonymous_fee integer)
returns jsonb
language plpgsql
stable
set search_path = ''
as $$
declare
  v_opts   jsonb := case when jsonb_typeof(p_opts) = 'object' then p_opts else '{}'::jsonb end;
  v_days   integer;
  v_max    integer;
  v_photo  boolean := coalesce((v_opts ->> 'photo')::boolean, false);
  v_letter boolean := coalesce((v_opts ->> 'letter')::boolean, false);
  -- 「代理配送で送る」の商品は、送られた値にかかわらず代理配送（0035）
  -- 画像・動画は送る物が無いので、選んでいても代理配送にしない（0042）
  v_media  boolean := coalesce(p_listing.category = 'media', false);
  v_anon   boolean := (coalesce((v_opts ->> 'anonymous')::boolean, false) or coalesce(p_listing.anonymous_only, false))
                      and coalesce(p_listing.category, '') <> 'media';
  v_video  boolean := coalesce((v_opts ->> 'video')::boolean, false);
  v_xsel   jsonb := case when coalesce(jsonb_typeof(v_opts -> 'extras'), 'null') = 'null' then '[]'::jsonb else v_opts -> 'extras' end;
  v_extras jsonb;
  v_xfee   integer;
  v_xcount integer;
  v_sur    integer := 0;
  v_vfee   integer := 0;
  v_afee   integer := 0;
  v_sub    integer;
begin
  if p_listing.price is null or (p_listing.worn_days is null and not v_media) then
    raise exception 'pantia:unavailable' using errcode = '22023';
  end if;
  if v_media then
    -- 着用日数は無い（0。送られた日数は読まない）
    v_days := 0;
  else
  v_days := coalesce((v_opts ->> 'worn_days')::integer, p_listing.worn_days);
  v_max := case when p_listing.opt_extend then greatest(coalesce(p_listing.max_worn_days, p_listing.worn_days), p_listing.worn_days)
                else p_listing.worn_days end;
  if v_days < 1 or v_days > v_max or (not p_listing.opt_extend and v_days <> p_listing.worn_days) then
    raise exception 'pantia:bad_options' using errcode = '22023';
  end if;
  if v_days > p_listing.worn_days then
    v_sur := (v_days - p_listing.worn_days) * p_extend_fee;
  end if;
  end if;
  -- 代理配送はどの商品でも選べる（0035。前は出品の「匿名配送を受ける」の印を見ていた）
  if (v_photo and not p_listing.opt_photo) or (v_letter and not p_listing.opt_letter)
     or (v_video and not p_listing.opt_video) then
    raise exception 'pantia:bad_options' using errcode = '22023';
  end if;
  -- 有料オプション（並びか → 件数 → 中身が文字か → 重なり、の順に別々に確かめる。評価の順に頼らない）
  if jsonb_typeof(v_xsel) <> 'array' then
    raise exception 'pantia:bad_options' using errcode = '22023';
  end if;
  if jsonb_array_length(v_xsel) > 10 then
    raise exception 'pantia:bad_options' using errcode = '22023';
  end if;
  if exists (select 1 from jsonb_array_elements(v_xsel) x where jsonb_typeof(x) <> 'string') then
    raise exception 'pantia:bad_options' using errcode = '22023';
  end if;
  if (select count(distinct x) from jsonb_array_elements_text(v_xsel) x) <> jsonb_array_length(v_xsel) then
    raise exception 'pantia:bad_options' using errcode = '22023';
  end if;
  select coalesce(jsonb_agg(jsonb_build_object('id', t.e ->> 'id', 'name', t.e ->> 'name', 'price', (t.e ->> 'price')::integer) order by t.n), '[]'::jsonb),
         coalesce(sum((t.e ->> 'price')::integer), 0)::integer,
         count(*)::integer
    into v_extras, v_xfee, v_xcount
  from jsonb_array_elements(coalesce(p_listing.paid_options, '[]'::jsonb)) with ordinality as t(e, n)
  where (t.e ->> 'id') in (select jsonb_array_elements_text(v_xsel));
  if v_xcount <> jsonb_array_length(v_xsel) then
    raise exception 'pantia:bad_options' using errcode = '22023';
  end if;
  if v_video then v_vfee := p_video_fee; end if;
  -- 購入者の負担の代理配送だけ、購入者が代理配送料を払う（出品者の負担は create_checkout が入金額から引く）
  if v_anon and not coalesce(p_listing.anonymous_only, false) then v_afee := p_anonymous_fee; end if;
  v_sub := p_listing.price + v_sur + v_vfee + v_xfee;
  return jsonb_build_object(
    'worn_days', v_days, 'photo', v_photo, 'letter', v_letter, 'anonymous', v_anon, 'video', v_video,
    'anonymous_by', case when coalesce(p_listing.anonymous_only, false) then 'seller' when v_anon then 'buyer' end,
    'base_price', p_listing.price, 'worn_surcharge', v_sur, 'video_fee', v_vfee, 'anonymous_fee', v_afee,
    'extras', v_extras, 'extras_fee', v_xfee,
    'subtotal', v_sub, 'total', v_sub + v_afee,
    -- 「代理配送で送る」の商品で、今の率と代理配送料でも入金額が 0 以上か（出品のあとに率か代理配送料が替わると下回ることがある。
    -- 下回れば create_checkout が pantia:proxy_net で止めるので、商品ページとカートで先に「今は購入できません」と出す。6回目の再点検 P2）。
    -- 見るのは商品の値段だけ（出品の trigger・create_checkout と同じ。有料のオプションを足して買えるようにはしない。7回目の再点検 P2）
    'proxy_ok', not coalesce(p_listing.anonymous_only, false)
                or public.proxy_price_ok(p_listing.price, public.seller_fee_rate(p_listing.seller_id), p_anonymous_fee)
  );
end;
$$;
revoke all on function public.listing_quote(public.listings, jsonb, integer, integer, integer) from public, anon, authenticated;

-- 4. 購入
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
  v_phys    boolean;  -- 送る物が1つでもあるか（0042。画像・動画だけならお届け先を取らない）
  v_media   boolean;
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
  -- 0042: 画像・動画だけの購入は、お届け先を確かめず、残さない（見つからない商品は送る物として扱い、下で止める）
  v_phys := exists (
    select 1 from jsonb_array_elements(p_items) as e(item)
    left join public.listings pl
      on pl.id = case when coalesce(e.item ->> 'listing_id', '') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then (e.item ->> 'listing_id')::uuid end
    where pl.category is distinct from 'media');
  if v_phys then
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
    if v_cls <> 'null'::jsonb and coalesce(v_cls #>> '{}', '') not in ('none', 'buyer', 'seller', 'media') then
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
    -- 0042: 画像・動画は配送方法なし。画面を開いたあとにカテゴリが替わった（物 ⇔ 画像・動画）ら、確かめ直してもらう
    v_media := v_l.category = 'media';
    if (v_media and v_ship is not null) or (not v_media and not v_phys) then
      raise exception 'pantia:ship_changed' using errcode = '22023';
    end if;
    v_n := v_n + 1;
    v_sub := (v_q ->> 'subtotal')::integer;
    -- 画像・動画は箱に入らないので、1件ずつ分ける（0042）
    v_k := case when v_media then v_l.id::text || ':media'
                else v_l.seller_id::text || ':' || ((v_q ->> 'anonymous')::boolean)::text end;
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
        'id', gen_random_uuid(), 'media', v_media, 'ship', v_ship, 'ship_fee', v_shown, 'proxy', v_cls,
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
       and (v_r.value ->> 'proxy') <> (case when (v_r.value ->> 'media')::boolean then 'media'
                                            when (v_r.value ->> 'anon')::boolean then coalesce(v_r.value ->> 'by', 'buyer') else 'none' end) then
      raise exception 'pantia:ship_changed' using errcode = '22023';
    end if;
    if not coalesce(public.ship_method_allowed(v_r.value ->> 'ship', v_deliv = 'post_office' and not (v_r.value ->> 'media')::boolean,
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
        p_method, v_expires, case when v_l.category = 'media' then 'home' else v_deliv end, (v_box ->> 'id')::uuid, v_ship, v_sfee, public.shipping_fee_to(), v_sop,
        case when (v_q ->> 'anonymous')::boolean then coalesce(v_by, 'buyer') end, v_chg
      ) returning id, order_no into v_order, v_no;
    exception when unique_violation then
      raise exception 'pantia:reserved';
    end;
    -- 画像・動画の注文には、お届け先を残さない（出品者に住所を見せない。0042）
    if v_l.category <> 'media' then
      insert into public.order_addresses (order_id, buyer_id, name, postal, prefecture, address1, address2, phone, delivery, post_office)
      values (v_order, p_buyer, v_name, v_postal, v_pref, v_addr1, v_addr2, v_phone, v_deliv, v_office);
    end if;
    -- 振込の注文は、入金を確かめるまで売手に何も届かなかった（0026）。注文が入った時点で知らせ、発送はまだと書く。
    -- リンクはその注文のページ（0028。0026 は商品ページで、選ばれたオプションも合計も見えなかった）。
    -- 売手も入金前の注文ページを開け、オプション・金額の内訳・売上になる額が見える（発送の操作とお届け先は入金のあと）
    if p_method = 'transfer' then
      perform public.notify(v_l.seller_id, 'order', '新しい注文が入りました（入金待ち）',
        '注文 #' || v_no || '　' || v_l.title || '。入金の確認が済むまで'
          || case when v_l.category = 'media' then '画像・動画を送らないで' else '発送しないで' end || 'ください。確認できたらお知らせします。',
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

-- 5. 入金の知らせ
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
  v_op     integer;
  v_anon   integer;
  v_chg    integer;
begin
  -- 押さえる順は created_at・order_no の順（箱を押さえるほかの関数と同じ。取り消し（14）・まとめて発送（0030）・
  -- 代理配送の到着と再発送（0036）。順が違うと、同じ箱で同時に走ったときに互いに待って片方が落ちる。6回目の再点検 P2）
  perform 1 from public.orders where group_id = p_group order by created_at, order_no for update;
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
      perform public.notify(v_o.seller_id, 'order', 
        case when v_o.category = 'media' then '入金が確認できました。画像・動画を送ってください' else '入金が確認できました。発送してください' end, '注文 #' || v_o.order_no || '　' || v_o.title,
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
  -- 注文があれば、料金をそちらへ移す（返金はその分だけ減る）。移す先が無ければ、料金ごと返金する（今までどおり）。
  -- 0035: 送料のうち運営の分と、出品者の負担も一緒に移す（出品者の負担は、移した分もかぶった分も移す元から外す）
  if v_result = 'refund_needed' then
    for v_o in
      select * from public.orders
      where group_id = p_group and status = 'cancelled' and needs_refund and paid_at is null and refunded_at is null
        and (shipping_fee > 0 or anonymous_fee > 0 or seller_charge > 0)
      order by order_no
    loop
      v_to := public.box_fee_target(v_o);
      if v_to.id is not null then
        v_mv := public.box_fee_give(null, v_o, v_to, 'late_payment');
        v_ship := (v_mv ->> 'shipping')::integer;
        v_op := (v_mv ->> 'operator')::integer;
        v_anon := (v_mv ->> 'anonymous')::integer;
        v_chg := (v_mv ->> 'seller_charge')::integer + (v_mv ->> 'clawed')::integer + (v_mv ->> 'waived')::integer;
        if v_ship > 0 or v_anon > 0 or v_chg > 0 then
          v_money := public.order_money(v_o.subtotal, (v_o.shipping_fee - v_ship) - (v_o.shipping_fee_operator - v_op),
                                        v_o.fee_rate, v_o.shipping_fee_to);
          update public.orders
          set shipping_fee = shipping_fee - v_ship, shipping_fee_operator = shipping_fee_operator - v_op,
              anonymous_fee = anonymous_fee - v_anon, total = total - v_ship - v_anon,
              seller_charge = seller_charge - v_chg,
              fee = (v_money ->> 'fee')::integer, seller_net = (v_money ->> 'seller_net')::integer - (v_o.seller_charge - v_chg)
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

-- 6. 発送の準備・発送の連絡は、画像・動画の注文では使わない
create or replace function public.prepare_order(p_order uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_o   public.orders;
begin
  if not exists (select 1 from public.profiles p where p.id = v_uid and p.status = 'active') then
    raise exception 'pantia:not_allowed' using errcode = '42501';
  end if;
  update public.orders as o set status = 'preparing', preparing_at = now()
  where o.id = p_order and o.category <> 'media' and public.acts_for(o.seller_id) and public.seller_active(o.seller_id) and o.status = 'paid'
  returning o.* into v_o;
  if not found then
    raise exception 'pantia:bad_state';
  end if;
  perform public.notify(v_o.buyer_id, 'order', '発送の準備に入りました', '注文 #' || v_o.order_no || '　' || v_o.title,
    '/orders/' || v_o.id::text);
  if v_o.seller_id <> v_uid then
    perform public.audit(v_uid, 'shop.order_prepare', 'order', v_o.id::text,
      jsonb_build_object('order_no', v_o.order_no, 'seller', v_o.seller_id));
  end if;
end;
$$;
revoke all on function public.prepare_order(uuid) from public, anon;
grant execute on function public.prepare_order(uuid) to authenticated;

create or replace function public.ship_order(p_order uuid, p_carrier text, p_tracking text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid      uuid := (select auth.uid());
  v_o        public.orders;
  v_tracking text := upper(btrim(coalesce(p_tracking, '')));
  v_carrier  text := case p_carrier when 'yamato' then 'ヤマト運輸' when 'sagawa' then '佐川急便'
                                    when 'japanpost' then '日本郵便' else 'その他' end;
begin
  if not exists (select 1 from public.profiles p where p.id = v_uid and p.status = 'active') then
    raise exception 'pantia:not_allowed' using errcode = '42501';
  end if;
  if p_carrier not in ('yamato', 'sagawa', 'japanpost', 'other') or v_tracking !~ '^[0-9A-Z-]{4,30}$' then
    raise exception 'pantia:bad_tracking' using errcode = '22023';
  end if;
  update public.orders as o set status = 'shipped', shipped_at = now(), carrier = p_carrier, tracking_no = v_tracking
  where o.id = p_order and o.category <> 'media' and public.acts_for(o.seller_id) and public.seller_active(o.seller_id) and o.status in ('paid', 'preparing')
  returning o.* into v_o;
  if not found then
    raise exception 'pantia:bad_state';
  end if;
  perform public.post_system_message(v_o.seller_id, v_o.buyer_id, 'shipping',
    '発送完了しました📦 ' || v_carrier || ' 追跡番号：' || v_tracking
      || case when v_o.anonymous then '　代理配送のため、荷物はいったん運営に届き、運営からお届け先へ発送します（差出人は「代行センター」）。運営から発送したら、追跡番号をお知らせします。' else '' end,
    v_o.id, v_o.listing_id);
  perform public.notify(v_o.buyer_id, 'order', '商品が発送されました', '注文 #' || v_o.order_no || '　' || v_o.title,
    '/orders/' || v_o.id::text);
  if v_o.seller_id <> v_uid then
    perform public.audit(v_uid, 'shop.order_ship', 'order', v_o.id::text,
      jsonb_build_object('order_no', v_o.order_no, 'seller', v_o.seller_id, 'carrier', p_carrier));
  end if;
end;
$$;
revoke all on function public.ship_order(uuid, text, text) from public, anon;
grant execute on function public.ship_order(uuid, text, text) to authenticated;

-- 画像・動画を送ったことを連絡する（出品者・店舗）
create or replace function public.deliver_media_order(p_order uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_o   public.orders;
begin
  if not exists (select 1 from public.profiles p where p.id = v_uid and p.status = 'active') then
    raise exception 'pantia:not_allowed' using errcode = '42501';
  end if;
  update public.orders as o set status = 'shipped', shipped_at = now()
  where o.id = p_order and o.category = 'media' and public.acts_for(o.seller_id) and public.seller_active(o.seller_id)
    and o.status in ('paid', 'preparing')
  returning o.* into v_o;
  if not found then
    raise exception 'pantia:bad_state';
  end if;
  perform public.post_system_message(v_o.seller_id, v_o.buyer_id, 'system',
    '🎞 注文 #' || v_o.order_no || ' の画像・動画を送りました。中身を確かめたら、注文のページで「受け取りました」を押してください。',
    v_o.id, v_o.listing_id);
  perform public.notify(v_o.buyer_id, 'order', '画像・動画が送られました', '注文 #' || v_o.order_no || '　' || v_o.title,
    '/orders/' || v_o.id::text);
  if v_o.seller_id <> v_uid then
    perform public.audit(v_uid, 'shop.order_deliver', 'order', v_o.id::text,
      jsonb_build_object('order_no', v_o.order_no, 'seller', v_o.seller_id));
  end if;
end;
$$;
revoke all on function public.deliver_media_order(uuid) from public, anon;
grant execute on function public.deliver_media_order(uuid) to authenticated;
