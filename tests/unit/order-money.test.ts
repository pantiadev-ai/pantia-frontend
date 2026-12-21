/* 注文のお金の分け方（lib/order-money.ts）。配送仕様書 2026-12-21 の例の数字（¥4,000・個人 15%・代理配送＋レターパックライト）で、
   購入者・出品者・運営の額と、取引の画面・売上の画面の文を見る */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buyerMoneyLines,
  proxyByLabel,
  proxyByOf,
  salesBreakdown,
  sellerMoneyLines,
  sellerMoneyNotes,
  splitOrderMoney,
  type OrderMoneyRow,
} from "../../lib/order-money.ts";

const noBox = { boxed: false, proxyPaidInBox: false };

/** 出品者の負担の代理配送＋ライト: 決済 4,430・手数料 600・出品者の負担 1,030・入金 2,800 */
const sellerPays: OrderMoneyRow = {
  base_price: 4000,
  subtotal: 4000,
  total: 4430,
  fee: 600,
  fee_rate: 0.15,
  seller_net: 2800,
  anonymous: true,
  anonymous_fee: 0,
  anonymous_by: "seller",
  shipping_fee: 430,
  shipping_fee_operator: 0,
  shipping_fee_to: "seller",
  seller_charge: 1030,
  ship_method: "letterpack_light",
};

/** 購入者の負担の代理配送＋ライト: 決済 5,460（代理配送料 600・送料 860 のうち運営の分 430）・手数料 600・入金 3,830 */
const buyerPays: OrderMoneyRow = {
  ...sellerPays,
  total: 5460,
  seller_net: 3830,
  anonymous_fee: 600,
  anonymous_by: "buyer",
  shipping_fee: 860,
  shipping_fee_operator: 430,
  seller_charge: 0,
};

test("出品者の負担の代理配送＋ライト: 購入者は直接配送と同じ額、出品者の負担は入金額から引き、運営は手数料＋負担", () => {
  const s = splitOrderMoney(sellerPays);
  assert.equal(s.proxyBy, "seller");
  assert.deepEqual(s.buyer, { subtotal: 4000, proxyFee: 0, shipping: 430, shippingOperator: 0, total: 4430 });
  assert.deepEqual(s.seller, { subtotal: 4000, fee: 600, feeRate: 0.15, shipping: 430, charge: 1030, net: 2800 });
  assert.deepEqual(s.operator, { fee: 600, proxyFee: 0, shipping: 0, charge: 1030, total: 1630 });
  // DB の式: 入金 = 小計 − 手数料 ＋ 出品者の分の送料 − 出品者の負担。入金 ＋ 運営 = 決済
  assert.equal(s.seller.subtotal - s.seller.fee + s.seller.shipping - s.seller.charge, s.seller.net);
  assert.equal(s.seller.net + s.operator.total, sellerPays.total);
});

test("購入者の負担の代理配送＋ライト: 運営の分の送料と代理配送料は出品者の売上に入れない", () => {
  const s = splitOrderMoney(buyerPays);
  assert.equal(s.proxyBy, "buyer");
  assert.deepEqual(s.buyer, { subtotal: 4000, proxyFee: 600, shipping: 860, shippingOperator: 430, total: 5460 });
  assert.deepEqual(s.seller, { subtotal: 4000, fee: 600, feeRate: 0.15, shipping: 430, charge: 0, net: 3830 });
  assert.deepEqual(s.operator, { fee: 600, proxyFee: 600, shipping: 430, charge: 0, total: 1630 });
  assert.equal(s.seller.net + s.operator.total, buyerPays.total);
});

test("古い代理配送の注文（anonymous_by が null）は購入者の負担。代理配送でなければ負担なし", () => {
  assert.equal(proxyByOf(true, null), "buyer");
  assert.equal(proxyByOf(true, "seller"), "seller");
  assert.equal(proxyByOf(false, "seller"), null);
  assert.equal(proxyByLabel(proxyByOf(true, null)), "あり（購入者の負担）");
  assert.equal(proxyByLabel(proxyByOf(true, "seller")), "あり（出品者の負担）");
  assert.equal(proxyByLabel(null), "なし");
});

test("購入者の画面: 出品者の負担なら代理配送料は ¥0 で一言、購入者の負担なら代理配送料と2枚分の送料", () => {
  assert.deepEqual(buyerMoneyLines(sellerPays, noBox), [
    { label: "代理配送料", value: "¥0（代理配送の費用は出品者の負担です）" },
    { label: "送料（日本郵便 レターパックライト（厚さ3cm以内・4kg以内））", value: "¥430" },
    { label: "お支払い合計（税込）", value: "¥4,430", strong: true },
  ]);
  assert.deepEqual(buyerMoneyLines(buyerPays, noBox), [
    { label: "代理配送料", value: "¥600" },
    { label: "送料（日本郵便 レターパックライト（厚さ3cm以内・4kg以内））", value: "¥860（2枚分。出品者 → 運営・運営 → お届け先）" },
    { label: "お支払い合計（税込）", value: "¥5,460", strong: true },
  ]);
});

