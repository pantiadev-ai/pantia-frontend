/* 管理画面: 週間ランキングの固定（先方の声 ㉝）と、右上のベル（先方の声 ㉞）。2026-12-01
   ・ランキング: 運営が女の子・商品を1〜10位に固定し、空いた順位は自動の集計で埋まる（社長の決め「上に固定＋残りは自動」）。
     公開のランキングには「運営のおすすめ」と出る。出せない相手（非公開にした商品など）の固定は飛ばす。
     固定の表は全員で1つなので、試験の最後に自分の固定を必ず消す（ほかの試験のランキングを動かさない）。
   ・ベル: 押すと未処理の一覧（件数とその画面へのリンク）が開き、押すとその画面へ移って閉じる。
   375px の幅で横にはみ出さないかは 90_layout.mobile.spec.ts。 */
import type { Page } from "@playwright/test";
import { freshUser, lit, seedListing, sql } from "./_db";
import { act, asAdmin, auditOf, closeKyc, rid, rowOf, seedKyc } from "./_d";
import { expect, test } from "./_fixtures";

async function pinsOf(targetId: string) {
  return sql<{ kind: string; position: number; pinned_by: string }>(
    `select kind, position, pinned_by from public.ranking_pins where target_id = ${lit(targetId)}`,
  );
}

/** 管理画面の「探して固定する」で探し、順位を選んで固定する */
async function pinFromSearch(page: Page, tab: "sellers" | "listings", q: string, name: string, position: number) {
  await page.goto(tab === "sellers" ? `/admin/ranking?q=${encodeURIComponent(q)}` : `/admin/ranking?tab=listings&q=${encodeURIComponent(q)}`);
  const row = rowOf(page, name).last();
  await row.getByRole("combobox", { name: `「${name}」を固定する順位` }).selectOption(String(position));
  await act(page, row, { button: "固定する", title: "順位を固定しますか？", confirm: "固定する", done: `${position}位に固定しました。` });
}

test.describe("週間ランキングの固定", () => {
  test("女の子を1位に固定すると公開のランキングの先頭に「運営のおすすめ」つきで出て、外すと自動に戻る", async ({ page, context }) => {
    const adm = await asAdmin(context);
    const name = `E2E固定${rid()}`;
    // 公開の名前（public_name）は、売手なら nickname がそのまま入る（0002 の generated 列）
    const girl = await freshUser("e-rank", { role: "seller", nickname: name });
    try {
      await page.goto("/admin/ranking");
      await expect(page.getByRole("heading", { name: "ランキング", level: 1 })).toBeVisible();
      await expect(page.getByRole("link", { name: /ランキング/ }).first()).toBeVisible();

      await pinFromSearch(page, "sellers", name, name, 1);
      expect(await pinsOf(girl.id)).toEqual([{ kind: "sellers", position: 1, pinned_by: adm.id }]);
      expect((await auditOf("sellers:1")).map((a) => a.action)).toContain("ranking.pin");

      // 管理画面: 固定の一覧に出て、公開のランキングにも出ている
      await page.goto("/admin/ranking");
      const pinned = rowOf(page, name).first();
      await expect(pinned).toContainText("1位");
      await expect(pinned).toContainText("出ています");

      // 公開のランキング: 先頭に出て「運営のおすすめ」の印、注記にも書く
      await page.goto("/ranking");
      const first = page.locator(".cat-rank-row").first();
      await expect(first.locator("a.cat-rank-title")).toHaveAttribute("href", `/sellers/${girl.id}`);
      await expect(first.locator(".cat-pin")).toHaveText("運営のおすすめ");
      await expect(page.locator(".cat-note").first()).toContainText("運営のおすすめを含みます");
      // 同じ人が自動の分に重ならない
      await expect(page.locator(`a.cat-rank-title[href="/sellers/${girl.id}"]`)).toHaveCount(1);

      // トップの週間ランキングでも、その行に「運営のおすすめ」の札が出る（先方 2026-12-04「どこに表示されるか」。注記の一言だけでは、どの行か分からなかった）
      await page.goto("/");
      await expect(page.locator(`a.rank-item[href="/sellers/${girl.id}"] .cat-pin`)).toHaveText("運営のおすすめ");

      // 外すと自動に戻る
      await page.goto("/admin/ranking");
      await act(page, rowOf(page, name).first(), { button: "外す", title: "固定を外しますか？", confirm: "外す", done: "1位の固定を外しました。" });
      expect(await pinsOf(girl.id)).toEqual([]);
      expect((await auditOf("sellers:1")).map((a) => a.action)).toContain("ranking.unpin");
      await page.goto("/ranking");
      await expect(page.locator(`a.cat-rank-title[href="/sellers/${girl.id}"] ~ .cat-rank-sub .cat-pin`)).toHaveCount(0);
    } finally {
      await sql(`delete from public.ranking_pins where target_id = ${lit(girl.id)}`);
    }
  });

  test("商品を固定でき、非公開にすると公開のランキングから外れて管理画面に「いま出せない」と出る", async ({ page, context }) => {
    await asAdmin(context);
    const seller = await freshUser("e-rank-s", { role: "seller", nickname: `E2E売手${rid()}` });
    const title = `E2E固定商品${rid()}`;
    const id = await seedListing(seller, { title });
    try {
      await pinFromSearch(page, "listings", title, title, 2);
      expect(await pinsOf(id)).toEqual([expect.objectContaining({ kind: "listings", position: 2 })]);

      await page.goto("/ranking?tab=listings");
      const mine = page.locator(".cat-rank-row", { has: page.locator(`a.cat-rank-title[href="/items/${id}"]`) });
      await expect(mine.locator(".cat-pin")).toHaveText("運営のおすすめ");
      await page.goto("/");
      await expect(page.locator(`a.rank-item[href="/items/${id}"] .cat-pin`)).toHaveText("運営のおすすめ");

      // 非公開にすると、固定は残るが公開のランキングには出さない
      await sql(`update public.listings set status = 'private' where id = ${lit(id)}`);
      await page.goto("/ranking?tab=listings");
      await expect(page.locator(`a.cat-rank-title[href="/items/${id}"]`)).toHaveCount(0);
      await page.goto("/admin/ranking?tab=listings");
      await expect(rowOf(page, title).first()).toContainText("いま出せないため自動で埋めています");

      // 固定できない商品（非公開）は、探しても出ない
      await page.goto(`/admin/ranking?tab=listings&q=${encodeURIComponent(title)}`);
      await expect(page.getByText(`条件に合う商品はありません。`)).toBeVisible();
    } finally {
      await sql(`delete from public.ranking_pins where target_id = ${lit(id)}`);
      await sql(`update public.listings set status = 'deleted' where id = ${lit(id)}`);
    }
  });
});

