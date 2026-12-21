/* カートで配送を選び直すとき、読んだときのオプションのままの行だけを書き換える（lib/cart-rewrite.ts。5回目の再点検 P2） */
import { test } from "node:test";
import assert from "node:assert/strict";
import { rewriteCartRow } from "../../lib/cart-rewrite.ts";

type Call = [string, ...unknown[]];

/** supabase の from("cart_items").update().eq()…select() の呼び方を残す偽物。select で rows を返す */
function fake(rows: unknown[] | null, error: unknown = null) {
  const calls: Call[] = [];
  const chain = {
    update: (v: unknown) => (calls.push(["update", v]), chain),
    eq: (c: string, v: unknown) => (calls.push(["eq", c, v]), chain),
    contains: (c: string, v: unknown) => (calls.push(["contains", c, v]), chain),
    containedBy: (c: string, v: unknown) => (calls.push(["containedBy", c, v]), chain),
    select: async (c: string) => (calls.push(["select", c]), { data: rows, error }),
  };
  const client = { from: (t: string) => (calls.push(["from", t]), chain) };
  return { client: client as never, calls };
}

const before = { anonymous: true, paid: ["video"] };
const values = { options: { paid: ["video"] }, shown_proxy: "none" };

test("読んだときのオプションと同じ行だけを書き換える（含む・含まれるの両方で照らす）", async () => {
  const f = fake([{ listing_id: "l1" }]);
  const r = await rewriteCartRow(f.client, "u1", "l1", before, values);
  assert.deepEqual(r, { error: null, changed: false });
  assert.deepEqual(f.calls, [
    ["from", "cart_items"],
    ["update", values],
    ["eq", "user_id", "u1"],
    ["eq", "listing_id", "l1"],
    ["contains", "options", before],
    ["containedBy", "options", before],
    ["select", "listing_id"],
  ]);
});

test("別のタブで替わった・消えた行（0件）は、成功と返さずに changed にする", async () => {
  assert.deepEqual(await rewriteCartRow(fake([]).client, "u1", "l1", before, values), { error: null, changed: true });
  assert.deepEqual(await rewriteCartRow(fake(null).client, "u1", "l1", before, values), { error: null, changed: true });
});

test("DB のエラーはそのまま返す（呼ぶ側が throwDb で文にする）", async () => {
  const err = { message: "x", code: "42501" };
  assert.deepEqual(await rewriteCartRow(fake(null, err).client, "u1", "l1", before, values), { error: err, changed: false });
});

test("物でない読んだ値（null・配列・文字）は照らせないので書かない", async () => {
  for (const bad of [null, [], "x", 1]) {
    const f = fake([{ listing_id: "l1" }]);
    assert.deepEqual(await rewriteCartRow(f.client, "u1", "l1", bad as never, values), { error: null, changed: true });
    assert.equal(f.calls.length, 0);
  }
});
