/* 1件の注文のお金の分け方（取引の画面・売上・管理の注文の画面で同じ読み方にする。配送仕様書 2026-12-21）。
   額は DB が注文に入れた値を読むだけで、ここで計算し直さない。DB の式（orders の check で守られている）:
     合計  total      = subtotal ＋ anonymous_fee ＋ shipping_fee
     入金  seller_net = subtotal − fee ＋ （shipping_fee − shipping_fee_operator）− seller_charge（送料の行き先が出品者のとき）
   ・代理配送の負担（orders.anonymous_by）: "buyer" は購入者が 代理配送料 ＋ 送料2枚分を払う（うち1枚分は運営の分 =
     shipping_fee_operator）。"seller" は購入者は直接配送と同じ額だけで、代理配送料と運営からお届け先への1枚分を出品者の入金額から
     引く（seller_charge）。古い代理配送の注文の null は購入者の負担として読む
   ・運営の受け取り = 手数料 ＋ 購入者が払った代理配送料 ＋ 運営の分の送料 ＋ 出品者の負担
   ・料金は箱に1回（箱の1件の注文にだけ付き、ほかの注文は 0）。料金の付いていない注文は「同じ箱の注文」と書く
   ・手数料の率は注文に写した fee_rate（出品者ごと。店舗 10%・個人 15%）
   ・サーバーの部品を読まない形にしてある（tests/unit/order-money.test.ts から直に試すため） */
import { feePercentLabel } from "./fee-rate.ts";
import { yen } from "./format.ts";
import { operatorShipping, sellerShipping, type ShippingFeeTo } from "./price-estimate.ts";
import { COD_NOTE, PROXY_FEE_NAME, PROXY_NAME, shipChoiceLabel, shipMethodOf, type ProxyBy } from "./shipping.ts";

/** 注文の行のうち、お金に要る列（DB の列の名前のまま） */
export type OrderMoneyRow = {
  base_price: number;
  subtotal: number;
  total: number;
  fee: number;
  fee_rate: number;
  seller_net: number;
  anonymous: boolean;
  anonymous_fee: number;
  anonymous_by: string | null;
  shipping_fee: number;
  shipping_fee_operator: number;
  shipping_fee_to: string;
  seller_charge: number;
  ship_method: string | null;
};

/** 代理配送の負担。代理配送でなければ null（古い代理配送の注文の null は購入者の負担） */
export function proxyByOf(anonymous: boolean, anonymousBy: string | null | undefined): ProxyBy | null {
  if (!anonymous) return null;
  return anonymousBy === "seller" ? "seller" : "buyer";
}

/** 代理配送の負担の言い方（管理画面）。代理配送でなければ「なし」 */
export function proxyByLabel(by: ProxyBy | null): string {
  if (by === "seller") return "あり（出品者の負担）";
  if (by === "buyer") return "あり（購入者の負担）";
  return "なし";
}

export type MoneySplit = {
  proxyBy: ProxyBy | null;
  /** 購入者が払った額。shippingOperator は送料のうち運営の分 */
  buyer: { subtotal: number; proxyFee: number; shipping: number; shippingOperator: number; total: number };
  /** 出品者の額。shipping は入金額に足す送料（出品者の分）、charge は出品者の負担（代理配送） */
  seller: { subtotal: number; fee: number; feeRate: number; shipping: number; charge: number; net: number };
  /** 運営の受け取り */
  operator: { fee: number; proxyFee: number; shipping: number; charge: number; total: number };
};

/** 注文の額を、購入者・出品者・運営の3つに分ける */
export function splitOrderMoney(o: OrderMoneyRow): MoneySplit {
  const to = o.shipping_fee_to as ShippingFeeTo;
  const opShip = operatorShipping(o.shipping_fee, to, o.shipping_fee_operator);
  const charge = Math.max(o.seller_charge, 0);
  return {
    proxyBy: proxyByOf(o.anonymous, o.anonymous_by),
    buyer: { subtotal: o.subtotal, proxyFee: o.anonymous_fee, shipping: o.shipping_fee, shippingOperator: opShip, total: o.total },
    seller: {
      subtotal: o.subtotal,
      fee: o.fee,
      feeRate: o.fee_rate,
      shipping: sellerShipping(o.shipping_fee, to, o.shipping_fee_operator),
      charge,
      net: o.seller_net,
    },
    operator: { fee: o.fee, proxyFee: o.anonymous_fee, shipping: opShip, charge, total: o.fee + o.anonymous_fee + opShip + charge },
  };
}

/** 取引の画面の金額の1行 */
export type MoneyLine = { label: string; value: string; strong?: boolean };

/** 箱のようす（同じ箱にほかの注文があるか・代理配送料を同じ箱のほかの注文が払っているか） */
export type BoxContext = { boxed: boolean; proxyPaidInBox: boolean };

/** 出品者の負担の中身（着払いは代理配送料だけ。ライトは運営からお届け先への1枚分も） */
export function sellerChargeWhat(shipMethod: string | null): string {
  const m = shipMethodOf(shipMethod);
  return m && !m.cod ? `${PROXY_FEE_NAME}と、運営からお届け先への送料` : PROXY_FEE_NAME;
}

