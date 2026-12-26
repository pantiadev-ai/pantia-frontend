/* 画像・動画のカテゴリの名前（lib/labels.ts・lib/media-category.ts。0042） */
import { test } from "node:test";
import assert from "node:assert/strict";
import { CATEGORIES, orderStatusLabel } from "../../lib/labels.ts";
import { isMedia } from "../../lib/media-category.ts";

test("カテゴリに画像・動画がある", () => {
  assert.ok(CATEGORIES.some((c) => c.value === "media" && c.label === "画像・動画"));
  assert.equal(isMedia("media"), true);
  assert.equal(isMedia("panty"), false);
  assert.equal(isMedia(null), false);
});

test("画像・動画の注文は「発送済み」を「送付済み」と出し、ほかの状態と物の注文は変えない", () => {
  assert.equal(orderStatusLabel("shipped", "media"), "送付済み");
  assert.notEqual(orderStatusLabel("shipped", "panty"), "送付済み");
  assert.equal(orderStatusLabel("paid", "media"), orderStatusLabel("paid", "panty"));
  assert.equal(orderStatusLabel("unknown", "media"), "unknown");
});
