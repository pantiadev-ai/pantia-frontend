/* 購入の手続きの入力の確かめ方（lib/checkout-input.ts）。
   誤りの文は、最初に違う欄を名指しする。全角の数字・ハイフンで入れても通る。 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { cartProxyChoice, parsePlaceInput } from "../../lib/checkout-input.ts";

const ID = "11111111-1111-4111-8111-111111111111";
const ID2 = "22222222-2222-4222-8222-222222222222";
const ADDRESS = {
  name: "山田 花子",
  postal: "981-1104",
  prefecture: "宮城県",
  address1: "仙台市太白区中田町1-2-3",
  address2: "",
  phone: "090-1234-5678",
};

function input(address: Record<string, unknown>, rest: Record<string, unknown> = {}) {
  // 画面に出した箱の送料は、買う物ごとに付ける（rest で買う物を替えたら、その物の分）
  const ids = Array.isArray(rest.listingIds) ? (rest.listingIds as string[]) : [ID];
  return {
    listingIds: [ID],
    method: "transfer",
    ships: { [ID]: "letterpack_light" },
    shipFees: Object.fromEntries(ids.map((id) => [id, 0])),
    proxies: Object.fromEntries(ids.map((id) => [id, "none"])),
    shownTotal: 1000,
    address: { ...ADDRESS, ...address },
    ...rest,
  };
}

function okOf(r: ReturnType<typeof parsePlaceInput>) {
  if (!r.ok) assert.fail(`通るはずが「${r.message}」で止まった`);
  return r.data;
}

function messageOf(r: ReturnType<typeof parsePlaceInput>): string {
  if (r.ok) assert.fail("止まるはずが通った");
  return r.message;
}

test("全角の数字・ハイフンの郵便番号と電話番号も通り、半角の形にそろう", () => {
  const d = okOf(parsePlaceInput(input({ postal: "９８１－１１０４", phone: "０９０ー１２３４ー５６７８" })));
  assert.equal(d.address!.postal, "981-1104");
  assert.equal(d.address!.phone, "09012345678");
});

test("ハイフンなしの7桁は 123-4567 の形にそろう", () => {
  assert.equal(okOf(parsePlaceInput(input({ postal: "9811104" }))).address!.postal, "981-1104");
});

test("前の決まりで通っていた電話番号の書き方（点・空白で区切る）は、そのまま通る", () => {
  assert.equal(okOf(parsePlaceInput(input({ phone: "090.1234.5678" }))).address!.phone, "09012345678");
  assert.equal(okOf(parsePlaceInput(input({ phone: "03 1234 5678" }))).address!.phone, "0312345678");
});

test("郵便番号が6桁なら、郵便番号の欄だと分かる文を返す", () => {
  assert.equal(messageOf(parsePlaceInput(input({ postal: "981-110" }))), "郵便番号は7桁の数字で入れてください。");
});

test("電話番号の形が違えば、電話番号の欄だと分かる文を返す", () => {
  assert.equal(messageOf(parsePlaceInput(input({ phone: "090-1234" }))), "電話番号は 0 から始まる10〜11桁で入れてください。");
});

test("お名前・都道府県・市区町村・番地・建物名の誤りも、その欄の名前で返す", () => {
  assert.equal(messageOf(parsePlaceInput(input({ name: "  " }))), "お名前を入れてください（30字まで）。");
  assert.equal(messageOf(parsePlaceInput(input({ prefecture: "" }))), "都道府県を選んでください。");
  assert.equal(messageOf(parsePlaceInput(input({ address1: "" }))), "市区町村・番地を入れてください（100字まで）。");
  assert.equal(messageOf(parsePlaceInput(input({ address2: "あ".repeat(101) }))), "建物名・部屋番号は100字までで入れてください。");
});

test("違う欄が2つ以上あれば、画面の上の欄の文を1つだけ返す", () => {
  assert.equal(messageOf(parsePlaceInput(input({ postal: "981-110", phone: "1" }))), "郵便番号は7桁の数字で入れてください。");
  const empty = { name: "", postal: "", prefecture: "", address1: "", address2: "", phone: "" };
  assert.equal(messageOf(parsePlaceInput(input(empty))), "お名前を入れてください（30字まで）。");
});

test("お届け先でない誤りは、カートと支払い方法の文を返す", () => {
  assert.equal(messageOf(parsePlaceInput(input({}, { method: "cash" }))), "カートの中身と支払い方法を確かめてください。");
  assert.equal(messageOf(parsePlaceInput(input({}, { listingIds: [] }))), "カートの中身と支払い方法を確かめてください。");
});

test("お届け先に知らない欄が混ざっていたら、お届け先の文を返す", () => {
  assert.equal(messageOf(parsePlaceInput(input({ extra: "x" }))), "お届け先を確かめてください。");
});

// 郵便局留めと配送方法（2026-12-20 先方の依頼）---------------------------------------------
const POST_OFFICE = {
  delivery: "post_office",
  postOffice: "試験郵便局",
  name: "試験 花子",
  postal: "160-0023",
  prefecture: "東京都",
  address1: "新宿区試験町9-9-9",
  phone: "",
};

function poInput(address: Record<string, unknown> = {}, rest: Record<string, unknown> = {}) {
  const ids = Array.isArray(rest.listingIds) ? (rest.listingIds as string[]) : [ID];
  return {
    listingIds: [ID],
    method: "transfer",
    ships: { [ID]: "letterpack_light" },
    shipFees: { [ID]: 430 },
    proxies: Object.fromEntries(ids.map((id) => [id, "none"])),
    shownTotal: 1430,
    address: { ...POST_OFFICE, ...address },
    ...rest,
  };
}

test("配送方法は必須。知らない値・選べなくなった値（レターパックプラス・ヤマト）は配送方法の欄だと分かる文を返す", () => {
  const noShip: Record<string, unknown> = input({});
  delete noShip.ships;
  assert.equal(messageOf(parsePlaceInput(noShip)), "配送方法を選んでください。");
  assert.equal(messageOf(parsePlaceInput(input({}, { ships: { [ID]: "sagawa" } }))), "配送方法を選んでください。");
  assert.equal(messageOf(parsePlaceInput(input({}, { ships: { [ID]: "" } }))), "配送方法を選んでください。");
  for (const ship of ["letterpack_plus", "yamato_cod", "yamato_cool_cod"]) {
    assert.equal(messageOf(parsePlaceInput(input({}, { ships: { [ID]: ship } }))), "配送方法を選んでください。");
  }
});

test("画面に出した箱の送料（shipFees）も買う物ごとに必須。0 以上の整数だけ", () => {
  assert.equal(messageOf(parsePlaceInput(input({}, { shipFees: {} }))), "配送方法を選んでください。");
  assert.equal(messageOf(parsePlaceInput(input({}, { shipFees: { [ID]: -1 } }))), "配送方法を選んでください。");
  assert.equal(messageOf(parsePlaceInput(input({}, { shipFees: { [ID]: 1.5 } }))), "配送方法を選んでください。");
  assert.equal(okOf(parsePlaceInput(input({}, { shipFees: { [ID]: 860 } }))).shipFees[ID], 860);
});

test("配送方法は買う物ごと。1つでも欠けたら配送方法の文を返す", () => {
  const two = { listingIds: [ID, ID2] };
  assert.equal(messageOf(parsePlaceInput(input({}, { ...two, ships: { [ID]: "letterpack_light" } }))), "配送方法を選んでください。");
  const d = okOf(parsePlaceInput(input({}, { ...two, ships: { [ID]: "letterpack_light", [ID2]: "yupack_cod" } })));
  assert.deepEqual(d.ships, { [ID]: "letterpack_light", [ID2]: "yupack_cod" });
});

test("画面に出した箱の区分（proxies）は買う物ごとに必須。知らない値・欠け・買わない物は止める", () => {
  const reload = "画面を読み込み直して、配送の内容と金額を確かめてから注文してください。";
  const noProxies: Record<string, unknown> = input({});
  delete noProxies.proxies;
  assert.equal(messageOf(parsePlaceInput(noProxies)), reload);
  assert.equal(messageOf(parsePlaceInput(input({}, { proxies: {} }))), reload);
  assert.equal(messageOf(parsePlaceInput(input({}, { proxies: { [ID]: "anonymous" } }))), reload);
  assert.equal(
    messageOf(parsePlaceInput(input({}, { proxies: { [ID]: "none", [ID2]: "buyer" } }))),
    "カートの中身と支払い方法を確かめてください。",
  );
  for (const p of ["none", "buyer", "seller"]) {
    assert.equal(okOf(parsePlaceInput(input({}, { proxies: { [ID]: p } }))).proxies[ID], p);
  }
});

test("画面に出したお支払い合計（shownTotal）は必須。0 以上の整数だけ", () => {
  const reload = "画面を読み込み直して、配送の内容と金額を確かめてから注文してください。";
  const noTotal: Record<string, unknown> = input({});
  delete noTotal.shownTotal;
  assert.equal(messageOf(parsePlaceInput(noTotal)), reload);
  assert.equal(messageOf(parsePlaceInput(input({}, { shownTotal: -1 }))), reload);
  assert.equal(messageOf(parsePlaceInput(input({}, { shownTotal: 1.5 }))), reload);
  assert.equal(messageOf(parsePlaceInput(input({}, { shownTotal: "5460" }))), reload);
  assert.equal(okOf(parsePlaceInput(input({}, { shownTotal: 5460 }))).shownTotal, 5460);
});

test("買わない物の配送方法が混ざっていたら止める", () => {
  assert.equal(
    messageOf(parsePlaceInput(input({}, { ships: { [ID]: "letterpack_light", [ID2]: "letterpack_light" } }))),
    "カートの中身と支払い方法を確かめてください。",
  );
});

test("受け取り方を書かないお届け先は、自宅などに届ける（今までの画面と同じ）", () => {
  const d = okOf(parsePlaceInput(input({})));
  assert.equal(d.ships[ID], "letterpack_light");
  assert.equal(d.address!.delivery, "home");
  assert.equal(d.address!.postOffice, "");
});

test("郵便局留めは電話番号なしで通り、郵便局名の末尾の「留」を落とす", () => {
  const d = okOf(parsePlaceInput(poInput({ postOffice: "試験郵便局留" })));
  assert.equal(d.address!.delivery, "post_office");
  assert.equal(d.address!.postOffice, "試験郵便局");
  assert.equal(d.address!.phone, "");
  assert.equal(d.address!.address2, "");
  assert.equal(d.address!.postal, "160-0023");
});

test("郵便局留めでも、電話番号を入れたら形を確かめる", () => {
  assert.equal(okOf(parsePlaceInput(poInput({ phone: "090-1234-5678" }))).address!.phone, "09012345678");
  assert.equal(messageOf(parsePlaceInput(poInput({ phone: "12345" }))), "電話番号は 0 から始まる10〜11桁で入れてください（任意）。");
});

test("郵便局留めの誤りは、郵便局留めの欄の名前で返す", () => {
  assert.equal(messageOf(parsePlaceInput(poInput({ postOffice: "試験" }))), "受取郵便局名は「〇〇郵便局」の形で入れてください（30字まで）。");
  assert.equal(messageOf(parsePlaceInput(poInput({ postOffice: "" }))), "受取郵便局名は「〇〇郵便局」の形で入れてください（30字まで）。");
  assert.equal(messageOf(parsePlaceInput(poInput({ name: " " }))), "受取人の氏名（フルネーム）を入れてください（30字まで）。");
  assert.equal(messageOf(parsePlaceInput(poInput({ postal: "12-34" }))), "郵便局の郵便番号は7桁の数字で入れてください。");
  assert.equal(messageOf(parsePlaceInput(poInput({ address1: "" }))), "郵便局の住所（市区町村・番地）を入れてください（100字まで）。");
});

test("郵便局留めで選べるのはレターパックライトだけ", () => {
  assert.equal(messageOf(parsePlaceInput(poInput({}, { ships: { [ID]: "yupack_cod" } }))), "郵便局留めで選べるのは、レターパックライトだけです。");
  assert.equal(
    messageOf(
      parsePlaceInput(poInput({}, { listingIds: [ID, ID2], ships: { [ID]: "letterpack_light", [ID2]: "yupack_cod" }, shipFees: { [ID]: 430, [ID2]: 0 } })),
    ),
    "郵便局留めで選べるのは、レターパックライトだけです。",
  );
  assert.equal(okOf(parsePlaceInput(poInput({}, { ships: { [ID]: "letterpack_light" } }))).ships[ID], "letterpack_light");
});

test("自宅などに届けるときは、電話番号が要る（今までどおり）", () => {
  assert.equal(messageOf(parsePlaceInput(input({ phone: "" }))), "電話番号は 0 から始まる10〜11桁で入れてください。");
});

test("自宅などに届けるときに郵便局名が混ざっていたら、お届け先の文を返す", () => {
  assert.equal(messageOf(parsePlaceInput(input({ postOffice: "試験郵便局" }))), "お届け先を確かめてください。");
});

test("カートの配送の選び直しは、真偽の値だけを受ける（文字の \"false\"・null・無しは断る。4回目の再点検 P2）", () => {
  assert.equal(cartProxyChoice(true), true);
  assert.equal(cartProxyChoice(false), false);
  for (const bad of ["false", "true", null, undefined, 0, 1, {}]) assert.equal(cartProxyChoice(bad), null, String(bad));
});

/* 画像・動画（0042）: 配送方法・送料・お届け先が無い */
const media = (extra: Record<string, unknown> = {}) => ({
  listingIds: [ID],
  method: "transfer",
  ships: {},
  shipFees: {},
  proxies: { [ID]: "media" },
  shownTotal: 1000,
  ...extra,
});

test("画像・動画だけの購入は、お届け先と配送方法なしで通る", () => {
  assert.equal(okOf(parsePlaceInput(media())).address, undefined);
});

test("画像・動画に配送方法か送料が付いていれば断る", () => {
  assert.equal(messageOf(parsePlaceInput(media({ ships: { [ID]: "yupack_cod" } }))), "配送方法を選んでください。");
  assert.equal(messageOf(parsePlaceInput(media({ shipFees: { [ID]: 0 } }))), "配送方法を選んでください。");
});

test("物が1つでもあれば、お届け先と配送方法が要る", () => {
  const mixed = { listingIds: [ID, ID2], proxies: { [ID]: "media", [ID2]: "none" }, ships: { [ID2]: "yupack_cod" }, shipFees: { [ID2]: 0 } };
  assert.equal(messageOf(parsePlaceInput(media(mixed))), "お届け先を確かめてください。");
  okOf(parsePlaceInput(media({ ...mixed, address: ADDRESS })));
  assert.equal(messageOf(parsePlaceInput(media({ ...mixed, address: ADDRESS, ships: {} }))), "配送方法を選んでください。");
});
