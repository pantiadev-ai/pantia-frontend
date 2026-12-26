/* 出品の入力の確かめ方（lib/listing-input.ts）。ふつうの出品（saveListing）とキャラの出品（管理画面）が同じ部品を使う */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  INCOMPLETE,
  ListingSchema,
  isComplete,
  listingRow,
  listingRowError,
  proxyMinListingPrice,
  proxyPriceError,
  type ParsedListing,
} from "../../lib/listing-input.ts";
import { proxyPriceOk } from "../../lib/price-estimate.ts";

const OWNER = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const IMG1 = `${OWNER}/33333333-3333-4333-8333-333333333333.webp`;
const IMG2 = `${OWNER}/44444444-4444-4444-8444-444444444444.webp`;

function input(extra: Partial<ParsedListing> = {}): ParsedListing {
  return {
    title: "白のショーツ",
    description: "説明です",
    category: "panty",
    worn_days: 2,
    material: "cotton",
    color: "white",
    size: "M",
    price: 3000,
    stock_mode: "single",
    opt_photo: true,
    opt_letter: false,
    opt_ziplock: false,
    opt_card: false,
    opt_video: false,
    opt_extend: false,
    max_worn_days: null,
    request_only: false,
    same_day: true,
    anonymous_ok: false,
    anonymous_only: false,
    pre_message_ok: true,
    followers_only: false,
    ship_estimate: "same_next",
    ng_note: "",
    paid_options: [],
    image_paths: [IMG1],
    ...extra,
  };
}

const PHOTO_AGAIN = "写真をもう一度選び直してください。";

test("ふつうの入力は通る（誤りなし）", () => {
  assert.equal(listingRowError(input(), OWNER), null);
});

test("他人のフォルダの写真は断る", () => {
  const d = input({ image_paths: [`${OTHER}/33333333-3333-4333-8333-333333333333.webp`] });
  assert.equal(listingRowError(d, OWNER), PHOTO_AGAIN);
});

test("同じ写真が2つあれば断る", () => {
  assert.equal(listingRowError(input({ image_paths: [IMG1, IMG1] }), OWNER), PHOTO_AGAIN);
  assert.equal(listingRowError(input({ image_paths: [IMG1, IMG2] }), OWNER), null);
});

test("延長ありで、最大の日数が着用日数より短ければ断る", () => {
  const d = input({ opt_extend: true, worn_days: 3, max_worn_days: 2 });
  assert.equal(listingRowError(d, OWNER), "延長できる最大の日数は、着用日数と同じか、それより長くしてください。");
  assert.equal(listingRowError(input({ opt_extend: true, worn_days: 3, max_worn_days: 3 }), OWNER), null);
});

test("延長なしなら、最大の日数が短くても見ない（行では null にする）", () => {
  const d = input({ opt_extend: false, worn_days: 3, max_worn_days: 2 });
  assert.equal(listingRowError(d, OWNER), null);
  assert.equal(listingRow(d).max_worn_days, null);
  assert.equal(listingRow(input({ opt_extend: true, worn_days: 2, max_worn_days: 4 })).max_worn_days, 4);
});

test("有料オプションの誤りは、その文をそのまま返す", () => {
  const d = input({ paid_options: [{ id: "a1", name: "着用写真集", price: 99 }] });
  const msg = listingRowError(d, OWNER);
  assert.equal(typeof msg, "string");
  assert.notEqual(msg, PHOTO_AGAIN);
});

test("行はちょうど27列で、名義と状態を含まない", () => {
  const keys = Object.keys(listingRow(input()));
  assert.equal(keys.length, 27);
  assert.ok(!keys.includes("seller_id"));
  assert.ok(!keys.includes("status"));
});

test("知らない key が入った入力は通さない（strict）", () => {
  assert.equal(ListingSchema.safeParse({ ...input(), seller_id: OTHER }).success, false);
  assert.equal(ListingSchema.safeParse(input()).success, true);
});

