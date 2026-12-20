/* 出品のフォームの「価格設定」の見込み。式は DB の listing_quote と place_order と同じ:
   小計 = 販売価格 ＋ 延長（日数 × 1日の料金）＋ 動画 ＋ 選ばれた有料オプション、手数料 = round(小計 × 率)。
   どのオプションを選ぶかは購入者が決めるので、「何も選ばれない」〜「全部選ばれた」の幅で出す。
   匿名配送の料金は運営に入るので、出品者の受け取り額には入れない。
   送料（購入の手続きで購入者が選ぶ配送方法の料金）の行き先は SHIPPING_FEE_TO と orderMoney の1か所で分ける。
   DB の public.shipping_fee_to と public.order_money（supabase/migrations/20261220000030）と同じ値・同じ分かれ道にする。 */
import { yen } from "./format.ts";
import { SHIP_METHODS } from "./shipping.ts";

/** 送料の行き先。"seller"（出品者の売上に入れ、販売手数料はかけない）に決定（2026-12-20 社長）。
    替えるときは DB の public.shipping_fee_to() も同じ値にする（postcheck 37・tests/unit/price-estimate.test.ts・supabase/tests/22 が見張る）
    ・"seller_fee": 出品者の売上に入れ、商品と同じ率の販売手数料をかける
    ・"operator": 運営が受け取る（出品者の売上に入れない） */
export type ShippingFeeTo = "seller" | "seller_fee" | "operator";
export const SHIPPING_FEE_TO: ShippingFeeTo = "seller";

/** 1件の注文の手数料と売上（DB の order_money と同じ式）。小計は送料・匿名配送を含まない */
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

/** 運営が受け取る送料（行き先が運営のときだけ。注文に写した行き先を渡す） */
export function operatorShipping(shippingFee: number, to: ShippingFeeTo): number {
  return to === "operator" ? shippingFee : 0;
}

/** 出品の画面の「価格設定」の下に出す、送料の一言 */
export function shippingNetNote(to: ShippingFeeTo = SHIPPING_FEE_TO): string {
  // 送料のかかる配送方法の額（今はレターパックの ¥600・¥430）
  const fees = SHIP_METHODS.filter((m) => !m.cod).map((m) => yen(m.fee)).join("・");
  if (to === "seller_fee") return `購入者がレターパックを選ぶと、送料（${fees}）が受け取り額に足されます（同じ率の手数料がかかります）。着払いは受け取りのときに購入者が払います。`;
  if (to === "operator") return `レターパックの送料（${fees}）は運営が受け取り、受け取り額には入りません。着払いは受け取りのときに購入者が払います。`;
  return `購入者がレターパックを選ぶと、送料（${fees}）が受け取り額に足されます（手数料はかかりません）。着払いは受け取りのときに購入者が払います。`;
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
};
export type EstimateLine = { label: string; amount: number; note: string };
export type Range = { min: number; max: number };
export type Estimate = { lines: EstimateLine[]; subtotal: Range; fee: Range; net: Range };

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
  // 送料は購入者が選ぶので見込みには入れない（送料 0 の式。下の一言 shippingNetNote で行き先を書く）
  const lo = orderMoney({ subtotal: subtotal.min, shippingFee: 0, feeRate: input.feeRate });
  const hi = orderMoney({ subtotal: subtotal.max, shippingFee: 0, feeRate: input.feeRate });
  return { lines, subtotal, fee: { min: lo.fee, max: hi.fee }, net: { min: lo.sellerNet, max: hi.sellerNet } };
}

/** 幅の書き方（同じなら1つ、違えば「〜」でつなぐ） */
export function rangeText(r: Range): string {
  return r.min === r.max ? yen(r.min) : `${yen(r.min)} 〜 ${yen(r.max)}`;
}
