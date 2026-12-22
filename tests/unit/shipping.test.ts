/* 配送方法と郵便局留め・代理配送（lib/shipping.ts）。送料は DB の public.ship_method_fee・ship_box_fee・ship_operator_fee・
   ship_seller_charge と同じ値か（supabase/tests/22・26・postcheck 37・43） */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  normalizePostOffice,
  postOfficeLabel,
  SHIP_METHODS,
  OFFERED_SHIP_METHODS,
  SHIP_VALUES,
  autoCompleteDaysFor,
  POST_OFFICE_AUTO_COMPLETE_DAYS,
  shipAllowed,
  shipMethodOf,
  shipMethodsFor,
  shipFeeText,
  shipChoiceLabel,
  shippingChargeText,
  ANONYMOUS_FEE_PER_BOX,
  ANONYMOUS_FEE_PER_BOX_SHORT,
  PROXY_NET_TEXT,
  proxyNetText,
  proxyFeeYen,
  PROXY_CANCEL_RULE,
  PROXY_FEE_NAME,
  PROXY_FEE_UNREAD,
  POST_OFFICE_NOTES,
  postOfficeFieldHints,
  PROXY_BURDEN_RULE,
  boxedTotal,
  cartProxyChanged,
  sellerCancelPlan,
  CANCEL_MONEY_UNREAD,
  cancelShownOf,
  cancelShownText,
  parseCancelShown,
  boxFeeMove,
  boxFeeMoveText,
  boxProxyBy,
  boxShipFee,
  buyerProxyFee,
  chargeByBox,
  operatorShipFee,
  sellerBurdenText,
  sellerCharge,
  sellerPostOfficeNote,
  sellerProxyNote,
  sellerShipFee,
  shipBoxKey,
  SELLER_PROXY_COD_NOTE,
  SELLER_PROXY_LIGHT_NOTE,
  SELLER_PROXY_LIGHT_SELF_NOTE,
  type BoxOrder,
} from "../../lib/shipping.ts";
import { orderMoney } from "../../lib/price-estimate.ts";

test("配送方法の値と送料は DB と同じ（着払いは ¥0）。古い注文の表示のために5つとも残す", () => {
  assert.deepEqual(
    SHIP_METHODS.map((m) => [m.value, m.fee, m.cod]),
    [
      ["yupack_cod", 0, true],
      ["letterpack_plus", 600, false],
      ["letterpack_light", 430, false],
      ["yamato_cod", 0, true],
      ["yamato_cool_cod", 0, true],
    ],
  );
});

test("新しい購入で選べるのは、ゆうパック着払いとレターパックライトだけ（社長 2026-12-21。DB の ship_method_offered と同じ）", () => {
  assert.deepEqual(
    OFFERED_SHIP_METHODS.map((m) => m.value),
    ["yupack_cod", "letterpack_light"],
  );
  assert.deepEqual(SHIP_VALUES, ["yupack_cod", "letterpack_light"]);
});

test("名前は先方の文のとおり（条件のかっこ書きつき）", () => {
  assert.equal(shipMethodOf("yupack_cod")?.label, "日本郵便 送料着払いゆうパック");
  assert.equal(shipMethodOf("letterpack_light")?.label, "日本郵便 レターパックライト（厚さ3cm以内・4kg以内）");
  // 古い注文の表示
  assert.equal(shipMethodOf("yamato_cool_cod")?.label, "ヤマト［送料着払い］クール ヤマト宅急便");
});

const values = (ms: { value: string }[]) => ms.map((m) => m.value);

test("郵便局留めで選べるのはレターパックライトだけ。自宅などは2つとも", () => {
  assert.deepEqual(values(shipMethodsFor("post_office")), ["letterpack_light"]);
  assert.deepEqual(values(shipMethodsFor("home")), ["yupack_cod", "letterpack_light"]);
});

test("選べるかを1つずつ確かめる（選べない配送方法・郵便局留めの着払い・知らない値）", () => {
  assert.equal(shipAllowed("yupack_cod", "home"), true);
  assert.equal(shipAllowed("letterpack_light", "post_office"), true);
  assert.equal(shipAllowed("yupack_cod", "post_office"), false);
  assert.equal(shipAllowed("letterpack_plus", "home"), false);
  assert.equal(shipAllowed("yamato_cod", "home"), false);
  assert.equal(shipAllowed("yamato_cool_cod", "home"), false);
  assert.equal(shipAllowed("sagawa", "home"), false);
});

