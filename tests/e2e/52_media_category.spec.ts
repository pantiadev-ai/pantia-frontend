/* カテゴリ「画像・動画」（0042。先方の追加の依頼 ㊴㊵㊶㊷）。
   出品（着用日数なし・隠す注意・代理配送なし）→ 購入（お届け先と送料なし）→ 送付の連絡 → 受け取り。細かい決まりは DB の試験 33 で見る */
import { freshUser, lit, loginAs, seedListing, sql } from "./_db";
import { freshPair, orderRow, pngImage, rand } from "./_b";
import { expect, test } from "./_fixtures";

test("画像・動画を選ぶと着用日数と代理配送の欄が消え、隠す注意が出て、着用日数なしで出品できる", async ({ page, context }) => {
  const seller = await freshUser("m-sel", { role: "seller" });
  await loginAs(context, seller);
  await page.goto("/listings/new");
  await expect(page.getByLabel("着用日数")).toBeVisible();
  // 無修正の画像を断る注意は、カテゴリを選ぶ前から出す（写真はカテゴリより先に選ぶ）
  await expect(page.getByTestId("photo-mask-note")).toContainText("商品写真への無修正画像のアップロードは禁止です。");
  await expect(page.getByTestId("photo-mask-note")).toContainText("性器等には、アイコン・モザイク・ぼかし等で必ず修正を入れてください。");
  await expect(page.getByTestId("media-mask-note")).toHaveCount(0);
  // 先に「代理配送で送る」を選んでいても、画像・動画に替えたら代理配送と送料の行は残らない（説明画像の2枚目）
  await page.getByRole("radio", { name: /代理配送で送る/ }).check();
  await expect(page.locator(".lf-pp-proxy")).toBeVisible();

  await page.locator('input[type="file"]').setInputFiles({ name: "a.png", mimeType: "image/png", buffer: await pngImage() });
  await expect(page.getByRole("img", { name: "画像 1" })).toBeVisible();
  await page.getByLabel("カテゴリ").selectOption("media");
  await expect(page.getByLabel("着用日数")).toHaveCount(0);
  await expect(page.getByTestId("media-mask-note")).toContainText("モザイク");
  await expect(page.getByTestId("media-delivery-hint")).toBeVisible();
  await expect(page.getByText("代理配送で送る")).toHaveCount(0);
  await expect(page.locator(".lf-pp-proxy")).toHaveCount(0);
  await expect(page.locator(".lf-pp-light")).toHaveCount(0);
  await expect(page.locator(".price-preview")).not.toContainText("ゆうパック");

  const title = `E2E画像 ${rand()}`;
  await page.getByLabel("商品タイトル").fill(title);
  await page.getByLabel("商品説明").fill("E2E の試験で出品した画像のセットです。");
  await page.getByLabel("販売価格（円）").fill("3000");
  await page.getByRole("button", { name: "🎀 出品する" }).click();
  await expect(page.getByRole("dialog", { name: "出品完了！" })).toBeVisible();
  const rows = await sql<{ id: string; category: string; worn_days: number | null; status: string }>(
    `select id, category, worn_days, status from public.listings where title = ${lit(title)}`,
  );
  expect(rows[0]).toMatchObject({ category: "media", worn_days: null, status: "published" });

  // カテゴリで絞った一覧に出る
  await page.goto(`/items?category=media&q=${encodeURIComponent(title)}`);
  await expect(page.getByText(title).first()).toBeVisible();
});

test("画像・動画は代理配送と送料が出ず、お届け先なしで買え、送付の連絡から受け取りまで進む", async ({ page, context, browser }) => {
  const { seller, buyer } = await freshPair();
  const id = await seedListing(seller, { title: `E2E画像 ${rand()}`, category: "media", price: 3000 });
  await loginAs(context, buyer);

  await page.goto(`/items/${id}`);
  await expect(page.getByTestId("media-delivery")).toBeVisible();
  await expect(page.getByTestId("ship-fees")).toHaveCount(0);
  await expect(page.getByTestId("proxy-choice")).toHaveCount(0);
  await page.getByRole("button", { name: "🛍 カートに入れる" }).click();
  await expect(page.getByRole("status").filter({ hasText: "カートに入れました。" })).toBeVisible();

  await page.goto("/cart");
  await page.getByRole("button", { name: "購入手続きへ" }).click();
  await expect(page.getByTestId("checkout-media")).toBeVisible();
  await expect(page.getByTestId("checkout-shipping")).toHaveCount(0);
  await expect(page.getByTestId("checkout-proxy")).toHaveCount(0);
  await expect(page.getByLabel("郵便番号")).toHaveCount(0);
  await expect(page.getByTestId("checkout-total")).toHaveText("¥3,000");
  await page.getByRole("checkbox", { name: /を確かめました/ }).check();
  await page.getByRole("button", { name: "注文を確定してお支払いへ" }).click();
  await expect(page).toHaveURL(/\/checkout\/mock\?group=/);
  const [o] = await sql<{ id: string; group_id: string; total: number; n: number }>(
    `select o.id, o.group_id, o.total, (select count(*)::int from public.order_addresses a where a.order_id = o.id) as n
     from public.orders o where o.listing_id = ${lit(id)}`,
  );
  expect(o).toMatchObject({ total: 3000, n: 0 });
  await sql(`select public.mark_group_paid(${lit(o.group_id)}, 'e2e', 3000)`);

  const sc = await browser.newContext();
  try {
    await loginAs(sc, seller);
    const sp = await sc.newPage();
    sp.on("dialog", (d) => void d.accept());
    await sp.goto(`/orders/${o.id}`);
    await expect(sp.getByTestId("ship-step-1")).toHaveCount(0);
    await sp.getByRole("button", { name: "画像・動画を送ったことを連絡する" }).click();
    await expect.poll(async () => (await orderRow(o.id)).status).toBe("shipped");
  } finally {
    await sc.close();
  }

  page.on("dialog", (d) => void d.accept());
  await page.goto(`/orders/${o.id}`);
  await expect(page.getByTestId("order-media")).toBeVisible();
  await expect(page.locator("span.chip", { hasText: "送付済み" })).toBeVisible();
  await page.getByRole("button", { name: "受け取りました" }).click();
  await expect.poll(async () => (await orderRow(o.id)).status).toBe("completed");
});
