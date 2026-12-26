/* つぶやきの URL を断る・承認済みの店舗のメニューの「つぶやく」「本人確認」を押せなくする（0041。先方の追加の依頼 ㊺㊻） */
import { cast, freshUser, lit, loginAs, sql } from "./_db";
import { rand } from "./_b";
import { expect, test } from "./_fixtures";

test("つぶやきに URL を入れると断られ、消すと投稿できる", async ({ page, context }) => {
  const seller = await freshUser("u-sel", { role: "seller" });
  await loginAs(context, seller);
  await page.goto("/mypage/tweets");
  const body = `今日のつぶやき ${rand()}`;
  await page.getByLabel("つぶやきの本文").fill(`${body} https://example.com/a`);
  await expect(page.getByText("つぶやきにURLは載せられません。", { exact: false }).first()).toBeVisible();
  await expect(page.getByRole("button", { name: "つぶやく", exact: true })).toBeDisabled();
  await page.getByLabel("つぶやきの本文").fill(body);
  await page.getByRole("button", { name: "つぶやく", exact: true }).click();
  await expect.poll(async () => (await sql(`select 1 from public.posts where body = ${lit(body)}`)).length).toBe(1);
});

test("承認済みの店舗のメニューでは、つぶやくと本人確認が灰色でリンクにならない。ふつうの出品者は今までどおり", async ({ page, context, browser }) => {
  const owner = await freshUser("u-shop", { role: "seller" });
  const a = await cast("admin");
  await sql(`
    insert into public.shops (user_id, name, rep_name, address, phone, email, payee_name, status, created_via, decided_at, decided_by)
    values (${lit(owner.id)}, ${lit(`試験の店 ${rand()}`)}, '試験 代表', '東京都千代田区試験町1-2-3', '0300000000',
            ${lit(`shop-${rand()}@example.test`)}, 'シケン ダイヒョウ', 'approved', 'admin', now(), ${lit(a.id)});
    update public.profiles set role = 'seller', is_shop = true where id = ${lit(owner.id)};
  `);
  await loginAs(context, owner);
  await page.goto("/mypage");
  const off = page.locator('[aria-disabled="true"]');
  await expect(off.filter({ hasText: "つぶやく" })).toHaveCount(1);
  await expect(off.filter({ hasText: "本人確認" })).toHaveCount(1);
  await expect(page.locator('a[href="/kyc"]')).toHaveCount(0);

  const sc = await browser.newContext();
  try {
    await loginAs(sc, await freshUser("u-sel", { role: "seller" }));
    const sp = await sc.newPage();
    await sp.goto("/mypage");
    await expect(sp.locator('a[href="/mypage/tweets"]').first()).toBeVisible();
    await expect(sp.locator('[aria-disabled="true"]').filter({ hasText: "つぶやく" })).toHaveCount(0);
  } finally {
    await sc.close();
  }
});