test("箱の送料: 購入者の負担の代理配送のライトは2枚分（860）、出品者の負担は1枚分（430）。着払いは 0（DB の ship_box_fee と同じ）", () => {
  assert.equal(boxShipFee("letterpack_light", false), 430);
  assert.equal(boxShipFee("letterpack_light", true), 860);
  assert.equal(boxShipFee("letterpack_light", true, "buyer"), 860);
  assert.equal(boxShipFee("letterpack_light", true, "seller"), 430);
  assert.equal(boxShipFee("yupack_cod", true, "buyer"), 0);
  assert.equal(boxShipFee(null, true), 0);
  // 運営の分（運営 → お届け先の1枚分）は、購入者の負担の代理配送だけ
  assert.equal(operatorShipFee("letterpack_light", true, "buyer"), 430);
  assert.equal(operatorShipFee("letterpack_light", true, "seller"), 0);
  assert.equal(operatorShipFee("letterpack_light", false), 0);
  assert.equal(sellerShipFee("letterpack_light", true, "buyer"), 430);
  assert.equal(sellerShipFee("letterpack_light", true, "seller"), 430);
});

test("出品者の負担: 代理配送料 ＋ ライトなら運営がお届け先へ送る1枚分（DB の ship_seller_charge と同じ）", () => {
  assert.equal(sellerCharge("letterpack_light", true, "seller", 600), 1030);
  assert.equal(sellerCharge("yupack_cod", true, "seller", 600), 600);
  assert.equal(sellerCharge("letterpack_light", true, "buyer", 600), 0);
  assert.equal(sellerCharge("letterpack_light", false, null, 600), 0);
  assert.equal(buyerProxyFee(true, "buyer", 600), 600);
  assert.equal(buyerProxyFee(true, null, 600), 600);
  assert.equal(buyerProxyFee(true, "seller", 600), 0);
  assert.equal(buyerProxyFee(false, null, 600), 0);
  assert.equal(boxProxyBy([false, true]), "seller");
  assert.equal(boxProxyBy([false, false]), "buyer");
});

/* 配送仕様書 01・02・06 の例（商品 4,000円）。購入者が払う額 = 商品 ＋ 代理配送料 ＋ 箱の送料。
   入金 = 商品 − 手数料 ＋ 出品者の分の送料 − 出品者の負担 */
function money(ship: string, anonymous: boolean, by: "buyer" | "seller" | null, rate: number, subtotal = 4000, proxyFee = 600) {
  const pay = subtotal + buyerProxyFee(anonymous, by, proxyFee) + boxShipFee(ship, anonymous, by);
  const m = orderMoney({ subtotal, shippingFee: sellerShipFee(ship, anonymous, by), feeRate: rate });
  return { pay, fee: m.fee, net: m.sellerNet - sellerCharge(ship, anonymous, by, proxyFee) };
}

test("仕様書 01・02: 購入者の負担の4通り（店舗 10%）", () => {
  assert.deepEqual(money("yupack_cod", false, null, 0.1), { pay: 4000, fee: 400, net: 3600 });
  assert.deepEqual(money("letterpack_light", false, null, 0.1), { pay: 4430, fee: 400, net: 4030 });
  assert.deepEqual(money("yupack_cod", true, "buyer", 0.1), { pay: 4600, fee: 400, net: 3600 });
  assert.deepEqual(money("letterpack_light", true, "buyer", 0.1), { pay: 5460, fee: 400, net: 4030 });
});

test("仕様書 03: 個人 15% は手数料 600・入金 3,400（ライトは 3,830）", () => {
  assert.deepEqual(money("yupack_cod", false, null, 0.15), { pay: 4000, fee: 600, net: 3400 });
  assert.deepEqual(money("letterpack_light", false, null, 0.15), { pay: 4430, fee: 600, net: 3830 });
});

test("出品者の負担（社長 2026-12-21）: 購入者は直接配送と同じ額、入金から代理配送料とライトの2枚目を引く", () => {
  // ¥4,000・個人 15%・代理＋ライト → 決済 4,430・入金 4,000−600＋430−600−430＝2,800
  assert.deepEqual(money("letterpack_light", true, "seller", 0.15), { pay: 4430, fee: 600, net: 2800 });
  assert.deepEqual(money("yupack_cod", true, "seller", 0.15), { pay: 4000, fee: 600, net: 2800 });
});

test("仕様書 06: 4,000円×2点を代理配送＋ライトで同梱 → 購入者 9,460・店舗 7,630（料金は箱に1回）", () => {
  const first = money("letterpack_light", true, "buyer", 0.1);
  const second = { pay: 4000, net: 4000 - 400 };
  assert.equal(first.pay + second.pay, 9460);
  assert.equal(first.net + second.net, 7630);
});

test("選択肢の名前と送料の書き方", () => {
  const light = shipMethodOf("letterpack_light")!;
  const cod = shipMethodOf("yupack_cod")!;
  assert.equal(shipChoiceLabel(light, true), "代理配送＋日本郵便 レターパックライト（厚さ3cm以内・4kg以内）");
  assert.equal(shipChoiceLabel(light, false), light.label);
  assert.equal(shipFeeText(cod), "送料 ¥0（着払い。受取時に別途送料がかかります）");
  assert.equal(shipFeeText(light), "送料 ¥430");
  assert.match(shipFeeText(light, true), /¥860（¥430 × 2枚/);
  assert.match(shipFeeText(light, true, "seller"), /¥430（代理配送の費用は出品者の負担）/);
});

