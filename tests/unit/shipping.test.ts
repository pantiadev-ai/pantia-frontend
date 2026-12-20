/* 配送方法と郵便局留め（lib/shipping.ts）。送料は DB の public.ship_method_fee と同じ値か（supabase/tests/22・postcheck 37） */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  normalizePostOffice,
  postOfficeLabel,
  SHIP_METHODS,
  autoCompleteDaysFor,
  POST_OFFICE_AUTO_COMPLETE_DAYS,
  shipAllowed,
  shipBlockReason,
  shipMethodOf,
  shipMethodsFor,
  shipFeeText,
  shippingChargeText,
  ANONYMOUS_FEE_PER_BOX,
  ANONYMOUS_FEE_PER_BOX_SHORT,
  boxedTotal,
  boxFeeMove,
  boxFeeMoveText,
  chargeByBox,
  shipBoxKey,
  type BoxOrder,
} from "../../lib/shipping.ts";

test("配送方法は先方の5つで、送料は DB と同じ（着払いは ¥0）", () => {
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

test("名前は先方の文のとおり（条件のかっこ書きつき）", () => {
  assert.deepEqual(
    SHIP_METHODS.map((m) => m.label),
    [
      "日本郵便 送料着払いゆうパック",
      "日本郵便 レターパックプラス（4kg以内）",
      "日本郵便 レターパックライト（厚さ3cm以内・4kg以内）",
      "ヤマト［送料着払い］ヤマト宅急便",
      "ヤマト［送料着払い］クール ヤマト宅急便",
    ],
  );
});

const PLAIN = { anonymous: false, cool: false };
const values = (ms: { value: string }[]) => ms.map((m) => m.value);

test("郵便局留めで選べるのはレターパックの2つだけ。自宅などはクール便を除く4つ", () => {
  assert.deepEqual(values(shipMethodsFor("post_office", PLAIN)), ["letterpack_plus", "letterpack_light"]);
  assert.deepEqual(values(shipMethodsFor("home", PLAIN)), ["yupack_cod", "letterpack_plus", "letterpack_light", "yamato_cod"]);
});

test("クール便の商品が入った箱は、クール ヤマト宅急便だけ（DB の ship_method_allowed と同じ）", () => {
  assert.deepEqual(values(shipMethodsFor("home", { anonymous: false, cool: true })), ["yamato_cool_cod"]);
});

test("クール便の商品は、匿名配送とも郵便局留めとも一緒に選べない。理由を出す", () => {
  assert.deepEqual(values(shipMethodsFor("post_office", { anonymous: false, cool: true })), []);
  assert.deepEqual(values(shipMethodsFor("home", { anonymous: true, cool: true })), []);
  assert.match(shipBlockReason("post_office", { anonymous: false, cool: true }) ?? "", /郵便局留め/);
  assert.match(shipBlockReason("home", { anonymous: true, cool: true }) ?? "", /匿名配送/);
  assert.equal(shipBlockReason("home", { anonymous: false, cool: true }), null);
  assert.equal(shipBlockReason("home", PLAIN), null);
});

test("匿名配送の箱は着払いを出さない（レターパックの2つだけ）", () => {
  assert.deepEqual(values(shipMethodsFor("home", { anonymous: true, cool: false })), ["letterpack_plus", "letterpack_light"]);
  assert.deepEqual(values(shipMethodsFor("post_office", { anonymous: true, cool: false })), ["letterpack_plus", "letterpack_light"]);
});

test("選べるかを1つずつ確かめる", () => {
  assert.equal(shipAllowed("letterpack_plus", "home", { anonymous: true, cool: false }), true);
  assert.equal(shipAllowed("yupack_cod", "home", { anonymous: true, cool: false }), false);
  assert.equal(shipAllowed("yupack_cod", "post_office", PLAIN), false);
  assert.equal(shipAllowed("yamato_cool_cod", "home", PLAIN), false);
  assert.equal(shipAllowed("letterpack_plus", "home", { anonymous: false, cool: true }), false);
  assert.equal(shipAllowed("yamato_cod", "post_office", PLAIN), false);
  assert.equal(shipAllowed("sagawa", "home", PLAIN), false);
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

test("送料の書き方: 着払いは「受け取りのときに払う」、レターパックは額", () => {
  assert.equal(shipFeeText(shipMethodOf("yupack_cod")!), "¥0（受け取りのときに送料を払う）");
  assert.equal(shipFeeText(shipMethodOf("letterpack_plus")!), "¥600");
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

test("規約・表記の送料の文に、レターパックの額と着払いの扱いが入る", () => {
  const t = shippingChargeText();
  assert.match(t, /レターパックプラス ¥600/);
  assert.match(t, /レターパックライト ¥430/);
  assert.match(t, /着払い/);
  assert.match(t, /同じ出品者の商品は、まとめて1回/);
  assert.match(t, /匿名配送/);
});

/* 匿名配送の料金は箱に1回（0032。社長の答え 2026-12-20「箱に1回（推奨）」）。DB の create_checkout と同じ付け方 */
const line = (sellerId: string, anonymous: boolean, total = 3000, anonymousFee = anonymous ? 900 : 0) => ({
  sellerId,
  anonymous,
  anonymousFee,
  total: total + anonymousFee,
});

test("箱の鍵は DB と同じ（出品者:匿名配送か）", () => {
  assert.equal(shipBoxKey("s1", true), "s1:true");
  assert.equal(shipBoxKey(null, false), ":false");
});

test("同じ出品者の2点を匿名配送で買うと、匿名配送の料金は1回（箱の最初の物にだけ付く）", () => {
  const lines = [line("s1", true), line("s1", true)];
  assert.deepEqual(chargeByBox(lines), [
    { anonymousFee: 900, total: 3900 },
    { anonymousFee: 0, total: 3000 },
  ]);
  assert.equal(boxedTotal(lines), 2 * 3000 + 900);
});

test("別の出品者の匿名配送はそれぞれ1回。匿名配送でない物と、同じ出品者の匿名配送でない箱には付かない", () => {
  const lines = [line("s1", true), line("s2", true), line("s1", false), line("s1", true, 5000)];
  assert.deepEqual(
    chargeByBox(lines).map((c) => c.anonymousFee),
    [900, 900, 0, 0],
  );
  assert.equal(boxedTotal(lines), 3000 + 3000 + 3000 + 5000 + 2 * 900);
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
  ...o,
});

test("取り消しで移る料金: 同じ箱の取引中の最初の注文へ、送料と匿名配送の料金を移す（DB の box_fee_target・box_fee_give と同じ）", () => {
  const from = order({ id: "a", orderNo: 10, anonymousFee: 900, shippingFee: 600 });
  const move = boxFeeMove(from, [
    order({ id: "c", orderNo: 12 }),
    order({ id: "x", orderNo: 9, status: "cancelled" }),
    order({ id: "b", orderNo: 11 }),
  ]);
  assert.equal(move?.to.id, "b");
  assert.equal(move?.shipping, 600);
  assert.equal(move?.anonymous, 900);
  assert.equal(
    boxFeeMoveText(move!, 3000),
    "送料 ¥600・匿名配送の料金 ¥900 は同じ箱の注文 #11 へ移し、返金は ¥3,000 です",
  );
});

test("取り消しで移る料金: 残りが無い・全部完了・料金が無いなら移さない（取り消した注文と一緒に返金）", () => {
  const from = order({ id: "a", orderNo: 10, anonymousFee: 900, shippingFee: 600 });
  assert.equal(boxFeeMove(from, []), null);
  assert.equal(boxFeeMove(from, [order({ id: "b", orderNo: 11, status: "completed" })]), null);
  assert.equal(boxFeeMove(from, [order({ id: "b", orderNo: 11, status: "pending" })]), null);
  assert.equal(boxFeeMove(order({ id: "b", orderNo: 11 }), [from]), null);
});

test("取り消しで移る料金: 移す先にもう匿名配送の料金があれば（0032 より前の箱）、送料だけ移す", () => {
  const from = order({ id: "a", orderNo: 10, anonymousFee: 900, shippingFee: 600 });
  const move = boxFeeMove(from, [order({ id: "b", orderNo: 11, anonymousFee: 900 })]);
  assert.deepEqual([move?.to.id, move?.shipping, move?.anonymous], ["b", 600, 0]);
  assert.equal(boxFeeMoveText(move!, 3900), "送料 ¥600 は同じ箱の注文 #11 へ移し、返金は ¥3,900 です");
  // 送料の無い前の決まりの注文は、匿名配送の料金だけで移す先を探さない
  assert.equal(boxFeeMove(order({ id: "b", orderNo: 11, anonymousFee: 900 }), [order({ id: "a", orderNo: 10, anonymousFee: 900 })]), null);
});

test("取り消しで移る料金: 送料の無い箱でも、匿名配送の料金は移す", () => {
  const move = boxFeeMove(order({ id: "a", orderNo: 10, anonymousFee: 900 }), [order({ id: "b", orderNo: 11 })]);
  assert.deepEqual([move?.to.id, move?.shipping, move?.anonymous], ["b", 0, 900]);
  assert.equal(boxFeeMoveText(move!, 3000), "匿名配送の料金 ¥900 は同じ箱の注文 #11 へ移し、返金は ¥3,000 です");
});

test("匿名配送の料金の決まりの一言（規約・ヘルプ・購入の流れ・特商法・商品ページで同じ）", () => {
  assert.match(ANONYMOUS_FEE_PER_BOX, /同じ出品者の商品をまとめて買うときは、1つの箱につき1回/);
  assert.doesNotMatch(ANONYMOUS_FEE_PER_BOX, /¥/);
  assert.match(ANONYMOUS_FEE_PER_BOX_SHORT, /1つの箱につき1回$/);
  assert.doesNotMatch(ANONYMOUS_FEE_PER_BOX_SHORT, /¥/);
});