test("公開に要る項目がそろっているか", () => {
  assert.equal(isComplete(input()), true);
  assert.equal(isComplete(input({ description: "" })), false);
  assert.equal(isComplete(input({ image_paths: [] })), false);
  assert.match(INCOMPLETE, /写真（1〜5枚）/);
});

// 配送仕様書 2026-12-21: クール便はやめる。代理配送は「購入者の希望に合わせる」と「代理配送で送る（費用は出品者の負担）」の2択
test("クール便は受けず、行ではいつも false。「代理配送で送る」はそのまま行に入る", () => {
  assert.equal(ListingSchema.safeParse({ ...input(), cool_shipping: true }).success, false);
  assert.equal(listingRow(input()).cool_shipping, false);
  assert.equal(listingRow(input({ anonymous_only: true })).anonymous_only, true);
  assert.equal(listingRow(input()).anonymous_only, false);
});

test("前の匿名配送の印（anonymous_ok）は、受けた値をそのまま書き戻す（古い値を書き換えない）", () => {
  assert.equal(listingRow(input({ anonymous_ok: true })).anonymous_ok, true);
  assert.equal(listingRow(input({ anonymous_ok: false })).anonymous_ok, false);
});

test("「代理配送で送る」で受け取り額が 0 円を下回る価格は、理由と、選べるいちばん安い価格（100円単位）を返す", () => {
  // 個人 15%・代理配送料 ¥600: 700 − 105 − 600 = −5 で足りない。800 − 120 − 600 = 80 で足りる
  const low = proxyPriceError({ anonymous_only: true, price: 700 }, 0.15, 600);
  assert.equal(
    low,
    "「代理配送で送る（費用は出品者の負担）」にすると、代理配送料（¥600）を引いた受け取り額が 0 円を下回ります。" +
      "販売価格を ¥800 以上にするか、「購入者の希望に合わせる」にしてください。",
  );
  assert.equal(proxyPriceError({ anonymous_only: true, price: 800 }, 0.15, 600), null);
  // 「購入者の希望に合わせる」・価格なし（下書き）は見ない
  assert.equal(proxyPriceError({ anonymous_only: false, price: 500 }, 0.15, 600), null);
  assert.equal(proxyPriceError({ anonymous_only: true, price: null }, 0.15, 600), null);
  // 店舗 10%: 700 − 70 − 600 = 30 で足りる
  assert.equal(proxyPriceError({ anonymous_only: true, price: 700 }, 0.1, 600), null);
});

test("「代理配送で送る」のいちばん安い価格は、DB と同じ式で足り、100円下げると足りない（¥500 より下にはしない）", () => {
  for (const rate of [0, 0.1, 0.15, 0.2, 0.333]) {
    for (const fee of [0, 300, 600, 1000, 2500]) {
      const min = proxyMinListingPrice(rate, fee);
      assert.ok(min >= 500 && min % 100 === 0, `${rate} ${fee}`);
      assert.ok(proxyPriceOk(min, rate, fee), `${rate} ${fee}`);
      if (min > 500) assert.ok(!proxyPriceOk(min - 100, rate, fee), `${rate} ${fee}`);
    }
  }
  assert.equal(proxyMinListingPrice(0.15, 600), 800);
  assert.equal(proxyMinListingPrice(0.1, 600), 700);
  assert.equal(proxyMinListingPrice(0.15, 0), 500);
});

test("画像・動画は着用日数なしで出品でき、物の欄（素材・サイズ・写真のオプション・即日・代理配送）は落ちる", () => {
  const f = ListingSchema.parse(input({ category: "media", worn_days: null, anonymous_only: true }));
  assert.equal(isComplete(f), true);
  assert.equal(f.worn_days, null);
  assert.equal(f.material, null);
  assert.equal(f.size, null);
  assert.equal(f.opt_photo, false);
  assert.equal(f.same_day, false);
  assert.equal(f.anonymous_only, false);
});

test("ほかのカテゴリは、着用日数が無いと出品できない", () => {
  assert.equal(isComplete(ListingSchema.parse(input({ worn_days: null }))), false);
});
