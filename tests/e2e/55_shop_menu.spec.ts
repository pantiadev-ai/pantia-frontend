/* 店舗のメニュー（2026-12-30 の先方の依頼）: 使える店舗では、左のメニューの各ページが全キャストの分をまとめて出し、
   ?cast= で絞れる。つぶやきの履歴はキャストごとに最新3件（古い物は消さず、開けば見える）。よその店のキャストは絞れない。 */
import type { Page } from "@playwright/test";
import { overflowOf, seedPost } from "./_a";
import { rand, seedPaidOrder } from "./_b";
import { admin, cast, freshUser, lit, loginAs, seedListing, sql, type Cast } from "./_db";
import { expect, test } from "./_fixtures";

async function seedShop(owner: Cast): Promise<string> {
  const a = await cast("admin");
  const name = `試験の店 ${rand()}`;
  await sql(`
    insert into public.shops (user_id, name, rep_name, address, phone, email, payee_name, status, created_via, decided_at, decided_by)
    values (${lit(owner.id)}, ${lit(name)}, '試験 代表', '東京都千代田区試験町1-2-3', '0300000000',
            ${lit(`shop-${rand()}@example.test`)}, 'シケン ダイヒョウ', 'approved', 'admin', now(), ${lit(a.id)});
    update public.profiles set role = 'seller', is_shop = true where id = ${lit(owner.id)};
  `);
  return name;
}

async function seedCast(owner: Cast, nickname: string): Promise<Cast> {
  const { data, error } = await admin().auth.admin.createUser({
    email: `cast-${crypto.randomUUID()}@cast.pantia.invalid`,
    email_confirm: true,
    user_metadata: { nickname, role: "seller", age: "25" },
    app_metadata: { pantia_shop: owner.id },
    ban_duration: "876000h",
  });
  if (error || !data.user) throw new Error(`キャストを作れませんでした: ${error?.message}`);
  await sql(`select public.shop_create_cast(${lit(owner.id)}, ${lit(data.user.id)}, (now() at time zone 'Asia/Tokyo')::date, 'in_person_id', '')`);
  return { key: nickname, id: data.user.id, email: "", nickname, role: "seller" };
}

const sw = (page: Page) => page.getByRole("group", { name: "キャストで絞る" });

