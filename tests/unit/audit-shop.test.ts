/* 店舗プランの操作の記録の文（components/admin/audit-shop.ts）。ログインのメールの変更は、替える前・替えたあと・替えられなかった、の3つを分けて読む（#48 の点検 P2） */
import { test } from "node:test";
import assert from "node:assert/strict";
import { describeShopAudit } from "../../components/admin/audit-shop.ts";

const make = (icon: string, tone: string, tag: string, text: string) => ({ icon, tone, tag, text });
const say = (action: string, d: Record<string, unknown> = {}) => describeShopAudit(action, d, "運営さんが", make);

test("替える前の記録は「替えようとした」で、替えたとは書かない", () => {
  const r = say("shop.email_change_try");
  assert.ok(r);
  assert.equal(r.text, "運営さんが店舗のログインのメールアドレスを替えようとしました");
  assert.doesNotMatch(r.text, /替えました/);
});

test("替えたあとの記録は「替えました」", () => {
  const r = say("shop.email_change");
  assert.ok(r);
  assert.equal(r.text, "運営さんが店舗のログインのメールアドレスを替えました");
});

test("替えられなかった記録は、赤で「替えられませんでした」", () => {
  const r = say("shop.email_change_failed");
  assert.ok(r);
  assert.equal(r.tone, "red");
  assert.equal(r.text, "運営さんが店舗のログインのメールアドレスを替えようとしましたが、替えられませんでした");
});

test("店舗がキャストとして送ったメッセージの記録（止めた物はそう書く）", () => {
  assert.equal(say("shop.message_send", { status: "visible" })?.text, "運営さんがキャストとしてメッセージを送りました");
  assert.equal(say("shop.message_send", { status: "held" })?.text, "運営さんがキャストとしてメッセージを送りました（確認待ちで止まっています）");
});

test("店の人はすべて「キャスト」と書く（運営のキャラと取り違えない）", () => {
  for (const a of ["shop.limit", "shop.cast_create", "shop.cast_messages_on", "kyc.shop_confirm", "shop.listing_insert", "shop.post_delete", "shop.profile_update", "shop.order_ship"]) {
    const t = say(a)?.text ?? "";
    assert.match(t, /キャスト/, a);
    assert.doesNotMatch(t, /キャラ/, a);
  }
});

test("店舗プランの記録でなければ null", () => {
  assert.equal(say("order.ship"), null);
});
