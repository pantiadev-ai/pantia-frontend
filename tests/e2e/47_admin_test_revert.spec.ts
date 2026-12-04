/* 管理画面: テスト取引として戻す（0029 admin_revert_test_order）
   運営がテストで買った注文（取引完了）を、注文管理のボタン1つで戻す。
   注文は取り消しになり、商品は売り切れから公開の一覧に戻り、売上と販売数が戻る。お知らせは届かない。 */
import { freshUser, lit, sql } from "./_db";
import { asAdmin, auditOf, ledgerSum, notificationsOf, rid, rowOf, seedOrder } from "./_d";
import { expect, test } from "./_fixtures";

/** 1つの値を読む */
async function one<T>(q: string): Promise<T> {
  const rows = await sql<Record<string, T>>(q);
  return Object.values(rows[0] ?? {})[0] as T;
}

test.describe("テスト取引として戻す", () => {
  test("取引完了の注文を戻すと、注文が取り消しになり、商品が一覧に戻り、売上と販売数が戻る。お知らせは届かない", async ({ page, context, browser }) => {
    const r = rid();
    const title = `Dテスト戻し${r}`;
    const seller = await freshUser("d-trv-s", { role: "seller", nickname: `D戻し売手${r}` });
    const buyer = await freshUser("d-trv-b", { role: "buyer" });
    const address = { name: `E2E宛名${r}`, postal: "100-0001", prefecture: "東京都", address1: `千代田区E2E町${r}`, address2: "", phone: "09011112222" };
    const { orderId, listingId } = await seedOrder(seller, buyer, title, address);
    // 取引完了まで進める（入金の確定 → 発送 → 完了。DB の関数をそのまま使う）
    await sql(`
      select public.mark_group_paid(o.group_id, 'pi_e2e', o.total) from public.orders o where o.id = ${lit(orderId)};
      update public.orders set status = 'shipped', shipped_at = now(), carrier = 'yamato', tracking_no = 'E2E-1234' where id = ${lit(orderId)};
      select public.finish_order(${lit(orderId)}, false);
    `);
    const net = await one<number>(`select seller_net from public.orders where id = ${lit(orderId)}`);
    expect(await one<string>(`select status from public.orders where id = ${lit(orderId)}`)).toBe("completed");
    expect(await one<string>(`select status from public.listings where id = ${lit(listingId)}`)).toBe("sold");
    expect(await ledgerSum(seller.id)).toBe(net);
    const before = { seller: (await notificationsOf(seller.id)).length, buyer: (await notificationsOf(buyer.id)).length };

    const guest = await browser.newContext();
    try {
      const gp = await guest.newPage();
      await gp.goto(`/items/${listingId}`);
      await expect(gp.getByText("この商品は売り切れました。")).toBeVisible();

      const adm = await asAdmin(context);
      await page.goto(`/admin/orders?q=${encodeURIComponent(title)}`);
      await expect(page.getByText("「テスト取引として戻す」で、注文の取り消し・売上と販売数の戻し・商品の再公開をまとめて行えます")).toBeVisible();
      const row = rowOf(page, title);
      await expect(row.getByText("取引完了", { exact: true })).toBeVisible();
      await row.getByRole("button", { name: "テスト取引として戻す", exact: true }).click();

      // 確かめの窓に、何が起きるかが出る
      const dialog = page.getByRole("dialog", { name: "テスト取引として戻しますか？" });
      await expect(dialog).toContainText("注文を取り消します（返金の手続きはしません。返金待ちの印も外します）");
      await expect(dialog).toContainText("売上と販売数を戻します");
      await expect(dialog).toContainText("商品を公開に戻します");
      await expect(dialog).toContainText("購入者・出品者へのお知らせとメールは送りません");
      await expect(dialog).toContainText("本番の取引には使わないでください。");
      await dialog.getByRole("button", { name: "テスト取引として戻す", exact: true }).click();
      await expect(dialog).toBeHidden();
      const yenNet = `¥${net.toLocaleString("ja-JP")}`;
      await expect(page.locator(".adm-toasts").getByText(`をテスト取引として戻しました。商品は公開に戻りました。出品者の売上の残高から ${yenNet} を引きました。`)).toBeVisible();

      // 行は「キャンセル」になり、ボタンの代わりに「戻し済み」が出る
      await expect(row.getByText("キャンセル", { exact: true })).toBeVisible();
      await expect(row.getByText("テスト取引として戻し済み")).toBeVisible();
      await expect(row.getByRole("button", { name: "テスト取引として戻す", exact: true })).toHaveCount(0);

      // 注文は取り消し（返金の印なし）・商品は公開で販売数0・売手の残高と販売数・購入者の購入数が戻る
      expect(await one<string>(`select status || '/' || needs_refund from public.orders where id = ${lit(orderId)}`)).toBe("cancelled/false");
      expect(await one<string>(`select status || '/' || sales_count from public.listings where id = ${lit(listingId)}`)).toBe("published/0");
      expect(await ledgerSum(seller.id)).toBe(0);
      expect(await one<number>(`select sales_count from public.profiles where id = ${lit(seller.id)}`)).toBe(0);
      expect(await one<number>(`select purchase_count from public.profiles where id = ${lit(buyer.id)}`)).toBe(0);
      expect((await notificationsOf(seller.id)).length, "出品者にお知らせは届かない").toBe(before.seller);
      expect((await notificationsOf(buyer.id)).length, "購入者にお知らせは届かない").toBe(before.buyer);
      expect(await auditOf(orderId)).toContainEqual({ action: "order.test_revert", actor_id: adm.id });

      // 商品が公開の一覧に戻り、商品ページは売り切れでなくなる
      await gp.goto(`/items?q=${encodeURIComponent(title)}`);
      await expect(gp.getByRole("link", { name: title, exact: true })).toBeVisible();
      await gp.goto(`/items/${listingId}`);
      await expect(gp.getByRole("heading", { level: 1 })).toContainText(title);
      await expect(gp.getByText("この商品は売り切れました。")).toHaveCount(0);

      // 操作の記録に残る
      await page.goto(`/admin/logs?q=${orderId}`);
      await expect(page.getByText(`をテスト取引として戻しました（売上の残高から ${yenNet} を引いた）`)).toBeVisible();
    } finally {
      await guest.close();
    }
  });
});
