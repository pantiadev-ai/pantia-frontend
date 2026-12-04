/* 管理画面の「テスト取引として戻す」の結果の文（lib/test-revert.ts）。
   DB の admin_revert_test_order（0029）の戻り値と、止めたときの pantia:〇〇 を、運営が読める日本語にする。 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { testRevertDone, testRevertError } from "../../lib/test-revert.ts";

test("取引完了を戻したら、注文番号・商品を公開に戻したこと・残高から引いた額を出す", () => {
  const m = testRevertDone({ order_no: 1234, prev_status: "completed", listing_status: "published", ledger: -2550 });
  assert.equal(m, "注文 #1234 をテスト取引として戻しました。商品は公開に戻りました。出品者の売上の残高から ¥2,550 を引きました。");
});

test("台帳を触らなかったときは、引いた額を出さない", () => {
  const m = testRevertDone({ order_no: 7, prev_status: "paid", listing_status: "published", ledger: 0 });
  assert.equal(m, "注文 #7 をテスト取引として戻しました。商品は公開に戻りました。");
});

test("商品が公開に戻らなかったときは「ただし」で始めて、知らせの色を注意にする", () => {
  const cases: [string, string][] = [
    ["private", "ただし、出品者がいま公開できない状態のため、商品は非公開にしました。"],
    ["hidden", "ただし、商品は運営の非表示のままです。"],
    ["deleted", "ただし、商品は削除済みのままです。"],
    ["sold", "ただし、商品はほかの注文で売れているため、売り切れのままです。"],
  ];
  for (const [status, tail] of cases) {
    const m = testRevertDone({ order_no: 9, prev_status: "cancelled", listing_status: status, ledger: 0 });
    assert.equal(m, `注文 #9 をテスト取引として戻しました。${tail}`, status);
  }
});

test("形の違う戻り値でも落ちない", () => {
  assert.equal(testRevertDone(null), "テスト取引として戻しました。");
  assert.equal(testRevertDone({ order_no: "x", listing_status: 3, ledger: "a" }), "テスト取引として戻しました。");
});

test("止めたときの理由を日本語にする", () => {
  assert.match(testRevertError("test_reverted") ?? "", /もうテスト取引として戻してあります/);
  assert.match(testRevertError("revert_review") ?? "", /レビュー/);
  assert.match(testRevertError("revert_payout") ?? "", /振込申請/);
  assert.match(testRevertError("revert_balance") ?? "", /残高がマイナス/);
  assert.match(testRevertError("revert_ledger") ?? "", /売上の記録/);
  assert.match(testRevertError("not_found") ?? "", /注文が見つかりません/);
});

test("知らないコードは null（管理画面の共通の文に任せる）", () => {
  assert.equal(testRevertError("bad_state"), null);
  assert.equal(testRevertError(null), null);
});
