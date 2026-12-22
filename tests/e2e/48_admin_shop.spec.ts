/* 管理画面: 店舗の販売手数料（0034）
   先方の配送仕様書（2026-12-21）: 店舗の販売手数料は商品代金の 10%、個人登録は 15%。
   店舗の印は、管理者がユーザーの詳細の「販売手数料」の欄で付け外しする（確認の窓つき。記録 user.shop_on / user.shop_off）。
   本人が印を書けないことは DB の試験 25 で見る。率の値はサイト設定（site_settings）から読み、決め打ちしない。 */
import { freshUser, lit, sql } from "./_db";
import { act, asAdmin, auditOf } from "./_d";
import { expect, test } from "./_fixtures";

const pct = (rate: number | string) => `${Math.round(Number(rate) * 1000) / 10}%`;
/** 入力欄に出る % の数（0.080 → "8"） */
const pctNum = (rate: number | string) => String(Math.round(Number(rate) * 1000) / 10);

/** 運営の振込先と受付の状態（架空の値で試す。終わったら前の値に戻す） */
type Acct = {
  transfer_enabled: boolean;
  transfer_bank: string;
  transfer_branch: string;
  transfer_type: string;
  transfer_number: string;
  transfer_holder: string;
};
const ACCT_COLS = "transfer_enabled, transfer_bank, transfer_branch, transfer_type, transfer_number, transfer_holder";
const readAcct = async () => (await sql<Acct>(`select ${ACCT_COLS} from public.site_settings where id`))[0];
const putAcct = (a: Acct) =>
  sql(`update public.site_settings set transfer_enabled = ${a.transfer_enabled}, transfer_bank = ${lit(a.transfer_bank)},
    transfer_branch = ${lit(a.transfer_branch)}, transfer_type = ${lit(a.transfer_type)}, transfer_number = ${lit(a.transfer_number)},
    transfer_holder = ${lit(a.transfer_holder)} where id`);