test("店舗のメニューの各ページは全キャストの分をまとめて出し、キャストで絞れる", async ({ page, context }) => {
  test.slow();
  const owner = await freshUser("m-own", { role: "seller" });
  const buyer = await freshUser("m-buy", { role: "buyer" });
  const shopName = await seedShop(owner);
  const a = await seedCast(owner, `あおい${rand()}`);
  const b = await seedCast(owner, `べに${rand()}`);
  const itemA = `品A ${rand()}`;
  const itemB = `品B ${rand()}`;
  const la = await seedListing(a, { title: itemA });
  await seedListing(b, { title: itemB });
  const { orderId } = await seedPaidOrder(buyer, la);

  await loginAs(context, owner);
  await page.goto("/mypage");
  // メニュー: 店舗のアカウントでは使わない「本人確認」「プロフィール」は無い
  const nav = page.getByRole("navigation", { name: "マイページのメニュー" });
  const labels = (await nav.getByRole("link").allInnerTexts()).map((t) => t.replace(/[^\p{L}]/gu, ""));
  for (const l of ["ダッシュボード", "キャスト", "つぶやく", "出品管理", "注文", "売上", "振込", "メッセージ", "お知らせ", "店舗情報", "設定"]) {
    expect(labels, l).toContain(l);
  }
  expect(labels).not.toContain("本人確認");
  expect(labels).not.toContain("プロフィール");
  await expect(page.locator(".pm-name")).toHaveText(shopName);

  // ダッシュボード: 店舗全体の数と、キャストごとの早見
  await expect(page.getByTestId("shop-dash-total")).toContainText("1件");
  const rowA = page.locator(".cast-board-row", { hasText: a.nickname });
  await expect(rowA.locator(`a[href="/orders?cast=${a.id}&status=active"]`)).toHaveText("1件");
  await expect(page.locator(".cast-board-row", { hasText: b.nickname })).toBeVisible();

  // 出品管理: 2人分が印つきで並び、絞ると1人分になる。状態の操作もそのまま（キャストとして書く）
  await nav.getByRole("link", { name: "出品管理" }).click();
  await expect(page).toHaveURL(/\/mypage\/items$/);
  await expect(page.locator(".my-item", { hasText: itemA }).getByTestId("cast-tag")).toContainText(a.nickname);
  await expect(page.locator(".my-item", { hasText: itemB }).getByTestId("cast-tag")).toContainText(b.nickname);
  await sw(page).getByRole("link", { name: b.nickname }).click();
  await expect(page).toHaveURL(new RegExp(`cast=${b.id}`));
  await expect(page.locator(".my-item", { hasText: itemA })).toHaveCount(0);
  await page.locator(".my-item", { hasText: itemB }).getByRole("button", { name: "非公開" }).click();
  await expect.poll(async () => (await sql<{ status: string }>(`select status from public.listings where title = ${lit(itemB)}`))[0]?.status).toBe("private");
  await expect(page.locator(".my-item", { hasText: itemB }).getByRole("link", { name: "編集" })).toHaveAttribute("href", new RegExp(`^/shop/casts/${b.id}/listings/`));

  // キャストを選んで出品する
  await sw(page).getByRole("link", { name: "すべて" }).click();
  await expect(page.locator(".my-item", { hasText: itemA })).toBeVisible();
  await page.getByRole("button", { name: "＋ キャストを選んで出品する" }).click();
  await page.getByRole("dialog").getByRole("link", { name: b.nickname }).click();
  await expect(page).toHaveURL(new RegExp(`/shop/casts/${b.id}/listings/new$`));

  // 注文・売上・メッセージ
  await page.goto("/orders");
  await expect(page.locator(`a.list-row[href="/orders/${orderId}"]`).getByTestId("cast-tag")).toContainText(a.nickname);
  await sw(page).getByRole("link", { name: b.nickname }).click();
  await expect(page.getByText("条件に合う注文はありません。")).toBeVisible();
  await page.goto(`/mypage/sales?cast=${a.id}`);
  await expect(page.getByTestId("shop-sales-total")).toContainText(a.nickname);
  await expect(page.locator(`a.order-item[href="/orders/${orderId}"]`)).toBeVisible();
  await page.goto(`/messages?cast=${a.id}`);
  await expect(sw(page).getByRole("button", { name: a.nickname })).toHaveAttribute("aria-pressed", "true");

  // キャストの画面は縦に全部並べず、タブで分ける
  await page.goto(`/shop/casts/${a.id}`);
  await expect(page.locator(".my-item", { hasText: itemA })).toBeVisible();
  await expect(page.getByLabel("つぶやきの本文")).toHaveCount(0);
  await page.getByRole("navigation", { name: "キャストの管理" }).getByRole("link", { name: "注文" }).click();
  await expect(page.getByTestId("cast-orders").locator(`a[href="/orders/${orderId}"]`)).toBeVisible();
});

test("つぶやきはキャストを選んで書き、履歴はキャストごとに最新3件。古い物は消えず「前のつぶやきも見る」で開ける", async ({ page, context }) => {
  const owner = await freshUser("m-tw", { role: "seller" });
  await seedShop(owner);
  const a = await seedCast(owner, `あおい${rand()}`);
  const b = await seedCast(owner, `べに${rand()}`);
  const tag = rand();
  for (let i = 1; i <= 5; i++) await seedPost(a, `ひとこと${i}番 ${tag}`, { createdAt: `now() - interval '${60 - i} minutes'` });

  await loginAs(context, owner);
  await page.goto("/mypage/tweets");
  const cardA = page.getByTestId("cast-tweets").filter({ hasText: a.nickname });
  await expect(cardA.locator(".tweet-log-item")).toHaveCount(3);
  await expect(cardA).toContainText(`ひとこと5番 ${tag}`);
  await expect(cardA).not.toContainText(`ひとこと2番 ${tag}`);
  await cardA.getByRole("link", { name: /前のつぶやきも見る（全5件）/ }).click();
  await expect(page.locator(".tweet-log-item")).toHaveCount(5);

  // べにを選んで書く
  await sw(page).getByRole("link", { name: b.nickname }).click();
  await expect(page.getByText(`${b.nickname}としてつぶやく`)).toBeVisible();
  const body = `べにのひとこと ${rand()}`;
  await page.getByLabel("つぶやきの本文").fill(body);
  await page.getByRole("button", { name: "つぶやく", exact: true }).click();
  await expect(page.locator(".tweet-log-item", { hasText: body })).toBeVisible();
  expect(await sql(`select author_id from public.posts where body = ${lit(body)}`)).toEqual([{ author_id: b.id }]);
  // 古いつぶやきは消していない
  expect((await sql(`select 1 from public.posts where author_id = ${lit(a.id)}`)).length).toBe(5);
});

