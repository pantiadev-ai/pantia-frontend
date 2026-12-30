/* 管理者が運営のキャラを代わりに管理する（0043）: メール無しで作る → 出品 → 編集 → つぶやき → 注文の発送 → メッセージの返事 → プロフィール、
   管理者自身の画面に混ざらないこと、キャラでない人・二段階認証の前では開けないこと。
   細かい権限（RLS・関数・監査ログ・メールの宛先）は DB の試験 34 で見る。ここは画面の通り道を見る。 */
import type { BrowserContext, Page } from "@playwright/test";
import { admin as service, ensureUser, freshUser, lit, loginAs, seedListing, sql, type Cast } from "./_db";
import { pngImage, seedPaidOrder } from "./_b";
import { overflowOf } from "./_a";
import { seedMessage, seedThread } from "./_c";
import { act, auditOf, rid, rowOf } from "./_d";
import { expect, test } from "./_fixtures";

/** この試験だけの管理者。共通の admin1 は、別の作業場の試験が同時に入り直すとログインが切れる */
const ownAdmin = () => ensureUser("admin-managed", { role: "buyer", nickname: "E2E運営キャラ", admin: true });
async function asAdmin(context: BrowserContext): Promise<Cast> {
  const a = await ownAdmin();
  await loginAs(context, a, { aal2: true });
  return a;
}

/** メール無しのキャラを直に作る（サーバーの createManagedCharacter と同じ作り） */
async function seedManaged(adm: Cast, nickname = `F管理${rid()}`): Promise<Cast> {
  const email = `chara-${crypto.randomUUID()}@chara.pantia.invalid`;
  const { data, error } = await service().auth.admin.createUser({
    email,
    email_confirm: true,
    user_metadata: { nickname, role: "seller", age: "25" },
    app_metadata: { pantia_character: adm.id },
    ban_duration: "876000h",
  });
  if (error || !data.user) throw new Error(`キャラを作れませんでした: ${error?.message}`);
  const made = await service().rpc("admin_create_managed_character", { p_admin: adm.id, p_user: data.user.id, p_note: "" });
  if (made.error) throw new Error(`キャラの印を付けられませんでした: ${made.error.message}`);
  return { key: email, id: data.user.id, email, nickname, role: "seller" };
}

const tab = (page: Page, name: RegExp | string) => page.getByRole("navigation", { name: "表示の切り替え" }).getByRole("link", { name });
const noSideScroll = async (page: Page) => {
  const o = await overflowOf(page);
  expect(o.scrollWidth, o.culprits.join(" / ")).toBeLessThanOrEqual(o.innerWidth);
};

