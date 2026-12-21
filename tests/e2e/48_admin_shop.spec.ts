/* 管理画面: 店舗の販売手数料（0034）
   先方の配送仕様書（2026-12-21）: 店舗の販売手数料は商品代金の 10%、個人登録は 15%。
   店舗の印は、管理者がユーザーの詳細の「販売手数料」の欄で付け外しする（確認の窓つき。記録 user.shop_on / user.shop_off）。
   本人が印を書けないことは DB の試験 25 で見る。率の値はサイト設定（site_settings）から読み、決め打ちしない。 */
import { freshUser, lit, sql } from "./_db";
import { act, asAdmin, auditOf } from "./_d";
import { expect, test } from "./_fixtures";

const pct = (rate: number | string) => `${Math.round(Number(rate) * 1000) / 10}%`;

async function ratesOf() {
  const [r] = await sql<{ fee_rate: string; shop_fee_rate: string }>("select fee_rate, shop_fee_rate from public.site_settings where id");
  return { base: pct(r.fee_rate), shop: pct(r.shop_fee_rate) };
}

async function isShop(userId: string): Promise<boolean> {
  const [r] = await sql<{ is_shop: boolean }>(`select is_shop from public.profiles where id = ${lit(userId)}`);
  return r.is_shop;
}

test.describe("店舗の販売手数料", () => {
  test("管理者が出品者を店舗にすると率が店舗の率になり、記録が残り、外すと個人の率に戻る", async ({ page, context }) => {
    const adm = await asAdmin(context);
    const seller = await freshUser("e-shop", { role: "seller" });
    const rates = await ratesOf();

    await page.goto(`/admin/users/${seller.id}`);
    const card = page.locator(".chart-card").filter({ has: page.locator(".card-title", { hasText: /販売手数料$/ }) });
    await expect(card.getByText(`個人・手数料 ${rates.base}`, { exact: true })).toBeVisible();

    // 店舗にする（確認の窓に、替わる前と後の率が出る）
    await card.getByRole("button", { name: "店舗にする", exact: true }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByText(`販売手数料が ${rates.base} から ${rates.shop} になります。`)).toBeVisible();
    await dialog.getByRole("button", { name: "やめる", exact: true }).click();
    await expect(dialog).toBeHidden();
    expect(await isShop(seller.id)).toBe(false);

    await act(page, card, { button: "店舗にする", title: "を店舗にする", confirm: "店舗にする", done: "店舗にしました。" });
    await expect(card.getByText(`店舗（承認済み）・手数料 ${rates.shop}`, { exact: true })).toBeVisible();
    await expect(page.locator(".badge").filter({ hasText: /^店舗$/ })).toBeVisible();
    expect(await isShop(seller.id)).toBe(true);
    const on = await auditOf(seller.id);
    expect(on.find((a) => a.action === "user.shop_on")?.actor_id).toBe(adm.id);

    // 記録の画面では、操作の名前ではなく文で読める
    await page.goto(`/admin/logs?q=${seller.id}`);
    await expect(page.getByText(`${adm.nickname}さんが出品者を店舗にしました（販売手数料 ${rates.shop}）`, { exact: true })).toBeVisible();

    // 外す
    await page.goto(`/admin/users/${seller.id}`);
    await act(page, card, { button: "店舗の印を外す", title: "の店舗の印を外す", confirm: "外す", done: "店舗の印を外しました。" });
    await expect(card.getByText(`個人・手数料 ${rates.base}`, { exact: true })).toBeVisible();
    expect(await isShop(seller.id)).toBe(false);
    expect((await auditOf(seller.id)).map((a) => a.action)).toContain("user.shop_off");
  });

  test("購入者の詳細には販売手数料の欄が出ず、サイト設定に店舗の手数料率がある", async ({ page, context }) => {
    await asAdmin(context);
    const buyer = await freshUser("e-shopb", { role: "buyer" });
    await page.goto(`/admin/users/${buyer.id}`);
    await expect(page.getByRole("heading", { name: "ユーザーの詳細", level: 1 })).toBeVisible();
    await expect(page.getByRole("button", { name: "店舗にする", exact: true })).toHaveCount(0);

    const [r] = await sql<{ shop_fee_rate: string }>("select shop_fee_rate from public.site_settings where id");
    await page.goto("/admin/settings");
    await expect(page.getByLabel("店舗の手数料率（%）", { exact: true })).toHaveValue(String(Math.round(Number(r.shop_fee_rate) * 1000) / 10));
  });

  test("開いたままの古い設定の画面でほかの項目だけ保存しても、ほかの管理者が替えた店舗の率を前の値に戻さない（PR #43 の点検 P2）", async ({ page, context }) => {
    await asAdmin(context);
    const [before] = await sql<{ shop_fee_rate: string; auto_complete_days: number }>(
      "select shop_fee_rate, auto_complete_days from public.site_settings where id",
    );
    const days = before.auto_complete_days >= 30 ? before.auto_complete_days - 1 : before.auto_complete_days + 1;
    const other = Number(before.shop_fee_rate) === 0.08 ? "0.090" : "0.080";
    try {
      await page.goto("/admin/settings");
      await expect(page.getByLabel("店舗の手数料率（%）", { exact: true })).toHaveValue(String(Math.round(Number(before.shop_fee_rate) * 1000) / 10));
      // 画面を開いたあとで、ほかの管理者が店舗の率を替えた
      await sql(`update public.site_settings set shop_fee_rate = ${other} where id`);
      // この画面では日数だけを替えて保存する（確認の窓に出るのは日数の1項目だけ）
      await page.getByLabel("自動で取引完了にするまでの日数", { exact: true }).fill(String(days));
      await page.getByRole("button", { name: "設定を保存（1項目）" }).click();
      const dialog = page.getByRole("dialog", { name: "設定を変えますか？" });
      await expect(dialog).toContainText("自動で取引完了にするまでの日数");
      await expect(dialog).not.toContainText("店舗の手数料率");
      await dialog.getByRole("button", { name: "保存する", exact: true }).click();
      await expect(dialog).toBeHidden();
      await expect(page.locator(".adm-toasts").getByText("設定を保存しました。")).toBeVisible();
      const [after] = await sql<{ shop_fee_rate: string; auto_complete_days: number }>(
        "select shop_fee_rate, auto_complete_days from public.site_settings where id",
      );
      expect(after).toEqual({ shop_fee_rate: other, auto_complete_days: days });
    } finally {
      await sql(`update public.site_settings set shop_fee_rate = ${lit(before.shop_fee_rate)}, auto_complete_days = ${before.auto_complete_days} where id`);
    }
  });
});
