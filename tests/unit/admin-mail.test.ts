/* 運営あての知らせのメール（lib/admin-mail.ts・0039）の件名と本文・まとめ方・宛先の入力 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { ADMIN_MAIL_LIST_MAX, adminMailToInput, composeAdminMail, groupAdminMail } from "../../lib/admin-mail.ts";

const SITE = "https://example.test";
const KYC_BODY =
  "年齢確認（本人確認）の申請が届きました。管理画面で書類を確かめて、承認か却下をしてください。\n申請番号: #12\nニックネーム: けいこ\n申請の日時: 2026/12/21 14:05";
const kyc = (n: number) => ({ kind: "kyc", subject: "年齢確認の申請が届きました", body: KYC_BODY.replace("#12", `#${n}`), link: `/admin/kyc/app-${n}` });

test("年齢確認の知らせ: 件名は【パンティア】年齢確認の申請が届きました", () => {
  const m = composeAdminMail([kyc(12)], SITE);
  assert.equal(m.subject, "【パンティア】年齢確認の申請が届きました");
});

test("年齢確認の知らせ: 本文は申請番号・ニックネーム・日時・管理画面のリンクと署名だけ", () => {
  const m = composeAdminMail([kyc(12)], SITE);
  assert.ok(m.text.startsWith("年齢確認（本人確認）の申請が届きました。"));
  assert.ok(m.text.includes("申請番号: #12\nニックネーム: けいこ\n申請の日時: 2026/12/21 14:05"));
  assert.ok(m.text.includes(`管理画面で確かめる: ${SITE}/admin/kyc/app-12`));
  assert.ok(m.text.includes("このメールは、運営あての自動のお知らせです。"));
  assert.ok(!m.text.includes("/settings"), "お知らせのメールの止め方の案内は付けない");
  assert.ok(!m.text.includes("件あります"), "1件のときはまとめの文を付けない");
});

test("同じ種類の何件かは1通にまとめる: 件名に件数・全部のリンク", () => {
  const m = composeAdminMail([kyc(1), kyc(2), kyc(3)], SITE);
  assert.equal(m.subject, "【パンティア】年齢確認の申請が届きました（3件）");
  assert.ok(m.text.startsWith("3件あります"));
  for (const n of [1, 2, 3]) assert.ok(m.text.includes(`${SITE}/admin/kyc/app-${n}`), String(n));
  assert.ok(!m.text.includes("ほか"));
});

test("並べるのは先頭の10件まで。残りは件数と管理画面への1つのリンク", () => {
  const rows = Array.from({ length: ADMIN_MAIL_LIST_MAX + 5 }, (_, i) => kyc(i + 1));
  const m = composeAdminMail(rows, SITE);
  assert.equal(m.subject, `【パンティア】年齢確認の申請が届きました（${ADMIN_MAIL_LIST_MAX + 5}件）`);
  assert.ok(m.text.includes(`${SITE}/admin/kyc/app-${ADMIN_MAIL_LIST_MAX}\n`));
  assert.ok(!m.text.includes(`${SITE}/admin/kyc/app-${ADMIN_MAIL_LIST_MAX + 1}\n`));
  assert.ok(m.text.includes(`ほか 5 件は、管理画面で確かめてください: ${SITE}/admin`));
});

test("拾った行は種類ごとに分ける（順は拾った順）", () => {
  const shop = { kind: "shop", subject: "店舗の申込み", body: "本文", link: null };
  const g = groupAdminMail([kyc(1), shop, kyc(2)]);
  assert.equal(g.length, 2);
  assert.deepEqual(g[0].map((r) => r.link), ["/admin/kyc/app-1", "/admin/kyc/app-2"]);
  assert.equal(g[1][0].kind, "shop");
  assert.deepEqual(groupAdminMail([]), []);
});

test("サイトの外のリンクは載せない", () => {
  for (const link of ["https://evil.example/x", "//evil.example/x", "/\\evil.example", "/admin x", "", null]) {
    const m = composeAdminMail([{ kind: "kyc", subject: "題", body: "本文", link }], SITE);
    assert.ok(!m.text.includes("管理画面で確かめる"), String(link));
    assert.ok(!m.text.includes("evil"), String(link));
  }
});

test("件名の改行・制御文字は空白にする（ヘッダーへの差し込みを防ぐ）", () => {
  const m = composeAdminMail([{ kind: "shop", subject: "店舗の\r\nBcc: x@example.com", body: "", link: null }], SITE);
  assert.ok(!/[\r\n]/.test(m.subject));
  assert.ok(m.subject.startsWith("【パンティア】店舗の"));
});

test("件名が空なら決まった題にする・本文の CR は LF にそろえる", () => {
  const m = composeAdminMail([{ kind: "shop", subject: " \n ", body: "一行目\r\n二行目\r三行目", link: null }], SITE);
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

test("保留のメッセージの知らせ: 一覧への検索つきのリンクが残り、何件かは1通にまとまる", () => {
  const held = { kind: "held_message", subject: "保留になったメッセージがあります", body: "送った人: けいこ\n送った日時: 2026/12/26 10:00", link: "/admin/moderation?type=message" };
  const one = composeAdminMail([held], SITE);
  assert.equal(one.subject, "【パンティア】保留になったメッセージがあります");
  assert.ok(one.text.includes(`${SITE}/admin/moderation?type=message`));
  assert.equal(composeAdminMail([held, held], SITE).subject, "【パンティア】保留になったメッセージがあります（2件）");
});