test.describe("管理者がキャラを管理する", () => {
  test("メールアドレスなしで作り、そのまま出品・編集・非公開・つぶやき・プロフィールの編集までできる", async ({ page, context }) => {
    test.setTimeout(150_000);
    const adm = await asAdmin(context);
    const name = `F無メール${rid()}`;

    // 作る（既定はメール無し。メールの欄は出ない）
    await page.goto("/admin/characters");
    await expect(page.getByLabel(/^メールアドレス/)).toHaveCount(0);
    await page.getByLabel(/^キャラの名前/).fill(name);
    await page.getByLabel(/^年齢/).fill("24");
    await page.getByRole("button", { name: "キャラを作る", exact: true }).click();
    const confirm = page.getByRole("dialog", { name: "キャラを作りますか？" });
    await expect(confirm).toContainText("このキャラではログインできません。");
    await confirm.getByRole("button", { name: "作る", exact: true }).click();
    const made = page.getByRole("dialog", { name: "キャラを作りました" });
    await made.getByRole("link", { name: "このキャラを管理する" }).click();
    await expect(page).toHaveURL(/\/admin\/characters\/[0-9a-f-]{36}\?tab=profile$/);
    const id = new URL(page.url()).pathname.split("/").pop()!;

    const [row] = await sql<{ created_via: string; kyc_status: string; accept_messages: boolean; age: number; banned: boolean; email: string }>(`
      select c.created_via, p.kyc_status, p.accept_messages, p.age, u.banned_until > now() + interval '50 years' as banned, u.email
      from public.character_accounts c join public.profiles p on p.id = c.user_id join auth.users u on u.id = c.user_id where c.user_id = ${lit(id)}`);
    expect(row).toMatchObject({ created_via: "managed", kyc_status: "approved", accept_messages: true, age: 24, banned: true });
    expect(row.email).toMatch(/\.invalid$/);
    expect((await auditOf(id)).find((a) => a.action === "user.character_create")?.actor_id).toBe(adm.id);

    // プロフィールを直す
    const bio = `運営が書いた自己紹介 ${rid()}`;
    await page.locator("textarea").first().fill(bio);
    await page.getByRole("button", { name: /保存/ }).first().click();
    await expect.poll(async () => (await sql<{ bio: string }>(`select bio from public.profiles where id = ${lit(id)}`))[0].bio).toBe(bio);
    expect((await auditOf(id)).find((a) => a.action === "character.profile_update")?.actor_id).toBe(adm.id);

    // 出品する → 管理の画面の出品に戻る
    await tab(page, "出品").click();
    await page.getByRole("link", { name: "＋ このキャラで出品する" }).click();
    await page.locator('input[type="file"]').setInputFiles({ name: "a.png", mimeType: "image/png", buffer: await pngImage("#9cf", 800, 600) });
    await expect(page.getByRole("img", { name: "画像 1" })).toBeVisible();
    const title = `E2E管理出品 ${rid()}`;
    await page.getByLabel("商品タイトル").fill(title);
    await page.getByLabel("カテゴリ").selectOption("panty");
    await page.getByLabel("着用日数").selectOption("2");
    await page.getByLabel("商品説明").fill("E2E の試験で運営が出品した商品です。");
    await page.getByLabel("販売価格（円）").fill("4000");
    await page.getByRole("button", { name: "🎀 出品する" }).click();
    await expect(page.getByRole("dialog", { name: "出品完了！" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page).toHaveURL(new RegExp(`/admin/characters/${id}\\?tab=items$`));
    const item = page.locator(".my-item", { hasText: title });
    await expect(item).toHaveCount(1);
    const [l] = await sql<{ id: string; seller_id: string }>(`select id, seller_id from public.listings where title = ${lit(title)}`);
    expect(l.seller_id).toBe(id);

    // 編集する（写真も足す）
    await item.getByRole("link", { name: /編集/ }).click();
    await expect(page).toHaveURL(new RegExp(`/admin/characters/${id}/listings/${l.id}/edit$`));
    await page.locator('input[type="file"]').setInputFiles({ name: "b.png", mimeType: "image/png", buffer: await pngImage("#fc9", 800, 600) });
    await expect(page.getByRole("img", { name: "画像 2" })).toBeVisible();
    await page.getByLabel("販売価格（円）").fill("4500");
    await page.getByRole("button", { name: "💾 変更を保存する" }).click();
    await expect
      .poll(async () => (await sql(`select price, cardinality(image_paths) as n, seller_id from public.listings where id = ${lit(l.id)}`))[0])
      .toMatchObject({ price: 4500, n: 2, seller_id: id });
    const upd = (await auditOf(l.id)).find((a) => a.action === "character.listing_update");
    expect(upd?.actor_id).toBe(adm.id);

    // つぶやく → 一覧に出る → 消す
    await page.goto(`/admin/characters/${id}?tab=tweets`);
    const body = `運営からのつぶやき ${rid()}`;
    await page.getByLabel("つぶやきの本文").fill(body);
    await page.getByRole("button", { name: "つぶやく", exact: true }).click();
    await expect(rowOf(page, body)).toHaveCount(1);
    await act(page, rowOf(page, body), { button: "削除", confirm: "削除する", done: "つぶやきを消しました。" });
    await expect(rowOf(page, body)).toHaveCount(0);

    // ユーザーの詳細: 届かないメールは出さず、「キャラを外す」も出さない
    await page.goto(`/admin/users/${id}`);
    await expect(page.getByText("なし（運営が管理するキャラ）")).toBeVisible();
    await expect(page.getByRole("button", { name: "キャラを外す", exact: true })).toHaveCount(0);
    await expect(page.getByText(".invalid")).toHaveCount(0);
  });

  test("一覧に対応中と未読の数が出て、注文の準備・取り消しの操作と、メッセージの返事がキャラとしてできる。管理者自身の一覧には混ざらない", async ({ page, context }) => {
    test.setTimeout(150_000);
    const adm = await asAdmin(context);
    const c = await seedManaged(adm);
    const buyer = await freshUser("e-mng-b", { role: "buyer", nickname: `F買${rid()}` });
    const title = `E2E管理注文 ${rid()}`;
    const { orderId } = await seedPaidOrder(buyer, await seedListing(c, { title }));
    const thread = await seedThread(c, buyer);
    const hello = `購入者からの質問 ${rid()}`;
    await seedMessage(thread, buyer, hello);

    await page.goto(`/admin/characters?q=${encodeURIComponent(c.nickname)}`);
    const row = rowOf(page, c.nickname);
    // 未読は、購入の知らせ（システムの一言）と購入者の質問の2件
    await expect(row.locator(".adm-chara-count")).toHaveText(["1", "2"]);
    await row.getByRole("link", { name: "管理する" }).click();
    await expect(page.getByRole("heading", { name: "キャラの管理", level: 1 })).toBeVisible();

    // 注文: 開いて準備を始め、パンくずで戻る
    await tab(page, /^注文/).click();
    await rowOf(page, title).getByRole("link", { name: "発送・取り消し" }).click();
    await expect(page).toHaveURL(new RegExp(`/orders/${orderId}$`));
    await expect(page.getByText("運営のキャラの注文です。")).toBeVisible();
    await page.getByRole("button", { name: "発送の準備を始める" }).click();
    await expect.poll(async () => (await sql<{ status: string }>(`select status from public.orders where id = ${lit(orderId)}`))[0].status).toBe("preparing");
    expect((await auditOf(orderId)).find((a) => a.action === "character.order_prepare")?.actor_id).toBe(adm.id);
    await expect(page.getByRole("button", { name: /取り消/ }).first()).toBeVisible();
    await page.getByRole("link", { name: "キャラの注文" }).click();
    await expect(page).toHaveURL(new RegExp(`/admin/characters/${c.id}\\?tab=orders$`));

    // メッセージ: 読んで返す（送り手はキャラ）
    await tab(page, /^メッセージ/).click();
    await rowOf(page, hello).getByRole("link", { name: "読む・返事" }).click();
    await expect(page).toHaveURL(new RegExp(`/messages/${thread}$`));
    // キャラとして開いた会話の一覧には、切り替え（管理者自身の会話を含む「すべて」）を出さない
    await expect(page.getByRole("group", { name: "キャストで絞る" })).toHaveCount(0);
    await expect(page.getByTestId("chat-acting")).toContainText(`キャラ「${c.nickname}」として返事をします（運営が管理するキャラ）`);
    const reply = `キャラからの返事 ${rid()}`;
    await sendReply(page, reply);
    await expect
      .poll(async () => (await sql<{ sender_id: string }>(`select sender_id from public.messages where thread_id = ${lit(thread)} and body = ${lit(reply)}`))[0]?.sender_id)
      .toBe(c.id);
    await page.getByRole("link", { name: "キャラの管理へ戻る" }).click();
    await expect(page).toHaveURL(new RegExp(`/admin/characters/${c.id}\\?tab=messages$`));
    await expect(tab(page, /^メッセージ/).locator(".adm-chara-count")).toHaveCount(0);

    // 管理者自身の会話・注文の一覧には出ない
    await page.goto("/messages");
    await expect(page.getByText(buyer.nickname)).toHaveCount(0);
    await page.goto("/orders");
    await expect(page.getByText(title)).toHaveCount(0);

    // アクティビティログは文で読める
    await page.goto(`/admin/logs?q=${orderId}`);
    await expect(page.getByText(/キャラの注文 #\d+ を発送の準備にしました/)).toBeVisible();
  });

  test("止めたキャラは操作できない案内になる", async ({ page, context }) => {
    const adm = await asAdmin(context);
    const c = await seedManaged(adm);
    const s = await service().rpc("admin_set_user_status", { p_admin: adm.id, p_user: c.id, p_status: "suspended", p_reason: "E2E の試験" });
    expect(s.error).toBeNull();
    await page.goto(`/admin/characters/${c.id}`);
    await expect(page.getByText(/このキャラは今は操作できません/)).toBeVisible();
    await expect(page.getByRole("navigation", { name: "表示の切り替え" })).toHaveCount(0);
  });

  test("PC とスマホの幅で、どのタブも横にはみ出さない", async ({ page, context }) => {
    test.setTimeout(120_000);
    const adm = await asAdmin(context);
    const c = await seedManaged(adm, `F幅${rid()}ながいなまえ`);
    const buyer = await freshUser("e-mng-w", { role: "buyer" });
    await seedPaidOrder(buyer, await seedListing(c, { title: `E2E幅 ${"ながい題名".repeat(6)}` }));
    await seedMessage(await seedThread(c, buyer), buyer, "ながいメッセージ".repeat(10));
    for (const width of [1280, 375]) {
      await page.setViewportSize({ width, height: 900 });
      for (const u of ["/admin/characters", ...["items", "tweets", "orders", "messages", "profile"].map((t) => `/admin/characters/${c.id}?tab=${t}`)]) {
        await page.goto(u);
        // ログインの画面などに移されていたら、幅を見ても意味がないので落とす
        await expect(page.getByRole("heading", { name: /^キャラ(の管理)?$/, level: 1 })).toBeVisible();
        await noSideScroll(page);
        if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/${width}-${u.split(/[/=]/).pop()}.png`, fullPage: true, animations: "disabled" });
      }
    }
  });
});

test.describe("開けない人", () => {
  // わざと 404 の画面を開くので、その読み込みの console.error は許す
  test.use({ consoleAllow: [/status of 404/] });

  test("印の無い売手の管理・編集は 404。二段階認証の前の管理者は、注文も会話も開けない", async ({ page, context }) => {
    const adm = await asAdmin(context);
    const seller = await freshUser("e-mng-no", { role: "seller" });
    const other = await seedListing(seller, {});
    expect((await page.goto(`/admin/characters/${seller.id}`))?.status()).toBe(404);
    expect((await page.goto(`/admin/characters/${seller.id}/listings/${other}/edit`))?.status()).toBe(404);
    const c = await seedManaged(adm);
    // キャラの道から、よその人の出品は開けない
    expect((await page.goto(`/admin/characters/${c.id}/listings/${other}/edit`))?.status()).toBe(404);

    const buyer = await freshUser("e-mng-a", { role: "buyer" });
    const { orderId } = await seedPaidOrder(buyer, await seedListing(c, {}));
    const thread = await seedThread(c, buyer);
    await loginAs(context, await ownAdmin(), { aal2: false });
    expect((await page.goto(`/orders/${orderId}`))?.status()).toBe(404);
    expect((await page.goto(`/messages/${thread}`))?.status()).toBe(404);
  });
});

/** 返事を送る（決まりに同意していない人は、欄の上の確認に印を付けてから） */
async function sendReply(page: Page, text: string): Promise<void> {
  await page.locator("textarea").first().fill(text);
  const consent = page.locator(".chat-main").getByRole("checkbox");
  if ((await consent.count()) > 0) await consent.first().check();
  await page.getByRole("button", { name: "送信", exact: true }).click();
  await expect(page.locator(".bubble.mine", { hasText: text })).toBeVisible();
}
