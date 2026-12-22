/* 出品のフォームの「価格設定」の見込み。式は DB の listing_quote と place_order と同じ:
   小計 = 販売価格 ＋ 延長（日数 × 1日の料金）＋ 動画 ＋ 選ばれた有料オプション、手数料 = round(小計 × 率)。
   どのオプションを選ぶかは購入者が決めるので、「何も選ばれない」〜「全部選ばれた」の幅で出す。
   代理配送料は運営に入るので、出品者の受け取り額には入れない。
   送料（購入の手続きで購入者が選ぶ配送方法の料金）の行き先は SHIPPING_FEE_TO と orderMoney の1か所で分ける。
   DB の public.shipping_fee_to と public.order_money（supabase/migrations/20261220000030）と同じ値・同じ分かれ道にする。
   代理配送＋ライトの送料（2枚分）のうち運営の分（1枚分）は、出品者の売上に入れない（0035。orders.shipping_fee_operator）。
   orderMoney に渡す送料は「出品者の分」（送料 − 運営の分）。
   出品者が「代理配送で送る」を選んだ商品（listings.anonymous_only）は、代理配送料と運営が再発送に使うライトの1枚分を、受け取り額から
   引く（0035。orders.seller_charge）。売上が 0 を下回る値段は出品の保存で止める（DB の public.proxy_price_ok と同じ式の proxyPriceOk）。 */
import { yen } from "./format.ts";
import { LIGHT_FEE, PROXY_CHOICE_BUYER, PROXY_CHOICE_SELLER, PROXY_FEE_NAME, PROXY_FEE_UNREAD, PROXY_NAME, SELLER_PROXY_COD_NOTE, proxyFeeYen } from "./shipping.ts";

/** 送料の行き先。"seller"（出品者の売上に入れ、販売手数料はかけない）に決定（2026-12-20 社長）。
    替えるときは DB の public.shipping_fee_to() も同じ値にする（postcheck 37・tests/unit/price-estimate.test.ts・supabase/tests/22 が見張る）
    ・"seller_fee": 出品者の売上に入れ、商品と同じ率の販売手数料をかける
    ・"operator": 運営が受け取る（出品者の売上に入れない） */
export type ShippingFeeTo = "seller" | "seller_fee" | "operator";
export const SHIPPING_FEE_TO: ShippingFeeTo = "seller";

/** 1件の注文の手数料と売上（DB の order_money と同じ式）。小計は送料・代理配送料を含まない。
    shippingFee は送料のうち出品者の分（代理配送の運営の分は引いてから渡す） */
export function orderMoney(
  input: { subtotal: number; shippingFee: number; feeRate: number },
  to: ShippingFeeTo = SHIPPING_FEE_TO,
): { fee: number; sellerNet: number } {
  const { subtotal, shippingFee, feeRate } = input;
  if (to === "seller_fee") {
    const fee = feeOf(subtotal + shippingFee, feeRate);
    return { fee, sellerNet: subtotal + shippingFee - fee };
  }
  const fee = feeOf(subtotal, feeRate);
  if (to === "operator") return { fee, sellerNet: subtotal - fee };
  return { fee, sellerNet: subtotal - fee + shippingFee };
}

/** 運営が受け取る送料（注文に写した行き先と、送料のうち運営の分を渡す）。
    行き先が運営なら送料の全部、ほかは代理配送の運営の分（0035） */
export function operatorShipping(shippingFee: number, to: ShippingFeeTo, operatorPart = 0): number {
  return to === "operator" ? shippingFee : Math.min(Math.max(operatorPart, 0), shippingFee);
}

/** 出品者の売上に入る送料（注文の送料から、運営が受け取る分を引いた額） */
export function sellerShipping(shippingFee: number, to: ShippingFeeTo, operatorPart = 0): number {
  return shippingFee - operatorShipping(shippingFee, to, operatorPart);
}

/** 出品者の負担の代理配送で、売上が 0 以上になる値段か（DB の public.proxy_price_ok と同じ式。小計がいちばん小さいのは値段だけのとき。
    ライトは足す1枚分と引く1枚分が同じなので、どの配送方法でも 値段 − 手数料 − 代理配送料 ≥ 0） */
