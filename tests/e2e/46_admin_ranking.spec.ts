/* 管理画面: 週間ランキングの固定（先方の声 ㉝）と、右上のベル（先方の声 ㉞）。2026-12-01
   ・ランキング: 運営が女の子・商品を1〜10位に固定し、空いた順位は自動の集計で埋まる（社長の決め「上に固定＋残りは自動」）。
     出せない相手（非公開にした商品など）の固定は飛ばす。公開の画面と公開の weekly_ranking には、固定した行も件数（販売数）も出さない。
   ・おすすめ（先方の依頼 2026-12-30）: 順位とは別の機能。/admin/recommendations で選んだ相手だけに「おすすめ」の札が付き、順位は動かない。
     固定の表は全員で1つなので、試験の最後に自分の固定を必ず消す（ほかの試験のランキングを動かさない）。
   ・ベル: 押すと未処理の一覧（件数とその画面へのリンク）が開き、押すとその画面へ移って閉じる。
   375px の幅で横にはみ出さないかは 90_layout.mobile.spec.ts。 */
import type { Page } from "@playwright/test";
import { anonClient } from "./_a";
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

/** 順位の決め方の説明は、公開の画面のどこにも書かない（社長の指示 2026-12-30） */
const NO_NOTE = /集計しています|おすすめを含みます|運営が順位|順位を決めて|をもとに、運営/;

async function recsOf(targetId: string) {
  return sql<{ kind: string; created_by: string }>(`select kind, created_by from public.recommendations where target_id = ${lit(targetId)}`);
}

/** /admin/recommendations で探し、おすすめにする */
async function recommendFromSearch(page: Page, tab: "sellers" | "listings", name: string) {
  await page.goto(`/admin/recommendations?${tab === "listings" ? "tab=listings&" : ""}q=${encodeURIComponent(name)}`);
  await act(page, rowOf(page, name).last(), { button: "おすすめにする", title: "おすすめにしますか？", confirm: "おすすめにする", done: "おすすめにしました。" });
}

/** 公開のランキングの中に、件数（販売数・今週の注文数）と固定の印が無い。画面の文と、HTML・RSC のデータの両方を見る */
async function expectNoCounts(page: Page, path: string, rows: string) {
  await page.goto(path);
  await expect(page.locator(rows).first()).toBeVisible();
  for (const text of await page.locator(rows).allInnerTexts()) {
    expect(text, path).not.toMatch(/📦|今週|\d件|(?<!E2E)固定/); // 「E2E固定…」は試験が残した商品の題名
  }
  const html = await (await page.request.get(path)).text();
  expect(html, path).not.toMatch(/今週\s*(<!-- -->)?\s*\d+/);
  expect(html, path).not.toMatch(NO_NOTE);
  expect(html, path).not.toMatch(/weekOrders|salesCount|sales_count|pinned|運営のおすすめ/);
}

