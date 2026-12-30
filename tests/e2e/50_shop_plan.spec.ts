/* 店舗プラン（0037・0040）: 申込み → 運営の承認 → キャストの登録 → 代理で出品 → 代理でつぶやく、キャストの注文の発送 → キャスト別の売上 → 一括の振込、
   と、よその店のキャストに触れないこと。
   キャストはログインしない。店舗がキャストを選んで、店舗のログインのまま操作する（書き込みは DB の acting_ids が通す）。
   細かい権限（上限・確認の記録・監査ログ・特商法・注文・売上・入金）は DB の試験 28・31 で見る。ここは画面の通り道と、画面からの抜け道が無いことを見る。 */
import type { BrowserContext } from "@playwright/test";
import { BASE_URL, admin, cast, freshUser, lit, loginAs, seedListing, sql, userClient, type Cast } from "./_db";
import { act, ledgerSum, rid } from "./_d";
import { ADDRESS, moneySettings, orderRow, pngImage, seedBalance, seedBank, seedCompleted, seedPaidOrder } from "./_b";
import { expect, test } from "./_fixtures";

const yen = (n: number) => `¥${Math.round(n).toLocaleString("ja-JP")}`;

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

/** 店のキャストを作る（サーバーの createCast と同じ作り: ログインできないアカウント＋shop_create_cast） */
async function seedCast(owner: Cast, nickname: string): Promise<string> {
  const { data, error } = await admin().auth.admin.createUser({
    email: `cast-${crypto.randomUUID()}@cast.pantia.invalid`,
    email_confirm: true,
    user_metadata: { nickname, role: "seller", age: "25" },
    app_metadata: { pantia_shop: owner.id },
    ban_duration: "876000h",
  });
  if (error || !data.user) throw new Error(`キャストを作れませんでした: ${error?.message}`);
  await sql(`select public.shop_create_cast(${lit(owner.id)}, ${lit(data.user.id)}, (now() at time zone 'Asia/Tokyo')::date, 'in_person_id', '')`);
  return data.user.id;
}

async function adminPage(browser: import("@playwright/test").Browser): Promise<{ ctx: BrowserContext; page: import("@playwright/test").Page }> {
  const ctx = await browser.newContext();
  await loginAs(ctx, await cast("admin"), { aal2: true });
  return { ctx, page: await ctx.newPage() };
}