test("購入者の画面: 着払いは受取時の送料の一言。料金が同じ箱のほかの注文に付いていれば「払い済み」", () => {
  const cod: OrderMoneyRow = { ...buyerPays, total: 4600, shipping_fee: 0, shipping_fee_operator: 0, ship_method: "yupack_cod" };
  assert.deepEqual(buyerMoneyLines(cod, noBox).slice(1, 2), [
    { label: "送料（日本郵便 送料着払いゆうパック）", value: "着払い（受取時に別途送料がかかります）" },
  ]);
  const second: OrderMoneyRow = { ...buyerPays, base_price: 2000, subtotal: 3000, total: 3000, anonymous_fee: 0, shipping_fee: 0, shipping_fee_operator: 0 };
  assert.deepEqual(buyerMoneyLines(second, { boxed: true, proxyPaidInBox: true }), [
    { label: "商品代金（小計）", value: "¥3,000" },
    { label: "代理配送料", value: "¥0（同じ箱の注文で払い済み）" },
    { label: "送料（日本郵便 レターパックライト（厚さ3cm以内・4kg以内））", value: "¥0（同じ箱の注文で払い済み）" },
    { label: "お支払い合計（税込）", value: "¥3,000", strong: true },
  ]);
});

test("出品者の画面: 手数料（率）・足す送料・代理配送の負担・入金額。運営の分は入れない", () => {
  // 配送方法の名前も出す（入金待ちの出品者には「お届け先」の欄が出ないので、ここが唯一の場所。5回目の再点検 P2）
  assert.deepEqual(sellerMoneyLines(sellerPays, noBox), [
    { label: "販売手数料（15%）", value: "−¥600" },
    { label: "配送方法", value: "代理配送＋日本郵便 レターパックライト（厚さ3cm以内・4kg以内）" },
    { label: "送料（入金額に足す分）", value: "+¥430" },
    { label: "代理配送の負担", value: "−¥1,030（代理配送料と、運営からお届け先への送料）" },
    { label: "入金額", value: "¥2,800", strong: true },
  ]);
  assert.deepEqual(sellerMoneyLines(buyerPays, noBox), [
    { label: "販売手数料（15%）", value: "−¥600" },
    { label: "配送方法", value: "代理配送＋日本郵便 レターパックライト（厚さ3cm以内・4kg以内）" },
    { label: "送料（入金額に足す分）", value: "+¥430" },
    { label: "入金額", value: "¥3,830", strong: true },
  ]);
  assert.deepEqual(sellerMoneyNotes(buyerPays), [
    "送料 ¥860 のうち ¥430 は入金額に入っています（販売手数料はかかりません）。",
    "購入者のお支払いは ¥5,460 です。うち代理配送料 ¥600・運営からお届け先への送料 ¥430 は運営が受け取り、入金額には入りません。",
  ]);
  assert.deepEqual(sellerMoneyNotes(sellerPays), [
    "送料 ¥430 は入金額に入っています（販売手数料はかかりません）。",
    "購入者のお支払いは ¥4,430 です。",
  ]);
});

test("出品者の画面: 店舗 10%・出品者の負担の代理配送＋着払いは、代理配送料だけを引く", () => {
  const cod: OrderMoneyRow = {
    ...sellerPays,
    total: 4000,
    fee: 400,
    fee_rate: 0.1,
    seller_net: 3000,
    shipping_fee: 0,
    seller_charge: 600,
    ship_method: "yupack_cod",
  };
  assert.deepEqual(sellerMoneyLines(cod, noBox), [
    { label: "販売手数料（10%）", value: "−¥400" },
    { label: "配送方法", value: "代理配送＋日本郵便 送料着払いゆうパック" },
    { label: "送料（入金額に足す分）", value: "¥0（着払い）" },
    { label: "代理配送の負担", value: "−¥600（代理配送料）" },
    { label: "入金額", value: "¥3,000", strong: true },
  ]);
  assert.equal(splitOrderMoney(cod).operator.total, 1000);
  // 箱の料金が付いていない注文（同じ箱のほかの注文に負担が入っている）
  assert.deepEqual(sellerMoneyLines({ ...cod, seller_charge: 0, seller_net: 3600 }, { boxed: true, proxyPaidInBox: false }).slice(3, 4), [
    { label: "代理配送の負担", value: "¥0（同じ箱の注文に入っています）" },
  ]);
});

test("出品者の画面: 直接配送の注文は、配送方法の名前だけ（代理配送＋を付けない）", () => {
  const direct: OrderMoneyRow = { ...buyerPays, anonymous: false, anonymous_by: null, anonymous_fee: 0, shipping_fee: 430, shipping_fee_operator: 0 };
  assert.deepEqual(sellerMoneyLines(direct, noBox)[1], { label: "配送方法", value: "日本郵便 レターパックライト（厚さ3cm以内・4kg以内）" });
});

test("売上の画面の1件の内訳は1行（商品代金・販売手数料・足す送料・代理配送の負担・入金額）", () => {
  assert.equal(salesBreakdown(sellerPays), "商品代金 ¥4,000・販売手数料 −¥600（15%）・送料 +¥430・代理配送の負担 −¥1,030・入金額 ¥2,800");
  assert.equal(salesBreakdown(buyerPays), "商品代金 ¥4,000・販売手数料 −¥600（15%）・送料 +¥430・入金額 ¥3,830");
  const plainCod: OrderMoneyRow = {
    ...sellerPays,
    anonymous: false,
    anonymous_by: null,
    total: 4000,
    shipping_fee: 0,
    seller_charge: 0,
    seller_net: 3400,
    ship_method: "yupack_cod",
  };
  assert.equal(salesBreakdown(plainCod), "商品代金 ¥4,000・販売手数料 −¥600（15%）・入金額 ¥3,400");
});
