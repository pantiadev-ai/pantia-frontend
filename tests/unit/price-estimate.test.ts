/* 出品のフォームの「価格設定」の見込み（lib/price-estimate.ts）。DB の listing_quote と place_order の式と同じか */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  operatorShipping,
  orderMoney,
  priceEstimate,
  proxyChargeNote,
  proxyMinPrice,
  proxyPriceOk,
  proxySaveError,
  rangeText,
  SHIPPING_FEE_TO,
  shippingNetNote,
} from "../../lib/price-estimate.ts";
import { PROXY_FEE_UNREAD } from "../../lib/shipping.ts";

const base = { price: 1800, feeRate: 0.15, videoFee: null, extend: null, extras: [] };

test("有料オプションが無ければ、幅は1つの値", () => {
  const e = priceEstimate(base);
  assert.deepEqual(e.lines, []);
  assert.deepEqual(e.subtotal, { min: 1800, max: 1800 });
  assert.deepEqual(e.fee, { min: 270, max: 270 });
  assert.deepEqual(e.net, { min: 1530, max: 1530 });
});

test("動画・延長・自分で決めた物を1行ずつ出し、全部選ばれたときを上の端にする", () => {
  const e = priceEstimate({
    ...base,
    videoFee: 1000,
    extend: { feePerDay: 500, days: 2 },
    extras: [{ name: "綿棒のセット", price: 500 }],
  });
  assert.deepEqual(e.lines, [
    { label: "🎬 着用動画", amount: 1000, note: "" },
    { label: "📅 着用日数延長", amount: 1000, note: "¥500 × 最大2日" },
    { label: "綿棒のセット", amount: 500, note: "" },
  ]);
  assert.deepEqual(e.subtotal, { min: 1800, max: 4300 });
  assert.deepEqual(e.fee, { min: 270, max: 645 });
  assert.deepEqual(e.net, { min: 1530, max: 3655 });
});

test("手数料は DB と同じ round(小計 × 率)。ちょうど .5 は切り上げる", () => {
  // 3500 × 7.3% = 255.5（小数の掛け算 3500 * 0.073 だと 255.4999… になり、255 に落ちる）
  const e = priceEstimate({ ...base, price: 3000, feeRate: 0.073, videoFee: 500 });
  assert.deepEqual(e.fee, { min: 219, max: 256 });
  assert.deepEqual(e.net, { min: 2781, max: 3244 });
});

test("延長できる日が無いとき（最大の日数が未選択）は、延長の行を出さない", () => {
  const e = priceEstimate({ ...base, extend: { feePerDay: 500, days: 0 } });
  assert.deepEqual(e.lines, []);
  assert.deepEqual(e.subtotal, { min: 1800, max: 1800 });
});

test("幅の書き方：同じなら1つ、違えば「〜」でつなぐ", () => {
  assert.equal(rangeText({ min: 1530, max: 1530 }), "¥1,530");
  assert.equal(rangeText({ min: 1530, max: 3655 }), "¥1,530 〜 ¥3,655");
});

// 送料の行き先（決定 2026-12-20 社長: 出品者の売上・手数料なし）。DB の public.shipping_fee_to() と public.order_money と同じ分かれ道（supabase/tests/22 の S00c・S00d）
test("送料の行き先は「出品者の売上に入れ、手数料なし」（決定 2026-12-20 社長。DB の shipping_fee_to と同じ）", () => {
  assert.equal(SHIPPING_FEE_TO, "seller");
});

test("式: 出品者（手数料なし）・出品者（手数料あり）・運営の3つの分かれ道。DB の order_money と同じ値", () => {
  assert.deepEqual(orderMoney({ subtotal: 3000, shippingFee: 600, feeRate: 0.15 }), { fee: 450, sellerNet: 3150 });
  assert.deepEqual(orderMoney({ subtotal: 3000, shippingFee: 600, feeRate: 0.15 }, "seller_fee"), { fee: 540, sellerNet: 3060 });
  assert.deepEqual(orderMoney({ subtotal: 3000, shippingFee: 600, feeRate: 0.15 }, "operator"), { fee: 450, sellerNet: 2550 });
  // 送料 0（着払い・前の注文）はどの行き先でも今までの式
  for (const to of ["seller", "seller_fee", "operator"] as const) {
    assert.deepEqual(orderMoney({ subtotal: 3500, shippingFee: 0, feeRate: 0.073 }, to), { fee: 256, sellerNet: 3244 });
  }
});

test("運営が受け取る送料は、行き先が運営のときだけ", () => {
  assert.equal(operatorShipping(600, "seller"), 0);
  assert.equal(operatorShipping(600, "seller_fee"), 0);
  assert.equal(operatorShipping(600, "operator"), 600);
});