test("出品者への一言: 代理配送＋着払いは運営へ着払い、ライトは負担で文を替える。代理配送でなければ null", () => {
  assert.equal(sellerProxyNote("yupack_cod", true, "buyer"), SELLER_PROXY_COD_NOTE);
  assert.equal(sellerProxyNote("yupack_cod", true, "seller"), SELLER_PROXY_COD_NOTE);
  assert.equal(sellerProxyNote("letterpack_light", true, "buyer"), SELLER_PROXY_LIGHT_NOTE);
  assert.equal(sellerProxyNote("letterpack_light", true, null), SELLER_PROXY_LIGHT_NOTE);
  assert.equal(sellerProxyNote("letterpack_light", true, "seller"), SELLER_PROXY_LIGHT_SELF_NOTE);
  assert.equal(sellerProxyNote("letterpack_light", false, null), null);
  assert.match(SELLER_PROXY_COD_NOTE, /着払い/);
});

test("出品者への一言: 前に選べたレターパックプラスの注文は、ライトと書かずにプラスで送るよう案内する", () => {
  const plus = sellerProxyNote("letterpack_plus", true, null);
  assert.equal(plus, "レターパックプラスで、運営の送り先へ送ってください（送料は売上に入っています）。");
  assert.doesNotMatch(plus ?? "", /ライト/);
  assert.equal(sellerProxyNote("unknown", true, null), null);
  // 郵便局留めの一言も、保存してある配送方法で書く
  assert.equal(sellerPostOfficeNote("letterpack_light"), "日本郵便（購入者が選んだレターパックライト）で発送してください。");
  assert.equal(sellerPostOfficeNote("letterpack_plus"), "日本郵便（購入者が選んだレターパックプラス）で発送してください。");
  assert.doesNotMatch(sellerPostOfficeNote(null), /ライト/);
});

test("購入の画面の出品者の負担の一言: 運営からお届け先への送料を出品者が負担すると書くのはライトのときだけ", () => {
  assert.match(sellerBurdenText("letterpack_light"), /代理配送料と、運営からお届け先への送料）は出品者の負担/);
  const cod = sellerBurdenText("yupack_cod");
  assert.match(cod, /^代理配送料は出品者の負担です。着払いの送料/);
  assert.doesNotMatch(cod, /送料）は出品者の負担/);
  assert.match(sellerBurdenText(""), /レターパックライトのときは、運営からお届け先への送料も出品者の負担/);
});

test("郵便局留めの自動の取引完了は発送から14日（設定の日数のほうが長ければ設定の日数）", () => {
  assert.equal(POST_OFFICE_AUTO_COMPLETE_DAYS, 14);
  assert.equal(autoCompleteDaysFor("post_office", 7), 14);
  assert.equal(autoCompleteDaysFor("post_office", 20), 20);
  assert.equal(autoCompleteDaysFor("home", 7), 7);
});

test("知らない配送方法は null", () => {
  assert.equal(shipMethodOf("sagawa"), null);
  assert.equal(shipMethodOf(null), null);
  assert.equal(shipMethodOf("letterpack_light")?.fee, 430);
});

test("郵便局名: 前後の空白・末尾の「留」「留め」を落とし、「〇〇郵便局」の形だけ通す", () => {
  assert.equal(normalizePostOffice("  試験郵便局 "), "試験郵便局");
  assert.equal(normalizePostOffice("試験郵便局留"), "試験郵便局");
  assert.equal(normalizePostOffice("試験郵便局留め"), "試験郵便局");
  assert.equal(normalizePostOffice("試験"), null);
  assert.equal(normalizePostOffice("郵便局"), null);
  assert.equal(normalizePostOffice(""), null);
  assert.equal(normalizePostOffice(`${"局".repeat(28)}郵便局`), null);
  assert.equal(normalizePostOffice("試験\n郵便局"), null);
});

test("出品者に見せる宛名は「〇〇郵便局留」", () => {
  assert.equal(postOfficeLabel("試験郵便局"), "試験郵便局留");
});

test("規約・表記の送料の文: ライトの額・着払い・代理配送の負担の決まり。ヤマト・クール便・プラス・匿名配送は書かない", () => {
  const t = shippingChargeText(600);
  assert.match(t, /レターパックライトは ¥430/);
  assert.match(t, /ゆうパック/);
  assert.match(t, /着払い/);
  assert.match(t, /代理配送料（¥600）/);
  assert.match(t, /¥860/);
  assert.match(t, /同じ出品者の商品は、まとめて1回/);
  assert.ok(t.includes(PROXY_BURDEN_RULE));
  assert.doesNotMatch(t, /ヤマト|クール|プラス|匿名/);
  assert.match(PROXY_BURDEN_RULE, /出品者が負担/);
  assert.match(PROXY_BURDEN_RULE, /購入者の負担/);
});

