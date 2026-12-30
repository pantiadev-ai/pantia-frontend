/* 店舗プランの決まり（lib/shop-rules.ts）。DB の 0037（shop_clean_info・shop_create_cast・shop_legal）と同じ形か */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  CHECK_METHODS,
  ShopApplySchema,
  ShopInfoPatchSchema,
  ShopInfoShape,
  CastCreateSchema,
  castEmail,
  castLimitText,
  canAddCast,
  checkedOnError,
  legalPhoneText,
  normalizePhone,
  shopStatusLabel,
  todayJst,
} from "../../lib/shop-rules.ts";
import { CAST_LIMIT_MAX, CAST_LIMIT_MIN, CAST_LIMIT_RANGE, CAST_OWN, pickCast, shopNavOff } from "../../lib/shop-labels.ts";

const apply = {
  name: "テスト店",
  address: "東京都千代田区1-1",
  phone: "03-1234-5678",
  email: "Shop@Example.test",
  agree: true,
};

test("電話はハイフン・空白・全角の数字を直して、0 から始まる10〜11桁だけ受ける（DB の shops.phone と同じ）", () => {
  assert.equal(normalizePhone("03-1234-5678"), "0312345678");
  assert.equal(normalizePhone("０９０ １２３４ ５６７８"), "09012345678");
  assert.equal(normalizePhone("（03）1234-5678"), "0312345678");
});

test("申込みの形: 電話とメールを整えて受ける", () => {
  const r = ShopApplySchema.safeParse(apply);
  assert.equal(r.success, true);
  if (r.success) {
    assert.equal(r.data.phone, "0312345678");
    assert.equal(r.data.email, "shop@example.test");
  }
});

test("申込みの形: 店名が空・電話が短い・特商法への同意が無い物は断る", () => {
  assert.equal(ShopApplySchema.safeParse({ ...apply, name: "  " }).success, false);
  assert.equal(ShopApplySchema.safeParse({ ...apply, phone: "12345" }).success, false);
  assert.equal(ShopApplySchema.safeParse({ ...apply, agree: false }).success, false);
  assert.equal(ShopApplySchema.safeParse({ ...apply, name: "あ".repeat(61) }).success, false);
  assert.equal(ShopApplySchema.safeParse({ ...apply, address: "a\u0007b" }).success, false);
});

test("店舗の登録では、代表者名と振込先の名義を聞かない。運営の修正でだけ入れられ、空にも戻せる（0046）", () => {
  const r = ShopApplySchema.safeParse(apply);
  assert.equal(r.success, true);
  assert.equal("repName" in ShopInfoShape, false);
  assert.equal("payeeName" in ShopInfoShape, false);
  assert.deepEqual(ShopInfoPatchSchema.parse({ repName: " 代表 太郎 ", payeeName: "" }), { repName: "代表 太郎", payeeName: "" });
  assert.equal(ShopInfoPatchSchema.safeParse({ repName: "あ".repeat(41) }).success, false);
  assert.equal(ShopInfoPatchSchema.safeParse({ payeeName: "a\u0007b" }).success, false);
  assert.equal(ShopInfoPatchSchema.safeParse({ name: "" }).success, false);
});

test("キャラの作成: 18歳以上と本人の確認を店舗が済ませたことが必須", () => {
  const ok = { nickname: "みく", age: 22, checkedOn: "2026-12-20", method: "in_person_id", note: "", confirmed: true };
  assert.equal(CastCreateSchema.safeParse(ok).success, true);
  assert.equal(CastCreateSchema.safeParse({ ...ok, confirmed: false }).success, false);
  assert.equal(CastCreateSchema.safeParse({ ...ok, age: 17 }).success, false);
  assert.equal(CastCreateSchema.safeParse({ ...ok, method: "phone" }).success, false);
  assert.equal(CastCreateSchema.safeParse({ ...ok, method: "other", note: " " }).success, false);
  assert.equal(CastCreateSchema.safeParse({ ...ok, method: "other", note: "店長が対面で確認" }).success, true);
  assert.equal(CastCreateSchema.safeParse({ ...ok, checkedOn: "2026/12/20" }).success, false);
});