test.describe("右上のベル", () => {
  test("押すと未処理の一覧が開き、項目を押すとその画面へ移って閉じる。外を押しても閉じる", async ({ page, context }) => {
    await asAdmin(context);
    const user = await freshUser("e-bell", { role: "seller", kyc: "unsubmitted" });
    const kyc = await seedKyc(user);
    try {
      await page.goto("/admin");
      const bell = page.getByRole("button", { name: /^お知らせ/ });
      await expect(bell).toHaveAttribute("aria-expanded", "false");
      await bell.click();
      const pop = page.getByRole("region", { name: "未処理のお知らせ" });
      await expect(pop).toBeVisible();
      await expect(bell).toHaveAttribute("aria-expanded", "true");
      const kycLink = pop.getByRole("link", { name: /本人確認（KYC）の審査待ち/ });
      await expect(kycLink).toContainText(/\d+件/);

      // 外を押すと閉じる
      await page.locator(".content").click({ position: { x: 5, y: 5 } });
      await expect(pop).toBeHidden();

      // 項目を押すと、その画面へ移って閉じる
      await bell.click();
      await pop.getByRole("link", { name: /本人確認（KYC）の審査待ち/ }).click();
      await expect(page).toHaveURL(/\/admin\/kyc$/);
      await expect(page.getByRole("region", { name: "未処理のお知らせ" })).toBeHidden();

      // Esc でも閉じる。下の「ダッシュボードを開く」で戻れる
      await page.getByRole("button", { name: /^お知らせ/ }).click();
      await expect(page.getByRole("region", { name: "未処理のお知らせ" })).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(page.getByRole("region", { name: "未処理のお知らせ" })).toBeHidden();
      await page.getByRole("button", { name: /^お知らせ/ }).click();
      await page.getByRole("region", { name: "未処理のお知らせ" }).getByRole("link", { name: "ダッシュボードを開く →" }).click();
      await expect(page).toHaveURL(/\/admin$/);
    } finally {
      await closeKyc(kyc.id);
    }
  });
});
