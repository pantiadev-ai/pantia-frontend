/* 通知（フォロー・つぶやきのいいね・商品のお気に入り。0045）。お知らせとは別の /reactions と、運営のキャラの /admin/reactions。
   まとめ方・取り消し・ブロック・権限の細かい所は DB の試験 36_reactions.sql で見る */
import { expect, test } from "@playwright/test";
import { admin, cast, freshUser, lit, loginAs, seedListing, sql, userClient, type Cast } from "./_db";
import { freshBuyer, freshSeller, rnd, seedPost } from "./_c";

const follow = (who: Cast, seller: string) => sql(`insert into public.follows (follower_id, seller_id) values (${lit(who.id)}, ${lit(seller)})`);
const like = (who: Cast, post: string) => sql(`insert into public.post_likes (user_id, post_id) values (${lit(who.id)}, ${lit(post)})`);
const favorite = (who: Cast, listing: string) => sql(`insert into public.favorites (user_id, listing_id) values (${lit(who.id)}, ${lit(listing)})`);
const unreadOf = async (owner: string) =>
  (await sql<{ n: number }>(`select count(*)::int as n from public.reactions where owner_id = ${lit(owner)} and read_at is null`))[0]!.n;

/** 承認済みの店舗にする */
async function seedShop(owner: Cast): Promise<void> {
  const a = await cast("admin");
  await sql(`
    insert into public.shops (user_id, name, rep_name, address, phone, email, payee_name, status, created_via, decided_at, decided_by)
    values (${lit(owner.id)}, ${lit(`通知の店 ${rnd()}`)}, '試験 太郎', '東京都千代田区1-1', '0312345678',
            ${lit(`shop-${rnd()}@example.test`)}, 'シケン タロウ', 'approved', 'admin', now(), ${lit(a.id)});
    update public.profiles set role = 'seller', is_shop = true where id = ${lit(owner.id)};
  `);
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

test.describe("通知（フォロー・いいね・お気に入り）", () => {
  test("画面から押したいいね・フォローが、出品者の通知にまとまって出て、開くと既読になり、お知らせには入らない", async ({ page, context, browser }) => {
    const seller = await freshSeller("rx");
    const [b1, b2, b3] = [await freshBuyer("rx1"), await freshBuyer("rx2"), await freshBuyer("rx3")];
    const body = `通知のつぶやき ${rnd()}`;
    const post = await seedPost(seller, body);
    const listing = await seedListing(seller, { price: 3000 });
    await like(b1, post);
    await like(b2, post);
    await favorite(b1, listing);

    // 3人目は画面からフォローする（trigger が画面の操作を止めない）
    const other = await browser.newContext();
    await loginAs(other, b3);
    const op = await other.newPage();
    await op.goto(`/sellers/${seller.id}`);
    const btn = op.getByRole("button", { name: `${seller.nickname}をフォロー` });
    await btn.click();
    await expect(btn).toHaveAttribute("aria-pressed", "true");
    await expect.poll(() => unreadOf(seller.id)).toBe(4);
    // 購入者には入口が無く、開いてもお知らせへ
    await expect(op.getByRole("link", { name: /^通知/ })).toHaveCount(0);
    await op.goto("/reactions");
    await expect(op).toHaveURL(/\/notifications$/);
    await other.close();

    await loginAs(context, seller);
    await page.goto("/items");
    await page.getByRole("navigation", { name: "メインメニュー" }).getByRole("link", { name: "通知（未読 4件）" }).click();
    await expect(page).toHaveURL(/\/reactions$/);
    await expect(page.getByRole("heading", { level: 1, name: "通知" })).toBeVisible();
    const rows = page.locator(".rx-item");
    await expect(rows).toHaveCount(3);
    await expect(rows.nth(0)).toContainText("K***さんがフォローしました");
    const liked = rows.filter({ hasText: "いいね" });
    await expect(liked).toContainText("K***さんほか1人がつぶやきに「いいね」しました");
    await expect(liked).toContainText(body);
    await expect(rows.filter({ hasText: "お気に入り" })).toHaveAttribute("href", `/items/${listing}`);
    await expect.poll(() => unreadOf(seller.id)).toBe(0);
    await liked.click();
    await expect(page).toHaveURL(new RegExp(`/tweets/${post}$`));

    await page.goto("/notifications");
    await expect(page.getByText("未読のお知らせはありません。")).toBeVisible();
    await expect(page.getByRole("navigation", { name: "マイページのメニュー" }).getByRole("link", { name: "💗 通知", exact: true })).toBeVisible();
  });

  test("店舗にはキャスト全員の分がまとめて出て、キャストで絞ると、その人の分だけが既読になる。よその出品者には出ない", async ({ page, context }) => {
    const owner = await freshSeller("rx-shop");
    await seedShop(owner);
    const [a, b] = [await seedCast(owner, `あ${rnd()}`), await seedCast(owner, `い${rnd()}`)];
    const buyer = await freshBuyer("rx-shop");
    await follow(buyer, a.id);
    await follow(buyer, b.id);

    await loginAs(context, owner);
    await page.goto(`/reactions?cast=${a.id}`);
    await expect(page.locator(".rx-item")).toHaveCount(1);
    await expect(page.locator(".rx-item")).toContainText(`${a.nickname}あて`);
    await expect.poll(() => unreadOf(a.id)).toBe(0);
    expect(await unreadOf(b.id)).toBe(1);

    // 大文字の id でも、その人だけに絞る。知らない id なら全員分が出るが、既読にはしない
    await page.goto(`/reactions?cast=${a.id.toUpperCase()}`);
    await expect(page.locator(".rx-item")).toHaveCount(1);
    await page.goto(`/reactions?cast=${crypto.randomUUID()}`, { waitUntil: "networkidle" });
    await expect(page.locator(".rx-item")).toHaveCount(2);
    expect(await unreadOf(b.id)).toBe(1);

    await page.goto("/reactions");
    await expect(page.locator(".rx-item")).toHaveCount(2);
    await expect.poll(() => unreadOf(b.id)).toBe(0);

    // よその出品者が、ほかの店のキャストの id を渡しても何も返らない
    const stranger = await userClient(await freshSeller("rx-str"));
    const res = await stranger.rpc("my_reactions", { p_owner: a.id });
    expect(res.data ?? []).toEqual([]);
  });

  test("運営のキャラの通知は、管理画面にまとめて出て、開くと既読になる", async ({ page, context }) => {
    const chara = await freshSeller("rx-chr");
    // 共有の管理者（admin1）は、作業場を並べて試験を流すと二段階認証の登録を取り合うので、使い捨ての管理者で入る
    const a = await freshUser("rx-adm", { role: "buyer", admin: true });
    await loginAs(context, a, { aal2: true });
    await sql(`insert into public.character_accounts (user_id, marked_by) values (${lit(chara.id)}, ${lit(a.id)}) on conflict do nothing`);
    await follow(await freshBuyer("rx-chr"), chara.id);

    await page.goto("/admin/reactions");
    await expect(page.locator(".rx-item", { hasText: `${chara.nickname}あて` })).toBeVisible();
    await expect.poll(() => unreadOf(chara.id)).toBe(0);
    await page.getByLabel("キャラ", { exact: true }).selectOption(chara.id);
    await page.getByRole("button", { name: "絞り込む" }).click();
    await expect(page).toHaveURL(new RegExp(`owner=${chara.id}`));
    await expect(page.locator(".rx-item")).toHaveCount(1);
    await expect(page.locator(".rx-item")).toContainText("K***さんがフォローしました");
    // 共有の検証用 DB に、キャラの印と管理者の印を残さない
    await sql(`delete from public.character_accounts where user_id = ${lit(chara.id)}; delete from public.admin_users where user_id = ${lit(a.id)}`);
  });
});