test("確認した日は、日本の今日より先にできない。10年より前もできない（DB と同じ）", () => {
  assert.equal(checkedOnError("2026-12-21", "2026-12-21"), null);
  assert.notEqual(checkedOnError("2026-12-22", "2026-12-21"), null);
  assert.notEqual(checkedOnError("2016-12-20", "2026-12-21"), null);
  assert.equal(checkedOnError("2017-01-01", "2026-12-21"), null);
});

test("日本の今日（UTC の夜でも日本の日付）", () => {
  assert.equal(todayJst(new Date("2026-12-20T15:30:00Z")), "2026-12-21");
  assert.equal(todayJst(new Date("2026-12-21T14:59:00Z")), "2026-12-21");
});

test("確認の方法は3つ（DB の check と同じ値）", () => {
  assert.deepEqual(
    CHECK_METHODS.map((m) => m.value),
    ["in_person_id", "id_copy", "other"],
  );
});

test("上限: 数えた人数が上限より少ないときだけ足せる", () => {
  assert.equal(canAddCast(4, 5), true);
  assert.equal(canAddCast(5, 5), false);
  assert.equal(canAddCast(9, 10), true);
  assert.equal(castLimitText(3, 5), "3 / 5人");
});

test("キャラのメールはダミー（届かない予約のドメイン）で、毎回ちがう", () => {
  const a = castEmail();
  const b = castEmail();
  assert.match(a, /^cast-[0-9a-f-]{36}@cast\.pantia\.invalid$/);
  assert.notEqual(a, b);
});

test("特商法の電話: 出さないときは「請求があれば遅滞なく開示」", () => {
  assert.equal(legalPhoneText(null), "請求があれば遅滞なく開示します");
  assert.equal(legalPhoneText("0312345678"), "0312345678");
});

test("状態の名前", () => {
  assert.equal(shopStatusLabel("pending"), "審査中");
  assert.equal(shopStatusLabel("approved"), "承認済み");
  assert.equal(shopStatusLabel("rejected"), "お受けできませんでした");
  assert.equal(shopStatusLabel("revoked"), "取り消し");
});

test("キャラの上限の幅は 1〜10人（DB の shops.cast_limit の check と同じ。既定は5）", () => {
  assert.equal(CAST_LIMIT_MIN, 1);
  assert.equal(CAST_LIMIT_MAX, 10);
  assert.equal(CAST_LIMIT_RANGE, "1〜10人");
});

test("使える店舗だけ、店のアカウント自身では「つぶやく」「本人確認」をしない", () => {
  for (const tab of ["tweets", "kyc"]) {
    assert.equal(shopNavOff(tab, { ok: true }), true, tab);
    assert.equal(shopNavOff(tab, { ok: false }), false, `${tab}（申込み中・却下・取り消し）`);
    assert.equal(shopNavOff(tab, null), false, `${tab}（店舗でない人）`);
  }
  for (const tab of ["dashboard", "shop", "items", "sales", "payout", "messages", "orders", "profile", "settings", "notifications"]) {
    assert.equal(shopNavOff(tab, { ok: true }), false, tab);
  }
});

test("キャストの切り替え（?cast=）: 自分の店のキャストと own だけを受け、ほかは「すべて」", () => {
  const mine = "11111111-1111-4111-8111-111111111111";
  const other = "22222222-2222-4222-8222-222222222222";
  assert.equal(pickCast(mine, [mine]), mine);
  assert.equal(pickCast(mine.toUpperCase(), [mine]), mine);
  assert.equal(pickCast([mine, other], [mine]), mine);
  assert.equal(pickCast(CAST_OWN, []), CAST_OWN);
  for (const v of [other, "", "x", undefined, null, 1, []]) assert.equal(pickCast(v, [mine]), "", String(v));
});
