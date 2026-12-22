-- 0035 配送方法と料金を、先方の「配送仕様書」（2026-12-21 改訂）に合わせる（0030〜0033 の続き）
--
-- 社長の言葉（2026-12-21）: 「レターパックプラスはなくしていい」
-- 配送仕様書（商品代金 4,000円・1個口の例）:
--   購入者が払う額   着払い 4,000（受取時に着払いの送料）／レターパックライト 4,430／
--                    代理配送＋着払い 4,600（受取時に着払いの送料）／代理配送＋ライト 5,460（4,000＋600＋430×2）
--   販売者への入金   販売手数料は商品代金だけにかかる。入金額に足すのは、販売者が使うライト1枚分（430）だけ
--                    （店舗 10% の例: 着払い 3,600／ライト 4,030／代理＋着払い 3,600／代理＋ライト 4,030）
--   代理配送＋ライト 販売者から運営へ1枚、運営から購入者へ1枚。送料 860 のうち 430 は販売者に入金し、残りの 430 は運営が
--                    再発送に使う。代理配送料（site_settings.anonymous_fee）は運営が受け取る
--   出品の設定       「購入者の希望に合わせる」（4通りから選ぶ）／「代理配送のみ」（代理配送＋着払い・代理配送＋ライトの2通り）
--   まとめて送る     同じ販売者・同じ配送条件の物は1個口。送料と代理配送料は1個口分（例: 4,000円×2点を代理配送＋ライト →
--                    購入者 9,460・店舗へ 8,000−800＋430＝7,630）
-- 「代理配送」は今の「匿名配送」（orders.anonymous・site_settings.anonymous_fee）のこと。列の名前は替えない
--
-- 社長の答え（2026-12-21）:
--   ・代理配送料は 600 円（site_settings.anonymous_fee。本番の値は親が替える。ここでは額を書かない）
--   ・着払いは「レターパックとゆうパックの郵便局サービスだけでまとめる」→ ヤマト宅急便・クール ヤマト宅急便は新しい購入で選べない
--   ・「クール便をやめる」→ クール便の決まり（クール便の箱はクール便の方法だけ・代理配送と郵便局留めは不可）を全部やめる。
--     listings.cool_shipping の列は消さずに残し、お金と選べる組み合わせの判定では読まない
--   ・「代理配送は、出品者が希望するときは出品するときにそれを選択して出品し、負担は出品者側、出品側がつけていない場合は
--     購入者が負担する形とする」
--
-- 決まり:
--   ・新しい購入で選べる配送方法は ゆうパック着払い（0）・レターパックライト（430）の2つ（public.ship_method_offered）。
--     letterpack_plus・yamato_cod・yamato_cool_cod は古い注文の表示のためだけに残す（ship_method_fee・orders_ship_method_check はそのまま）
--   ・郵便局留めで選べるのはレターパックライトだけ（直接・代理配送とも）。代理配送は着払いも選べる（0030 の「匿名配送は着払いなし」をやめた）
--   ・代理配送の負担（orders.anonymous_by。箱に1回）:
--       'buyer'  出品者が代理配送を選んでいない商品で、購入者が選んだ。購入者が 代理配送料 ＋ 送料2枚分（ライトは 860）を払う。
--                送料のうち1枚分は出品者の売上、もう1枚分（運営 → 購入者）は運営の受け取り（orders.shipping_fee_operator）
--       'seller' 出品者が出品のときに「代理配送で送る」を選んだ商品（listings.anonymous_only）が箱に1つでもある。購入者は直接配送と
--                同じ額（ライト 430・着払い 0）だけを払う。代理配送料と、運営が再発送に使う2枚目の送料は、出品者の入金額から引く
--                （orders.seller_charge）。例: ¥4,000・個人 15%・代理＋ライト → 決済 4,430・入金 4,000−600＋430−600−430＝2,800
--     着払いの代理配送は、出品者が運営の送り先へ着払いで送り、運営が代理配送料から払う（どちらの負担でも同じ）
--   ・売上 = 小計 − 手数料 ＋ 出品者の分の送料 − 出品者の負担（orders_seller_net_ok）。売上は 0 以上（0004 の check のまま）。
--     出品者の負担の代理配送で売上が 0 を下回る値段は、出品の保存（listings_proxy_price）と購入（create_checkout）で止める
--   ・手数料の率は出品者ごと（public.seller_fee_rate。0034。店舗 10%・個人 15%）。手数料は小計だけにかかる
--   ・箱の料金の分け方は ship_box_fee・ship_operator_fee・ship_seller_charge の1か所（画面は lib/shipping.ts の boxShipFee・
--     operatorShipFee・sellerCharge。postcheck 43・tests/unit/shipping.test.ts）
--   ・create_checkout は物ごとに "ship_fee"（画面に出した、その箱の送料）を受け、DB の額と違えば pantia:ship_fee_changed で止める。
--     ship_fee を送らない呼び出し（migration を当ててから新しいアプリを出すまでの前の画面）は、代理配送で送料のかかる箱だけ
--     pantia:bad_ship で止める（前の画面は 430 と見せていて、購入者の負担なら 860 を取ることになるため）
--   ・取り消し・遅れた入金で箱の料金を移すとき（box_fee_give）、運営の分の送料と出品者の負担も一緒に移す。出品者の負担は、
--     (1) 移す先（出品者の負担の付いた注文からは、入金額の大きい取引中の注文）へ、売上が 0 を下回らない所まで
--     (2) 同じ箱のほかの取引中の注文へ、入金額の大きい順に分けて
--     (3) それでも残る分は、同じ箱の完了した注文の売上（台帳のその箱の行の合計）まで、出品者の台帳に差し引きの行（adjustment）を足す
--         （次の振込から引く。振込の鍵をかけてから。出品者に通知する）
--     (4) 残りは運営がかぶる。どれも監査ログ（order.seller_charge_moved の clawed・waived）に残す
--     返金の文（refund_notice）は「代理配送料」と書く
--   ・集計: 出品者の売上（seller_stats）は 小計 ＋ 出品者の分の送料。運営の受け取り（admin_dashboard の fee_month）に、運営の分の送料と
--     出品者の負担を足す
--   ・関数の引数・戻り値・権限は前のまま（create_checkout は service_role だけ）。新しい関数は search_path を固定し、画面から呼べない
--   ・create_checkout は物ごとに "proxy"（画面に出した箱の区分）と "shown_total"（画面に出したお支払い合計）も受け、違えば
--     pantia:ship_changed・pantia:total_changed で止める（出品者が「代理配送で送る」を替えたあとの、届け方と額のずれを止める）
--   ・入金額が 0 円の注文（出品者の負担の付け替えで起きる）は、取引の完了とテスト取引の戻しで台帳に 0 円の行を入れない
--     （台帳は amount <> 0。finish_order・admin_revert_test_order の中身のまま、その所だけ替えた）
--   ・発送の操作（ship_order）がチャットに残す一言を「代理配送」の名前にする（0004 の中身のまま、その文だけ替えた）
-- 古いアプリ（今の main）が当てたあとに呼んだとき:
--   ・letterpack_plus・ヤマトの2つを送る → pantia:bad_ship（注文を作らない。お金は動かない）
--   ・代理配送 × レターパックライトを送る → pantia:bad_ship（同上）
--   ・直接のライト・ゆうパック着払い → 今までどおり通る（額も同じ。手数料の率は出品者ごとになる）
--   ・listings.anonymous_only を送らない出品の保存 → 既定の false（今までどおり）
--   ・seller_cancel_order(uuid, text)・admin_cancel_order(uuid, uuid, text)（確認で見せた額を渡さない）→ 今までどおり取り消す
--     （照らさない。同じ箱の注文を先に押さえるのだけ新しい）。新しいアプリを出したあとに、post-deploy の 20 で
--     seller_cancel_order(uuid, text) を画面から呼べなくする（照らしを飛ばして取り消せないように）
-- 古い注文の行は書き換えない（足した列は既定の 0・null。古い代理配送の注文の anonymous_by は null = 購入者の負担）

-- -----------------------------------------------------------------------------
-- 1. 出品: 「代理配送で送る」（出品者が選ぶ。負担は出品者）
-- -----------------------------------------------------------------------------
alter table public.listings add column anonymous_only boolean not null default false;
grant insert (anonymous_only), update (anonymous_only) on public.listings to authenticated;

-- -----------------------------------------------------------------------------
-- 2. 注文: 送料のうち運営の分・代理配送の負担・出品者の負担
-- -----------------------------------------------------------------------------
alter table public.orders
  add column shipping_fee_operator integer not null default 0,
  add column anonymous_by text,
  add column seller_charge integer not null default 0,
  add constraint orders_shipping_fee_operator_check check (shipping_fee_operator >= 0 and shipping_fee_operator <= shipping_fee),
  add constraint orders_anonymous_by_check check (anonymous_by is null or (anonymous and anonymous_by in ('buyer', 'seller'))),
  -- anonymous_by が null（直接配送）のときも断る（= 'seller' は null で UNKNOWN になり、check を通ってしまう）
  add constraint orders_seller_charge_check check (seller_charge >= 0 and (seller_charge = 0 or anonymous_by is not distinct from 'seller'));