const CONFLICT = "ほかの管理者が先に振込先か振込の受付を変えました。画面を読み込み直して、今の振込先を確かめてから保存してください。";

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

  test("店舗にする確認の窓を開いたあとでほかの管理者が店舗の率を変えたら、確かめていない率では店舗にせず、読み込み直すように出る（PR #43 の再点検 3）", async ({
    page,
    context,
  }) => {
    await asAdmin(context);
    const seller = await freshUser("e-shopr", { role: "seller" });
    const rates = await ratesOf();
    const [before] = await sql<{ shop_fee_rate: string }>("select shop_fee_rate from public.site_settings where id");
    const other = Number(before.shop_fee_rate) === 0.2 ? "0.190" : "0.200";
    try {
      await page.goto(`/admin/users/${seller.id}`);
      const card = page.locator(".chart-card").filter({ has: page.locator(".card-title", { hasText: /販売手数料$/ }) });
      await card.getByRole("button", { name: "店舗にする", exact: true }).click();
      const dialog = page.getByRole("dialog");
      await expect(dialog.getByText(`販売手数料が ${rates.base} から ${rates.shop} になります。`)).toBeVisible();
      // 確認の窓を開いたあとで、ほかの管理者が店舗の率を替えた
      await sql(`update public.site_settings set shop_fee_rate = ${other} where id`);
      await dialog.getByRole("button", { name: "店舗にする", exact: true }).click();
      await expect(
        dialog.getByRole("alert").filter({ hasText: "販売手数料の率が変わりました。画面を読み込み直して、今の率を確かめてから操作してください。" }),
      ).toBeVisible();
      // 確かめていない率では店舗にしない（記録も残らない）
      expect(await isShop(seller.id)).toBe(false);
      expect((await auditOf(seller.id)).map((a) => a.action)).not.toContain("user.shop_on");
      // 読み込み直すと今の率が出て、店舗にできる
      await page.reload();
      await act(page, card, { button: "店舗にする", title: "を店舗にする", confirm: "店舗にする", done: "店舗にしました。" });
      expect(await isShop(seller.id)).toBe(true);
      await expect(card.getByText(`店舗（承認済み）・手数料 ${pct(other)}`, { exact: true })).toBeVisible();
    } finally {
      await sql(`update public.site_settings set shop_fee_rate = ${lit(before.shop_fee_rate)} where id`);
    }
  });

  test("店舗にする確認の窓を開いたあとでほかの管理者が個人の率を変えたら、替わる前の率が違うので断る（PR #43 の4回目の点検）", async ({ page, context }) => {
    await asAdmin(context);
    const seller = await freshUser("e-shopf", { role: "seller" });
    const rates = await ratesOf();
    const [before] = await sql<{ fee_rate: string }>("select fee_rate from public.site_settings where id");
    const other = Number(before.fee_rate) === 0.05 ? "0.060" : "0.050";
    try {
      await page.goto(`/admin/users/${seller.id}`);
      const card = page.locator(".chart-card").filter({ has: page.locator(".card-title", { hasText: /販売手数料$/ }) });
      await card.getByRole("button", { name: "店舗にする", exact: true }).click();
      const dialog = page.getByRole("dialog");
      await expect(dialog.getByText(`販売手数料が ${rates.base} から ${rates.shop} になります。`)).toBeVisible();
      // 確認の窓を開いたあとで、ほかの管理者が個人の率を下げた（店舗にすると、実は引き上げになる）
      await sql(`update public.site_settings set fee_rate = ${other} where id`);
      await dialog.getByRole("button", { name: "店舗にする", exact: true }).click();
      await expect(
        dialog.getByRole("alert").filter({ hasText: "販売手数料の率が変わりました。画面を読み込み直して、今の率を確かめてから操作してください。" }),
      ).toBeVisible();
      expect(await isShop(seller.id)).toBe(false);
      // 読み込み直すと今の率が出る
      await page.reload();
      await card.getByRole("button", { name: "店舗にする", exact: true }).click();
      await expect(dialog.getByText(`販売手数料が ${pct(other)} から ${rates.shop} になります。`)).toBeVisible();
    } finally {
      await sql(`update public.site_settings set fee_rate = ${lit(before.fee_rate)} where id`);
    }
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

  test("開いたままの古い設定の画面でほかの項目だけ保存しても、ほかの管理者が替えた店舗の率を前の値に戻さず、保存のあとは入力欄が今の値にそろう（PR #43 の点検 P2）", async ({ page, context }) => {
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

      // 保存できたら、入力欄と比べる元が今の値（ほかの管理者の率）にそろう（PR #43 の再点検 P2）
      const shop = page.getByLabel("店舗の手数料率（%）", { exact: true });
      await expect(shop).toHaveValue(pctNum(other));
      await expect(page.getByRole("button", { name: "設定を保存", exact: true })).toBeVisible();
      // 元の率に戻す保存もできる（「変えた項目がありません」にならない）
      await shop.fill(pctNum(before.shop_fee_rate));
      await page.getByRole("button", { name: "設定を保存（1項目）" }).click();
      await expect(dialog).toContainText("店舗の手数料率");
      await dialog.getByRole("button", { name: "保存する", exact: true }).click();
      await expect(dialog).toBeHidden();
      const [back] = await sql<{ shop_fee_rate: string }>("select shop_fee_rate from public.site_settings where id");
      expect(Number(back.shop_fee_rate)).toBe(Number(before.shop_fee_rate));
    } finally {
      await sql(`update public.site_settings set shop_fee_rate = ${lit(before.shop_fee_rate)}, auto_complete_days = ${before.auto_complete_days} where id`);
    }
  });

  test("開いたままの古い設定の画面から口座番号だけ直しても、ほかの管理者が替えた振込先と混ざらず、読み込み直すように出る（PR #43 の点検 P1）", async ({
    page,
    context,
  }) => {
    await asAdmin(context);
    const seen: Acct = {
      transfer_enabled: false,
      transfer_bank: "テスト銀行",
      transfer_branch: "本店",
      transfer_type: "ordinary",
      transfer_number: "1111111",
      transfer_holder: "カ）テスト",
    };
    const other: Acct = {
      transfer_enabled: false,
      transfer_bank: "あおば銀行",
      transfer_branch: "北支店",
      transfer_type: "checking",
      transfer_number: "4444444",
      transfer_holder: "カ）アオバ",
    };
    const before = await readAcct();
    try {
      await putAcct(seen);
      await page.goto("/admin/settings");
      const number = page.getByLabel("口座番号（7桁）", { exact: true });
      await expect(number).toHaveValue(seen.transfer_number);
      // 画面を開いたあとで、ほかの管理者が振込先を替えた
      await putAcct(other);
      // この画面では口座番号だけを直して保存する
      await number.fill("3333333");
      await page.getByRole("button", { name: "設定を保存（1項目）" }).click();
      const dialog = page.getByRole("dialog", { name: "設定を変えますか？" });
      await expect(dialog).toContainText("口座番号（7桁）");
      await dialog.getByRole("button", { name: "保存する", exact: true }).click();
      await expect(dialog).toBeHidden();
      await expect(page.getByRole("alert").filter({ hasText: CONFLICT })).toBeVisible();
      // 混ざらない（ほかの管理者の振込先のまま）
      expect(await readAcct()).toEqual(other);

      // 読み込み直すと今の振込先が出て、直して保存できる
      await page.reload();
      await expect(page.getByLabel("銀行名", { exact: true })).toHaveValue(other.transfer_bank);
      await expect(number).toHaveValue(other.transfer_number);
      await number.fill("3333333");
      await page.getByRole("button", { name: "設定を保存（1項目）" }).click();
      await dialog.getByRole("button", { name: "保存する", exact: true }).click();
      await expect(dialog).toBeHidden();
      await expect(page.locator(".adm-toasts").getByText("設定を保存しました。")).toBeVisible();
      expect(await readAcct()).toEqual({ ...other, transfer_number: "3333333" });
    } finally {
      await putAcct(before);
    }
  });

  test("受付オフの画面を開いたあとでほかの管理者が受付をオンにしたら、古い画面から口座番号を直しても断る（PR #43 の再点検 P1）", async ({ page, context }) => {
    await asAdmin(context);
    const seen: Acct = {
      transfer_enabled: false,
      transfer_bank: "テスト銀行",
      transfer_branch: "本店",
      transfer_type: "ordinary",
      transfer_number: "1111111",
      transfer_holder: "カ）テスト",
    };
    const before = await readAcct();
    try {
      await putAcct(seen);
      await page.goto("/admin/settings");
      await expect(page.getByRole("checkbox", { name: "銀行振込の受付", exact: true })).not.toBeChecked();
      const number = page.getByLabel("口座番号（7桁）", { exact: true });
      await expect(number).toHaveValue(seen.transfer_number);
      // 画面を開いたあとで、ほかの管理者が受付だけオンにした（振込先の5つはそのまま）
      await sql("update public.site_settings set transfer_enabled = true where id");
      // この画面では、受付オフのつもりで口座番号を直して保存する
      await number.fill("3333333");
      await page.getByRole("button", { name: "設定を保存（1項目）" }).click();
      const dialog = page.getByRole("dialog", { name: "設定を変えますか？" });
      await dialog.getByRole("button", { name: "保存する", exact: true }).click();
      await expect(dialog).toBeHidden();
      await expect(page.getByRole("alert").filter({ hasText: CONFLICT })).toBeVisible();
      // 直した口座が、受付オンのまま購入者に出ない
      expect(await readAcct()).toEqual({ ...seen, transfer_enabled: true });
    } finally {
      await putAcct(before);
    }
  });
});
