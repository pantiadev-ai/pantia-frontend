/* 店舗プラン（0037）のスマホの見た目（Pixel 7 の 412px と iPhone 12 mini の 375px）。PC の通り道は 50_shop_plan.spec.ts。
   キャストの管理の見出し（名前・キャストの一覧・公開のページ）が 375px で約35px はみ出していた（#48 の点検）。 */
import { BASE_URL, admin, cast, freshUser, lit, loginAs, sql } from "./_db";
import { rid } from "./_d";
import { overflowOf } from "./_a";
import { expect, test } from "./_fixtures";

test("スマホでも、店舗のキャストの管理の画面は横にはみ出さない（見出しの右のリンクは下の段へ折り返す）", async ({ page, context }) => {
  const owner = await freshUser("m-shop-own", { role: "seller" });
  const a = await cast("admin");
  await sql(`
    insert into public.shops (user_id, name, rep_name, address, phone, email, payee_name, status, created_via, decided_at, decided_by)
    values (${lit(owner.id)}, ${lit(`試験の店 ${rid()}`)}, '試験 代表', '東京都千代田区試験町1-2-3', '0300000000',
            ${lit(`shop-${rid()}@example.test`)}, 'シケン ダイヒョウ', 'approved', 'admin', now(), ${lit(a.id)});
    update public.profiles set role = 'seller', is_shop = true where id = ${lit(owner.id)};
  `);
  // キャストの名前は上限の20文字（見出しがいちばん長くなる）
  const nickname = `キャストの名前はとても長い${rid()}`.slice(0, 20);
  const { data, error } = await admin().auth.admin.createUser({
    email: `cast-${crypto.randomUUID()}@cast.pantia.invalid`,
    email_confirm: true,
    user_metadata: { nickname, role: "seller", age: "25" },
    app_metadata: { pantia_shop: owner.id },
    ban_duration: "876000h",
  });
  if (error || !data.user) throw new Error(`キャストを作れませんでした: ${error?.message}`);
  const castId = data.user.id;
  await sql(`select public.shop_create_cast(${lit(owner.id)}, ${lit(castId)}, (now() at time zone 'Asia/Tokyo')::date, 'in_person_id', '')`);

  await loginAs(context, owner);
  await page.goto(`${BASE_URL}/shop/casts/${castId}`);
  await expect(page.getByRole("heading", { name: nickname })).toBeVisible();
  await expect(page.getByRole("link", { name: "‹ キャストの一覧" })).toBeVisible();
  await expect(page.getByRole("link", { name: "公開中のページを見る →" })).toBeVisible();
  const o = await overflowOf(page);
  expect(o.scrollWidth, `横にはみ出している: ${o.culprits.join(" / ")}`).toBeLessThanOrEqual(o.innerWidth + 1);
});