/* 代理配送料は箱に1回（0032）。出品者の負担の箱は 0（0035）。DB の create_checkout と同じ付け方 */
const line = (
  sellerId: string,
  anonymous: boolean,
  total = 3000,
  anonymousFee = anonymous ? 600 : 0,
  anonymousBy: "buyer" | "seller" | null = anonymous ? "buyer" : null,
) => ({ sellerId, anonymous, anonymousFee, anonymousBy, total: total + anonymousFee });

test("箱の鍵は DB と同じ（出品者:代理配送か）", () => {
  assert.equal(shipBoxKey("s1", true), "s1:true");
  assert.equal(shipBoxKey(null, false), ":false");
});

test("同じ出品者の2点を代理配送で買うと、代理配送料は1回（箱の最初の物にだけ付く）", () => {
  const lines = [line("s1", true), line("s1", true)];
  assert.deepEqual(chargeByBox(lines), [
    { anonymousFee: 600, total: 3600 },
    { anonymousFee: 0, total: 3000 },
  ]);
  assert.equal(boxedTotal(lines), 2 * 3000 + 600);
});

test("別の出品者の代理配送はそれぞれ1回。代理配送でない物と、同じ出品者の代理配送でない箱には付かない", () => {
  const lines = [line("s1", true), line("s2", true), line("s1", false), line("s1", true, 5000)];
  assert.deepEqual(
    chargeByBox(lines).map((c) => c.anonymousFee),
    [600, 600, 0, 0],
  );
  assert.equal(boxedTotal(lines), 3000 + 3000 + 3000 + 5000 + 2 * 600);
});

test("出品者が「代理配送で送る」を選んだ商品が入った箱は、購入者が選んだ物にも代理配送料を付けない", () => {
  const lines = [line("s1", true), line("s1", true, 4000, 0, "seller"), line("s2", true)];
  assert.deepEqual(
    chargeByBox(lines).map((c) => c.anonymousFee),
    [0, 0, 600],
  );
  assert.equal(boxedTotal(lines), 3000 + 4000 + 3000 + 600);
});

test("料金が ¥0 の設定なら、何も引かない", () => {
  const lines = [line("s1", true, 3000, 0), line("s1", true, 3000, 0)];
  assert.equal(boxedTotal(lines), 6000);
});

const order = (o: Partial<BoxOrder> & { id: string; orderNo: number }): BoxOrder => ({
  status: "paid",
  anonymous: true,
  anonymousFee: 0,
  shippingFee: 0,
  shippingFeeOperator: 0,
  ...o,
});

test("取り消しで移る料金: 同じ箱の取引中の最初の注文へ、送料（運営の分も）と代理配送料を移す（DB の box_fee_target・box_fee_give と同じ）", () => {
  const from = order({ id: "a", orderNo: 10, anonymousFee: 600, shippingFee: 860, shippingFeeOperator: 430 });
  const move = boxFeeMove(from, [
    order({ id: "c", orderNo: 12 }),
    order({ id: "x", orderNo: 9, status: "cancelled" }),
    order({ id: "b", orderNo: 11 }),
  ]);
  assert.equal(move?.to?.id, "b");
  assert.equal(move?.shipping, 860);
  assert.equal(move?.operator, 430);
  assert.equal(move?.anonymous, 600);
  assert.equal(boxFeeMoveText(move!, 3000), "送料 ¥860・代理配送料 ¥600 は同じ箱の注文 #11 へ移し、返金は ¥3,000 です");
});

test("取り消しで移る料金: 残りが無い・全部完了・料金が無いなら移さない（取り消した注文と一緒に返金）", () => {
  const from = order({ id: "a", orderNo: 10, anonymousFee: 600, shippingFee: 430 });
  assert.equal(boxFeeMove(from, []), null);
  assert.equal(boxFeeMove(from, [order({ id: "b", orderNo: 11, status: "completed" })]), null);
  assert.equal(boxFeeMove(from, [order({ id: "b", orderNo: 11, status: "pending" })]), null);
  assert.equal(boxFeeMove(order({ id: "b", orderNo: 11 }), [from]), null);
});

test("取り消しで移る料金: 移す先にもう代理配送料があれば（0032 より前の箱）、送料だけ移す", () => {
  const from = order({ id: "a", orderNo: 10, anonymousFee: 600, shippingFee: 430 });
  const move = boxFeeMove(from, [order({ id: "b", orderNo: 11, anonymousFee: 600 })]);
  assert.deepEqual([move?.to?.id, move?.shipping, move?.anonymous], ["b", 430, 0]);
  assert.equal(boxFeeMoveText(move!, 3600), "送料 ¥430 は同じ箱の注文 #11 へ移し、返金は ¥3,600 です");
  assert.equal(boxFeeMove(order({ id: "b", orderNo: 11, anonymousFee: 600 }), [order({ id: "a", orderNo: 10, anonymousFee: 600 })]), null);
});

