/* 運営あての知らせのメール（lib/admin-mail.ts・0039）の件名と本文・宛先の入力 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { adminMailToInput, composeAdminMail } from "../../lib/admin-mail.ts";

const SITE = "https://example.test";
const KYC_BODY =
  "年齢確認（本人確認）の申請が届きました。管理画面で書類を確かめて、承認か却下をしてください。\n\nニックネーム: けいこ\n申請の日時: 2026/12/21 14:05";

test("年齢確認の知らせ: 件名は【パンティア】年齢確認の申請が届きました", () => {
  const m = composeAdminMail({ kind: "kyc", subject: "年齢確認の申請が届きました", body: KYC_BODY, link: "/admin/kyc/abc" }, SITE);
  assert.equal(m.subject, "【パンティア】年齢確認の申請が届きました");
});

test("年齢確認の知らせ: 本文はニックネーム・日時・管理画面のリンクと署名だけ", () => {
  const m = composeAdminMail({ kind: "kyc", subject: "年齢確認の申請が届きました", body: KYC_BODY, link: "/admin/kyc/abc" }, SITE);
  assert.ok(m.text.startsWith("年齢確認（本人確認）の申請が届きました。"));
  assert.ok(m.text.includes("ニックネーム: けいこ\n申請の日時: 2026/12/21 14:05"));
  assert.ok(m.text.includes(`管理画面で確かめる:\n${SITE}/admin/kyc/abc`));
  assert.ok(m.text.includes("このメールは、運営あての自動のお知らせです。"));
  assert.ok(!m.text.includes("/settings"), "お知らせのメールの止め方の案内は付けない");
});

test("サイトの外のリンクは載せない", () => {
  for (const link of ["https://evil.example/x", "//evil.example/x", "/\\evil.example", "/admin x", "", null]) {
    const m = composeAdminMail({ kind: "kyc", subject: "題", body: "本文", link }, SITE);
    assert.ok(!m.text.includes("管理画面で確かめる"), String(link));
    assert.ok(!m.text.includes("evil"), String(link));
  }
});

test("件名の改行・制御文字は空白にする（ヘッダーへの差し込みを防ぐ）", () => {
  const m = composeAdminMail({ kind: "shop", subject: "店舗の\r\nBcc: x@example.com", body: "", link: null }, SITE);
  assert.ok(!/[\r\n]/.test(m.subject));
  assert.ok(m.subject.startsWith("【パンティア】店舗の"));
});

test("件名が空なら決まった題にする・本文の CR は LF にそろえる", () => {
  const m = composeAdminMail({ kind: "shop", subject: " \n ", body: "一行目\r\n二行目\r三行目", link: null }, SITE);
  assert.equal(m.subject, "【パンティア】運営へのお知らせ");
  assert.ok(m.text.startsWith("一行目\n二行目\n三行目\n"));
  assert.ok(!m.text.includes("\r"));
});

test("宛先の入力: 空とアドレス1件は通る（前後の空白は除く）", () => {
  assert.deepEqual(adminMailToInput.safeParse("").data, "");
  assert.deepEqual(adminMailToInput.safeParse("  info@example.com ").data, "info@example.com");
  assert.deepEqual(adminMailToInput.safeParse("ops.team+kyc@mail.example.co.jp").data, "ops.team+kyc@mail.example.co.jp");
});

test("宛先の入力: 複数・表示名・改行・形の崩れは断る", () => {
  for (const v of [
    "a@example.com, b@example.com",
    "a@example.com;b@example.com",
    "運営 <a@example.com>",
    "a@example.com\nBcc: x@example.com",
    "a..b@example.com",
    ".a@example.com",
    "a@example",
    "not-an-address",
    `${"a".repeat(250)}@example.com`,
  ]) {
    assert.equal(adminMailToInput.safeParse(v).success, false, v);
  }
});
