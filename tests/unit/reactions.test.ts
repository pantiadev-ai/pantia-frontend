/* 通知（フォロー・いいね・お気に入り）の文とリンク（lib/reactions.ts） */
import { test } from "node:test";
import assert from "node:assert/strict";
import { badgeText, reactionHref, reactionText, unreadTotal } from "../../lib/reactions.ts";

const base = { actor_name: "K***さん", people: 1, note: "" };
const ids = { owner_id: "owner", post_id: null, listing_id: null, actor_seller: null };

test("1人なら名前だけ、2人からは「ほかN人」でまとめる", () => {
  assert.equal(reactionText({ ...base, kind: "post_like" }), "K***さんがつぶやきに「いいね」しました");
  assert.equal(reactionText({ ...base, kind: "post_like", people: 4 }), "K***さんほか3人がつぶやきに「いいね」しました");
  assert.equal(reactionText({ ...base, kind: "favorite", people: 2 }), "K***さんほか1人が商品をお気に入りに入れました");
});

test("出品者の名前には「さん」を付け、退会・停止の人は名前を出さない", () => {
  assert.equal(reactionText({ ...base, kind: "follow", actor_name: "もも" }), "ももさんがフォローしました");
  assert.equal(reactionText({ ...base, kind: "follow", actor_name: null }), "退会したユーザーがフォローしました");
});

test("前のお知らせの写しで相手が分からない物は、前の文をそのまま出す", () => {
  assert.equal(reactionText({ ...base, kind: "follow", actor_name: null, note: "T***さんがあなたをフォローしました。" }), "T***さんがあなたをフォローしました。");
});

test("つぶやき・商品・プロフィールへ移る。購入者のフォローは、フォローされた側のプロフィールへ", () => {
  assert.equal(reactionHref({ ...ids, kind: "post_like", post_id: "p" }), "/tweets/p");
  assert.equal(reactionHref({ ...ids, kind: "favorite", listing_id: "l" }), "/items/l");
  assert.equal(reactionHref({ ...ids, kind: "follow", actor_seller: "s" }), "/sellers/s");
  assert.equal(reactionHref({ ...ids, kind: "follow" }), "/sellers/owner");
});

test("未読を足し、印は 99 までにする", () => {
  assert.equal(unreadTotal([2, 3]), 5);
  assert.equal(unreadTotal([]), 0);
  assert.equal(badgeText(99), "99");
  assert.equal(badgeText(100), "99+");
});
