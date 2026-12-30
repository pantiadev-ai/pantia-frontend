/* 管理者が運営のキャラとしてした操作の記録の文（components/admin/audit-character.ts。0043） */
import { test } from "node:test";
import assert from "node:assert/strict";
import { describeCharacterAudit } from "../../components/admin/audit-character.ts";

const make = (icon: string, tone: string, tag: string, text: string) => ({ icon, tone, tag, text });
const say = (action: string, d: Record<string, unknown> = {}) => describeCharacterAudit(action, d, "運営さんが", make)?.text;

test("DB が残すキャラとしての操作は、どれも文になる（操作の名前のまま出さない）", () => {
  for (const a of ["listing_insert", "listing_update", "post_insert", "post_update", "post_delete", "message_send", "profile_update", "order_prepare", "order_ship", "order_deliver"]) {
    assert.match(say(`character.${a}`) ?? "", /^運営さんがキャラ/, a);
  }
});

test("注文の操作は注文番号つき。止めたメッセージはそう書く", () => {
  assert.equal(say("character.order_ship", { order_no: 1234 }), "運営さんがキャラの注文 #1234 を発送しました");
  assert.equal(say("character.message_send", { status: "held" }), "運営さんがキャラとしてメッセージを送りました（確認待ちで止まっています）");
});

test("キャラとしての操作でなければ null", () => {
  assert.equal(describeCharacterAudit("shop.order_ship", {}, "", make), null);
});
