/* 出品者の手数料・率・入金額・出品者の負担を読む部品（lib/seller-money.ts）。読めなかったときに注文そのものを消さない・
   購入者のときは呼ばない（4回目の再点検 P2） */
import { test } from "node:test";
import assert from "node:assert/strict";
import { sellerMoneyFor, sellerMoneyMap } from "../../lib/seller-money.ts";

type Rpc = { calls: number; rpc: (name: string, args: { p_ids: string[] }) => Promise<{ data: unknown; error: unknown }> };

function client(fail: boolean): Rpc {
  const c: Rpc = {
    calls: 0,
    rpc: async (_name, args) => {
      c.calls++;
      if (fail) return { data: null, error: { message: "boom" } };
      return { data: args.p_ids.map((id) => ({ id, fee_rate: "0.150", fee: 75, seller_net: 425, seller_charge: 0 })), error: null };
    },
  };
  return c;
}

test("読めたときは id ごとの額、読めなかったときは null（呼ぶ側は注文を残し、額だけ出さない）", async () => {
  const ok = await sellerMoneyMap(client(false) as never, [{ id: "a" }, { id: "b" }]);
  assert.deepEqual(ok?.get("a"), { fee_rate: 0.15, fee: 75, seller_net: 425, seller_charge: 0 });
  assert.equal(await sellerMoneyMap(client(true) as never, [{ id: "a" }]), null);
  assert.equal((await sellerMoneyMap(client(true) as never, []))?.size, 0);
});

test("注文の画面: 見ている人が出品者でなければ呼ばずに 0 で埋める（購入者の画面は、この関数が落ちても開ける）", async () => {
  const row = { id: "a", seller_id: "s", buyer_id: "b" };
  const c = client(true);
  assert.deepEqual(await sellerMoneyFor(c as never, row, "b"), { ...row, fee_rate: 0, fee: 0, seller_net: 0, seller_charge: 0 });
  assert.equal(c.calls, 0);
  // 出品者のときは呼ぶ。読めなければ null（出品者の額を ¥0 と見せない）
  assert.equal(await sellerMoneyFor(c as never, row, "s"), null);
  assert.equal(c.calls, 1);
  assert.deepEqual(await sellerMoneyFor(client(false) as never, row, "s"), { ...row, fee_rate: 0.15, fee: 75, seller_net: 425, seller_charge: 0 });
});
