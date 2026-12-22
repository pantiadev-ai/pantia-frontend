/* 店舗プラン（0037）: 申込み → 運営の承認 → キャラの登録 → 代理で出品 → 代理でつぶやく、と、よその店のキャラに触れないこと。
   キャラはログインしない。店舗がキャラを選んで、店舗のログインのまま操作する（書き込みは DB の acting_ids が通す）。
   細かい権限（上限・確認の記録・監査ログ・特商法）は DB の試験 28 で見る。ここは画面の通り道と、画面からの抜け道が無いことを見る。 */
import type { BrowserContext } from "@playwright/test";
import { BASE_URL, admin, cast, freshUser, lit, loginAs, sql, userClient, type Cast } from "./_db";
import { act, rid } from "./_d";
import { pngImage } from "./_b";
import { expect, test } from "./_fixtures";

/** 止め（第2段まで）の理由の文（lib/shop-labels.ts の SHOP_CAST_HOLD_TEXT） */
const HOLD_TEXT = "店舗のキャラの公開は、準備ができしだい始まります。今は下書きとして保存できます。";

const SHOP_INFO = {
  rep: "試験 代表",
  address: "東京都千代田区試験町1-2-3",
  phone: "0300000000",
  payee: "シケン ダイヒョウ",
};

/** 承認済みの店を DB に直接置く（画面の申込みと承認は1本目の試験で通す） */
async function seedShop(owner: Cast, name: string): Promise<void> {
  const a = await cast("admin");
  await sql(`
    insert into public.shops (user_id, name, rep_name, address, phone, email, payee_name, status, created_via, decided_at, decided_by)
    values (${lit(owner.id)}, ${lit(name)}, ${lit(SHOP_INFO.rep)}, ${lit(SHOP_INFO.address)}, ${lit(SHOP_INFO.phone)},
            ${lit(`shop-${rid()}@example.test`)}, ${lit(SHOP_INFO.payee)}, 'approved', 'admin', now(), ${lit(a.id)});
    update public.profiles set role = 'seller', is_shop = true where id = ${lit(owner.id)};
  `);
}

/** 店のキャラを作る（サーバーの createCast と同じ作り: ログインできないアカウント＋shop_create_cast） */
async function seedCast(owner: Cast, nickname: string): Promise<string> {
  const { data, error } = await admin().auth.admin.createUser({
    email: `cast-${crypto.randomUUID()}@cast.pantia.invalid`,
    email_confirm: true,
    user_metadata: { nickname, role: "seller", age: "25" },
    app_metadata: { pantia_shop: owner.id },
    ban_duration: "876000h",
  });
  if (error || !data.user) throw new Error(`キャラを作れませんでした: ${error?.message}`);
  await sql(`select public.shop_create_cast(${lit(owner.id)}, ${lit(data.user.id)}, (now() at time zone 'Asia/Tokyo')::date, 'in_person_id', '')`);
  return data.user.id;
}

async function adminPage(browser: import("@playwright/test").Browser): Promise<{ ctx: BrowserContext; page: import("@playwright/test").Page }> {
  const ctx = await browser.newContext();
  await loginAs(ctx, await cast("admin"), { aal2: true });
  return { ctx, page: await ctx.newPage() };
}