test("取り消しで移る料金: 送料の無い箱でも、代理配送料は移す", () => {
  const move = boxFeeMove(order({ id: "a", orderNo: 10, anonymousFee: 600 }), [order({ id: "b", orderNo: 11 })]);
  assert.deepEqual([move?.to?.id, move?.shipping, move?.anonymous], ["b", 0, 600]);
  assert.equal(boxFeeMoveText(move!, 3000), "代理配送料 ¥600 は同じ箱の注文 #11 へ移し、返金は ¥3,000 です");
});

test("取り消しで移る料金: 出品者の負担＋着払い（送料も代理配送料も 0）でも、出品者の負担の移り先と入金額を出す", () => {
  const from = order({ id: "a", orderNo: 10, sellerCharge: 600, sellerNet: 2800 });
  const move = boxFeeMove(from, [order({ id: "b", orderNo: 11, sellerNet: 2550 })]);
  assert.ok(move);
  assert.deepEqual(move.charges.map((c) => [c.to.id, c.amount, c.netAfter]), [["b", 600, 1950]]);
  assert.equal(
    boxFeeMoveText(move, 4000),
    "返金は ¥4,000 です。出品者の負担（代理配送の費用）¥600 は注文 #11 に移り、その注文の入金額は ¥1,950 になります",
  );
});

test("取り消しで移る料金: 出品者の負担は、入金額の大きい注文から受ける（DB の box_fee_target と同じ。注文の順ではない）", () => {
  const from = order({ id: "a", orderNo: 10, sellerCharge: 600, sellerNet: 2800 });
  const move = boxFeeMove(from, [order({ id: "small", orderNo: 11, sellerNet: 425 }), order({ id: "big", orderNo: 12, sellerNet: 2550 })]);
  assert.equal(move?.to?.id, "big");
  assert.deepEqual(move?.charges.map((c) => [c.to.id, c.amount, c.netAfter]), [["big", 600, 1950]]);
  assert.equal(move?.waived, 0);
});

test("取り消しで移る料金: 1件で受けきれない出品者の負担は、同じ箱のほかの注文へ分ける", () => {
  const from = order({ id: "a", orderNo: 10, shippingFee: 430, sellerCharge: 1030, sellerNet: 2800 });
  const move = boxFeeMove(from, [order({ id: "y10", orderNo: 12, sellerNet: 425 }), order({ id: "y9", orderNo: 11, sellerNet: 510 })]);
  assert.equal(move?.to?.id, "y9");
  assert.equal(move?.shipping, 430);
  assert.deepEqual(move?.charges.map((c) => [c.to.id, c.amount, c.netAfter]), [["y9", 940, 0], ["y10", 90, 335]]);
  assert.deepEqual([move?.clawed, move?.waived], [0, 0]);
});

test("取り消しで移る料金: 同じ箱の残りが完了済みだけなら、出品者の負担は完了した注文の売上から差し引く（その売上まで）", () => {
  const from = order({ id: "a", orderNo: 10, shippingFee: 430, sellerCharge: 1030, sellerNet: 2800 });
  const move = boxFeeMove(from, [order({ id: "b", orderNo: 11, status: "completed", sellerNet: 2550 })]);
  assert.ok(move);
  assert.deepEqual([move.to, move.shipping, move.charges.length, move.clawed, move.waived], [null, 0, 0, 1030, 0]);
  assert.deepEqual(move.claws.map((c) => [c.to.id, c.amount, c.netAfter]), [["b", 1030, 1520]]);
  assert.equal(boxFeeMoveText(move, 4430), "返金は ¥4,430 です。出品者の負担 ¥1,030 は、同じ箱の完了した注文 #11 の売上から差し引きます");
  const small = boxFeeMove(from, [order({ id: "b", orderNo: 11, status: "completed", sellerNet: 425 })]);
  assert.deepEqual([small?.clawed, small?.waived], [425, 605]);
  assert.match(boxFeeMoveText(small!, 4430), /出品者の負担のうち ¥605 は運営が負担します$/);
});

test("取り消しで移る料金: 完了した注文の売上から引く分は、入金額の大きい順に注文ごとに分ける（DB の box_fee_give の 3 段と同じ。5回目の再点検 P2）", () => {
  const from = order({ id: "a", orderNo: 10, sellerCharge: 1030, sellerNet: 2800 });
  const move = boxFeeMove(from, [
    order({ id: "b", orderNo: 11, status: "completed", sellerNet: 600 }),
    order({ id: "c", orderNo: 12, status: "completed", sellerNet: 800 }),
  ]);
  assert.ok(move);
  assert.deepEqual(move.claws.map((c) => [c.to.id, c.amount, c.netAfter]), [["c", 800, 0], ["b", 230, 370]]);
  assert.deepEqual([move.clawed, move.waived], [1030, 0]);
  assert.equal(
    boxFeeMoveText(move, 4000),
    "返金は ¥4,000 です。出品者の負担 ¥800 は、同じ箱の完了した注文 #12 の売上から差し引きます。出品者の負担 ¥230 は、同じ箱の完了した注文 #11 の売上から差し引きます",
  );
  assert.deepEqual(cancelShownOf(move, 4000).claws, [
    { id: "c", order_no: 12, amount: 800 },
    { id: "b", order_no: 11, amount: 230 },
  ]);
});