test("よその店のキャスト・壊れた値の ?cast= は「すべて」になり、よその店の物は出ない", async ({ page, context }) => {
  const owner = await freshUser("m-a", { role: "seller" });
  const other = await freshUser("m-b", { role: "seller" });
  await seedShop(owner);
  await seedShop(other);
  const mine = await seedCast(owner, `あおい${rand()}`);
  const theirs = await seedCast(other, `よそ${rand()}`);
  const theirItem = `よその品 ${rand()}`;
  const theirPost = `よそのひとこと ${rand()}`;
  await seedListing(theirs, { title: theirItem, status: "draft" });
  await seedPost(theirs, theirPost);
  await loginAs(context, owner);
  for (const path of ["/mypage/items", "/mypage/tweets", "/mypage/sales", "/orders"]) {
    for (const v of [theirs.id, "x"]) {
      await page.goto(`${path}?cast=${v}`);
      await expect(sw(page).getByRole("link", { name: "すべて" }), path).toHaveAttribute("aria-current", "true");
      await expect(sw(page).getByRole("link", { name: mine.nickname }), path).toBeVisible();
      await expect(page.getByText(theirs.nickname), path).toHaveCount(0);
      await expect(page.getByText(theirItem), path).toHaveCount(0);
      await expect(page.getByText(theirPost), path).toHaveCount(0);
    }
  }
});

test("店舗になる前の自分の出品は「店舗」で見える", async ({ page, context }) => {
  const owner = await freshUser("m-old", { role: "seller" });
  const old = `前の品 ${rand()}`;
  await seedListing(owner, { title: old });
  await seedShop(owner);
  await seedCast(owner, `あおい${rand()}`);
  await loginAs(context, owner);
  await page.goto("/mypage/items");
  await expect(page.locator(".my-item", { hasText: old }).getByTestId("cast-tag")).toContainText("店舗");
  await sw(page).getByRole("link", { name: "店舗" }).click();
  await expect(page).toHaveURL(/cast=own/);
  await expect(page.locator(".my-item", { hasText: old })).toBeVisible();
});

test("キャストが多くても、375px で横にはみ出さず、選んだキャストの札が見える", async ({ page, context }) => {
  test.setTimeout(420_000); // キャストを10人作り、11画面を開く
  const owner = await freshUser("m-many", { role: "seller" });
  await seedShop(owner);
  await sql(`update public.shops set cast_limit = 10 where user_id = ${lit(owner.id)}`);
  const casts: Cast[] = [];
  for (let i = 0; i < 10; i++) casts.push(await seedCast(owner, `長い名前のキャスト${i}号${rand()}`.slice(0, 20)));
  const last = casts[9]!;
  await seedListing(last, { title: `長い題名の商品を出品したときの見え方の確かめ ${rand()}` });
  await seedPost(last, "きょうのひとこと");
  await page.setViewportSize({ width: 375, height: 812 });
  await loginAs(context, owner);
  for (const path of ["/mypage", "/shop", `/mypage/items?cast=${last.id}`, `/mypage/tweets?cast=${last.id}`, `/mypage/sales?cast=${last.id}`, `/orders?cast=${last.id}`, `/messages?cast=${last.id}`, "/mypage/tweets", "/mypage/sales", "/shop/legal", `/shop/casts/${last.id}`]) {
    await page.goto(path);
    const o = await overflowOf(page);
    expect(o.scrollWidth, `${path}: ${o.culprits.join(" / ")}`).toBeLessThanOrEqual(o.innerWidth + 1);
    if (path.includes("cast=")) {
      await expect(page.locator('.cast-chip[data-on="1"]'), path).toBeInViewport({ ratio: 0.9 });
      await expect(page.getByLabel("キャストを一覧から選ぶ"), path).toHaveValue(last.id);
    }
  }
  await page.goto("/mypage/items");
  await page.getByLabel("キャストを一覧から選ぶ").selectOption(last.id);
  await expect(page).toHaveURL(new RegExp(`cast=${last.id}`));
});