export function proxyPriceOk(price: number, feeRate: number, proxyFee: number): boolean {
  return price - feeOf(price, feeRate) - Math.max(proxyFee, 0) >= 0;
}

/** 出品者の負担の代理配送で選べる、いちばん安い値段（出品の画面の一言） */
export function proxyMinPrice(feeRate: number, proxyFee: number): number {
  let p = Math.max(Math.floor(Math.max(proxyFee, 0) / Math.max(1 - feeRate, 0.01)) - 2, 0);
  while (!proxyPriceOk(p, feeRate, proxyFee)) p += 1;
  return p;
}

/** 出品の画面の「代理配送で送る」の下に出す一言（額は設定から渡す。読めないとき null は額を出さない） */
export function proxyChargeNote(proxyFee: number | null): string {
  return (
    `${PROXY_NAME}の費用はあなたの負担です。受け取り額から${PROXY_FEE_NAME}（${proxyFeeYen(proxyFee)}）を引きます。` +
    `購入者がレターパックライトを選ぶと、ライト1枚分（${yen(LIGHT_FEE)}）を足し、運営がお届け先へ送る1枚分（${yen(LIGHT_FEE)}）を引きます。` +
    `着払いのときは、${SELLER_PROXY_COD_NOTE}`
  );
}

/** 出品の画面の「価格設定」の下に出す、送料の一言（配送仕様書 2026-12-21: 足すのは販売者が使うライト1枚分だけ） */
export function shippingNetNote(to: ShippingFeeTo = SHIPPING_FEE_TO): string {
  const light = yen(LIGHT_FEE);
  const cod = `着払いは受け取りのときに購入者が払います。${PROXY_NAME}＋着払いは、運営の送り先へ着払いで送ります（送料は運営が払います）。`;
  if (to === "seller_fee") return `購入者がレターパックライトを選ぶと（${PROXY_NAME}でも）、ライト1枚分の送料（${light}）が受け取り額に足されます（同じ率の手数料がかかります）。${cod}`;
  if (to === "operator") return `レターパックライトの送料（${light}）は運営が受け取り、受け取り額には入りません。${cod}`;
  return `購入者がレターパックライトを選ぶと（${PROXY_NAME}でも）、ライト1枚分の送料（${light}）が受け取り額に足されます（手数料はかかりません）。${cod}`;
}

export type EstimateInput = {
  price: number;
  feeRate: number;
  /** 着用動画をつけたときの料金（つけないなら null） */
  videoFee: number | null;
  /** 着用日数延長をつけたとき。days は「最大の日数 − 着用日数」 */
  extend: { feePerDay: number; days: number } | null;
  /** 自分で決めた有料オプション（決まりに合う物だけ） */
  extras: { name: string; price: number }[];
  /** 「代理配送で送る」（出品者の負担）にしたときの代理配送料（しないなら null） */
  proxyFee?: number | null;
};
export type EstimateLine = { label: string; amount: number; note: string };
export type Range = { min: number; max: number };
/** net は送料なし（着払い）、netLight はレターパックライトのとき（ライト1枚分の送料を足す。購入者の負担の代理配送でも同じ）。
    proxyCharge は「代理配送で送る」のときに受け取り額から引く額（着払い・ライト。net・netLight は引いたあとの額） */
export type Estimate = {
  lines: EstimateLine[];
  subtotal: Range;
  fee: Range;
  net: Range;
  netLight: Range;
  proxyCharge: { cod: number; light: number } | null;
};

/** 手数料。率は 0.1% 刻み（管理画面の設定）なので千分率の整数で掛け、小数の誤差で .5 を落とさない */
function feeOf(subtotal: number, feeRate: number): number {
  return Math.round((subtotal * Math.round(feeRate * 1000)) / 1000);
}