test("取り消しで移る料金: 続けて取り消すと、引けるのは完了した注文の残りの入金額まで（DB は引いた分を入金額から引いてある）", () => {
  // 1回目で 425 のうち 175 を引いた完了した注文（入金 250）。2回目の負担 425 は 250 まで引き、残りの 175 は運営
  const from = order({ id: "c", orderNo: 12, sellerCharge: 425, sellerNet: 0 });
  const move = boxFeeMove(from, [order({ id: "b", orderNo: 11, status: "completed", sellerCharge: 175, sellerNet: 250 })]);
  assert.deepEqual([move?.to, move?.charges.length, move?.clawed, move?.waived], [null, 0, 250, 175]);
});

test("代理配送料の決まりの一言（規約・ヘルプ・購入の流れ・特商法・商品ページで同じ）", () => {
  assert.match(ANONYMOUS_FEE_PER_BOX, /同じ出品者の商品をまとめて買うときは、1つの箱につき1回/);
  assert.doesNotMatch(ANONYMOUS_FEE_PER_BOX, /¥/);
  assert.match(ANONYMOUS_FEE_PER_BOX_SHORT, /1つの箱につき1回$/);
  assert.doesNotMatch(ANONYMOUS_FEE_PER_BOX_SHORT, /¥/);
});

test("カートに入れたときに出品者の負担と見せた物は、今の区分が出品者の負担でなければ選び直し（3回目の再点検 P1）", () => {
  assert.equal(cartProxyChanged("seller", "seller"), false);
  assert.equal(cartProxyChanged("seller", null), true);
  assert.equal(cartProxyChanged("seller", "buyer"), true);
  // 購入者が選んだ代理配送・直接配送は、出品者が「代理配送で送る」にしても選び直さない（購入者の額は減り、住所も見えない）
  assert.equal(cartProxyChanged("buyer", "seller"), false);
  assert.equal(cartProxyChanged("none", "seller"), false);
  // 前のアプリが入れた行（区分なし）は見ない
  assert.equal(cartProxyChanged(null, null), false);
});

