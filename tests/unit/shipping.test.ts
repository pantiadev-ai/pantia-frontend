/* 配送方法と郵便局留め（lib/shipping.ts）。送料は DB の public.ship_method_fee と同じ値か（supabase/tests/22・postcheck 37） */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  normalizePostOffice,
  postOfficeLabel,
  SHIP_METHODS,
  shipMethodOf,
  shipMethodsFor,
  shipFeeText,
  shippingChargeText,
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

test("郵便局留めで選べるのは日本郵便の3つだけ。自宅などは5つ全部", () => {
  assert.deepEqual(
    shipMethodsFor("post_office").map((m) => m.value),
    ["yupack_cod", "letterpack_plus", "letterpack_light"],
  );
  assert.equal(shipMethodsFor("home").length, 5);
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
});