test.describe("店舗プラン", () => {
  test("申し込み、運営が承認し、店舗がキャストを登録して、キャストとして出品・つぶやきができ、記録は店舗のユーザーで残る", async ({ page, context, browser }) => {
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

    // 3. キャストを登録する（確認の記録が要る）
    await page.goto("/shop");
    await expect(page.getByRole("heading", { name: `${name}のキャスト` })).toBeVisible();
    await expect(page.getByText("0 / 5人")).toBeVisible();
    const castName = `キャスト${rid()}`;
    await page.getByLabel(/^キャストの名前/).fill(castName);
    await page.getByLabel(/^年齢/).fill("24");
    await page.getByLabel(/^確認の方法/).selectOption("in_person_id");
    await page.getByRole("button", { name: "キャストを登録する" }).click();
    await expect(page.locator("p.pt-msg.error")).toContainText("18歳以上であることと本人であることを");
    await page.getByRole("checkbox").check();
    await page.getByRole("button", { name: "キャストを登録する" }).click();
    await expect(page).toHaveURL(/\/shop\/casts\/[0-9a-f-]{36}$/);
    const castId = page.url().split("/").pop()!;
    const [rec] = await sql<{ shop_id: string; checked_by: string; check_method: string; kyc_status: string; accept_messages: boolean }>(
      `select c.shop_id, c.checked_by, c.check_method, p.kyc_status, p.accept_messages
       from public.shop_casts c join public.profiles p on p.id = c.cast_id where c.cast_id = ${lit(castId)}`,
    );
    expect(rec).toEqual({ shop_id: owner.id, checked_by: owner.id, check_method: "in_person_id", kyc_status: "approved", accept_messages: false });

    // 4. キャストとして出品する（写真はキャストのフォルダに入る）
    await page.getByRole("link", { name: "＋ このキャストで出品する" }).click();
    await expect(page).toHaveURL(new RegExp(`/shop/casts/${castId}/listings/new$`));
    await page.locator('input[type="file"]').setInputFiles({ name: "a.png", mimeType: "image/png", buffer: await pngImage() });
    await expect(page.getByRole("img", { name: "画像 1" })).toBeVisible();
    const title = `店舗の出品 ${rid()}`;
    await page.getByLabel("商品タイトル").fill(title);
    await page.getByLabel("カテゴリ").selectOption("panty");
    await page.getByLabel("着用日数").selectOption("2");
    await page.getByLabel("商品説明").fill("E2E の試験で店舗がキャストとして出品した商品です。");
    await page.getByLabel("販売価格（円）").fill("3000");
    await page.getByRole("button", { name: "🎀 出品する" }).click();
    await expect(page.getByRole("dialog", { name: "出品完了！" })).toBeVisible();
    await expect.poll(async () => (await sql<{ status: string }>(`select status from public.listings where title = ${lit(title)}`))[0]?.status).toBe("published");
    const [listing] = await sql<{ id: string; seller_id: string; image_paths: string[] }>(`select id, seller_id, image_paths from public.listings where title = ${lit(title)}`);
    expect(listing.seller_id).toBe(castId);
    expect(listing.image_paths[0]).toMatch(new RegExp(`^${castId}/`));

    // 5. キャストとしてつぶやく（投稿の欄は出品者本人と同じ PostComposer。送り先は店舗の SHOP_POST_API）
    await page.goto(`/shop/casts/${castId}?tab=tweets`);
    // 止めは外れたので、公開のページへのリンクを出す
    await expect(page.getByRole("link", { name: "公開中のページを見る →" })).toHaveAttribute("href", `/sellers/${castId}`);
    const body = `店舗からのつぶやき ${rid()}`;
    await page.getByLabel("つぶやきの本文").fill(body);
    await page.getByRole("button", { name: "つぶやく", exact: true }).click();
    await expect(page.locator(".pt-msg.ok")).toContainText("つぶやきました。");
    await expect(page.locator(".tweet-log-item", { hasText: body })).toBeVisible();
    const [post] = await sql<{ id: string; author_id: string }>(`select id, author_id from public.posts where body = ${lit(body)}`);
    expect(post.author_id).toBe(castId);

    // キャストのつぶやきに付いた購入者のコメントは、店舗がつぶやきの画面から消せる（RLS の post_comments_delete と同じ）
    const commenter = await freshUser("e-shop-cmt", { role: "buyer" });
    const cmtBody = `すてきです ${rid()}`;
    const { error: cmtError } = await (await userClient(commenter)).from("post_comments").insert({ post_id: post.id, body: cmtBody });
    expect(cmtError).toBeNull();
    await page.goto(`/tweets/${post.id}`);
    page.once("dialog", (d) => void d.accept());
    await page.locator(".comment-item", { hasText: cmtBody }).getByRole("button", { name: "削除", exact: true }).click();
    await expect(page.locator(".comment-item", { hasText: cmtBody })).toHaveCount(0);

    // 記録は操作した店舗のユーザーで残る（キャストとしてログインしていない）
    const logs = await sql<{ action: string; actor_id: string }>(
      `select action, actor_id from public.audit_logs where target_id in (${lit(castId)}, ${lit(listing.id)})
         or (detail ->> 'cast_id') = ${lit(castId)} order by created_at`,
    );
    const actions = logs.map((l) => l.action);
    expect(actions).toContain("shop.cast_create");
    expect(actions).toContain("shop.listing_insert");
    expect(actions).toContain("shop.post_insert");
    expect(logs.filter((l) => l.action.startsWith("shop.")).every((l) => l.actor_id === owner.id)).toBe(true);

    // 6. キャストのページと商品のページは、ログインしていない人にも出る。店舗の特商法の表記へのリンクが出る
    const anon = await browser.newContext();
    try {
      expect((await anon.request.get(`${BASE_URL}/sellers/${castId}`)).status()).toBe(200);
      expect((await anon.request.get(`${BASE_URL}/items/${listing.id}`)).status()).toBe(200);
      // キャストへのメッセージは、ふつうの出品者と同じ出し方（作ったばかりのキャストは受付を止めている。店舗がキャストの画面で替える）
      const ap = await anon.newPage();
      await ap.goto(`${BASE_URL}/sellers/${castId}`);
      await expect(ap.getByRole("button", { name: "✉ メッセージは受け付けていません" })).toBeDisabled();
      await expect(ap.getByText("店舗のキャストへのメッセージは、まだ使えません。", { exact: false })).toHaveCount(0);
    } finally {
      await anon.close();
    }
    await page.goto(`/items/${listing.id}`);
    await page.getByRole("link", { name: "特定商取引法に基づく表記" }).click();
    await expect(page).toHaveURL(new RegExp(`/shops/${owner.id}/legal$`));
    await expect(page.getByText(name).first()).toBeVisible();
    await expect(page.getByText("請求があれば遅滞なく開示します")).toBeVisible();
    await page.goto(`/sellers/${castId}`);
    await expect(page.getByRole("link", { name: "特定商取引法に基づく表記" }).first()).toHaveAttribute("href", `/shops/${owner.id}/legal`);
  });

  test("店舗はキャストの注文を発送し、キャスト別の売上を見て、キャストの売上をまとめて店舗の口座へ振込を申請できる", async ({ page, context }) => {
    page.on("dialog", (d) => void d.accept());
    const owner = await freshUser("e-shop-ord", { role: "seller" });
    const buyer = await freshUser("e-shop-buy", { role: "buyer" });
    await seedShop(owner, `試験の店 ${rid()}`);
    const castName = `キャスト${rid()}`;
    const castId = await seedCast(owner, castName);
    const castUser: Cast = { key: castName, id: castId, email: "", nickname: castName, role: "seller" };
    const listingId = await seedListing(castUser, { price: 3000 });
    const { orderId } = await seedPaidOrder(buyer, listingId);

    // 1. 店舗の注文の一覧にキャストの注文が出る（行にキャストの名前）
    await loginAs(context, owner);
    await page.goto("/orders");
    const row = page.locator(`a.list-row[href="/orders/${orderId}"]`);
    await expect(row).toContainText(castName);
    await expect(row.getByTestId("cast-tag")).toHaveText(new RegExp(castName));

    // 2. 注文を開いて発送の準備・発送をする（お届け先は今の出品者と同じく見える。メッセージはキャストとして送る）
    await row.click();
    await expect(page).toHaveURL(new RegExp(`/orders/${orderId}$`));
    await expect(page.getByText(ADDRESS.address1)).toBeVisible();
    await expect(page.getByRole("button", { name: "メッセージ", exact: true })).toBeVisible();
    await page.getByRole("button", { name: "発送の準備を始める" }).click();
    await expect(page.getByTestId("ship-step-1")).toContainText("済み");
    await page.getByLabel("配送会社").selectOption("japanpost");
    await page.getByLabel("追跡番号").fill("E2E-54321");
    await page.getByRole("button", { name: "発送を連絡する" }).click();
    await expect.poll(async () => (await orderRow(orderId)).status).toBe("shipped");
    const logs = await sql<{ action: string; actor_id: string }>(
      `select action, actor_id from public.audit_logs where target_id = ${lit(orderId)} and action like 'shop.order%'`,
    );
    expect(logs.map((l) => l.action).sort()).toEqual(["shop.order_prepare", "shop.order_ship"]);
    expect(logs.every((l) => l.actor_id === owner.id)).toBe(true);

    // 3. 取引が完了すると、キャスト別の売上と残高に出る（手数料は店舗の率）
    await seedCompleted(orderId);
    const [o] = await sql<{ seller_net: number; fee_rate: string; shop_rate: string }>(
      `select o.seller_net, o.fee_rate::text, (select s.shop_fee_rate::text from public.site_settings s where s.id) as shop_rate from public.orders o where o.id = ${lit(orderId)}`,
    );
    expect(Number(o.fee_rate)).toBe(Number(o.shop_rate));
    // 前の住所（/shop/sales）は「売上」へ送る
    await page.goto("/shop/sales");
    await expect(page).toHaveURL(/\/mypage\/sales$/);
    await expect(page.getByTestId("shop-sales-table").getByRole("row", { name: new RegExp(castName) })).toContainText(yen(o.seller_net));

    // 4. 振込: キャストの残高を含めた額を、店舗の口座へ申請できる（申請するとキャストの残高は店舗へまとまる）
    const { minPayout, payoutFee } = await moneySettings();
    await seedBalance(owner, minPayout);
    await seedBank(owner);
    await page.goto("/payout");
    await expect(page.getByTestId("shop-payout-note")).toContainText(yen(o.seller_net));
    const ask = minPayout + o.seller_net;
    await page.getByLabel("申請する金額（円）").fill(String(ask));
    await page.getByRole("button", { name: "🏦 振込申請する" }).click();
    await page.getByRole("button", { name: "🏦 この内容で申請する" }).click();
    await expect(page.getByRole("status").filter({ hasText: "振込を申請しました。" })).toContainText(yen(ask - payoutFee));
    expect(await ledgerSum(castId)).toBe(0);
    expect(await ledgerSum(owner.id)).toBe(0);
    const [p] = await sql<{ user_id: string; amount: number }>(`select user_id, amount from public.payouts where user_id = ${lit(owner.id)}`);
    expect(p).toEqual({ user_id: owner.id, amount: ask });
  });

  test("購入者がキャストへ送ったメッセージを、店舗がキャストとして読み・返事をする。お知らせも店舗に出る。よその店は開けない", async ({ page, context, browser }) => {
    const owner = await freshUser("e-shop-chat", { role: "seller" });
    const buyer = await freshUser("e-shop-chatb", { role: "buyer" });
    await seedShop(owner, `試験の店 ${rid()}`);
    const castName = `キャスト${rid()}`;
    const castId = await seedCast(owner, castName);
    const castUser: Cast = { key: castName, id: castId, email: "", nickname: castName, role: "seller" };
    const listingId = await seedListing(castUser, { price: 3000 });
    const { orderId } = await seedPaidOrder(buyer, listingId);

    // 1. 店舗は注文の「メッセージ」から、キャストとして購入者との会話を開く（キャストとして返事をする案内が出る）
    await loginAs(context, owner);
    await page.goto(`/orders/${orderId}`);
    await page.getByRole("button", { name: "メッセージ", exact: true }).click();
    await expect(page).toHaveURL(/\/messages\/[0-9a-f-]{36}$/);
    const tid = page.url().split("/").pop()!;
    await expect(page.getByTestId("chat-acting")).toContainText(`キャスト「${castName}」として返事をします`);
    await expect(page.locator('span[title="ブロックする"]')).toHaveCount(0);

    // 2. 購入者がキャストへ送る（今までどおり）。店舗の画面に届き、キャストあてのお知らせも店舗に出る
    const ask = `届くのを楽しみにしています ${rid()}`;
    const { error: sendError } = await (await userClient(buyer)).rpc("send_message", { p_thread: tid, p_body: ask });
    expect(sendError).toBeNull();
    await page.goto("/notifications");
    const notice = page.locator(".acc-noti", { hasText: "からメッセージ" }).first();
    await expect(notice).toContainText(`🎀 ${castName}あて`);
    await page.goto(`/messages/${tid}`);
    await expect(page.locator(".bubble", { hasText: ask })).toBeVisible();

    // 3. 店舗がキャストとして返事をする（送った人はキャスト・記録は店舗のユーザー）
    const reply = `ありがとうございます。本日発送します ${rid()}`;
    await page.getByRole("textbox", { name: "メッセージ" }).fill(reply);
    await page.getByRole("button", { name: "送信" }).click();
    await expect(page.locator(".bubble.mine", { hasText: reply })).toBeVisible();
    const [m] = await sql<{ id: string; sender_id: string }>(`select id, sender_id from public.messages where thread_id = ${lit(tid)} and body = ${lit(reply)}`);
    expect(m.sender_id).toBe(castId);
    const logs = await sql<{ actor_id: string }>(`select actor_id from public.audit_logs where action = 'shop.message_send' and target_id = ${lit(m.id)}`);
    expect(logs).toEqual([{ actor_id: owner.id }]);
    // 購入者には、キャストからの返事として届く
    const { data: seen } = await (await userClient(buyer)).from("messages").select("sender_id").eq("id", m.id);
    expect(seen).toEqual([{ sender_id: castId }]);

    // 4. 会話の一覧に、キャストの印と、キャストで絞る欄が出る。キャストの画面からは、そのキャストの会話へ
    await page.goto(`/shop/casts/${castId}?tab=profile`);
    // 受付の切り替え（チェックの欄は見た目のスライダーの下に隠れているので、行の名前で見る）
    await expect(page.locator(".setting-name", { hasText: "メッセージを受け付ける" })).toBeVisible();
    await expect(page.getByLabel("メッセージを受け付ける")).toHaveCount(1);
    await page.getByRole("link", { name: "このキャストのメッセージ →" }).click();
    await expect(page).toHaveURL(new RegExp(`/messages\\?as=${castId}$`));
    const sw = page.getByRole("group", { name: "キャストで絞る" });
    await expect(sw.getByRole("button", { name: castName })).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator(`a.thread-item[href="/messages/${tid}"] .chat-as-tag`)).toHaveText(`🎀 ${castName}`);
    // 絞りを外している間に届いた物も、キャストを選び直すと出る（選び直しのたびに DB で絞って読み直す）
    await sw.getByRole("button", { name: "すべて" }).click();
    const later = `追加の質問です ${rid()}`;
    const { error: laterError } = await (await userClient(buyer)).rpc("send_message", { p_thread: tid, p_body: later });
    expect(laterError).toBeNull();
    // 全体の一覧が読み直されるのを待ち、続く知らせの読み直し（1秒まとめ）も済ませる。
    // 絞りを外している間の読み直しは p_as を付けないので、このあとの p_as の読み込みは、選び直したときの物だけ
    await expect(page.locator(`a.thread-item[href="/messages/${tid}"]`)).toContainText(later, { timeout: 40_000 });
    await page.waitForTimeout(1500);
    const reread = page.waitForRequest(
      (r) => r.method() === "POST" && r.url().includes("/rest/v1/rpc/my_threads") && (r.postData() ?? "").includes(castId),
      { timeout: 5000 },
    );
    await sw.getByRole("button", { name: castName }).click();
    await reread;
    await expect(page.locator(`a.thread-item[href="/messages/${tid}"]`)).toContainText(later);
    // 会話の無いキャストで絞ると、ほかのキャストの会話は出さず「まだメッセージはありません。」
    const quietName = `キャスト${rid()}`;
    const quietId = await seedCast(owner, quietName);
    await page.goto(`/messages?as=${quietId}`);
    await expect(sw.getByRole("button", { name: quietName })).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator(".thread-list").getByText("まだメッセージはありません。")).toBeVisible();
    await expect(page.locator(`a.thread-item[href="/messages/${tid}"]`)).toHaveCount(0);

    // 5. よその店は、その会話を開けず、DB でも読めない
    const other = await freshUser("e-shop-chato", { role: "seller" });
    await seedShop(other, `試験の店 ${rid()}`);
    const { data: peek } = await (await userClient(other)).from("threads").select("id").eq("id", tid);
    expect(peek).toEqual([]);
    const oc = await browser.newContext();
    try {
      await loginAs(oc, other);
      const op = await oc.newPage();
      const res = await op.goto(`${BASE_URL}/messages/${tid}`);
      expect(res?.status()).toBe(404);
    } finally {
      await oc.close();
    }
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
    await expect(page.getByLabel(/^キャストの名前/)).toHaveCount(0);
  });

  test.describe("よその店", () => {
  // わざと 404 を開く（ブラウザは 404 の読み込みを console.error に出す）
  test.use({ consoleAllow: [/^http:\/\/localhost:\d+\/shop\/casts\/[0-9a-f-]{36}(\/listings\/new)?$/] });
  test("よその店のキャストは、画面でも DB でも読めず書けない。店でない人は店舗の画面を使えない", async ({ page, context }) => {
    const a = await freshUser("e-shop-a", { role: "seller" });
    const b = await freshUser("e-shop-b", { role: "seller" });
    const plain = await freshUser("e-shop-p", { role: "seller" });
    await seedShop(a, `試験の店A ${rid()}`);
    await seedShop(b, `試験の店B ${rid()}`);
    const castB = await seedCast(b, `キャストB${rid()}`);

    // 画面: 店 A は店 B のキャストを開けない（404）
    await loginAs(context, a);
    for (const path of [`/shop/casts/${castB}`, `/shop/casts/${castB}/listings/new`]) {
      const res = await page.goto(path);
      expect(res?.status(), path).toBe(404);
    }

    // DB: 店 A の権限で、店 B のキャストとして書けない・プロフィールを読めない
    const sa = await userClient(a);
    const prof = await sa.rpc("shop_cast_profile", { p_cast: castB });
    expect(prof.data ?? []).toHaveLength(0);
    const ins = await sa.from("listings").insert({ seller_id: castB, title: "よその店のキャスト", status: "draft" }).select("id");
    expect(ins.error).not.toBeNull();
    const post = await sa.from("posts").insert({ author_id: castB, body: "よその店のキャストとして" }).select("id");
    expect(post.error).not.toBeNull();
    const upd = await sa.from("profiles").update({ bio: "書き換え" }).eq("id", castB).select("id");
    expect(upd.data ?? []).toHaveLength(0);
    const [still] = await sql<{ bio: string | null }>(`select bio from public.profiles where id = ${lit(castB)}`);
    expect(still.bio ?? "").not.toBe("書き換え");

    // 店でない人: /shop は申込みのフォーム、特商法の設定は /shop へ戻る、キャストの画面は 404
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
