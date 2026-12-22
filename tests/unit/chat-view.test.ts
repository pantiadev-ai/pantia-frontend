/* 会話の一覧の行の変換（my_threads の1行 → 画面の形） */
import { test } from "node:test";
import assert from "node:assert/strict";
import { sideOf, threadStateOf, toThreadRow } from "../../components/chat/view.ts";

const base = {
  thread_id: "00000000-0000-4000-8000-000000000001",
  other_id: "00000000-0000-4000-8000-000000000002",
  other_name: "みさき",
  other_avatar: null,
  other_role: "seller",
  other_last_seen: null,
  other_verified: true,
  last_message_at: "2026-11-18T01:00:00+00:00",
  preview: "こんにちは",
  unread: 0,
  muted: false,
};

test("交渉中の札が付いた会話は、画面の行でも negotiating が true", () => {
  assert.equal(toThreadRow({ ...base, negotiating: true }).negotiating, true);
});

test("札の無い会話は false", () => {
  assert.equal(toThreadRow({ ...base, negotiating: false }).negotiating, false);
});

test("negotiating の列が無い古い行（配備の途中）は false", () => {
  assert.equal(toThreadRow(base).negotiating, false);
});

/* 開いている会話の読み直し（loadLatest）が返す状態。つなぎ直し・15秒ごとの読み直しで、見出しの札もこれで最新にする */
const SELLER = "00000000-0000-4000-8000-00000000000a";
const BUYER = "00000000-0000-4000-8000-00000000000b";
const thread = { seller_id: SELLER, seller_last_read_at: "2026-11-18T01:00:00+00:00", buyer_last_read_at: "2026-11-18T02:00:00+00:00" };

test("読み直しの結果に交渉中が入る（Realtime が切れている間に売手が付けた札も、戻ったときに出る）", () => {
  assert.deepEqual(threadStateOf({ ...thread, negotiating: true }, BUYER), { otherReadAt: thread.seller_last_read_at, negotiating: true });
  assert.deepEqual(threadStateOf({ ...thread, negotiating: false }, SELLER), { otherReadAt: thread.buyer_last_read_at, negotiating: false });
});

test("読み直しで negotiating の列が無い古い行（配備の途中）は false", () => {
  assert.equal(threadStateOf(thread, BUYER).negotiating, false);
  assert.equal(threadStateOf({ ...thread, negotiating: null }, BUYER).negotiating, false);
});

/* 店舗プラン（0040）: 店舗はキャラとして会話を持つ。一覧の行にキャラの呼び名、会話の画面の自分の側はキャラ */
const CAST = "00000000-0000-4000-8000-00000000000c";
const SHOP = "00000000-0000-4000-8000-00000000000d";

test("店舗がキャラとして持つ会話の行には、キャラの id と呼び名が付く", () => {
  const r = toThreadRow({ ...base, other_role: "buyer", as_id: CAST, as_name: "きゃら" });
  assert.equal(r.asId, CAST);
  assert.equal(r.asName, "きゃら");
});

test("自分の会話（as_name が null）と、as の列が無い古い行は、キャラの呼び名なし", () => {
  assert.equal(toThreadRow({ ...base, as_id: SELLER, as_name: null }).asName, null);
  assert.equal(toThreadRow(base).asName, null);
  assert.equal(toThreadRow(base).asId, null);
});

test("自分の側: 購入者は本人、出品者は本人、店舗はキャラ", () => {
  const t = { seller_id: CAST, buyer_id: BUYER };
  assert.equal(sideOf(t, BUYER), BUYER);
  assert.equal(sideOf(t, SHOP), CAST);
  assert.equal(sideOf({ seller_id: SELLER, buyer_id: BUYER }, SELLER), SELLER);
});

test("店舗が開いたキャラの会話の「相手の既読」は購入者の既読時刻（自分の側＝キャラで見る）", () => {
  const t = { ...thread, seller_id: CAST, buyer_id: BUYER };
  assert.equal(threadStateOf(t, sideOf(t, SHOP)).otherReadAt, thread.buyer_last_read_at);
});