test.describe("店舗プラン", () => {
  test("申し込み、運営が承認し、店舗がキャラを登録して、キャラとして下書きを出品でき、記録は店舗のユーザーで残る。キャラは第2段まで人前に出ない", async ({ page, context, browser }) => {
    const owner = await freshUser("e-shop-own", { role: "buyer" });
    const name = `試験の店 ${rid()}`;
    await loginAs(context, owner);

    // 1. 申し込む（購入者のアカウントから。入口は設定の「店舗プランに申し込む」）
    await page.goto("/settings");
    await page.getByRole("link", { name: "店舗プランに申し込む" }).click();
    await expect(page).toHaveURL(/\/shop$/);
    await expect(page.getByRole("heading", { name: "店舗プランの申込み" })).toBeVisible();
    await page.getByLabel(/^店舗名/).fill(name);
    await page.getByLabel(/^代表者名/).fill(SHOP_INFO.rep);
    await page.getByLabel(/^所在地/).fill(SHOP_INFO.address);
    await page.getByLabel(/^電話番号/).fill("03-0000-0000");
    await page.getByLabel(/^連絡先のメールアドレス/).fill(`shop-${rid()}@example.test`);
    await page.getByLabel(/^振込先の名義/).fill(SHOP_INFO.payee);
    await page.getByRole("checkbox").check();
    await page.getByRole("button", { name: "店舗プランに申し込む" }).click();
    await expect(page.getByRole("heading", { name: "店舗プランの審査中です" })).toBeVisible();
    // 申し込んだあとは、設定に申込みの入口を出さず、マイページのメニューに「店舗の管理」を出す
    await page.goto("/settings");
    await expect(page.getByRole("link", { name: "店舗プランに申し込む" })).toHaveCount(0);
    await expect(page.getByRole("link", { name: /店舗の管理/ }).first()).toBeVisible();
    const [applied] = await sql<{ status: string; phone: string }>(`select status, phone from public.shops where user_id = ${lit(owner.id)}`);
    expect(applied).toEqual({ status: "pending", phone: "0300000000" });

    // 2. 運営が承認する
    const adm = await adminPage(browser);
    try {
      await adm.page.goto(`${BASE_URL}/admin/shops`);
      await adm.page.getByRole("link", { name, exact: true }).click();
      await expect(adm.page).toHaveURL(new RegExp(`/admin/shops/${owner.id}$`));
      await expect(adm.page.getByRole("button", { name: "ログインのメールを替える" })).toHaveCount(0);
      await act(adm.page, adm.page, { button: "承認する", title: "この店舗を承認しますか？", confirm: "承認する", done: /承認しました/ });
    } finally {
      await adm.ctx.close();
    }
    const [approved] = await sql<{ status: string; role: string; is_shop: boolean }>(
      `select s.status, p.role, p.is_shop from public.shops s join public.profiles p on p.id = s.user_id where s.user_id = ${lit(owner.id)}`,
    );
    expect(approved).toEqual({ status: "approved", role: "seller", is_shop: true });

    // 3. キャラを登録する（確認の記録が要る）
    await page.goto("/shop");
    await expect(page.getByRole("heading", { name })).toBeVisible();
    await expect(page.getByText("0 / 5人")).toBeVisible();
    const castName = `キャラ${rid()}`;
    await page.getByLabel(/^キャラの名前/).fill(castName);
    await page.getByLabel(/^年齢/).fill("24");
    await page.getByLabel(/^確認の方法/).selectOption("in_person_id");
    await page.getByRole("button", { name: "キャラを登録する" }).click();
    await expect(page.locator("p.pt-msg.error")).toContainText("18歳以上であることと本人であることを");
    await page.getByRole("checkbox").check();
    await page.getByRole("button", { name: "キャラを登録する" }).click();
    await expect(page).toHaveURL(/\/shop\/casts\/[0-9a-f-]{36}$/);
    const castId = page.url().split("/").pop()!;
    const [rec] = await sql<{ shop_id: string; checked_by: string; check_method: string; kyc_status: string; accept_messages: boolean }>(
      `select c.shop_id, c.checked_by, c.check_method, p.kyc_status, p.accept_messages
       from public.shop_casts c join public.profiles p on p.id = c.cast_id where c.cast_id = ${lit(castId)}`,
    );
    expect(rec).toEqual({ shop_id: owner.id, checked_by: owner.id, check_method: "in_person_id", kyc_status: "approved", accept_messages: false });

    // 4. キャラとして出品する（写真はキャラのフォルダに入る）。止め（第2段まで）: 公開はできず、下書きの保存だけ
    await page.getByRole("link", { name: "＋ このキャラで出品する" }).click();
    await expect(page).toHaveURL(new RegExp(`/shop/casts/${castId}/listings/new$`));
    await page.locator('input[type="file"]').setInputFiles({ name: "a.png", mimeType: "image/png", buffer: await pngImage() });
    await expect(page.getByRole("img", { name: "画像 1" })).toBeVisible();
    const title = `店舗の出品 ${rid()}`;
    await page.getByLabel("商品タイトル").fill(title);
    await page.getByLabel("カテゴリ").selectOption("panty");
    await page.getByLabel("着用日数").selectOption("2");
    await page.getByLabel("商品説明").fill("E2E の試験で店舗がキャラとして出品した商品です。");
    await page.getByLabel("販売価格（円）").fill("3000");
    await expect(page.getByText(HOLD_TEXT).first()).toBeVisible();
    await expect(page.getByRole("button", { name: "🎀 出品する" })).toBeDisabled();
    await page.getByRole("button", { name: "💾 下書き保存" }).click();
    await expect.poll(async () => (await sql<{ status: string }>(`select status from public.listings where title = ${lit(title)}`))[0]?.status).toBe("draft");
    const [listing] = await sql<{ id: string; seller_id: string; image_paths: string[] }>(`select id, seller_id, image_paths from public.listings where title = ${lit(title)}`);
    expect(listing.seller_id).toBe(castId);
    expect(listing.image_paths[0]).toMatch(new RegExp(`^${castId}/`));

    // 5. 止め（第2段まで）: キャラとしてはつぶやけない（投稿の欄の代わりに理由を出す）
    await page.goto(`/shop/casts/${castId}`);
    // 出品の一覧の「公開する」も押せず、理由を出す。公開のページへのリンクは出さない
    const publish = page.locator(".my-item-actions").getByRole("button", { name: "公開する" });
    await expect(publish).toBeDisabled();
    await expect(publish).toHaveAttribute("title", HOLD_TEXT);
    await expect(page.getByRole("link", { name: "公開中のページを見る →" })).toHaveCount(0);
    await expect(page.getByText("まだ公開されていません")).toBeVisible();
    // 理由の箱はマイページでも見た目が付く（.pg-terms だけに付いていた）
    await expect(page.locator(".pt-closed-box").first()).toHaveCSS("font-weight", "700");
    await expect(page.getByText("店舗のキャラのつぶやきは、準備ができしだい始まります。")).toBeVisible();
    await expect(page.getByLabel("本文")).toHaveCount(0);

    // 記録は操作した店舗のユーザーで残る（キャラとしてログインしていない）
    const logs = await sql<{ action: string; actor_id: string }>(
      `select action, actor_id from public.audit_logs where target_id in (${lit(castId)}, ${lit(listing.id)})
         or (detail ->> 'cast_id') = ${lit(castId)} order by created_at`,
    );
    const actions = logs.map((l) => l.action);
    expect(actions).toContain("shop.cast_create");
    expect(actions).toContain("shop.listing_insert");
    expect(logs.filter((l) => l.action.startsWith("shop.")).every((l) => l.actor_id === owner.id)).toBe(true);

    // 6. 止め（第2段まで）: キャラのページと商品のページは人前に出ない。店舗の特商法の表記は出る
    const anon = await browser.newContext();
    try {
      expect((await anon.request.get(`${BASE_URL}/sellers/${castId}`)).status()).toBe(404);
      expect((await anon.request.get(`${BASE_URL}/items/${listing.id}`)).status()).toBe(404);
    } finally {
      await anon.close();
    }
    await page.goto(`/shops/${owner.id}/legal`);
    await expect(page.getByText(name).first()).toBeVisible();
    await expect(page.getByText("請求があれば遅滞なく開示します")).toBeVisible();
  });

  test("運営は、運営が直接作った店舗のログインのメールだけを替えられ、前のアドレスに知らせて記録を残す", async ({ browser }) => {
    const owner = await freshUser("e-shop-mail", { role: "seller" });
    await seedShop(owner, `試験の店 ${rid()}`);
    const next = `e2e-shop-new-${rid()}@example.test`;
    const adm = await adminPage(browser);
    try {
      await adm.page.goto(`${BASE_URL}/admin/shops/${owner.id}`);
      await act(adm.page, adm.page, {
        button: "ログインのメールを替える",
        title: "ログインのメールアドレスを替える",
        reason: next,
        confirm: "替える",
        done: /ログインのメールアドレスを替えました。次のログインから新しいアドレスを使います。前のアドレスにも知らせを送ります。/,
      });
    } finally {
      await adm.ctx.close();
    }
    const { data } = await admin().auth.admin.getUserById(owner.id);
    expect(data.user?.email).toBe(next);
    // 替える前（try）と替えたあと（email_change）を分けて残す。替えられなかったときに「替えました」が残らないように（#48 の点検 P2）
    const logs = await sql<{ action: string }>(
      `select action from public.audit_logs where target_id = ${lit(owner.id)} and action like 'shop.email%' order by created_at, id`,
    );
    expect(logs.map((l) => l.action)).toEqual(["shop.email_change_try", "shop.email_change"]);
    // 前のアドレスに「変更しました」を知らせる（応答のあとに送るので、少し待つ）
    await expect
      .poll(async () => (await sql<{ n: number }>(`select count(*)::int as n from public.mail_outbox where to_address = ${lit(owner.email)} and kind = 'shop.email_change'`))[0]?.n)
      .toBe(1);
  });

  test("店舗の印（0034）を付けた出品者が店舗プランに申し込んで却下されたら、ユーザーの詳細で印を外せる（付け直しはできない。#48 の点検 P1）", async ({ browser }) => {
    const seller = await freshUser("e-shop-rej", { role: "seller" });
    const a = await cast("admin");
    await sql(`
      update public.profiles set is_shop = true where id = ${lit(seller.id)};
      insert into public.shops (user_id, name, rep_name, address, phone, email, payee_name, status, created_via, decided_at, decided_by, review_note)
      values (${lit(seller.id)}, ${lit(`試験の店 ${rid()}`)}, ${lit(SHOP_INFO.rep)}, ${lit(SHOP_INFO.address)}, ${lit(SHOP_INFO.phone)},
              ${lit(`shop-${rid()}@example.test`)}, ${lit(SHOP_INFO.payee)}, 'rejected', 'apply', now(), ${lit(a.id)}, '書類が足りません');
    `);
    const adm = await adminPage(browser);
    try {
      await adm.page.goto(`${BASE_URL}/admin/users/${seller.id}`);
      const card = adm.page.locator(".chart-card").filter({ has: adm.page.locator(".card-title", { hasText: /販売手数料$/ }) });
      await expect(card.getByText("店舗プランの申込みはお断り済みです。", { exact: false })).toBeVisible();
      await act(adm.page, card, { button: "店舗の印を外す", title: "の店舗の印を外す", confirm: "外す", done: "店舗の印を外しました。" });
      const [p] = await sql<{ is_shop: boolean }>(`select is_shop from public.profiles where id = ${lit(seller.id)}`);
      expect(p.is_shop).toBe(false);
      // 外したあとは付け直せない（店舗にするのは、申込みと承認の道だけ）
      await adm.page.reload();
      await expect(card.getByRole("button", { name: "店舗にする", exact: true })).toHaveCount(0);
      await expect(card.getByRole("link", { name: "店舗の画面へ" })).toBeVisible();
    } finally {
      await adm.ctx.close();
    }
  });

  test("承認済みでも店の印が外れている（DB の shop_ok が false）ときは、店舗の画面を押せない画面にせず理由を出す", async ({ page, context }) => {
    const owner = await freshUser("e-shop-ng", { role: "seller" });
    await seedShop(owner, `試験の店 ${rid()}`);
    await sql(`update public.profiles set is_shop = false where id = ${lit(owner.id)}`);
    await loginAs(context, owner);
    await page.goto("/shop");
    await expect(page.getByText("今は店舗の管理を使えません")).toBeVisible();
    await expect(page.getByRole("link", { name: /店舗の管理/ }).first()).toBeVisible();
    await expect(page.getByLabel(/^キャラの名前/)).toHaveCount(0);
  });

  test.describe("よその店", () => {
  // わざと 404 を開く（ブラウザは 404 の読み込みを console.error に出す）
  test.use({ consoleAllow: [/^http:\/\/localhost:\d+\/shop\/casts\/[0-9a-f-]{36}(\/listings\/new)?$/] });
  test("よその店のキャラは、画面でも DB でも読めず書けない。店でない人は店舗の画面を使えない", async ({ page, context }) => {
    const a = await freshUser("e-shop-a", { role: "seller" });
    const b = await freshUser("e-shop-b", { role: "seller" });
    const plain = await freshUser("e-shop-p", { role: "seller" });
    await seedShop(a, `試験の店A ${rid()}`);
    await seedShop(b, `試験の店B ${rid()}`);
    const castB = await seedCast(b, `キャラB${rid()}`);

    // 画面: 店 A は店 B のキャラを開けない（404）
    await loginAs(context, a);
    for (const path of [`/shop/casts/${castB}`, `/shop/casts/${castB}/listings/new`]) {
      const res = await page.goto(path);
      expect(res?.status(), path).toBe(404);
    }

    // DB: 店 A の権限で、店 B のキャラとして書けない・プロフィールを読めない
    const sa = await userClient(a);
    const prof = await sa.rpc("shop_cast_profile", { p_cast: castB });
    expect(prof.data ?? []).toHaveLength(0);
    const ins = await sa.from("listings").insert({ seller_id: castB, title: "よその店のキャラ", status: "draft" }).select("id");
    expect(ins.error).not.toBeNull();
    const post = await sa.from("posts").insert({ author_id: castB, body: "よその店のキャラとして" }).select("id");
    expect(post.error).not.toBeNull();
    const upd = await sa.from("profiles").update({ bio: "書き換え" }).eq("id", castB).select("id");
    expect(upd.data ?? []).toHaveLength(0);
    const [still] = await sql<{ bio: string | null }>(`select bio from public.profiles where id = ${lit(castB)}`);
    expect(still.bio ?? "").not.toBe("書き換え");

    // 店でない人: /shop は申込みのフォーム、特商法の設定は /shop へ戻る、キャラの画面は 404
    await loginAs(context, plain);
    await page.goto("/shop/legal");
    await expect(page).toHaveURL(/\/shop$/);
    await expect(page.getByRole("heading", { name: "店舗プランの申込み" })).toBeVisible();
    const res = await page.goto(`/shop/casts/${castB}`);
    expect(res?.status()).toBe(404);
    const sp = await userClient(plain);
    const list = await sp.rpc("shop_casts_list");
    expect(list.data ?? []).toHaveLength(0);
  });
  });
});