test("出品者の取り消し: 同じ箱の注文の入金額を読めなければ、確認の文を出さずに取り消しを止める（3回目の再点検 P2）", () => {
  const from = order({ id: "a", orderNo: 10, sellerCharge: 600, sellerNet: 2800 });
  const blocked = sellerCancelPlan(from, null, 4000);
  assert.deepEqual(blocked, { note: null, blocked: CANCEL_MONEY_UNREAD, shown: null });
  const ok = sellerCancelPlan(from, [order({ id: "b", orderNo: 11, sellerNet: 2550 })], 4000);
  assert.equal(ok.blocked, null);
  assert.match(ok.note ?? "", /出品者の負担（代理配送の費用）¥600 は注文 #11 に移り、その注文の入金額は ¥1,950 になります/);
  // 料金の移らない注文は、確認の文なし（全額を返金）
  assert.deepEqual(sellerCancelPlan(order({ id: "c", orderNo: 12 }), [], 4000), { note: null, blocked: null, shown: cancelShownOf(null, 4000) });
});

test("出品者の取り消し: 確認で見せた額（移る額・引く額・運営の負担・返金）をまとめ、DB で今の額と照らす（4回目の再点検 P1）", () => {
  // 料金の移らない注文は、全部 0 と全額の返金
  const none = { to: null, charges: [], claws: [] };
  assert.deepEqual(cancelShownOf(null, 500), { shipping: 0, anonymous: 0, seller_charge: 0, clawed: 0, waived: 0, refund: 500, ...none });
  const from = order({ id: "a", orderNo: 10, anonymousFee: 600, shippingFee: 860, shippingFeeOperator: 430 });
  const move = boxFeeMove(from, [order({ id: "b", orderNo: 11 })]);
  assert.deepEqual(cancelShownOf(move, 3000 + 600 + 860), {
    shipping: 860, anonymous: 600, seller_charge: 0, clawed: 0, waived: 0, refund: 3000,
    to: { id: "b", order_no: 11 }, charges: [], claws: [],
  });
  // 負担を受ける注文が取引中と完了の両方なら、移す額と引く額を分ける（DB 26 の Y05 の1回目）
  const y05 = boxFeeMove(order({ id: "a", orderNo: 10, sellerCharge: 600, sellerNet: 2800 }), [
    order({ id: "c", orderNo: 12, sellerNet: 425 }),
    order({ id: "b", orderNo: 11, status: "completed", sellerNet: 425 }),
  ]);
  // 送料・代理配送料を移さないときは、移す先を出さない（出品者の負担の行き先は charges に注文ごとに出す）
  assert.deepEqual(cancelShownOf(y05, 4000), {
    shipping: 0, anonymous: 0, seller_charge: 425, clawed: 175, waived: 0, refund: 4000,
    to: null, charges: [{ id: "c", order_no: 12, amount: 425 }], claws: [{ id: "b", order_no: 11, amount: 175 }],
  });
  // 確認の文（DB が返した今の額から作る。再確認のとき。注文番号つき）
  assert.equal(
    cancelShownText({ shipping: 0, anonymous: 0, seller_charge: 0, clawed: 250, waived: 175, refund: 500, to: null, charges: [], claws: [{ id: "b", order_no: 11, amount: 250 }] }),
    "返金は ¥500 です。出品者の負担 ¥250 は、同じ箱の完了した注文 #11 の売上から差し引きます。出品者の負担のうち ¥175 は運営が負担します",
  );
  assert.equal(
    cancelShownText({
      shipping: 860, anonymous: 600, seller_charge: 425, clawed: 0, waived: 0, refund: 3000,
      to: { id: "b", order_no: 11 }, charges: [{ id: "c", order_no: 12, amount: 425 }], claws: [],
    }),
    "送料 ¥860・代理配送料 ¥600 は同じ箱の注文 #11 へ移し、返金は ¥3,000 です。出品者の負担（代理配送の費用）¥425 は注文 #12 に移ります",
  );
  // 受け取る形を確かめる（画面から来た物・DB の detail）。足りない・負・小数・文字・空の id・0 の額は断る
  const ok = { shipping: 0, anonymous: 0, seller_charge: 0, clawed: 250, waived: 175, refund: 500, to: null, charges: [], claws: [{ id: "b", order_no: 11, amount: 250 }] };
  assert.deepEqual(parseCancelShown(ok), ok);
  assert.deepEqual(parseCancelShown({ ...ok, to: { id: "b", order_no: 11, extra: 1 } })?.to, { id: "b", order_no: 11 });
  const zero = { shipping: 0, anonymous: 0, seller_charge: 0, clawed: 0, waived: 0, refund: 0 };
  for (const bad of [null, "x", [], { shipping: 0 }, { ...zero, shipping: -1 }, { ...zero, shipping: "0" }, { ...zero, shipping: 0.5 },
    { ...zero, to: { id: "", order_no: 1 } }, { ...zero, to: "b" }, { ...zero, charges: "x" },
    { ...zero, charges: [{ id: "c", order_no: 12, amount: 0 }] }, { ...zero, claws: [{ id: "c", order_no: 12 }] },
    { ...zero, claws: Array.from({ length: 101 }, (_, i) => ({ id: `o${i}`, order_no: i, amount: 1 })) }]) {
    assert.equal(parseCancelShown(bad), null, JSON.stringify(bad));
  }
  // sellerCancelPlan も見せた額を返す（止めたときは null）
  assert.deepEqual(sellerCancelPlan(order({ id: "c", orderNo: 12 }), [], 500).shown, cancelShownOf(null, 500));
  assert.equal(sellerCancelPlan(order({ id: "c", orderNo: 12 }), null, 500).shown, null);
});

test("出品者の取り消し: 3件の箱で別のタブから1件を取り消すと、合計が同じでも出品者の負担の移し先が変わったと分かる（5回目の再点検 P2）", () => {
  const a = order({ id: "a", orderNo: 10, sellerCharge: 600, sellerNet: 2800 });
  const b = order({ id: "b", orderNo: 11, sellerNet: 2550 });
  const c = order({ id: "c", orderNo: 12, sellerNet: 2000 });
  const before = cancelShownOf(boxFeeMove(a, [b, c]), 4000);
  const after = cancelShownOf(boxFeeMove(a, [{ ...b, status: "cancelled" }, c]), 4000);
  assert.equal(before.seller_charge, after.seller_charge);
  assert.deepEqual(before.charges, [{ id: "b", order_no: 11, amount: 600 }]);
  assert.deepEqual(after.charges, [{ id: "c", order_no: 12, amount: 600 }]);
  assert.notDeepEqual(before, after);
  assert.match(cancelShownText(after), /¥600 は注文 #12 に移ります/);
});

test("出品者の取り消し: 移す先も完了した注文も無い出品者の負担は、運営が負担すると見せる（DB の box_fee_give と同じ）", () => {
  const move = boxFeeMove(order({ id: "a", orderNo: 10, sellerCharge: 600, sellerNet: 2800 }), []);
  assert.deepEqual(cancelShownOf(move, 4000), { shipping: 0, anonymous: 0, seller_charge: 0, clawed: 0, waived: 600, refund: 4000, to: null, charges: [], claws: [] });
  assert.equal(boxFeeMoveText(move!, 4000), "返金は ¥4,000 です。出品者の負担のうち ¥600 は運営が負担します");
});

test("出品者の取り消し: 送料が運営の受け取りの注文（前の設定）では、移した送料を入金額に足さない（DB の order_money と同じ）", () => {
  const from = order({ id: "a", orderNo: 10, shippingFee: 430, sellerCharge: 600, sellerNet: 2800 });
  const seller = boxFeeMove(from, [order({ id: "b", orderNo: 11, sellerNet: 300 })]);
  assert.deepEqual(seller?.charges.map((c) => [c.amount, c.netAfter]), [[600, 130]]);
  const operator = boxFeeMove(from, [order({ id: "b", orderNo: 11, sellerNet: 300, shippingFeeTo: "operator" })]);
  assert.deepEqual(operator?.charges.map((c) => [c.amount, c.netAfter]), [[300, 0]]);
  assert.equal(operator?.waived, 300);
});

// 「代理配送で送る」（出品者の負担）の出品が、率か代理配送料が変わって入金額が 0 円を下回るときの文（6回目の再点検 P2）。
// どの商品かが分かるように名前を入れる。長い名前は切る
test("出品者の負担の代理配送で買えない物の文は、商品の名前を入れてカートから外すように書く", () => {
  assert.match(PROXY_NET_TEXT, /今は購入できません/);
  assert.match(PROXY_NET_TEXT, /代理配送/);
  const t = proxyNetText("試験の代理配送の品");
  assert.match(t, /^「試験の代理配送の品」は、今は購入できません/);
  assert.match(t, /カートから外してください/);
  assert.match(proxyNetText(null), /^この商品は、今は購入できません/);
  assert.match(proxyNetText("   "), /^この商品は、今は購入できません/);
  const long = proxyNetText("あ".repeat(100));
  assert.ok(long.includes("あ".repeat(40) + "…"), long);
  assert.ok(!long.includes("あ".repeat(41)), long);
});

// 郵便局留めの注意: 保管期限を過ぎたときに戻る先は、直接配送は出品者・代理配送は運営（6回目の再点検 P2）
test("郵便局留めの注意は、戻る先を直接配送と代理配送で分けて書く", () => {
  const last = POST_OFFICE_NOTES.find((t) => /保管期限/.test(t)) ?? "";
  assert.match(last, /出品者へ戻ります/);
  assert.match(last, /代理配送/);
  assert.match(last, /運営へ戻ります/);
});

// 郵便局留めの氏名・電話の欄: 代理配送の箱では出品者に見えない（運営が転送する）（6回目の再点検 P2）
test("郵便局留めの氏名・電話の欄の一言は、代理配送かどうかで替える", () => {
  const none = postOfficeFieldHints("none");
  assert.match(none.name, /出品者の伝票に載ります/);
  assert.match(none.phone, /出品者の伝票に載ります/);
  const all = postOfficeFieldHints("all");
  assert.doesNotMatch(all.name, /出品者の伝票に載ります/);
  assert.match(all.name, /出品者には見えません（運営が転送します）/);
  assert.match(all.phone, /出品者には見えません（運営が転送します）/);
  const some = postOfficeFieldHints("some");
  assert.match(some.name, /直接配送の物は出品者の伝票に載ります/);
  assert.match(some.name, /代理配送の物は出品者には見えません（運営が転送します）/);
  for (const h of [none, all, some]) assert.match(h.name, /本人確認書類と同じ氏名/);
});

// 運営の設定（代理配送料）を読めないときは、前の既定の額を出さない（6回目の再点検 P2）
test("代理配送料を読めないときは額を出さず、送料の文も額なしにする", () => {
  assert.equal(proxyFeeYen(600), "¥600");
  assert.equal(proxyFeeYen(0), "¥0");
  assert.equal(proxyFeeYen(null), "所定の額");
  assert.doesNotMatch(proxyFeeYen(null), /¥/);
  assert.doesNotMatch(shippingChargeText(null), new RegExp(`${PROXY_FEE_NAME}（¥`));
  assert.match(shippingChargeText(600), new RegExp(`${PROXY_FEE_NAME}（¥600）`));
  assert.match(PROXY_FEE_UNREAD, /読み込めませんでした/);
});

// 取り消しで出品者の負担を移す決まりの文（規約・ヘルプの1か所）。作りは、取引中の注文へ移せる分を移し、移しきれない分を
// 完了した注文の売上から引き、売上を超える分は運営が持つ（DB 26 の Y05c。7回目の再点検 P2）
test("取り消しで出品者の負担を移す文は、移しきれない分と、売上を超える分の扱いを書く", () => {
  assert.match(PROXY_CANCEL_RULE, /同じ箱の取引中の注文へ移します/);
  assert.match(PROXY_CANCEL_RULE, /移しきれない分は、完了した注文の売上から引き/);
  assert.match(PROXY_CANCEL_RULE, /売上を超える分は運営が負担します/);
  assert.doesNotMatch(PROXY_CANCEL_RULE, /移す先が無いとき/);
});