test.describe("週間ランキングの順位の操作とおすすめ", () => {
  // 管理画面と公開の画面を何度も行き来するので、既定の60秒では足りない
  test.describe.configure({ timeout: 150_000 });

  test("ランキングの決め方の説明は、公開の画面に出ない", async ({ page }) => {
    for (const path of ["/", "/ranking", "/ranking?tab=listings", "/help", "/terms", "/how-to-buy"]) {
      const res = await page.request.get(path);
      expect(res.status(), path).toBe(200);
      expect(await res.text(), path).not.toMatch(NO_NOTE);
    }
  });

  test("女の子を1位に固定すると先頭に出るが、公開の画面には固定も件数も出ない。外すと固定が消える", async ({ page, context }) => {
    const adm = await asAdmin(context);
    const name = `E2E順位${rid()}`;
    // 公開の名前（public_name）は、売手なら nickname がそのまま入る（0002 の generated 列）
    const girl = await freshUser("e-rank", { role: "seller", nickname: name });
    try {
      await page.goto("/admin/ranking");
      await expect(page.getByRole("heading", { name: "ランキング", level: 1 })).toBeVisible();

      await pinFromSearch(page, "sellers", name, name, 1);
      expect(await pinsOf(girl.id)).toEqual([{ kind: "sellers", position: 1, pinned_by: adm.id }]);
      expect((await auditOf("sellers:1")).map((a) => a.action)).toContain("ranking.pin");

      // 管理画面: 固定の一覧に出て、公開のランキングにも出ている
      await page.goto("/admin/ranking");
      const pinned = rowOf(page, name).first();
      await expect(pinned).toContainText("1位");
      await expect(pinned).toContainText("出ています");

      // 公開のランキング: 先頭に出る。固定しただけでは札は付かない。同じ人が自動の分に重ならない
      await expectNoCounts(page, "/ranking", ".cat-rank-row");
      const first = page.locator(".cat-rank-row").first();
      await expect(first.locator("a.cat-rank-title")).toHaveAttribute("href", `/sellers/${girl.id}`);
      await expect(first.locator(".cat-reco")).toHaveCount(0);
      await expect(page.locator(`a.cat-rank-title[href="/sellers/${girl.id}"]`)).toHaveCount(1);
      await expect(page.locator('meta[name="description"]')).toHaveAttribute("content", "女の子と商品の週間ランキング。");

      await expectNoCounts(page, "/", "a.rank-item");
      await expect(page.locator(`a.rank-item[href="/sellers/${girl.id}"]`)).toBeVisible();
      await expect(page.locator(`a.rank-item[href="/sellers/${girl.id}"] .cat-reco`)).toHaveCount(0);

      // 公開で呼べる関数の返り値にも、件数と固定の印が無い。運営用の関数は呼べない
      const { data } = await anonClient().rpc("weekly_ranking", { p_kind: "sellers", p_limit: 50 });
      const row = (data as Record<string, unknown>[]).find((r) => r.id === girl.id)!;
      expect(Object.keys(row).filter((k) => ["pinned", "n", "sales_count", "score"].includes(k))).toEqual([]);
      expect((await anonClient().rpc("weekly_ranking_rows", { p_kind: "sellers", p_limit: 10 })).error).not.toBeNull();

      await page.goto("/admin/ranking");
      await act(page, rowOf(page, name).first(), { button: "外す", title: "固定を外しますか？", confirm: "外す", done: "1位の固定を外しました。" });
      expect(await pinsOf(girl.id)).toEqual([]);
      expect((await auditOf("sellers:1")).map((a) => a.action)).toContain("ranking.unpin");
    } finally {
      await sql(`delete from public.ranking_pins where target_id = ${lit(girl.id)}`);
    }
  });

  test("商品を固定でき、非公開にすると公開のランキングから外れて管理画面に「いま出せない」と出る", async ({ page, context }) => {
    await asAdmin(context);
    const seller = await freshUser("e-rank-s", { role: "seller", nickname: `E2E売手${rid()}` });
    const title = `E2E順位商品${rid()}`;
    const id = await seedListing(seller, { title });
    try {
      await pinFromSearch(page, "listings", title, title, 2);
      expect(await pinsOf(id)).toEqual([expect.objectContaining({ kind: "listings", position: 2 })]);

      await expectNoCounts(page, "/ranking?tab=listings", ".cat-rank-row");
      const mine = page.locator(".cat-rank-row", { has: page.locator(`a.cat-rank-title[href="/items/${id}"]`) });
      await expect(mine).toHaveCount(1);
      await expect(mine.locator(".cat-reco")).toHaveCount(0);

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

  test("おすすめに選んだ女の子・商品だけに「おすすめ」の札が付き、外すと消える。順位は動かない", async ({ page, context }) => {
    const adm = await asAdmin(context);
    const name = `E2Eおすすめ${rid()}`;
    const title = `E2Eおすすめ商品${rid()}`;
    const girl = await freshUser("e-reco", { role: "seller", nickname: name });
    const id = await seedListing(girl, { title });
    try {
      // ランキングに必ず出るように、順位は別に固定しておく（女の子3位・商品3位）
      await pinFromSearch(page, "sellers", name, name, 3);
      await pinFromSearch(page, "listings", title, title, 3);

      await page.goto("/admin");
      await page.getByRole("navigation", { name: "管理メニュー" }).getByRole("link", { name: /おすすめ/ }).click();
      await expect(page.getByRole("heading", { name: "おすすめ", level: 1 })).toBeVisible();
      await recommendFromSearch(page, "sellers", name);
      await recommendFromSearch(page, "listings", title);
      expect(await recsOf(girl.id)).toEqual([{ kind: "sellers", created_by: adm.id }]);
      expect(await recsOf(id)).toEqual([{ kind: "listings", created_by: adm.id }]);
      expect((await auditOf(`sellers:${girl.id}`)).map((a) => a.action)).toContain("recommendation.add");
      await page.goto("/admin/recommendations");
      await expect(rowOf(page, name).first()).toContainText("3位に札が出ています");

      for (const [path, href, i] of [
        ["/ranking", `/sellers/${girl.id}`, 2],
        ["/ranking?tab=listings", `/items/${id}`, 2],
      ] as const) {
        await page.goto(path);
        const row = page.locator(".cat-rank-row").nth(i);
        await expect(row.locator("a.cat-rank-title")).toHaveAttribute("href", href);
        await expect(row.locator(".cat-reco")).toHaveText("おすすめ");
      }
      await page.goto("/");
      await expect(page.locator(`a.rank-item[href="/sellers/${girl.id}"] .cat-reco`)).toHaveText("おすすめ");
      await expect(page.locator(`a.rank-item[href="/items/${id}"] .cat-reco`)).toHaveText("おすすめ");

      // 外すと札だけ消え、順位は3位のまま
      await page.goto("/admin/recommendations");
      await act(page, rowOf(page, name).first(), { button: "外す", title: "おすすめから外しますか？", confirm: "外す", done: "おすすめから外しました。" });
      expect(await recsOf(girl.id)).toEqual([]);
      expect((await auditOf(`sellers:${girl.id}`)).map((a) => a.action)).toContain("recommendation.remove");
      await page.goto("/ranking");
      const third = page.locator(".cat-rank-row").nth(2);
      await expect(third.locator("a.cat-rank-title")).toHaveAttribute("href", `/sellers/${girl.id}`);
      await expect(third.locator(".cat-reco")).toHaveCount(0);

      // 非公開にした商品は、おすすめのままでも公開のランキングに出ない。管理画面からは外せる
      await sql(`update public.listings set status = 'private' where id = ${lit(id)}`);
      await page.goto("/ranking?tab=listings");
      await expect(page.locator(`a.cat-rank-title[href="/items/${id}"]`)).toHaveCount(0);
      await page.goto("/admin/recommendations?tab=listings");
      await expect(rowOf(page, title).first()).toContainText("いまランキングに出ていません");
      await act(page, rowOf(page, title).first(), { button: "外す", title: "おすすめから外しますか？", confirm: "外す", done: "おすすめから外しました。" });
      expect(await recsOf(id)).toEqual([]);
    } finally {
      await sql(`delete from public.recommendations where target_id in (${lit(girl.id)}, ${lit(id)})`);
      await sql(`delete from public.ranking_pins where target_id in (${lit(girl.id)}, ${lit(id)})`);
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