alter table public.orders drop constraint orders_seller_net_ok;
alter table public.orders add constraint orders_seller_net_ok
  check (seller_net = subtotal - fee + case when shipping_fee_to = 'operator' then 0 else shipping_fee - shipping_fee_operator end
                      - seller_charge);
-- 出品者の負担（seller_charge）は画面の利用者に表から読ませない。500 円の注文に負担を移すと 個人 425・店舗 450 になり、
-- 購入者に率と店舗かが分かるため（3回目の再点検 P2）。出品者は seller_order_money（13）で読む
grant select (shipping_fee_operator, anonymous_by) on public.orders to authenticated;

-- カートの行に、商品ページで見せた配送の区分を残す（3回目の再点検 P1）。'seller' = 出品者の負担の代理配送、'buyer' = 購入者が
-- 選んだ代理配送、'none' = 直接配送。'seller' と見せて入れた物が、購入の画面で出品者の負担でなくなっていたら、購入者に選び直して
-- もらう（黙って直接配送にして、購入者の住所を出品者に見せない）。null は前のアプリが入れた行（見ない）
alter table public.cart_items
  add column shown_proxy text,
  add constraint cart_items_shown_proxy_check check (shown_proxy is null or shown_proxy in ('buyer', 'seller', 'none'));
grant insert (shown_proxy), update (shown_proxy) on public.cart_items to authenticated;