test("出品の画面の送料の一言は、行き先で変わる", () => {
  assert.match(shippingNetNote("seller"), /受け取り額に足されます（手数料はかかりません）/);
  assert.match(shippingNetNote("seller_fee"), /同じ率の手数料/);
  assert.match(shippingNetNote("operator"), /運営が受け取り/);
});

/* 出品者が「代理配送で送る」を選んだ商品（0035。社長 2026-12-21「負担は出品者側」）。DB の proxy_price_ok・ship_seller_charge と同じ */
test("「代理配送で送る」の受け取り額: 着払いは −代理配送料、ライトは +430 −代理配送料 −430（どちらも 値段 − 手数料 − 代理配送料）", () => {
  const e = priceEstimate({ price: 4000, feeRate: 0.15, videoFee: null, extend: null, extras: [], proxyFee: 600 });
  assert.deepEqual(e.net, { min: 2800, max: 2800 });
  assert.deepEqual(e.netLight, { min: 2800, max: 2800 });
  assert.deepEqual(e.proxyCharge, { cod: 600, light: 1030 });
  const plain = priceEstimate({ price: 4000, feeRate: 0.15, videoFee: null, extend: null, extras: [] });
  assert.deepEqual(plain.net, { min: 3400, max: 3400 });
  assert.deepEqual(plain.netLight, { min: 3830, max: 3830 });
  assert.equal(plain.proxyCharge, null);
});

test("「代理配送で送る」で売上が 0 を下回る値段は止める（DB の proxy_price_ok と同じ境目。postcheck 43）", () => {
  assert.equal(proxyPriceOk(706, 0.15, 600), true);
  assert.equal(proxyPriceOk(705, 0.15, 600), false);
  assert.equal(proxyPriceOk(667, 0.1, 600), true);
  assert.equal(proxyPriceOk(666, 0.1, 600), false);
  assert.equal(proxyPriceOk(500, 0.15, 0), true);
  assert.equal(proxyMinPrice(0.15, 600), 706);
  assert.equal(proxyMinPrice(0.1, 600), 667);
  assert.equal(proxyMinPrice(0.15, 0), 0);
});

test("「代理配送で送る」の一言に、代理配送料の額とライトの2枚目と着払いの扱いが入る", () => {
  const t = proxyChargeNote(600);
  assert.match(t, /代理配送料（¥600）を引きます/);
  assert.match(t, /¥430/);
  assert.match(t, /着払い/);
});

// 代理配送料を読めないときは、額を出さない（6回目の再点検 P2）
test("出品の画面の代理配送の一言は、代理配送料を読めないときは額を出さない", () => {
  const t = proxyChargeNote(null);
  assert.match(t, /所定の額/);
  assert.doesNotMatch(t, /代理配送料（¥/);
});

// 「代理配送で送る」の出品の保存の止め（画面と action の1か所）。代理配送料を読めないときは、値段と印を替えていなくても、
// 公開の状態にする（公開へ替える・公開のまま保存）なら止める（7回目の再点検 P2。前は保存済みの下書きをそのまま公開できた）
test("代理配送料を読めないときは、「代理配送で送る」の出品を公開の状態にする保存を止める", () => {
  const d = { anonymous_only: true, price: 3000 };
  assert.equal(proxySaveError(d, { feeRate: 0.15, proxyFee: null, changed: false, publish: true }), PROXY_FEE_UNREAD);
  assert.equal(proxySaveError(d, { feeRate: 0.15, proxyFee: null, changed: true, publish: false }), PROXY_FEE_UNREAD);
  assert.equal(proxySaveError(d, { feeRate: 0.15, proxyFee: null, changed: false, publish: false }), null);
  assert.equal(proxySaveError({ anonymous_only: true, price: null }, { feeRate: 0.15, proxyFee: null, changed: true, publish: false }), null);
  assert.equal(proxySaveError({ anonymous_only: false, price: 3000 }, { feeRate: 0.15, proxyFee: null, changed: true, publish: true }), null);
  // 読めれば、値段か印を替えたときだけ値段を見る（DB の trigger と同じ。保存してある値のままなら止めない）
  assert.equal(proxySaveError({ anonymous_only: true, price: 700 }, { feeRate: 0.15, proxyFee: 600, changed: false, publish: true }), null);
  assert.match(proxySaveError({ anonymous_only: true, price: 700 }, { feeRate: 0.15, proxyFee: 600, changed: true, publish: true }) ?? "", /0 円を下回ります/);
  assert.equal(proxySaveError({ anonymous_only: true, price: 3000 }, { feeRate: 0.15, proxyFee: 600, changed: true, publish: true }), null);
});
