/* 管理画面の右上のベルの中身（lib/admin-bell.ts）。先方の声 ㉞「ベルを押しても移動しない。お知らせの確認と移動ができるように」 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { bellItems, bellTotal } from "../../lib/admin-bell.ts";

const ZERO = { kyc: 0, reports: 0, held: 0, roles: 0, refunds: 0, payouts: 0, newOrders: 0, proxyRequests: 0, proxyWaiting: 0, proxyArrived: 0 };

test("未処理が無ければ項目は空で、合計は0", () => {
  assert.deepEqual(bellItems(ZERO), []);
  assert.equal(bellTotal(ZERO), 0);
});

test("件数のある物だけを、急ぐ順（返金→新しい注文→代理配送の発送待ち→到着待ち→依頼→本人確認→通報→保留→振込申請→ロール）に、その画面へのリンクつきで出す", () => {
  const items = bellItems({ kyc: 2, reports: 0, held: 5, roles: 1, refunds: 3, payouts: 4, newOrders: 6, proxyRequests: 7, proxyWaiting: 8, proxyArrived: 9 });
  assert.deepEqual(
    items.map((i) => [i.key, i.count, i.href]),
    [
      ["refunds", 3, "/admin/orders"],
      ["newOrders", 6, "/admin/orders"],
      ["proxyArrived", 9, "/admin/orders/reship?tab=arrived"],
      ["proxyWaiting", 8, "/admin/orders/reship"],
      ["proxyRequests", 7, "/admin/orders/reship?tab=requested"],
      ["kyc", 2, "/admin/kyc"],
      ["held", 5, "/admin/moderation"],
      ["payouts", 4, "/admin/sales"],
      ["roles", 1, "/admin/users"],
    ],
  );
  for (const i of items) {
    assert.ok(i.label.length > 0, i.key);
    assert.ok(i.href.startsWith("/admin/"), i.key);
  }
});

test("合計は全部の件数を足した数（左のメニューの印と同じ数え方）", () => {
  assert.equal(bellTotal({ kyc: 2, reports: 1, held: 5, roles: 1, refunds: 3, payouts: 4, newOrders: 6, proxyRequests: 7, proxyWaiting: 8, proxyArrived: 9 }), 46);
});

test("負の数や数でない値は0として扱い、項目に出さない", () => {
  const items = bellItems({ ...ZERO, kyc: -1, reports: Number.NaN, payouts: 1 });
  assert.deepEqual(
    items.map((i) => i.key),
    ["payouts"],
  );
  assert.equal(bellTotal({ ...ZERO, kyc: -1, reports: Number.NaN, payouts: 1 }), 1);
});