/** 購入者に見せる金額（商品の行の下に並べる）: 商品代金（オプションがあるとき）・代理配送料・送料・お支払い合計 */
export function buyerMoneyLines(o: OrderMoneyRow, box: BoxContext): MoneyLine[] {
  const s = splitOrderMoney(o);
  const out: MoneyLine[] = [];
  if (o.subtotal !== o.base_price) out.push({ label: "商品代金（小計）", value: yen(o.subtotal) });
  if (s.proxyBy === "seller") {
    out.push({ label: PROXY_FEE_NAME, value: `${yen(0)}（${PROXY_NAME}の費用は出品者の負担です）` });
  } else if (s.proxyBy === "buyer") {
    if (o.anonymous_fee > 0) out.push({ label: PROXY_FEE_NAME, value: yen(o.anonymous_fee) });
    else if (box.proxyPaidInBox) out.push({ label: PROXY_FEE_NAME, value: `${yen(0)}（同じ箱の注文で払い済み）` });
  }
  const m = shipMethodOf(o.ship_method);
  if (m) {
    const value = m.cod
      ? `着払い（${COD_NOTE}）`
      : o.shipping_fee === 0 && box.boxed
        ? `${yen(0)}（同じ箱の注文で払い済み）`
        : s.buyer.shippingOperator > 0
          ? `${yen(o.shipping_fee)}（2枚分。出品者 → 運営・運営 → お届け先）`
          : yen(o.shipping_fee);
    out.push({ label: `送料（${m.label}）`, value });
  }
  out.push({ label: "お支払い合計（税込）", value: yen(o.total), strong: true });
  return out;
}

/** 出品者に見せる金額（商品の行の下に並べる）: 商品代金・販売手数料（率）・足す送料・代理配送の負担・入金額。
    運営の分の送料と、購入者が払った代理配送料は入れない */
export function sellerMoneyLines(o: OrderMoneyRow, box: BoxContext): MoneyLine[] {
  const s = splitOrderMoney(o);
  const out: MoneyLine[] = [];
  if (o.subtotal !== o.base_price) out.push({ label: "商品代金（小計）", value: yen(o.subtotal) });
  out.push({ label: `販売手数料（${feePercentLabel(o.fee_rate)}）`, value: `−${yen(o.fee)}` });
  const m = shipMethodOf(o.ship_method);
  if (m) {
    // 配送方法の名前（入金待ちの出品者には「お届け先」の欄が出ないので、ここにも出す。5回目の再点検 P2）
    out.push({ label: "配送方法", value: shipChoiceLabel(m, o.anonymous) });
    const value = m.cod
      ? `${yen(0)}（着払い）`
      : o.shipping_fee === 0 && box.boxed
        ? `${yen(0)}（同じ箱の注文に入っています）`
        : o.shipping_fee > 0 && s.seller.shipping === 0
          ? `${yen(0)}（送料は運営が受け取ります）`
          : `+${yen(s.seller.shipping)}`;
    out.push({ label: "送料（入金額に足す分）", value });
  }
  if (s.seller.charge > 0) {
    out.push({ label: `${PROXY_NAME}の負担`, value: `−${yen(s.seller.charge)}（${sellerChargeWhat(o.ship_method)}）` });
  } else if (s.proxyBy === "seller" && box.boxed) {
    out.push({ label: `${PROXY_NAME}の負担`, value: `${yen(0)}（同じ箱の注文に入っています）` });
  }
  out.push({ label: "入金額", value: yen(o.seller_net), strong: true });
  return out;
}

/** 出品者の金額の下に出す一言（足した送料・購入者のお支払いと、運営が受け取る分） */
export function sellerMoneyNotes(o: OrderMoneyRow): string[] {
  const s = splitOrderMoney(o);
  const out: string[] = [];
  if (s.seller.shipping > 0) {
    const fee = o.shipping_fee_to === "seller_fee" ? "販売手数料の計算にも入ります" : "販売手数料はかかりません";
    out.push(
      s.seller.shipping === o.shipping_fee
        ? `送料 ${yen(o.shipping_fee)} は入金額に入っています（${fee}）。`
        : `送料 ${yen(o.shipping_fee)} のうち ${yen(s.seller.shipping)} は入金額に入っています（${fee}）。`,
    );
  }
  const operator = [
    s.buyer.proxyFee > 0 ? `${PROXY_FEE_NAME} ${yen(s.buyer.proxyFee)}` : "",
    s.buyer.shippingOperator > 0 ? `運営からお届け先への送料 ${yen(s.buyer.shippingOperator)}` : "",
  ].filter(Boolean);
  out.push(
    `購入者のお支払いは ${yen(o.total)} です。` +
      (operator.length ? `うち${operator.join("・")} は運営が受け取り、入金額には入りません。` : ""),
  );
  return out;
}

/** 売上の画面の1件の内訳（1行）: 商品代金・販売手数料・足す送料・代理配送の負担・入金額 */
export function salesBreakdown(o: OrderMoneyRow): string {
  const s = splitOrderMoney(o);
  return [
    `商品代金 ${yen(o.subtotal)}`,
    `販売手数料 −${yen(o.fee)}（${feePercentLabel(o.fee_rate)}）`,
    s.seller.shipping > 0 ? `送料 +${yen(s.seller.shipping)}` : "",
    s.seller.charge > 0 ? `${PROXY_NAME}の負担 −${yen(s.seller.charge)}` : "",
    `入金額 ${yen(o.seller_net)}`,
  ]
    .filter(Boolean)
    .join("・");
}