-- -----------------------------------------------------------------------------
-- 3. 配送方法と箱の料金（画面の lib/shipping.ts と同じ値。postcheck 43）
-- -----------------------------------------------------------------------------
-- 新しい購入で選べる配送方法か（ゆうパック着払い・レターパックライトだけ。古い注文の行と ship_method_fee の額はそのまま）
create or replace function public.ship_method_offered(p_ship text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select coalesce(p_ship in ('yupack_cod', 'letterpack_light'), false);
$$;

-- 箱の送料（購入者が商品の代金と一緒に払う額）。購入者の負担の代理配送で送料のかかる方法は2枚分（出品者 → 運営・運営 → 購入者）。
-- 出品者の負担の代理配送は1枚分（2枚目は ship_seller_charge で出品者の入金額から引く）。着払い・配送方法なし（前の画面の道）は 0
create or replace function public.ship_box_fee(p_ship text, p_anonymous boolean, p_by text)
returns integer
language sql
immutable
set search_path = ''
as $$
  select coalesce(public.ship_method_fee(p_ship), 0)
         * case when coalesce(p_anonymous, false) and coalesce(p_by, 'buyer') = 'buyer' then 2 else 1 end;
$$;

-- 箱の送料のうち運営の分（購入者の負担の代理配送の、運営 → 購入者の1枚分）。出品者の分 = ship_box_fee − これ
create or replace function public.ship_operator_fee(p_ship text, p_anonymous boolean, p_by text)
returns integer
language sql
immutable
set search_path = ''
as $$
  select case when coalesce(p_anonymous, false) and coalesce(p_by, 'buyer') = 'buyer'
              then coalesce(public.ship_method_fee(p_ship), 0) else 0 end;
$$;

-- 出品者の負担（出品者の負担の代理配送の、代理配送料 ＋ 運営が再発送に使う1枚分。出品者の入金額から引く）
create or replace function public.ship_seller_charge(p_ship text, p_anonymous boolean, p_by text, p_anonymous_fee integer)
returns integer
language sql
immutable
set search_path = ''
as $$
  select case when coalesce(p_anonymous, false) and p_by = 'seller'
              then greatest(coalesce(p_anonymous_fee, 0), 0) + coalesce(public.ship_method_fee(p_ship), 0) else 0 end;
$$;

-- その箱で選べる配送方法か（決まりはここの1か所。画面は lib/shipping.ts の shipAllowed が同じ決まり）
--   ・新しい購入で選べない配送方法（レターパックプラス・ヤマトの2つ・知らない値）は選べない
--   ・郵便局留めはレターパックライトだけ
--   ・代理配送の着払いは選べる（0035。0030 の「匿名配送は着払いなし」をやめた）
--   ・クール便の決まりはやめた（0035。p_cool は読まない。引数は前のまま）
--   ・配送方法を送らない前の画面（null）は、自宅などに届けるときだけ通す（送料 0）
create or replace function public.ship_method_allowed(p_ship text, p_post_office boolean, p_anonymous boolean, p_cool boolean)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select case
           when p_ship is null then not coalesce(p_post_office, false)
           else public.ship_method_offered(p_ship)
                and (not coalesce(p_post_office, false) or p_ship = 'letterpack_light')
         end;
$$;

-- 出品者の負担の代理配送で、売上が 0 以上になる値段か（小計がいちばん小さいのは商品の値段だけのとき。ライトは足す1枚分と引く1枚分が
-- 同じなので、どの配送方法でも 値段 − 手数料 − 代理配送料 ≥ 0。画面は lib/shipping.ts の proxyPriceOk）
create or replace function public.proxy_price_ok(p_price integer, p_fee_rate numeric, p_anonymous_fee integer)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select p_price is null
      or p_price - round(p_price * coalesce(p_fee_rate, 0))::integer - greatest(coalesce(p_anonymous_fee, 0), 0) >= 0;
$$;
revoke all on function public.ship_method_offered(text) from public, anon, authenticated;
revoke all on function public.ship_box_fee(text, boolean, text) from public, anon, authenticated;
revoke all on function public.ship_operator_fee(text, boolean, text) from public, anon, authenticated;
revoke all on function public.ship_seller_charge(text, boolean, text, integer) from public, anon, authenticated;
revoke all on function public.ship_method_allowed(text, boolean, boolean, boolean) from public, anon, authenticated;
revoke all on function public.proxy_price_ok(integer, numeric, integer) from public, anon, authenticated;

-- 出品の保存: 「代理配送で送る」の商品は、出品者の率と今の代理配送料で売上が 0 以上になる値段だけ（値段か印を替えたときだけ見る。
-- 売れた数・状態だけを替える更新は止めない。設定をあとで替えた場合は create_checkout が止める）
create or replace function public.listings_proxy_price()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_fee integer;
begin
  if new.anonymous_only and new.price is not null
     and (tg_op = 'INSERT' or new.price is distinct from old.price or not old.anonymous_only) then
    select s.anonymous_fee into v_fee from public.site_settings s where s.id;
    if not public.proxy_price_ok(new.price, public.seller_fee_rate(new.seller_id), v_fee) then
      raise exception 'pantia:proxy_price_low' using errcode = '22023';
    end if;
  end if;
  return new;
end;
$$;
revoke all on function public.listings_proxy_price() from public, anon, authenticated;
create trigger listings_proxy_price before insert or update of price, anonymous_only on public.listings
  for each row execute function public.listings_proxy_price();

-- -----------------------------------------------------------------------------
-- 4. 値段の計算: 代理配送は、どの商品でも選べる。出品者が「代理配送で送る」を選んだ商品は代理配送に決め、代理配送料は 0（出品者の負担）
--   中身は 0011 のまま。代理配送の所だけ替えた（anonymous_ok・cool_shipping は読まない）。答えに anonymous_by を足した
--   （'seller' = 出品者の負担・'buyer' = 購入者の負担・null = 代理配送でない）。箱の負担は create_checkout が箱ごとに決める
-- -----------------------------------------------------------------------------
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
  v_anon   boolean := coalesce((v_opts ->> 'anonymous')::boolean, false) or coalesce(p_listing.anonymous_only, false);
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
  if p_listing.price is null or p_listing.worn_days is null then
    raise exception 'pantia:unavailable' using errcode = '22023';
  end if;
  v_days := coalesce((v_opts ->> 'worn_days')::integer, p_listing.worn_days);
  v_max := case when p_listing.opt_extend then greatest(coalesce(p_listing.max_worn_days, p_listing.worn_days), p_listing.worn_days)
                else p_listing.worn_days end;
  if v_days < 1 or v_days > v_max or (not p_listing.opt_extend and v_days <> p_listing.worn_days) then
    raise exception 'pantia:bad_options' using errcode = '22023';
  end if;
  if v_days > p_listing.worn_days then
    v_sur := (v_days - p_listing.worn_days) * p_extend_fee;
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

-- -----------------------------------------------------------------------------
-- 5. 箱の料金を移す部品: 送料のうち運営の分と、出品者の負担も一緒に移す（0032 の中身に足した。引数・戻り値の型・権限は同じ）
-- -----------------------------------------------------------------------------
-- 移す先: 同じ箱の取引中の注文のうち最初の1件（0032 のまま）。出品者の負担だけが付いた注文（着払いの代理配送）も移す元にする。
-- 出品者の負担の付いた注文から移すときは、入金額の大きい注文を先にする（引いても入金額が 0 を下回りにくい物。購入のときに
-- 小計のいちばん大きい物に付けるのと同じ考え。注文の順にすると ¥500 の注文に移って、受けきれない分を運営がかぶった）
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
    and (p_from.shipping_fee > 0 or p_from.seller_charge > 0
         or (p_from.anonymous_fee > 0 and o.anonymous and o.anonymous_fee = 0))
  order by case when p_from.seller_charge > 0 then o.seller_net end desc nulls last, o.created_at, o.order_no
  limit 1
  for update;
  return v_to;
end;
$$;
revoke all on function public.box_fee_target(public.orders) from public, anon, authenticated;

-- 移す先に料金を足し（合計・手数料・売上を出し直す）、監査ログを残す。移した額 {shipping, operator, anonymous, seller_charge, clawed,
-- waived} を返す。operator は shipping のうち運営の分。出品者の負担は次の順で受ける（同じ箱は同じ出品者）:
--   1. 移す先（p_to）へ、売上が 0 を下回らない所まで
--   2. 残りは、同じ箱のほかの取引中の注文へ、入金額の大きい順に、それぞれ売上が 0 を下回らない所まで
--   3. まだ残れば、同じ箱の完了した注文へ、入金額の大きい順に移す（clawed）。その注文の出品者の負担を足して入金額を減らし、
--      その注文の行として台帳に差し引きの行を入れる（次の入金から引く）。1件で引くのは、その注文の入金額と台帳の合計の小さい方まで。
--      注文の額も直すので、月の集計（seller_stats・admin_dashboard）とテスト取引の戻し（admin_revert_test_order）が台帳と合う。
--      同じ箱のほかの注文が先に完了していて、移す先が無いとき（p_to が null）もここで引く
--   4. それでも残る分（waived）は運営がかぶる
-- 移す元の行は呼ぶ側が直す（trigger は new を書き換え、mark_group_paid は行を書き換える。出品者の負担は 0 にする）
create or replace function public.box_fee_give(p_actor uuid, p_from public.orders, p_to public.orders, p_via text)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  v_ship  integer := greatest(coalesce(p_from.shipping_fee, 0), 0);
  v_op    integer := least(greatest(coalesce(p_from.shipping_fee_operator, 0), 0), greatest(coalesce(p_from.shipping_fee, 0), 0));
  v_anon  integer := case when p_to.anonymous and p_to.anonymous_fee = 0 then greatest(coalesce(p_from.anonymous_fee, 0), 0) else 0 end;
  v_want  integer := greatest(coalesce(p_from.seller_charge, 0), 0);
  v_chg   integer := 0;
  v_left  integer;
  v_add   integer;
  v_cap   integer;
  v_claw  integer := 0;
  v_o     public.orders;
  v_money jsonb;
  -- 出品者の負担を受けた取引中の注文と、売上から引いた完了した注文（注文ごとの額。取り消しの確認で見せた額と照らす。14）
  v_moves jsonb := '[]'::jsonb;
  v_claws jsonb := '[]'::jsonb;
begin
  if p_to.id is null then
    -- 移す先が無い: 出品者の負担だけを、台帳から差し引く（3・4）。送料と代理配送料は移さない（今までどおり返金する）
    v_ship := 0;
    v_op := 0;
    v_anon := 0;
  elsif p_to.shipment_id is distinct from p_from.shipment_id or p_to.id = p_from.id then
    return jsonb_build_object('shipping', 0, 'operator', 0, 'anonymous', 0, 'seller_charge', 0, 'clawed', 0, 'waived', 0,
                              'to', null, 'charges', '[]'::jsonb, 'claws', '[]'::jsonb);
  end if;
  if p_to.id is not null and (v_ship > 0 or v_anon > 0 or v_want > 0) then
    -- 手数料と売上は、出品者の分の送料で出す
    v_money := public.order_money(p_to.subtotal, (p_to.shipping_fee + v_ship) - (p_to.shipping_fee_operator + v_op),
                                  p_to.fee_rate, p_to.shipping_fee_to);
    -- 出品者の負担は、移す先の売上が 0 を下回らない所まで（同じ箱は同じ出品者なので、出品者の負担のまま移す）
    if v_want > 0 then
      v_chg := least(v_want, greatest((v_money ->> 'seller_net')::integer - p_to.seller_charge, 0));
    end if;
    update public.orders
    set shipping_fee = shipping_fee + v_ship, shipping_fee_operator = shipping_fee_operator + v_op,
        anonymous_fee = anonymous_fee + v_anon, total = total + v_ship + v_anon,
        seller_charge = seller_charge + v_chg,
        anonymous_by = case when v_want > 0 then 'seller' else anonymous_by end,
        fee = (v_money ->> 'fee')::integer, seller_net = (v_money ->> 'seller_net')::integer - (p_to.seller_charge + v_chg)
    where id = p_to.id;
    if v_chg > 0 then
      v_moves := v_moves || jsonb_build_array(jsonb_build_object('id', p_to.id, 'order_no', p_to.order_no, 'amount', v_chg));
    end if;
    if v_ship > 0 then
      perform public.audit(p_actor, 'order.shipping_moved', 'order', p_from.id::text,
        jsonb_build_object('order_no', p_from.order_no, 'to_order', p_to.id, 'to_order_no', p_to.order_no,
                           'shipping_fee', v_ship, 'shipping_fee_operator', v_op, 'via', p_via));
    end if;
    if v_anon > 0 then
      perform public.audit(p_actor, 'order.anonymous_fee_moved', 'order', p_from.id::text,
        jsonb_build_object('order_no', p_from.order_no, 'to_order', p_to.id, 'to_order_no', p_to.order_no,
                           'anonymous_fee', v_anon, 'via', p_via));
    end if;
  end if;
  if v_want > 0 then
    -- 2. 残りを同じ箱のほかの取引中の注文へ（入金額の大きい順）
    v_left := v_want - v_chg;
    for v_o in
      select * from public.orders o
      where o.shipment_id = p_from.shipment_id and o.id <> p_from.id and o.id is distinct from p_to.id
        and o.status in ('paid', 'preparing', 'shipped') and o.seller_net > 0
      order by o.seller_net desc, o.created_at, o.order_no
      for update
    loop
      exit when v_left <= 0;
      v_add := least(v_left, v_o.seller_net);
      update public.orders
      set seller_charge = seller_charge + v_add, seller_net = seller_net - v_add, anonymous_by = 'seller'
      where id = v_o.id;
      v_moves := v_moves || jsonb_build_array(jsonb_build_object('id', v_o.id, 'order_no', v_o.order_no, 'amount', v_add));
      v_chg := v_chg + v_add;
      v_left := v_left - v_add;
    end loop;
    -- 3. まだ残れば、同じ箱の完了した注文へ移し、台帳から差し引く（振込の申請と同じ鍵で、残高の読み書きを1本ずつにする）。
    --    押さえる順は admin_revert_test_order と同じ「注文の行が先、振込の鍵があと」（逆にすると、同じ注文で互いに待って片方が落ちる。
    --    4回目の再点検 P2）。行は、箱を押さえるほかの関数（0030 の prepare_shipment・ship_shipment、0036 の到着・再発送）と同じ
    --    created_at・order_no の順（6回目の再点検 P2）
    if v_left > 0 then
      perform 1 from public.orders o
      where o.shipment_id = p_from.shipment_id and o.id <> p_from.id and o.status = 'completed' and o.seller_net > 0
      order by o.created_at, o.order_no
      for update;
      perform pg_advisory_xact_lock(hashtext('pantia.payout:' || p_from.seller_id::text));
      for v_o in
        select * from public.orders o
        where o.shipment_id = p_from.shipment_id and o.id <> p_from.id and o.status = 'completed' and o.seller_net > 0
        order by o.seller_net desc, o.created_at, o.order_no
        for update
      loop
        exit when v_left <= 0;
        select greatest(coalesce(sum(e.amount), 0), 0)::integer into v_cap
        from public.ledger_entries e where e.user_id = p_from.seller_id and e.order_id = v_o.id;
        v_add := least(v_left, v_o.seller_net, v_cap);
        continue when v_add <= 0;
        update public.orders
        set seller_charge = seller_charge + v_add, seller_net = seller_net - v_add, anonymous_by = 'seller'
        where id = v_o.id;
        insert into public.ledger_entries (user_id, kind, amount, order_id, note)
        values (p_from.seller_id, 'adjustment', -v_add, v_o.id,
                left('注文 #' || p_from.order_no || ' の取り消し: 同じ箱の代理配送の費用', 100));
        v_claws := v_claws || jsonb_build_array(jsonb_build_object('id', v_o.id, 'order_no', v_o.order_no, 'amount', v_add));
        v_claw := v_claw + v_add;
        v_left := v_left - v_add;
      end loop;
      if v_claw > 0 then
        perform public.notify(p_from.seller_id, 'order', '代理配送の費用を売上から差し引きました',
          '注文 #' || p_from.order_no || ' を取り消したので、同じ箱で届いた注文の代理配送の費用 ¥'
            || to_char(v_claw, 'FM999,999,990') || ' を、同じ箱の完了した注文の売上から差し引きました。', '/mypage/sales');
      end if;
    end if;
    perform public.audit(p_actor, 'order.seller_charge_moved', 'order', p_from.id::text,
      jsonb_build_object('order_no', p_from.order_no, 'to_order', p_to.id, 'to_order_no', p_to.order_no,
                         'seller_charge', v_chg, 'clawed', v_claw, 'waived', v_want - v_chg - v_claw, 'via', p_via));
  end if;
  -- to は送料・代理配送料の移す先（移したときだけ）、charges・claws は注文ごとの出品者の負担（取り消しの確認と照らす。14）
  return jsonb_build_object('shipping', v_ship, 'operator', case when v_ship > 0 then v_op else 0 end, 'anonymous', v_anon,
                            'seller_charge', v_chg, 'clawed', v_claw, 'waived', v_want - v_chg - v_claw,
                            'to', case when v_ship > 0 or v_anon > 0 then jsonb_build_object('id', p_to.id, 'order_no', p_to.order_no) end,
                            'charges', v_moves, 'claws', v_claws);
end;
$$;
revoke all on function public.box_fee_give(uuid, public.orders, public.orders, text) from public, anon, authenticated;

-- 取り消しと箱の料金（0032 の中身に、運営の分と出品者の負担を足した。trigger そのものは 0030 のまま）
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
     and (old.shipping_fee > 0 or old.anonymous_fee > 0 or old.seller_charge > 0) then
    v_to := public.box_fee_target(old);
    -- 移す先が無くても、出品者の負担は box_fee_give が台帳から差し引く（同じ箱のほかの注文が先に完了したとき）
    if v_to.id is not null or old.seller_charge > 0 then
      v_mv := public.box_fee_give((select auth.uid()), old, v_to, 'cancel');
      -- 動かした額を、このトランザクションの間だけ残す（seller_cancel_order_shown が確認で見せた額と照らす。14）
      perform set_config('pantia.cancel_move', v_mv::text, true);
      -- 取り消す注文: 移した料金を除いた額を返金する。出品者の負担は、移した分も台帳から引いた分もかぶった分も外す
      new.shipping_fee := old.shipping_fee - (v_mv ->> 'shipping')::integer;
      new.shipping_fee_operator := old.shipping_fee_operator - (v_mv ->> 'operator')::integer;
      new.anonymous_fee := old.anonymous_fee - (v_mv ->> 'anonymous')::integer;
      new.seller_charge := old.seller_charge - (v_mv ->> 'seller_charge')::integer - (v_mv ->> 'clawed')::integer
                           - (v_mv ->> 'waived')::integer;
      new.total := new.subtotal + new.anonymous_fee + new.shipping_fee;
      v_money := public.order_money(new.subtotal, new.shipping_fee - new.shipping_fee_operator, new.fee_rate, new.shipping_fee_to);
      new.fee := (v_money ->> 'fee')::integer;
      new.seller_net := (v_money ->> 'seller_net')::integer - new.seller_charge;
    end if;
  end if;
  return new;
end;
$$;
revoke all on function public.orders_shipping_on_cancel() from public, anon, authenticated;

-- -----------------------------------------------------------------------------
-- 6. 買う: 箱の料金（送料・運営の分・代理配送料・出品者の負担）を箱の1件に付ける。画面に出した送料を確かめる。手数料は出品者ごとの率
--   中身は 0032 のまま。替えたのは、物ごとの "ship_fee" を受ける所・箱の負担（anonymous_by）・箱の料金・料金を付ける注文・手数料の率・
--   クール便の決まりを外した所だけ
--   料金を付ける注文: 購入者の負担と直接配送は箱の最初の物（0030・0032 のまま）。出品者の負担は、箱の中で小計がいちばん大きい物
--   （同じなら先の物。売上が 0 を下回りにくい物に付ける。それでも下回れば pantia:proxy_net で止める）
--   p_items: [{"listing_id", "options", "ship": "letterpack_light" など, "ship_fee": 画面に出した箱の送料,
--              "proxy": 画面に出した箱の区分（"none" 直接配送・"buyer" 購入者の負担の代理配送・"seller" 出品者の負担の代理配送）,
--              "shown_total": 画面に出したお支払い合計（どの物も同じ値）}]
--   画面を開いたあとに出品者が「代理配送で送る」を替えると、箱の区分が変わる（直接配送になると住所が出品者に見える・箱が分かれて送料が増える）。
--   区分が画面と違えば pantia:ship_changed、合計が画面と違えば pantia:total_changed で止める（送らない前の画面は見ない）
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

-- -----------------------------------------------------------------------------
-- 7. 入金: 遅れた入金で箱の料金を移すとき、運営の分と出品者の負担も一緒に移す（0032 の中身に足した。引数・権限は同じ）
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

-- -----------------------------------------------------------------------------
-- 8. 返金の一言: 名前を「代理配送料」にする（0033 の中身のまま。言い方だけ替えた）
-- -----------------------------------------------------------------------------
create or replace function public.refund_notice(p_before public.orders, p_after public.orders)
returns text
language sql
stable
set search_path = ''
as $$
  select '¥' || to_char(p_after.total, 'FM999,999,990') || ' を返金します'
    || case
         when p_after.shipping_fee < p_before.shipping_fee and p_after.anonymous_fee < p_before.anonymous_fee
           then '。送料・代理配送料は、同じ箱で届くほかの注文に移りました'
         when p_after.shipping_fee < p_before.shipping_fee then '。送料は、同じ箱で届くほかの注文に移りました'
         when p_after.anonymous_fee < p_before.anonymous_fee then '。代理配送料は、同じ箱で届くほかの注文に移りました'
         else ''
       end;
$$;
revoke all on function public.refund_notice(public.orders, public.orders) from public, anon, authenticated;

-- -----------------------------------------------------------------------------
-- 9. 集計: 出品者の売上は出品者の分の送料だけ、運営の受け取りに運営の分の送料と出品者の負担を足す（0031 の中身のまま。その所だけ替えた）
--   出品者の売上（sales）は 小計 ＋ 出品者の分の送料。手数料後（net_month = seller_net）は出品者の負担を引いた額
-- -----------------------------------------------------------------------------
create or replace function public.admin_dashboard(p_admin uuid, p_months integer default 6)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_tz     text := 'Asia/Tokyo';
  v_month  timestamptz := date_trunc('month', now() at time zone v_tz) at time zone v_tz;
  v_prev   timestamptz := (date_trunc('month', now() at time zone v_tz) - interval '1 month') at time zone v_tz;
  v_months integer := least(greatest(coalesce(p_months, 6), 1), 24);
  v_out    jsonb;
begin
  perform public.assert_admin(p_admin);
  with paid as (
    select o.* from public.orders o where o.paid_at is not null and o.status <> 'cancelled'
  )
  select jsonb_build_object(
    'sales_month',       (select coalesce(sum(total), 0) from paid where paid_at >= v_month),
    'sales_prev',        (select coalesce(sum(total), 0) from paid where paid_at >= v_prev and paid_at < v_month),
    -- 運営の受け取り = 手数料 ＋ 代理配送料 ＋ 送料の行き先が運営の送料（0031。'seller_fee' の送料の手数料は fee に入っている）
    --   ＋ 代理配送の送料のうち運営の分（0035。運営から購入者へ送る1枚分）＋ 出品者の負担（0035。代理配送料と再発送の1枚分）
    'fee_month',         (select coalesce(sum(fee + anonymous_fee + seller_charge
                                              + case when shipping_fee_to = 'operator' then shipping_fee else shipping_fee_operator end), 0)
                          from paid where paid_at >= v_month),
    'trades_month',      (select count(*) from paid where paid_at >= v_month),
    'trades_prev',       (select count(*) from paid where paid_at >= v_prev and paid_at < v_month),
    'trades_total',      (select count(*) from paid),
    'users_total',       (select count(*) from public.profiles where status <> 'withdrawn'),
    'users_month',       (select count(*) from public.profiles where created_at >= v_month),
    'sellers_month',     (select count(*) from public.profiles where created_at >= v_month and role = 'seller'),
    'buyers_month',      (select count(*) from public.profiles where created_at >= v_month and role = 'buyer'),
    'rating_avg',        (select round(avg(rating)::numeric, 2) from public.reviews where status = 'visible'),
    'reviews_total',     (select count(*) from public.reviews where status = 'visible'),
    'kyc_open',          (select count(*) from public.kyc_applications where status in ('pending', 'reviewing')),
    'reports_open',      (select count(*) from public.reports where status in ('open', 'reviewing')),
    'role_requests_open',(select count(*) from public.role_change_requests where status = 'pending'),
    'held_open',         (select (select count(*) from public.messages where status = 'held')
                               + (select count(*) from public.posts where status = 'held')
                               + (select count(*) from public.post_comments where status = 'held')),
    'refunds_open',      (select count(*) from public.orders where needs_refund),
    'payouts_open_sum',  (select coalesce(sum(amount), 0) from public.payouts where status = 'requested'),
    'payouts_open_n',    (select count(*) from public.payouts where status = 'requested'),
    'payouts_paid_sum',  (select coalesce(sum(amount), 0) from public.payouts where status = 'paid' and decided_at >= v_month),
    'payouts_paid_n',    (select count(*) from public.payouts where status = 'paid' and decided_at >= v_month),
    'monthly', (
      select coalesce(jsonb_agg(jsonb_build_object('month', to_char(m, 'YYYY-MM'), 'sales', coalesce(s.amount, 0)) order by m), '[]'::jsonb)
      from generate_series(date_trunc('month', now() at time zone v_tz) - make_interval(months => v_months - 1),
                           date_trunc('month', now() at time zone v_tz), interval '1 month') m
      left join (
        select date_trunc('month', paid_at at time zone v_tz) as mm, sum(total) as amount from paid group by 1
      ) s on s.mm = m
    ),
    'categories', (
      select coalesce(jsonb_agg(jsonb_build_object('category', category, 'n', n, 'amount', amount) order by n desc), '[]'::jsonb)
      from (select category, count(*) as n, sum(total) as amount from paid where paid_at >= v_month group by category) c
    ),
    'new_users_week', (
      select coalesce(jsonb_agg(jsonb_build_object('day', to_char(d, 'YYYY-MM-DD'), 'n', coalesce(u.n, 0)) order by d), '[]'::jsonb)
      from generate_series((now() at time zone v_tz)::date - 6, (now() at time zone v_tz)::date, interval '1 day') d
      left join (
        select (created_at at time zone v_tz)::date as dd, count(*) as n from public.profiles
        where created_at >= now() - interval '8 days' group by 1
      ) u on u.dd = d::date
    ),
    'moderation_month', jsonb_build_object(
      'held',      (select count(*) from public.audit_logs where action = 'moderation.held' and created_at >= v_month),
      'approved',  (select count(*) from public.audit_logs where action = 'moderation.approve' and created_at >= v_month),
      'hidden',    (select count(*) from public.audit_logs where action in ('moderation.hide', 'listing.hidden', 'listing.deleted') and created_at >= v_month),
      'suspended', (select count(*) from public.audit_logs where action = 'user.suspend' and created_at >= v_month)
    )
  ) into v_out;
  return v_out;
end;
$$;
revoke all on function public.admin_dashboard(uuid, integer) from public, anon, authenticated;
grant execute on function public.admin_dashboard(uuid, integer) to service_role;

create or replace function public.seller_stats(p_period text default 'month')
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid   uuid := (select auth.uid());
  v_tz    text := 'Asia/Tokyo';
  v_month timestamptz := date_trunc('month', now() at time zone v_tz) at time zone v_tz;
  v_prev  timestamptz := (date_trunc('month', now() at time zone v_tz) - interval '1 month') at time zone v_tz;
  v_unit  text := case when p_period in ('week', 'month', 'year') then p_period else 'month' end;
  v_out   jsonb;
begin
  if v_uid is null or not exists (select 1 from public.profiles where id = v_uid and role = 'seller') then
    raise exception 'pantia:not_allowed' using errcode = '42501';
  end if;
  -- 売上 = 小計 ＋ 出品者が受け取る送料（0031）。代理配送の送料のうち運営の分は入れない（0035）
  with mine as (
    select o.*, o.subtotal + case when o.shipping_fee_to = 'operator' then 0 else o.shipping_fee - o.shipping_fee_operator end as sales
    from public.orders o where o.seller_id = v_uid and o.paid_at is not null and o.status <> 'cancelled'
  )
  select jsonb_build_object(
    'sales_month',     (select coalesce(sum(sales), 0) from mine where paid_at >= v_month),
    'net_month',       (select coalesce(sum(seller_net), 0) from mine where paid_at >= v_month),
    'sales_prev',      (select coalesce(sum(sales), 0) from mine where paid_at >= v_prev and paid_at < v_month),
    'count_month',     (select count(*) from mine where paid_at >= v_month),
    'count_prev',      (select count(*) from mine where paid_at >= v_prev and paid_at < v_month),
    'sales_total',     (select coalesce(sum(sales), 0) from mine),
    'count_total',     (select count(*) from mine),
    'published',       (select count(*) from public.listings where seller_id = v_uid and status = 'published'),
    'published_same_day', (select count(*) from public.listings where seller_id = v_uid and status = 'published' and same_day),
    'listings_total',  (select count(*) from public.listings where seller_id = v_uid and status <> 'deleted'),
    'open_orders',     (select count(*) from public.orders where seller_id = v_uid and status in ('paid', 'preparing')),
    'series', (
      select coalesce(jsonb_agg(jsonb_build_object('label', lbl, 'sales', coalesce(s.amount, 0)) order by b), '[]'::jsonb)
      from (
        select b, case v_unit when 'week' then to_char(b, 'MM/DD') when 'month' then to_char(b, 'YYYY-MM') else to_char(b, 'YYYY') end as lbl
        from generate_series(
          case v_unit when 'week' then (now() at time zone v_tz)::date - 6
                      when 'month' then date_trunc('month', now() at time zone v_tz) - interval '6 months'
                      else date_trunc('year', now() at time zone v_tz) - interval '2 years' end,
          case v_unit when 'week' then (now() at time zone v_tz)::date::timestamp
                      when 'month' then date_trunc('month', now() at time zone v_tz)
                      else date_trunc('year', now() at time zone v_tz) end,
          case v_unit when 'week' then interval '1 day' when 'month' then interval '1 month' else interval '1 year' end
        ) b
      ) g
      left join (
        select date_trunc(case v_unit when 'week' then 'day' else v_unit end, paid_at at time zone v_tz) as bb, sum(sales) as amount
        from mine group by 1
      ) s on s.bb = g.b
    )
  ) into v_out;
  return v_out;
end;
$$;
revoke all on function public.seller_stats(text) from public, anon;
grant execute on function public.seller_stats(text) to authenticated;

-- -----------------------------------------------------------------------------
-- 10. 管理画面からキャラの出品を作る: 「代理配送で送る」（anonymous_only）も写す。クール便は false で書く
--   中身は 0017 のまま。写す列に anonymous_only を足し、cool_shipping を false にした所だけ替えた（引数・権限は同じ）。
--   値段が出品者の負担の代理配送で売上 0 を下回るときは、trigger listings_proxy_price が pantia:proxy_price_low で止める
-- -----------------------------------------------------------------------------
create or replace function public.admin_create_character_listing(p_admin uuid, p_seller uuid, p_row jsonb, p_publish boolean)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_publish boolean := coalesce(p_publish, false);
  v_id uuid;
begin
  perform public.assert_admin(p_admin);
  if p_row is null or jsonb_typeof(p_row) <> 'object' then
    raise exception 'pantia:bad_request' using errcode = '22023';
  end if;
  -- 印を外す操作と同時に走っても、印のあるうちにだけ作る
  perform 1 from public.character_accounts c where c.user_id = p_seller for share;
  if not found then
    raise exception 'pantia:bad_state';
  end if;
  if v_publish and not public.seller_is_public(p_seller) then
    raise exception 'pantia:bad_state';
  end if;

  insert into public.listings (
    seller_id, status,
    title, description, category, worn_days, material, color, size, price, stock_mode,
    opt_photo, opt_letter, opt_ziplock, opt_card, opt_video, opt_extend, max_worn_days, request_only,
    same_day, anonymous_ok, pre_message_ok, followers_only, cool_shipping, ship_estimate, ng_note,
    paid_options, image_paths, anonymous_only
  )
  select
    p_seller, case when v_publish then 'published' else 'draft' end,
    r.title, r.description, r.category, r.worn_days, r.material, r.color, r.size, r.price, r.stock_mode,
    r.opt_photo, r.opt_letter, r.opt_ziplock, r.opt_card, r.opt_video, r.opt_extend, r.max_worn_days, r.request_only,
    r.same_day, r.anonymous_ok, r.pre_message_ok, r.followers_only, false, r.ship_estimate, r.ng_note,
    r.paid_options, r.image_paths, coalesce(r.anonymous_only, false)
  from jsonb_populate_record(null::public.listings, p_row) r
  returning id into v_id;

  perform public.audit(p_admin, 'listing.character_create', 'listing', v_id::text,
    jsonb_build_object('seller_id', p_seller, 'title', left(coalesce(p_row ->> 'title', ''), 60),
                       'status', case when v_publish then 'published' else 'draft' end));
  return v_id;
end;
$$;
revoke all on function public.admin_create_character_listing(uuid, uuid, jsonb, boolean) from public, anon, authenticated;
grant execute on function public.admin_create_character_listing(uuid, uuid, jsonb, boolean) to service_role;

-- -----------------------------------------------------------------------------
-- 11. 入金額が 0 円の注文の完了と戻し: 台帳に 0 円の行を入れない（台帳は amount <> 0。0004・0029 の中身のまま、その所だけ替えた）
--     出品者の負担を同じ箱の残りへ移すと、残りの入金額が 0 円になることがある（box_fee_give。売上が 0 を下回らない所まで移す）
-- -----------------------------------------------------------------------------
create or replace function public.finish_order(p_order uuid, p_auto boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_o public.orders;
begin
  update public.orders set status = 'completed', completed_at = now(), auto_completed = p_auto
  where id = p_order and status = 'shipped'
  returning * into v_o;
  if not found then
    raise exception 'pantia:bad_state';
  end if;
  -- 入金額が 0 円なら台帳に入れない（残高は変わらない。0035）
  if v_o.seller_net <> 0 then
    insert into public.ledger_entries (user_id, kind, amount, order_id, note)
    values (v_o.seller_id, 'sale', v_o.seller_net, v_o.id, left(v_o.title || ' 販売', 100));
  end if;
  update public.profiles set sales_count = sales_count + 1 where id = v_o.seller_id;
  perform public.audit(case when p_auto then null else v_o.buyer_id end, 'order.complete', 'order', v_o.id::text,
    jsonb_build_object('order_no', v_o.order_no, 'auto', p_auto, 'seller_net', v_o.seller_net));
  perform public.notify(v_o.seller_id, 'order', '取引が完了しました',
    case when v_o.seller_net <> 0
         then '注文 #' || v_o.order_no || ' の売上 ¥' || v_o.seller_net || ' が残高に入りました。'
         else '注文 #' || v_o.order_no || ' の取引が完了しました（代理配送の費用を引いたので、入金額は ¥0 です）。' end,
    '/mypage/sales');
  if p_auto then
    perform public.notify(v_o.buyer_id, 'order', '取引が自動で完了しました',
      '注文 #' || v_o.order_no || '。レビューをお願いします。', '/orders/' || v_o.id::text);
  end if;
end;
$$;
revoke all on function public.finish_order(uuid, boolean) from public, anon, authenticated;

create or replace function public.admin_revert_test_order(p_admin uuid, p_order uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_o       public.orders;
  v_l       public.listings;
  v_counted boolean;  -- 商品の販売数・購入者の購入数を数えている（支払い済み〜完了）
  v_done    boolean;  -- 台帳に受け取り額・売手の販売数が入っている（完了）
  v_sum     integer;
  v_balance integer;
  v_to      text;     -- 商品の戻し先（変えないときは null）
  v_ledger  integer;
  v_reason  text := left('テスト取引のため運営が取り消し（' || to_char(now() at time zone 'Asia/Tokyo', 'YYYY-MM-DD') || '）', 200);
begin
  perform public.assert_admin(p_admin);
  -- 順番は mark_group_paid・admin_mark_sold と同じ「注文が先、出品があと」
  select * into v_o from public.orders where id = p_order for update;
  if not found then
    raise exception 'pantia:not_found';
  end if;
  if exists (select 1 from public.order_test_reverts r where r.order_id = p_order) then
    raise exception 'pantia:test_reverted' using hint = 'この注文はもうテスト取引として戻してあります';
  end if;
  if exists (select 1 from public.reviews r where r.order_id = p_order) then
    raise exception 'pantia:revert_review' using hint = 'レビューがある注文は戻せません';
  end if;
  v_counted := v_o.status in ('paid', 'preparing', 'shipped', 'completed');
  v_done := v_o.status = 'completed';
  v_ledger := case when v_done then -v_o.seller_net else 0 end;

  -- 台帳: 振込申請（request_payout）と同じ鍵で、売手の残高の読み書きを1本ずつにする
  perform pg_advisory_xact_lock(hashtext('pantia.payout:' || v_o.seller_id::text));
  select coalesce(sum(e.amount), 0) into v_sum from public.ledger_entries e where e.order_id = p_order;
  if v_sum <> -v_ledger then
    raise exception 'pantia:revert_ledger' using hint = '台帳のこの注文の合計が、注文の状態と合いません';
  end if;
  if v_done then
    if exists (select 1 from public.payouts p
               where p.user_id = v_o.seller_id and p.status in ('requested', 'paid') and p.requested_at >= v_o.completed_at) then
      raise exception 'pantia:revert_payout' using hint = '売上が入ったあとに、売手の振込申請があります';
    end if;
    select coalesce(sum(e.amount), 0) into v_balance from public.ledger_entries e where e.user_id = v_o.seller_id;
    if v_balance < v_o.seller_net then
      raise exception 'pantia:revert_balance' using hint = '引くと売手の残高が負になります';
    end if;
  end if;

  -- 注文
  update public.orders
  set status = 'cancelled', cancelled_at = coalesce(cancelled_at, now()), needs_refund = false, cancel_reason = v_reason
  where id = p_order;

  -- 商品
  select * into v_l from public.listings where id = v_o.listing_id for update;
  if (v_l.status = 'private'
      or (v_l.status = 'sold' and not exists (select 1 from public.listing_manual_sold m where m.listing_id = v_l.id)))
     and not exists (select 1 from public.orders o2
                     where o2.listing_id = v_l.id and o2.single_stock and o2.status <> 'cancelled' and o2.id <> p_order) then
    v_to := case when public.seller_is_public(v_l.seller_id) then 'published' else 'private' end;
    if v_to = v_l.status then
      v_to := null;
    end if;
  end if;
  if v_counted or v_to is not null then
    update public.listings
    set sales_count = case when v_counted then greatest(sales_count - 1, 0) else sales_count end,
        status = coalesce(v_to, status)
    where id = v_l.id;
  end if;

  -- 件数と台帳（入金額が 0 円の注文は台帳に行が無いので、戻しの行も入れない。0035）
  if v_counted then
    update public.profiles set purchase_count = greatest(purchase_count - 1, 0) where id = v_o.buyer_id;
  end if;
  if v_done then
    update public.profiles set sales_count = greatest(sales_count - 1, 0) where id = v_o.seller_id;
    if v_ledger <> 0 then
      insert into public.ledger_entries (user_id, kind, amount, order_id, note)
      values (v_o.seller_id, 'adjustment', v_ledger, v_o.id, left('テスト取引 #' || v_o.order_no || ' の取り消し', 100));
    end if;
  end if;

  insert into public.order_test_reverts (order_id, prev_status, ledger_amount, reverted_by)
  values (p_order, v_o.status, v_ledger, p_admin);
  perform public.audit(p_admin, 'order.test_revert', 'order', p_order::text, jsonb_build_object(
    'order_no', v_o.order_no, 'prev_status', v_o.status, 'prev_reason', left(coalesce(v_o.cancel_reason, ''), 200),
    'prev_needs_refund', v_o.needs_refund, 'listing_id', v_l.id, 'listing_from', v_l.status,
    'listing_to', coalesce(v_to, v_l.status), 'ledger', v_ledger, 'counted', v_counted));
  return jsonb_build_object('order_no', v_o.order_no, 'prev_status', v_o.status,
                            'listing_status', coalesce(v_to, v_l.status), 'ledger', v_ledger);
end;
$$;
revoke all on function public.admin_revert_test_order(uuid, uuid) from public, anon, authenticated;
grant execute on function public.admin_revert_test_order(uuid, uuid) to service_role;

-- -----------------------------------------------------------------------------
-- 12. 発送の一言の名前: 「匿名配送のため」を「代理配送のため」にし、運営からの発送を書く（0004 の中身のまま、その文だけ替えた。
--     運営からお届け先への発送の知らせは 0036 の admin_proxy_reship が出す）
-- -----------------------------------------------------------------------------
create or replace function public.ship_order(p_order uuid, p_carrier text, p_tracking text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_o        public.orders;
  v_tracking text := upper(btrim(coalesce(p_tracking, '')));
  v_carrier  text := case p_carrier when 'yamato' then 'ヤマト運輸' when 'sagawa' then '佐川急便'
                                    when 'japanpost' then '日本郵便' else 'その他' end;
begin
  if not exists (select 1 from public.profiles p where p.id = (select auth.uid()) and p.status = 'active') then
    raise exception 'pantia:not_allowed' using errcode = '42501';
  end if;
  if p_carrier not in ('yamato', 'sagawa', 'japanpost', 'other') or v_tracking !~ '^[0-9A-Z-]{4,30}$' then
    raise exception 'pantia:bad_tracking' using errcode = '22023';
  end if;
  update public.orders set status = 'shipped', shipped_at = now(), carrier = p_carrier, tracking_no = v_tracking
  where id = p_order and seller_id = (select auth.uid()) and status in ('paid', 'preparing')
  returning * into v_o;
  if not found then
    raise exception 'pantia:bad_state';
  end if;
  perform public.post_system_message(v_o.seller_id, v_o.buyer_id, 'shipping',
    '発送完了しました📦 ' || v_carrier || ' 追跡番号：' || v_tracking
      || case when v_o.anonymous then '　代理配送のため、荷物はいったん運営に届き、運営からお届け先へ発送します（差出人は「代行センター」）。運営から発送したら、追跡番号をお知らせします。' else '' end,
    v_o.id, v_o.listing_id);
  perform public.notify(v_o.buyer_id, 'order', '商品が発送されました', '注文 #' || v_o.order_no || '　' || v_o.title,
    '/orders/' || v_o.id::text);
end;
$$;
revoke all on function public.ship_order(uuid, text, text) from public, anon;
grant execute on function public.ship_order(uuid, text, text) to authenticated;

-- -----------------------------------------------------------------------------
-- 13. 出品者の手数料・率・入金額を、出品者だけが読む道（2回目の再点検 P2）
--   出品者の負担（seller_charge）も、表の許可は渡さず（2 の grant）ここから読む。
--   注文の fee_rate・fee・seller_net は、0004 から購入者にも読ませていた。店舗の率（0034）で、購入者が出品者が店舗かを知れて
--   しまう（SECURITY.md「ほかの人が店舗かは、画面の利用者には読ませない」）。購入者の画面はこの3つを使わない。
--   ・新しいアプリは、この3つを表から読まず、ここから読む（出品者の自分の注文だけ。ほかの人の注文の id を渡しても 0 行）
--   ・列の許可を外すのは、新しいアプリを出したあと（supabase/post-deploy/20_hide_seller_money.sql）。前のアプリは表から読むため
-- -----------------------------------------------------------------------------
create or replace function public.seller_order_money(p_ids uuid[])
returns table (id uuid, fee_rate numeric, fee integer, seller_net integer, seller_charge integer)
language sql
stable
security definer
set search_path = ''
as $$
  select o.id, o.fee_rate, o.fee, o.seller_net, o.seller_charge
  from public.orders o
  where o.seller_id = (select auth.uid())
    and o.id = any ((coalesce(p_ids, '{}'::uuid[]))[1:500]);
$$;
revoke all on function public.seller_order_money(uuid[]) from public, anon;
grant execute on function public.seller_order_money(uuid[]) to authenticated;

-- -----------------------------------------------------------------------------
-- 14. 取り消しで、確認で見せた額と実際に動く額を照らす（4回目の再点検 P1・5回目の再点検 P1・P2）
--   同じ箱の注文を別のタブで開き、片方を取り消すと、もう片方に出品者の負担が移る。古いタブの確認（何も引かない）のまま続けて
--   取り消すと、確認に出ていない額が同じ箱の完了した注文の売上から引かれた。管理の取り消しも同じ。
--   ・画面は確認で見せた額（lib/shipping.ts の CancelShown）を渡す:
--       shipping・anonymous: 同じ箱の注文へ移す送料・代理配送料。to: その移す先の注文
--       seller_charge・charges: 取引中の注文へ移す出品者の負担（合計と、注文ごとの id と額）
--       clawed・claws: 完了した注文の売上から引く額（合計と、注文ごとの id と額）
--       waived: 運営がかぶる額。refund: 返金の額（取り消したあとの total）
--   ・取り消してから（trigger が box_fee_give で動かした額を pantia.cancel_move に残す）実際の額と照らし、1つでも違えば
--     pantia:cancel_changed で止める（例外なので、取り消しも移しも台帳もすべて戻る）。合計だけでなく、移す先と注文ごとの額も照らす
--     （3件の箱で別のタブから2件目を取り消すと、合計は同じまま移す先が変わる）。今の額は detail で返す（画面が見せて、もう一度押してもらう）
--   ・取り消す注文を押さえる前に、同じ箱の注文を押さえる（箱ごとに一列。負担を分けた2件を同時に取り消すと、それぞれが自分を
--     押さえてから相手を待って片方が落ちた）。順は、箱を押さえるほかの関数（0030 の prepare_shipment・ship_shipment、0036 の
--     到着・再発送、7 の mark_group_paid）と同じ created_at・order_no の順（id の順にすると、まとめて発送と取り消しが互いに待った。
--     6回目の再点検 P2）
--   ・出品者の取り消しの中身は seller_cancel_order_run（画面から呼べない）。画面が呼ぶ seller_cancel_order_shown は見せた額を必ず求め、
--     前の seller_cancel_order(uuid, text) は見せた額なし（照らさない）で中身を呼ぶ。前のアプリはそれを呼ぶので今までどおり。
--     新しいアプリを出したあとに post-deploy の 20 で前の関数を画面から呼べなくする（照らしを飛ばして取り消せないように。6回目の再点検 P2）
--   ・前の admin_cancel_order(uuid, uuid, text) は、見せた額なし（照らさない）で admin_cancel_order_shown を呼ぶ（service_role だけ）
--   ・中身は 0033 の seller_cancel_order・admin_cancel_order のまま（押さえる所と照らす所を足しただけ）
-- -----------------------------------------------------------------------------
-- 見せた額を比べる形にそろえる（額は文字で比べる。注文ごとの物は id の順に並べ、番号などの見せるだけの物は落とす）
create or replace function public.cancel_shown_norm(p jsonb)
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select jsonb_build_object(
    'shipping', p ->> 'shipping', 'anonymous', p ->> 'anonymous', 'seller_charge', p ->> 'seller_charge',
    'clawed', p ->> 'clawed', 'waived', p ->> 'waived', 'refund', p ->> 'refund',
    'to', case when jsonb_typeof(p -> 'to') = 'object' then p -> 'to' ->> 'id' end,
    'charges', (select coalesce(jsonb_agg(jsonb_build_object('id', e ->> 'id', 'amount', e ->> 'amount') order by e ->> 'id', e ->> 'amount'), '[]'::jsonb)
                from jsonb_array_elements(case when jsonb_typeof(p -> 'charges') = 'array' then p -> 'charges' else '[]'::jsonb end) e),
    'claws', (select coalesce(jsonb_agg(jsonb_build_object('id', e ->> 'id', 'amount', e ->> 'amount') order by e ->> 'id', e ->> 'amount'), '[]'::jsonb)
              from jsonb_array_elements(case when jsonb_typeof(p -> 'claws') = 'array' then p -> 'claws' else '[]'::jsonb end) e));
$$;
revoke all on function public.cancel_shown_norm(jsonb) from public, anon, authenticated;

-- 取り消しの update のあとに呼ぶ。p_shown が null（前の呼び方）なら照らさない
create or replace function public.cancel_shown_check(p_shown jsonb, p_refund integer)
returns void
language plpgsql
set search_path = ''
as $$
declare
  v_mv  jsonb;
  v_now jsonb;
begin
  if p_shown is null then
    return;
  end if;
  v_mv := coalesce(nullif(current_setting('pantia.cancel_move', true), '')::jsonb, '{}'::jsonb);
  v_now := jsonb_build_object(
    'shipping', coalesce((v_mv ->> 'shipping')::integer, 0),
    'anonymous', coalesce((v_mv ->> 'anonymous')::integer, 0),
    'seller_charge', coalesce((v_mv ->> 'seller_charge')::integer, 0),
    'clawed', coalesce((v_mv ->> 'clawed')::integer, 0),
    'waived', coalesce((v_mv ->> 'waived')::integer, 0),
    'refund', p_refund,
    'to', case when jsonb_typeof(v_mv -> 'to') = 'object' then v_mv -> 'to' end,
    'charges', coalesce(v_mv -> 'charges', '[]'::jsonb),
    'claws', coalesce(v_mv -> 'claws', '[]'::jsonb));
  if public.cancel_shown_norm(p_shown) is distinct from public.cancel_shown_norm(v_now) then
    raise exception 'pantia:cancel_changed' using errcode = '22023', detail = v_now::text;
  end if;
end;
$$;
revoke all on function public.cancel_shown_check(jsonb, integer) from public, anon, authenticated;

-- 出品者の取り消しの中身（画面から呼べない。入口は seller_cancel_order_shown と、前の seller_cancel_order）
create or replace function public.seller_cancel_order_run(p_order uuid, p_reason text, p_shown jsonb)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_was public.orders;
  v_o   public.orders;
begin
  if char_length(btrim(coalesce(p_reason, ''))) not between 1 and 200 then
    raise exception 'pantia:bad_reason' using errcode = '22023';
  end if;
  if p_shown is not null and jsonb_typeof(p_shown) <> 'object' then
    raise exception 'pantia:bad_request' using errcode = '22023';
  end if;
  -- 同じ箱の注文を先に押さえる（箱ごとに一列にする。5回目の再点検 P2）。自分が出品者の箱だけ。
  -- 順は箱を押さえるほかの関数と同じ created_at・order_no（6回目の再点検 P2）
  perform 1 from public.orders o
  where o.shipment_id = (select o2.shipment_id from public.orders o2 where o2.id = p_order)
    and o.seller_id = (select auth.uid())
  order by o.created_at, o.order_no
  for update;
  -- 取り消す前の行（料金が同じ箱の注文へ移ったかを、取り消したあとの行と比べて文にする）
  select * into v_was from public.orders
  where id = p_order and seller_id = (select auth.uid()) and status in ('paid', 'preparing')
  for update;
  -- 見つからない（入金前など）ときは、ここで止める。鍵を取らずに先へ進むと、すき間で入金された行を
  -- 次の update が取り消し、v_was が空のまま「移りました」の一言が抜ける（#41 の点検 P2）
  if not found then
    raise exception 'pantia:bad_state';
  end if;
  perform set_config('pantia.cancel_move', '', true);
  update public.orders
  set status = 'cancelled', cancelled_at = now(), cancel_reason = btrim(p_reason), needs_refund = true
  where id = p_order and seller_id = (select auth.uid()) and status in ('paid', 'preparing')
  returning * into v_o;
  if not found then
    raise exception 'pantia:bad_state';
  end if;
  -- 確認で見せた額と、実際に動いた額を照らす（違えば止めて今の額を返す）
  perform public.cancel_shown_check(p_shown, v_o.total);
  update public.listings set sales_count = greatest(sales_count - 1, 0),
         status = case when status = 'sold'
                        and not exists (select 1 from public.listing_manual_sold m where m.listing_id = v_o.listing_id)
                       then 'private' else status end
  where id = v_o.listing_id;
  update public.profiles set purchase_count = greatest(purchase_count - 1, 0) where id = v_o.buyer_id;
  perform public.notify(v_o.buyer_id, 'order', '注文がキャンセルされました',
    '注文 #' || v_o.order_no || ' は出品者の都合でキャンセルされました。' || public.refund_notice(v_was, v_o) || '。',
    '/orders/' || v_o.id::text);
  perform public.post_system_message(v_o.seller_id, v_o.buyer_id, 'system',
    '注文 #' || v_o.order_no || ' は出品者の都合でキャンセルされました（' || public.refund_notice(v_was, v_o) || '）', v_o.id, v_o.listing_id);
  perform public.audit(v_o.seller_id, 'order.seller_cancel', 'order', v_o.id::text,
    jsonb_build_object('order_no', v_o.order_no, 'reason', left(btrim(p_reason), 200)));
end;
$$;
revoke all on function public.seller_cancel_order_run(uuid, text, jsonb) from public, anon, authenticated;

-- 画面の入口: 確認で見せた額を必ず受ける（null や物でない物は断る。照らしを飛ばして取り消せないように。6回目の再点検 P2）
create or replace function public.seller_cancel_order_shown(p_order uuid, p_reason text, p_shown jsonb)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_shown is null or jsonb_typeof(p_shown) <> 'object' then
    raise exception 'pantia:bad_request' using errcode = '22023';
  end if;
  perform public.seller_cancel_order_run(p_order, p_reason, p_shown);
end;
$$;
revoke all on function public.seller_cancel_order_shown(uuid, text, jsonb) from public, anon;
grant execute on function public.seller_cancel_order_shown(uuid, text, jsonb) to authenticated;

-- 前の呼び方（見せた額なし）。照らさずに取り消す（前のアプリのため。新しいアプリは呼ばない。
-- アプリを出して確かめたあとに、post-deploy の 20 で画面から呼べなくする）
create or replace function public.seller_cancel_order(p_order uuid, p_reason text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public.seller_cancel_order_run(p_order, p_reason, null);
end;
$$;
revoke all on function public.seller_cancel_order(uuid, text) from public, anon;
grant execute on function public.seller_cancel_order(uuid, text) to authenticated;

-- 管理画面の取り消し（0033 の admin_cancel_order のまま。箱を押さえる所と、見せた額を照らす所を足した）
create or replace function public.admin_cancel_order_shown(p_admin uuid, p_order uuid, p_reason text, p_shown jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_o    public.orders;
  v_now  public.orders;
  v_paid boolean;
begin
  perform public.assert_admin(p_admin);
  if char_length(btrim(coalesce(p_reason, ''))) not between 1 and 200 then
    raise exception 'pantia:bad_reason' using errcode = '22023';
  end if;
  if p_shown is not null and jsonb_typeof(p_shown) <> 'object' then
    raise exception 'pantia:bad_request' using errcode = '22023';
  end if;
  -- 同じ箱の注文を先に押さえる（箱ごとに一列にする。取り消す注文を先に押さえると、負担を分けた2件を同時に取り消したとき、
  -- それぞれが相手を待って片方が落ちる。5回目の再点検 P2）。順は箱を押さえるほかの関数と同じ created_at・order_no
  -- （id の順にすると、代理配送の到着（0036）と互いに待った。6回目の再点検 P2）
  perform 1 from public.orders o
  where o.shipment_id = (select o2.shipment_id from public.orders o2 where o2.id = p_order)
  order by o.created_at, o.order_no
  for update;
  select * into v_o from public.orders where id = p_order for update;
  if not found or v_o.status not in ('pending', 'paid', 'preparing', 'shipped') then
    raise exception 'pantia:bad_state';
  end if;
  v_paid := v_o.status <> 'pending';
  -- 取り消したあとの行（trigger が箱の料金を移したあとの額。返金するのはこの total）
  perform set_config('pantia.cancel_move', '', true);
  update public.orders
  set status = 'cancelled', cancelled_at = now(), cancel_reason = btrim(p_reason), needs_refund = v_paid
  where id = p_order
  returning * into v_now;
  -- 確認で見せた額と、実際に動いた額を照らす（違えば止めて今の額を返す）
  perform public.cancel_shown_check(p_shown, v_now.total);
  if v_paid then
    update public.listings set sales_count = greatest(sales_count - 1, 0),
           status = case when status = 'sold'
                          and not exists (select 1 from public.listing_manual_sold m where m.listing_id = v_o.listing_id)
                         then 'private' else status end
    where id = v_o.listing_id;
    update public.profiles set purchase_count = greatest(purchase_count - 1, 0) where id = v_o.buyer_id;
    perform public.notify(v_o.seller_id, 'order', '注文が運営によりキャンセルされました', '注文 #' || v_o.order_no || '　' || btrim(p_reason),
      '/orders/' || v_o.id::text);
    perform public.post_system_message(v_o.seller_id, v_o.buyer_id, 'system',
      '注文 #' || v_o.order_no || ' は運営によりキャンセルされました（' || public.refund_notice(v_o, v_now) || '）', v_o.id, v_o.listing_id);
  end if;
  perform public.notify(v_o.buyer_id, 'order', '注文がキャンセルされました',
    '注文 #' || v_o.order_no || case when v_paid then '。' || public.refund_notice(v_o, v_now) || '。' else '' end, '/orders/' || v_o.id::text);
  perform public.audit(p_admin, 'order.cancel', 'order', p_order::text,
    jsonb_build_object('order_no', v_o.order_no, 'reason', left(btrim(p_reason), 200), 'refund', v_paid));
  return jsonb_build_object('order_no', v_o.order_no, 'needs_refund', v_paid, 'payment_method', v_o.payment_method,
                            'payment_ref', v_o.payment_ref, 'total', v_now.total);
end;
$$;
revoke all on function public.admin_cancel_order_shown(uuid, uuid, text, jsonb) from public, anon, authenticated;
grant execute on function public.admin_cancel_order_shown(uuid, uuid, text, jsonb) to service_role;

-- 前の呼び方（見せた額なし）。照らさずに取り消す。
-- 管理者の確かめは中の admin_cancel_order_shown でもするが、admin_ の関数はどれも自分で確かめる決まり（04 の G02）なので、ここでも確かめる
create or replace function public.admin_cancel_order(p_admin uuid, p_order uuid, p_reason text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public.assert_admin(p_admin);
  return public.admin_cancel_order_shown(p_admin, p_order, p_reason, null);
end;
$$;
revoke all on function public.admin_cancel_order(uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.admin_cancel_order(uuid, uuid, text) to service_role;