export function priceEstimate(input: EstimateInput): Estimate {
  const lines: EstimateLine[] = [];
  if (input.videoFee !== null) lines.push({ label: "🎬 着用動画", amount: input.videoFee, note: "" });
  if (input.extend && input.extend.days > 0) {
    const { feePerDay, days } = input.extend;
    lines.push({ label: "📅 着用日数延長", amount: feePerDay * days, note: `${yen(feePerDay)} × 最大${days}日` });
  }
  for (const x of input.extras) lines.push({ label: x.name, amount: x.price, note: "" });

  const subtotal = { min: input.price, max: input.price + lines.reduce((sum, l) => sum + l.amount, 0) };
  // 送料は購入者が選ぶ。着払い（送料 0）とレターパックライト（出品者の分はライト1枚分）の2つを出す
  const lo = orderMoney({ subtotal: subtotal.min, shippingFee: 0, feeRate: input.feeRate });
  const hi = orderMoney({ subtotal: subtotal.max, shippingFee: 0, feeRate: input.feeRate });
  const loL = orderMoney({ subtotal: subtotal.min, shippingFee: LIGHT_FEE, feeRate: input.feeRate });
  const hiL = orderMoney({ subtotal: subtotal.max, shippingFee: LIGHT_FEE, feeRate: input.feeRate });
  // 「代理配送で送る」: 代理配送料を引き、ライトのときは運営がお届け先へ送る1枚分も引く（DB の ship_seller_charge）
  const proxy = input.proxyFee == null ? null : Math.max(input.proxyFee, 0);
  const cod = proxy ?? 0;
  const light = proxy === null ? 0 : proxy + LIGHT_FEE;
  return {
    lines,
    subtotal,
    fee: { min: lo.fee, max: hi.fee },
    net: { min: lo.sellerNet - cod, max: hi.sellerNet - cod },
    netLight: { min: loL.sellerNet - light, max: hiL.sellerNet - light },
    proxyCharge: proxy === null ? null : { cod, light },
  };
}

/** 幅の書き方（同じなら1つ、違えば「〜」でつなぐ） */
export function rangeText(r: Range): string {
  return r.min === r.max ? yen(r.min) : `${yen(r.min)} 〜 ${yen(r.max)}`;
}

/** 「代理配送で送る」にできる、いちばん安い販売価格（出品の価格の決まり: ¥500 以上・100円単位に切り上げる）。
    式は DB の public.proxy_price_ok と同じ proxyPriceOk（値段 − 手数料 − 代理配送料 ≥ 0） */
export function proxyMinListingPrice(feeRate: number, proxyFee: number): number {
  return Math.max(500, Math.ceil(proxyMinPrice(feeRate, proxyFee) / 100) * 100);
}

/** 「代理配送で送る」で受け取り額が 0 円を下回る価格なら、その理由（出品の画面と保存で同じ文）。ほかは null。
    率はその出品者の率（lib/fee-rate.ts の feeRateFor）、proxyFee は設定の代理配送料（site_settings.anonymous_fee） */
export function proxyPriceError(
  d: { anonymous_only: boolean; price: number | null },
  feeRate: number,
  proxyFee: number,
): string | null {
  if (!d.anonymous_only || d.price === null || proxyPriceOk(d.price, feeRate, proxyFee)) return null;
  return (
    `「${PROXY_CHOICE_SELLER}」にすると、${PROXY_FEE_NAME}（${yen(proxyFee)}）を引いた受け取り額が 0 円を下回ります。` +
    `販売価格を ${yen(proxyMinListingPrice(feeRate, proxyFee))} 以上にするか、「${PROXY_CHOICE_BUYER}」にしてください。`
  );
}

/** 「代理配送で送る」の出品を保存するときの止め（出品の画面と action の1か所）。ほかは null。
    changed: 新しく作る・値段か印を替えた（DB の trigger が値段を見るとき）。publish: 保存したあと公開の状態（公開へ替える・公開のまま保存）。
    代理配送料を読めない（null）ときは、公開の状態にする保存と、値段のある変更を止める（前の既定の額で確かめない。値段と印を
    替えていない下書きをそのまま公開できた。7回目の再点検 P2）。読めれば、替えたときだけ値段を見る（保存してある値のままなら止めない） */
export function proxySaveError(
  d: { anonymous_only: boolean; price: number | null },
  o: { feeRate: number; proxyFee: number | null; changed: boolean; publish: boolean },
): string | null {
  if (!d.anonymous_only) return null;
  if (o.proxyFee === null) return o.publish || (o.changed && d.price !== null) ? PROXY_FEE_UNREAD : null;
  return o.changed ? proxyPriceError(d, o.feeRate, o.proxyFee) : null;
}
