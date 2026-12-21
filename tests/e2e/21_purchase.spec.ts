/* お気に入り・カート・購入・注文の流れ（担当 B）。
   払うのは PAYMENT_MODE=mock の「テスト決済」（/checkout/mock?group=…）。 */
import type { Page } from "@playwright/test";
import { cast, freshUser, lit, loginAs, seedListing, sql, userClient, type Cast } from "./_db";
import { e2eEnv } from "./_env";
import {
  ADDRESS,
  formAlert,
  freshPair,
  listingStatus,
  moneySettings,
  orderRow,
  rand,
  seedCompleted,
  seedPaidOrder,
  seedPendingOrder,
  seedShipped,
} from "./_b";
import { setListingStatus } from "./_a";
import { asAdmin, notificationsOf, rowOf } from "./_d";
import { expect, test } from "./_fixtures";

const cron = (path: string) => ({ path, headers: { authorization: `Bearer ${e2eEnv().cronSecret}` } });

/** カートに直に入れる（下ごしらえ） */
async function seedCart(user: Cast, listingId: string): Promise<void> {
  await sql(`insert into public.cart_items (user_id, listing_id) values (${lit(user.id)}, ${lit(listingId)}) on conflict do nothing`);
}

async function cartCount(user: Cast): Promise<number> {
  const [r] = await sql<{ n: number }>(`select count(*)::int as n from public.cart_items where user_id = ${lit(user.id)}`);
  return r.n;
}

async function favCount(user: Cast, listingId: string): Promise<number> {
  const [r] = await sql<{ n: number }>(
    `select count(*)::int as n from public.favorites where user_id = ${lit(user.id)} and listing_id = ${lit(listingId)}`,
  );
  return r.n;
}

/** お届け先を入れて、同意して、注文を確定する */
async function fillAndPlace(page: Page): Promise<void> {
  await page.getByLabel("お名前").fill(ADDRESS.name);
  await page.getByLabel("郵便番号").fill(ADDRESS.postal);
  await page.getByLabel("都道府県").selectOption(ADDRESS.prefecture);
  await page.getByLabel("市区町村・番地").fill(ADDRESS.address1);
  await page.getByLabel("電話番号").fill(ADDRESS.phone);
  // 配送方法（2026-12-20〜 必須。箱 = 出品者ごとに1つ）。最初の選択肢は着払いゆうパックなので、合計は今までと同じ
  for (const group of await page.getByRole("radiogroup", { name: /配送方法/ }).all()) {
    await group.getByRole("radio").first().check();
  }
  await page.getByRole("checkbox", { name: /を確かめました/ }).check();
  await page.getByRole("button", { name: "注文を確定してお支払いへ" }).click();
}

/** 注文の詳細の、状態の札 */
const statusChip = (page: Page, label: string) => page.locator("span.chip", { hasText: label });

test.describe("お気に入り", () => {
  test("購入者が商品ページでお気に入りに入れると一覧に出て、外すと消える", async ({ page, context }) => {
    const seller = await freshUser("b-sel", { role: "seller" });
    const title = `E2Eお気に入り ${rand()}`;
    const id = await seedListing(seller, { title });
    const buyer = await freshUser("b-buy", { role: "buyer" });
    await loginAs(context, buyer);

    await page.goto(`/items/${id}`);
    const heart = page.getByRole("button", { name: "お気に入り" });
    await expect(heart).toHaveAttribute("aria-pressed", "false");
    await heart.click();
    await expect(heart).toHaveAttribute("aria-pressed", "true");
    await expect.poll(() => favCount(buyer, id)).toBe(1);

    await page.goto("/mypage/favorites");
    // 写真と題名の2つのリンクが同じ商品ページへ向く
    await expect(page.getByRole("link", { name: title })).toHaveCount(2);
    await expect(page.getByRole("link", { name: title }).first()).toHaveAttribute("href", `/items/${id}`);
    await page.getByRole("button", { name: "お気に入り" }).click();
    await expect.poll(() => favCount(buyer, id)).toBe(0);
    await page.reload();
    await expect(page.getByText("お気に入りに入れた商品は、まだありません。")).toBeVisible();
  });

  test("自分の出品にはお気に入りのボタンが出ず、直に入れても断られる", async ({ page, context }) => {
    const seller = await freshUser("b-sel", { role: "seller" });
    const id = await seedListing(seller);
    await loginAs(context, seller);
    await page.goto(`/items/${id}`);
    await expect(page.getByText("あなたの出品です。")).toBeVisible();
    await expect(page.getByRole("button", { name: "お気に入り" })).toHaveCount(0);

    const db = await userClient(seller);
    const { error } = await db.from("favorites").insert({ listing_id: id });
    expect(error).not.toBeNull();
    expect(await favCount(seller, id)).toBe(0);
  });
});

test.describe("カート", () => {
  test("購入者が商品をカートに入れると一覧に出て、削除すると空になる", async ({ page, context }) => {
    const { seller, buyer } = await freshPair();
    const title = `E2Eカート ${rand()}`;
    const id = await seedListing(seller, { title });
    await loginAs(context, buyer);
    await page.goto(`/items/${id}`);
    await page.getByRole("button", { name: "🛍 カートに入れる" }).click();
    await expect(page.getByRole("status").filter({ hasText: "カートに入れました。" })).toBeVisible();
    expect(await cartCount(buyer)).toBe(1);

    await page.getByRole("link", { name: "カートを見る" }).click();
    await expect(page).toHaveURL(/\/cart$/);
    await expect(page.getByRole("checkbox", { name: `${title}を購入する` })).toBeChecked();
    await page.getByRole("button", { name: "削除" }).click();
    await expect(page.getByText("カートは空です。")).toBeVisible();
    expect(await cartCount(buyer)).toBe(0);
  });

  test("出品者は自分の出品もほかの人の出品もカートに入れられない", async ({ page, context }) => {
    const seller = await freshUser("b-sel", { role: "seller" });
    const own = await seedListing(seller);
    await loginAs(context, seller);
    // ① 自分の出品: ボタンが無い
    await page.goto(`/items/${own}`);
    await expect(page.getByText("あなたの出品です。")).toBeVisible();
    await expect(page.getByRole("button", { name: "🛍 カートに入れる" })).toHaveCount(0);
    // ① ほかの出品者の出品: 出品者のアカウントでは買えない
    const other = await seedListing(await cast("seller2"));
    await page.goto(`/items/${other}`);
    await expect(page.getByText("出品者のアカウントでは購入できません。購入には購入者のアカウントが必要です。")).toBeVisible();
    await expect(page.getByRole("button", { name: "🛍 カートに入れる" })).toHaveCount(0);
    // ③ 自分の出品を直にカートへ入れても断られる
    const db = await userClient(seller);
    const { error } = await db.from("cart_items").insert({ listing_id: own });
    expect(error).not.toBeNull();
    expect(await cartCount(seller)).toBe(0);
  });
});

test.describe("購入の手続き", () => {
  test("同意や入力が足りないまま注文を確定すると、誤りが出て注文は作られない", async ({ page, context }) => {
    const { seller, buyer } = await freshPair();
    const id = await seedListing(seller);
    await seedCart(buyer, id);
    await loginAs(context, buyer);
    await page.goto(`/checkout?items=${id}`);

    // 支払い方法は、使える「テスト決済」1つだけで、初めから選ばれている
    const methods = page.getByRole("radiogroup", { name: "お支払い方法" }).getByRole("radio");
    await expect(methods).toHaveCount(1);
    await expect(page.getByRole("radio", { name: /テスト決済/ })).toBeChecked();

    const submit = page.getByRole("button", { name: "注文を確定してお支払いへ" });
    await submit.click();
    await expect(formAlert(page)).toHaveText("利用規約と特定商取引法に基づく表記を確かめて、チェックを入れてください。");

    await page.getByRole("checkbox", { name: /を確かめました/ }).check();
    await submit.click();
    // 誤りの文は、画面の上から最初に違う欄を名指しする
    await expect(formAlert(page)).toHaveText("お名前を入れてください（30字まで）。");
    // 帯の余白が .pg-app の p の指定で消えていない（app/globals.css の .pt-msg のまま）
    await expect(formAlert(page)).toHaveCSS("padding-top", "10px");
    await expect(formAlert(page)).toHaveCSS("padding-left", "14px");

    // 郵便番号の形が違う
    await page.getByLabel("お名前").fill(ADDRESS.name);
    await page.getByLabel("郵便番号").fill("12-34");
    await page.getByLabel("都道府県").selectOption(ADDRESS.prefecture);
    await page.getByLabel("市区町村・番地").fill(ADDRESS.address1);
    await page.getByLabel("電話番号").fill(ADDRESS.phone);
    await submit.click();
    await expect(formAlert(page)).toHaveText("郵便番号は7桁の数字で入れてください。");

    const [r] = await sql<{ n: number }>(`select count(*)::int as n from public.orders where buyer_id = ${lit(buyer.id)}`);
    expect(r.n).toBe(0);
    expect(await listingStatus(id)).toBe("published");
  });

  test("カートから注文してテスト決済で払うと、支払い済みになり商品は売り切れ・カートは空になる", async ({ page, context }) => {
    const { seller, buyer } = await freshPair();
    const title = `E2E購入 ${rand()}`;
    const id = await seedListing(seller, { title, price: 3500 });
    await loginAs(context, buyer);

    await page.goto(`/items/${id}`);
    await page.getByRole("button", { name: "🛍 カートに入れる" }).click();
    await expect(page.getByRole("status").filter({ hasText: "カートに入れました。" })).toBeVisible();
    await page.goto("/cart");
    await page.getByRole("button", { name: "購入手続きへ" }).click();
    await expect(page).toHaveURL(new RegExp(`/checkout\\?items=${id}$`));

    await fillAndPlace(page);
    await expect(page).toHaveURL(/\/checkout\/mock\?group=[0-9a-f-]{36}$/);
    await expect(page.getByRole("heading", { name: "テスト決済" })).toBeVisible();
    const group = new URL(page.url()).searchParams.get("group")!;
    const [pending] = await sql<{ id: string; status: string; total: number }>(
      `select id, status, total from public.orders where group_id = ${lit(group)}`,
    );
    expect(pending.status).toBe("pending");
    expect(pending.total).toBeGreaterThanOrEqual(3500);

    await page.getByRole("button", { name: "支払う（テスト）" }).click();
    await expect(page).toHaveURL(new RegExp(`/orders\\?group=${group}`));
    await expect(page.getByText(/お支払いを確認しました。/)).toBeVisible();

    expect((await orderRow(pending.id)).status).toBe("paid");
    expect(await listingStatus(id)).toBe("sold");
    expect(await cartCount(buyer)).toBe(0);
    // お届け先が注文に結ばれている
    const [addr] = await sql<{ name: string; postal: string }>(
      `select name, postal from public.order_addresses where order_id = ${lit(pending.id)}`,
    );
    expect(addr).toEqual({ name: ADDRESS.name, postal: ADDRESS.postal });
  });

  test("ほかの人が支払い待ちの商品は、注文を確定しようとしても断られ、売れたあとはカートで売り切れと出る", async ({ page, context }) => {
    const { seller, buyer: first } = await freshPair();
    const second = await freshUser("b-buy", { role: "buyer" });
    const id = await seedListing(seller);
    await seedCart(second, id);
    const firstOrder = await seedPendingOrder(first, [id]);

    await loginAs(context, second);
    await page.goto(`/checkout?items=${id}`);
    await fillAndPlace(page);
    await expect(formAlert(page)).toHaveText("この商品は、ほかの方が購入の手続き中です。");
    await expect(page).toHaveURL(/\/checkout\?items=/);
    const [n] = await sql<{ n: number }>(
      `select count(*)::int as n from public.orders where listing_id = ${lit(id)} and status <> 'cancelled'`,
    );
    expect(n.n).toBe(1);

    // 先の人が払うと売り切れ。後の人のカートでは買えない
    await sql(`select public.mark_group_paid(${lit(firstOrder.groupId)}, 'e2e', ${firstOrder.total})`);
    await page.goto("/cart");
    await expect(page.getByText("売り切れました。")).toBeVisible();
    await page.goto(`/checkout?items=${id}`);
    await expect(page).toHaveURL(/\/cart$/);
  });

  test("テスト決済の画面で支払いをやめると、注文は取り消され商品はまた買える", async ({ page, context }) => {
    const { seller, buyer } = await freshPair();
    const id = await seedListing(seller);
    await seedCart(buyer, id);
    await loginAs(context, buyer);
    await page.goto(`/checkout?items=${id}`);
    await fillAndPlace(page);
    await expect(page).toHaveURL(/\/checkout\/mock\?group=/);
    const group = new URL(page.url()).searchParams.get("group")!;
    await page.getByRole("button", { name: "支払いをやめる" }).click();
    await expect(page).toHaveURL(/\/cart$/);
    const [o] = await sql<{ status: string; cancel_reason: string }>(
      `select status, cancel_reason from public.orders where group_id = ${lit(group)}`,
    );
    expect(o).toEqual({ status: "cancelled", cancel_reason: "buyer_cancelled" });
    expect(await listingStatus(id)).toBe("published");
  });

  test("支払いの期限が過ぎた注文は、期限切れの定期処理で取り消され、ほかの人がまた買える", async ({ page, context, request }) => {
    const { seller, buyer } = await freshPair();
    const next = await freshUser("b-buy", { role: "buyer" });
    const id = await seedListing(seller);
    const o = await seedPendingOrder(buyer, [id]);
    await sql(`update public.orders set expires_at = now() - interval '1 minute' where group_id = ${lit(o.groupId)}`);

    // 鍵なしでは動かない
    expect((await request.get("/api/cron/expire-orders")).status()).toBe(401);
    const c = cron("/api/cron/expire-orders");
    expect((await request.get(c.path, { headers: c.headers })).status()).toBe(200);
    const row = await orderRow(o.orderIds[0]);
    expect(row.status).toBe("cancelled");
    expect(row.cancel_reason).toBe("expired");

    // 別の購入者が「今すぐ購入する」から払う画面まで進める
    await loginAs(context, next);
    await page.goto(`/items/${id}`);
    await page.getByRole("button", { name: "💳 今すぐ購入する" }).click();
    await expect(page).toHaveURL(new RegExp(`/checkout\\?items=${id}$`));
    await fillAndPlace(page);
    await expect(page).toHaveURL(/\/checkout\/mock\?group=/);
  });

  test("本人確認が済んでいない購入者は、カートには入れられるが注文は確定できない", async ({ page, context }) => {
    const seller = await freshUser("b-sel", { role: "seller" });
    const buyer = await freshUser("b-buy", { role: "buyer", kyc: "unsubmitted" });
    const id = await seedListing(seller);
    await loginAs(context, buyer);
    await page.goto(`/items/${id}`);
    await expect(page.getByText("購入には本人確認（18歳以上の確認）が必要です。カートには先に入れておけます。")).toBeVisible();
    await expect(page.getByRole("link", { name: "🛡 本人確認をする" })).toBeVisible();
    await expect(page.getByRole("button", { name: "💳 今すぐ購入する" })).toHaveCount(0);
    await page.getByRole("button", { name: "🛍 カートに入れる" }).click();
    await expect(page.getByRole("status").filter({ hasText: "カートに入れました。" })).toBeVisible();

    await page.goto(`/checkout?items=${id}`);
    await expect(page.getByText("購入は、本人確認（18歳以上の確認）が済んだ購入者のアカウントでできます。")).toBeVisible();
    await expect(page.getByRole("button", { name: "注文を確定してお支払いへ" })).toBeDisabled();

    // 注文を作る関数は、利用者からは呼べない（DB の側でも本人確認を見る）
    const db = await userClient(buyer);
    const { error } = await db.rpc("create_checkout", {
      p_buyer: buyer.id,
      p_items: [{ listing_id: id, options: {} }],
      p_method: "mock",
      p_address: ADDRESS,
    });
    expect(error).not.toBeNull();
    await expect(seedPendingOrder(buyer, [id])).rejects.toThrow();
    expect(await listingStatus(id)).toBe("published");
  });
});

test.describe("注文の流れ", () => {
  test("出品者が発送準備→発送を連絡し、購入者が受け取るとレビューを書けて取引完了になる", async ({ page, context }) => {
    const { seller, buyer } = await freshPair();
    const id = await seedListing(seller, { price: 4000 });
    const { orderId } = await seedPaidOrder(buyer, id);
    page.on("dialog", (d) => void d.accept());

    await loginAs(context, seller);
    await page.goto(`/orders/${orderId}`);
    await expect(statusChip(page, "新規注文")).toBeVisible();
    // ①の前は②（発送の連絡）を押せず、順番の案内が出る（㉚）
    await expect(page.getByTestId("ship-step-1")).toContainText("発送の準備を始める");
    await expect(page.getByText("先に ① の「発送の準備を始める」を押してください。")).toBeVisible();
    await expect(page.getByRole("button", { name: "発送を連絡する" })).toBeDisabled();
    await expect(page.getByLabel("追跡番号")).toBeDisabled();
    await page.getByRole("button", { name: "発送の準備を始める" }).click();
    await expect(statusChip(page, "発送準備中")).toBeVisible();
    // ①は済みになり、②が押せる
    await expect(page.getByTestId("ship-step-1")).toContainText("済み");
    await expect(page.getByText("先に ① の「発送の準備を始める」を押してください。")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "発送を連絡する" })).toBeEnabled();

    // 配送会社を選ばずに送ると誤り
    await page.getByLabel("追跡番号").fill("E2E-12345");
    await page.getByRole("button", { name: "発送を連絡する" }).click();
    await expect(formAlert(page)).toHaveText("配送会社を選んでください。");
    // 選べる配送会社は日本郵便だけ（配送方法はゆうパック着払いとレターパックライト。6回目の再点検 P2）
    await expect(page.getByLabel("配送会社").locator("option")).toHaveText(["選んでください", "日本郵便"]);
    await page.getByLabel("配送会社").selectOption("japanpost");
    await page.getByRole("button", { name: "発送を連絡する" }).click();
    await expect(statusChip(page, "発送済み")).toBeVisible();
    const [shipped] = await sql<{ status: string; tracking_no: string; carrier: string }>(
      `select status, tracking_no, carrier from public.orders where id = ${lit(orderId)}`,
    );
    expect(shipped).toEqual({ status: "shipped", tracking_no: "E2E-12345", carrier: "japanpost" });

    await loginAs(context, buyer);
    await page.goto(`/orders/${orderId}`);
    await page.getByRole("button", { name: "受け取りました" }).click();
    await expect(statusChip(page, "取引完了")).toBeVisible();
    const row = await orderRow(orderId);
    expect(row.status).toBe("completed");
    expect(row.auto_completed).toBe(false);
    // 売上が台帳に入る
    const [sale] = await sql<{ amount: number }>(
      `select amount from public.ledger_entries where user_id = ${lit(seller.id)} and order_id = ${lit(orderId)} and kind = 'sale'`,
    );
    expect(sale.amount).toBe(row.seller_net);

    await page.getByRole("radio", { name: "星5つ" }).click();
    await page.getByLabel("感想（任意・500文字まで）").fill("E2E のレビューです。");
    await page.getByRole("button", { name: "レビューを送る" }).click();
    await expect(page.getByRole("heading", { name: "あなたのレビュー" })).toBeVisible();
    const [rv] = await sql<{ rating: number; body: string }>(`select rating, body from public.reviews where order_id = ${lit(orderId)}`);
    expect(rv).toEqual({ rating: 5, body: "E2E のレビューです。" });
  });

  test("発送から自動完了の日数が過ぎた注文は、自動完了の定期処理で取引完了になる", async ({ page, context, request }) => {
    const { seller, buyer } = await freshPair();
    const id = await seedListing(seller);
    const { orderId } = await seedPaidOrder(buyer, id);
    const { autoDays } = await moneySettings();
    await seedShipped(orderId, autoDays + 1);

    expect((await request.get("/api/cron/auto-complete")).status()).toBe(401);
    const c = cron("/api/cron/auto-complete");
    expect((await request.get(c.path, { headers: c.headers })).status()).toBe(200);
    const row = await orderRow(orderId);
    expect(row.status).toBe("completed");
    expect(row.auto_completed).toBe(true);
    const [sale] = await sql<{ n: number }>(
      `select count(*)::int as n from public.ledger_entries where order_id = ${lit(orderId)} and kind = 'sale'`,
    );
    expect(sale.n).toBe(1);

    await loginAs(context, buyer);
    await page.goto(`/orders/${orderId}`);
    await expect(page.getByText("（自動で完了）")).toBeVisible();
  });

  test("出品者が支払い済みの注文を取り消すと、キャンセル・返金済みになり商品は非公開に戻る", async ({ page, context }) => {
    const { seller, buyer } = await freshPair();
    const id = await seedListing(seller);
    const { orderId } = await seedPaidOrder(buyer, id);
    expect(await listingStatus(id)).toBe("sold");
    page.on("dialog", (d) => void d.accept());

    await loginAs(context, seller);
    await page.goto(`/orders/${orderId}`);
    await page.getByRole("button", { name: "この注文を取り消す（在庫切れなど）" }).click();
    // 理由なしでは取り消せない
    await page.getByRole("button", { name: "取り消して返金する" }).click();
    await expect(formAlert(page)).toHaveText("取り消す理由を書いてください。");
    await page.getByLabel("取り消す理由").fill("E2E の在庫切れ");
    await page.getByRole("button", { name: "取り消して返金する" }).click();
    await expect(statusChip(page, "キャンセル")).toBeVisible();

    await expect.poll(async () => (await orderRow(orderId)).refunded_at !== null).toBe(true);
    const row = await orderRow(orderId);
    expect(row.status).toBe("cancelled");
    expect(await listingStatus(id)).toBe("private");

    await loginAs(context, buyer);
    await page.goto(`/orders/${orderId}`);
    await expect(page.getByText(/この注文は取り消されました/)).toBeVisible();
    await expect(page.getByText(/に返金しました。/)).toBeVisible();
  });
});

test.describe("注文の見え方と権限", () => {
  test.use({ consoleAllow: [/status of 404/] });

  test("取引に関係ない人が注文を開くと404で、直に読んでも0件・操作は断られる", async ({ page, context }) => {
    const { seller, buyer } = await freshPair();
    const id = await seedListing(seller);
    const { orderId, groupId } = await seedPaidOrder(buyer, id);
    const stranger = await cast("buyer2");
    await loginAs(context, stranger);
    expect((await page.goto(`/orders/${orderId}`))?.status()).toBe(404);
    expect((await page.goto(`/checkout/mock?group=${groupId}`))?.status()).toBe(404);

    const db = await userClient(stranger);
    const { data } = await db.from("orders").select("id").eq("id", orderId);
    expect(data ?? []).toHaveLength(0);
    const { data: addr } = await db.from("order_addresses").select("order_id").eq("order_id", orderId);
    expect(addr ?? []).toHaveLength(0);
    const { error: e1 } = await db.rpc("complete_order", { p_order: orderId });
    expect(e1).not.toBeNull();

    const other = await userClient(await cast("seller2"));
    const { error: e2 } = await other.rpc("seller_cancel_order", { p_order: orderId, p_reason: "乗っ取り" });
    expect(e2).not.toBeNull();
    expect((await orderRow(orderId)).status).toBe("paid");
  });

  // 先方の声 ㊳（2026-12-04）「売り手のお知らせに届いたページを見ますとオプションが追加されてませんでした」。
  // お知らせのリンクが商品ページで、商品の値段しか出なかった。入金前でも売手は注文ページを開け、オプション・内訳・入金額が出る。
  // 発送の操作・お届け先・購入者の名前・メッセージは、入金のあとだけ
  test("振込の入金待ちの注文を出品者がお知らせから開くと、オプションと内訳・入金額が出て、発送の操作とお届け先は出ない", async ({ page, context }) => {
    const nickname = `kp${rand()}`;
    const { seller, buyer } = await freshPair({ buyerNickname: nickname });
    const title = `E2E入金待ち ${rand()}`;
    const id = await seedListing(seller, {
      title,
      price: 2800,
      set: `anonymous_ok = true, paid_options = '[{"id":"e2ephoto","name":"着用写真集","price":2000}]'::jsonb`,
    });
    await transferOn();
    try {
      // 配送方法は代理配送＋着払い（送料 0。合計は商品代金と代理配送料だけ）
      const items = JSON.stringify([{ listing_id: id, options: { anonymous: true, extras: ["e2ephoto"] }, ship: "yupack_cod" }]);
      const [c] = await sql<{ id: string }>(
        `select public.create_checkout(${lit(buyer.id)}, ${lit(items)}::jsonb, 'transfer', ${lit(JSON.stringify(ADDRESS))}::jsonb) -> 'order_ids' ->> 0 as id`,
      );
      const [o] = await sql<{ total: number; fee: number; fee_rate: number; seller_net: number; anonymous_fee: number }>(
        `select total, fee, fee_rate::float8 as fee_rate, seller_net, anonymous_fee from public.orders where id = ${lit(c.id)}`,
      );
      expect(o.anonymous_fee).toBeGreaterThan(0);
      expect(o.total).toBe(2800 + 2000 + o.anonymous_fee);

      await loginAs(context, seller);
      await page.goto("/notifications");
      await page.getByRole("link").filter({ hasText: "新しい注文が入りました（入金待ち）" }).filter({ hasText: title }).click();
      await expect(page).toHaveURL(new RegExp(`/orders/${c.id}$`));
      await expect(page.getByRole("heading", { level: 1, name: "注文の詳細" })).toBeVisible();
      await expect(page.getByText("入金待ちです。入金の確認が済むまで発送しないでください。")).toBeVisible();

      const kv = (label: string) =>
        page
          .locator("dt")
          .filter({ hasText: new RegExp(`^${label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`) })
          .locator("xpath=following-sibling::dd[1]");
      await expect(kv("商品")).toHaveText("¥2,800");
      await expect(kv("着用写真集")).toHaveText("¥2,000");
      // 配送仕様書 2026-12-21: 出品者には 商品代金・販売手数料（率）・入金額。購入者が払った代理配送料は入金額の計算に入れず、一言で出す
      await expect(kv("商品代金（小計）")).toHaveText("¥4,800");
      await expect(kv(`販売手数料（${Math.round(o.fee_rate * 1000) / 10}%）`)).toHaveText(`−¥${o.fee.toLocaleString("ja-JP")}`);
      await expect(kv("入金額")).toHaveText(`¥${o.seller_net.toLocaleString("ja-JP")}`);
      // 入金待ちでも配送方法の名前を出す（「お届け先」の欄は入金のあと。5回目の再点検 P2）
      await expect(kv("配送方法")).toHaveText("代理配送＋日本郵便 送料着払いゆうパック");
      await expect(kv("送料（入金額に足す分）")).toHaveText("¥0（着払い）");
      await expect(page.locator("dt").filter({ hasText: /^代理配送料$/ })).toHaveCount(0);
      await expect(
        page.getByText(
          `購入者のお支払いは ¥${o.total.toLocaleString("ja-JP")} です。うち代理配送料 ¥${o.anonymous_fee.toLocaleString("ja-JP")} は運営が受け取り、入金額には入りません。`,
        ),
      ).toBeVisible();
      expect(o.total - o.anonymous_fee - o.fee).toBe(o.seller_net);

      // 入金の前は出さない物
      await expect(page.getByRole("heading", { name: "出品者の手続き" })).toHaveCount(0);
      await expect(page.getByRole("button", { name: "発送の準備を始める" })).toHaveCount(0);
      await expect(page.getByText(`〒${ADDRESS.postal}`)).toHaveCount(0);
      await expect(page.getByText(`${ADDRESS.name} 様`)).toHaveCount(0);
      await expect(page.getByText(ADDRESS.phone)).toHaveCount(0);
      await expect(page.getByText("K***さん")).toHaveCount(0);
      await expect(page.getByText(nickname)).toHaveCount(0);
      const aside = page.locator("main aside");
      await expect(aside.getByRole("button", { name: "メッセージ" })).toHaveCount(0);
      await expect(aside.getByRole("link", { name: "メッセージ" })).toHaveCount(0);
      await expect(aside.getByText("入金の確認が済むと、購入者とお届け先・発送の手続きが出ます。")).toBeVisible();

      // 入金が確かめられたら、今までどおり発送の手続きが出る
      const [g] = await sql<{ group_id: string }>(`select group_id from public.orders where id = ${lit(c.id)}`);
      await sql(`select public.mark_group_paid(${lit(g.group_id)}, 'e2e', ${o.total})`);
      await page.reload();
      await expect(page.getByText("入金待ちです。入金の確認が済むまで発送しないでください。")).toHaveCount(0);
      await expect(page.getByRole("button", { name: "発送の準備を始める" })).toBeVisible();
    } finally {
      await transferOff();
    }
  });

  test("出品者のマイページの注文の金額は、購入者が払った額（オプション込みの合計）", async ({ page, context }) => {
    const { seller, buyer } = await freshPair();
    const id = await seedListing(seller, { price: 2800, set: "anonymous_ok = true" });
    const items = JSON.stringify([{ listing_id: id, options: { anonymous: true } }]);
    const [c] = await sql<{ group_id: string; id: string; total: number }>(`
      with c as (select public.create_checkout(${lit(buyer.id)}, ${lit(items)}::jsonb, 'mock', ${lit(JSON.stringify(ADDRESS))}::jsonb) as r)
      select r ->> 'group_id' as group_id, r -> 'order_ids' ->> 0 as id, (r ->> 'total')::int as total from c`);
    await sql(`select public.mark_group_paid(${lit(c.group_id)}, 'e2e', ${c.total})`);
    expect(c.total).toBeGreaterThan(2800);
    await loginAs(context, seller);
    for (const path of ["/mypage", "/mypage/sales"]) {
      await page.goto(path);
      await expect(page.locator(`a.order-item[href="/orders/${c.id}"] .order-price`), path).toHaveText(`¥${c.total.toLocaleString("ja-JP")}`);
    }
    // 売上の画面は1件ごとの内訳も出す（配送仕様書 2026-12-21。購入者が払った代理配送料は入れない）
    const [o] = await sql<{ fee: number; fee_rate: number; seller_net: number }>(
      `select fee, fee_rate::float8 as fee_rate, seller_net from public.orders where id = ${lit(c.id)}`,
    );
    const y = (n: number) => `¥${n.toLocaleString("ja-JP")}`;
    await expect(page.locator(`a.order-item[href="/orders/${c.id}"] [data-testid="order-breakdown"]`)).toHaveText(
      `商品代金 ${y(2800)}・販売手数料 −${y(o.fee)}（${Math.round(o.fee_rate * 1000) / 10}%）・入金額 ${y(o.seller_net)}`,
    );
  });

  test("出品者には購入者の名前が伏せ字で、お届け先は取引中だけ見え、完了後は消える", async ({ page, context }) => {
    const nickname = `kb${rand()}`;
    const { seller, buyer } = await freshPair({ buyerNickname: nickname });
    const id = await seedListing(seller);
    const { orderId } = await seedPaidOrder(buyer, id);

    await loginAs(context, seller);
    await page.goto(`/orders/${orderId}`);
    await expect(page.getByText("K***さん").first()).toBeVisible();
    await expect(page.getByText(nickname)).toHaveCount(0);
    await expect(page.getByText(buyer.email)).toHaveCount(0);
    await expect(page.getByText(`〒${ADDRESS.postal}`)).toBeVisible();
    await expect(page.getByText(`${ADDRESS.name} 様`)).toBeVisible();
    await expect(page.locator("dt").filter({ hasText: /^販売手数料（\d+(\.\d)?%）$/ })).toBeVisible();
    await expect(page.locator("dt").filter({ hasText: /^入金額$/ })).toBeVisible();

    await seedCompleted(orderId);
    await page.reload();
    await expect(page.getByText("取引が終わったため、お届け先は表示されません。")).toBeVisible();
    await expect(page.getByText(`〒${ADDRESS.postal}`)).toHaveCount(0);
    const db = await userClient(seller);
    const { data } = await db.from("order_addresses").select("order_id").eq("order_id", orderId);
    expect(data ?? []).toHaveLength(0);
  });
});

/** 銀行振込を受け付ける（実在しない試験用の口座）。終わったら transferOff で必ず戻す */
async function transferOn(): Promise<void> {
  await sql(`update public.site_settings set transfer_bank = 'E2E銀行', transfer_branch = '本店', transfer_type = 'ordinary',
               transfer_number = '1234567', transfer_holder = 'E2E ウンエイ', transfer_enabled = true where id`);
}
async function transferOff(): Promise<void> {
  await sql(`update public.site_settings set transfer_enabled = false, transfer_bank = '', transfer_branch = '',
               transfer_number = '', transfer_holder = '' where id`);
}

test.describe("有料オプションと銀行振込", () => {
  test("有料オプションを押すと右側の合計金額に足され、外すと戻る", async ({ page, context }) => {
    const { seller, buyer } = await freshPair();
    const id = await seedListing(seller, {
      price: 3000,
      set: `paid_options = '[{"id":"e2ephoto","name":"着用写真集","price":2000},{"id":"e2emovie","name":"おな動画","price":5000}]'::jsonb`,
    });
    await loginAs(context, buyer);
    await page.goto(`/items/${id}`);
    const total = page.locator(".purchase-total .pt-price");
    await expect(total).toHaveText("¥3,000");
    const chips = page.getByRole("group", { name: "有料オプション", exact: true });
    await chips.getByRole("button", { name: "着用写真集 (+¥2,000)" }).click();
    await expect(total).toHaveText("¥5,000");
    await chips.getByRole("button", { name: "おな動画 (+¥5,000)" }).click();
    await expect(total).toHaveText("¥10,000");
    await chips.getByRole("button", { name: "着用写真集 (+¥2,000)" }).click();
    await expect(total).toHaveText("¥8,000");
  });

  for (const who of ["ログインしていない人", "出品者本人"] as const) {
    test(`${who}が見ても、有料オプションを押すと右側の合計金額に足される`, async ({ page, context }) => {
      const { seller } = await freshPair();
      const id = await seedListing(seller, {
        price: 3000,
        set: `paid_options = '[{"id":"e2ephoto","name":"着用写真集","price":2000}]'::jsonb`,
      });
      if (who === "出品者本人") await loginAs(context, seller);
      await page.goto(`/items/${id}`);
      const total = page.locator(".purchase-total .pt-price");
      await expect(total).toHaveText("¥3,000");
      await page.getByRole("group", { name: "有料オプション", exact: true }).getByRole("button", { name: "着用写真集 (+¥2,000)" }).click();
      await expect(total).toHaveText("¥5,000");
    });
  }

  test("出品者が決めた有料オプションを選んで買うと、料金が小計に足され、注文に名前と料金の写しが残る", async ({ page, context }) => {
    const { seller, buyer } = await freshPair();
    const id = await seedListing(seller, {
      price: 3000,
      set: `paid_options = '[{"id":"e2ephoto","name":"着用写真集","price":2000},{"id":"e2emovie","name":"おな動画","price":5000}]'::jsonb`,
    });
    await loginAs(context, buyer);
    await page.goto(`/items/${id}`);
    const chips = page.getByRole("group", { name: "有料オプション", exact: true });
    await expect(chips.getByRole("button")).toHaveCount(2);
    const photo = chips.getByRole("button", { name: "着用写真集 (+¥2,000)" });
    await photo.click();
    await expect(photo).toHaveAttribute("aria-pressed", "true");
    await page.getByRole("button", { name: "💳 今すぐ購入する" }).click();
    await expect(page).toHaveURL(new RegExp(`/checkout\\?items=${id}$`));
    await fillAndPlace(page);
    await expect(page).toHaveURL(/\/checkout\/mock\?group=[0-9a-f-]{36}$/);
    const group = new URL(page.url()).searchParams.get("group")!;
    const [o] = await sql<{ id: string; extras_fee: number; subtotal: number; options: { extras?: unknown } }>(
      `select id, extras_fee, subtotal, options from public.orders where group_id = ${lit(group)}`,
    );
    expect(o.extras_fee).toBe(2000);
    expect(o.subtotal).toBe(5000);
    expect(o.options.extras).toEqual([{ id: "e2ephoto", name: "着用写真集", price: 2000 }]);

    await page.getByRole("button", { name: "支払う（テスト）" }).click();
    await expect(page).toHaveURL(new RegExp(`/orders\\?group=${group}`));
    expect((await orderRow(o.id)).status).toBe("paid");

    // あとで出品者が名前を変えても、注文の写しは買ったときのまま
    await sql(`update public.listings set paid_options = '[{"id":"e2ephoto","name":"写真集（新）","price":9000}]'::jsonb where id = ${lit(id)}`);
    await page.goto(`/orders/${o.id}`);
    await expect(page.getByText(/着用写真集/).first()).toBeVisible();
    await expect(page.getByText(/写真集（新）/)).toHaveCount(0);
  });

  test("銀行振込を選ぶと振込の案内が出て、入金を待つ間は取引中になり、運営が入金額を確かめると支払い済みになる", async ({ page, context }) => {
    const { seller, buyer } = await freshPair();
    const other = await freshUser("b-buy", { role: "buyer" });
    const title = `E2E振込 ${rand()}`;
    const id = await seedListing(seller, { title, price: 3000 });
    await transferOn();
    try {
      await seedCart(buyer, id);
      await loginAs(context, buyer);
      await page.goto(`/checkout?items=${id}`);
      await expect(page.getByRole("radiogroup", { name: "お支払い方法" }).getByRole("radio")).toHaveCount(2);
      await page.getByRole("radio", { name: /銀行振込/ }).check();
      await fillAndPlace(page);
      await expect(page).toHaveURL(/\/checkout\/transfer\?group=[0-9a-f-]{36}$/);
      await expect(page.getByRole("heading", { level: 1, name: "お振込のご案内" })).toBeVisible();
      await expect(page.getByTestId("transfer-account")).toContainText("E2E銀行");
      const code = (await page.getByTestId("transfer-code").innerText()).trim();
      expect(code).toMatch(/^[A-HJ-NP-Z][0-9]{5}$/);
      const group = new URL(page.url()).searchParams.get("group")!;
      const [o] = await sql<{ id: string; status: string; payment_method: string; total: number }>(
        `select id, status, payment_method, total from public.orders where group_id = ${lit(group)}`,
      );
      expect(o).toMatchObject({ status: "pending", payment_method: "transfer" });
      await expect(page.getByTestId("transfer-amount")).toHaveText(`¥${o.total.toLocaleString("ja-JP")}`);

      // 入金を待つ間、ほかの人には取引中と出て買えない
      await loginAs(context, other);
      await page.goto(`/items/${id}`);
      await expect(page.getByText("⏳ 取引中")).toBeVisible();
      await expect(page.getByRole("button", { name: "💳 今すぐ購入する" })).toHaveCount(0);

      // 運営が入金を確かめる。額が違えば確定しない
      await asAdmin(context);
      await page.goto("/admin/orders");
      const table = page.getByTestId("transfer-table");
      await rowOf(page, code).getByRole("button", { name: "入金を確認", exact: true }).click();
      const dialog = page.getByRole("dialog");
      await expect(dialog.getByRole("heading", { name: "振込の入金を確認しますか？" })).toBeVisible();
      await dialog.getByRole("textbox").fill(String(o.total - 100));
      await dialog.getByRole("button", { name: "確認する", exact: true }).click();
      await expect(dialog.getByRole("alert")).toHaveText(
        `入金額が請求額（${o.total.toLocaleString("ja-JP")}円）と違うため、確定していません。金額を確かめてください。`,
      );
      expect((await orderRow(o.id)).status).toBe("pending");

      await dialog.getByRole("textbox").fill(String(o.total));
      await dialog.getByRole("button", { name: "確認する", exact: true }).click();
      await expect(dialog).toBeHidden();
      await expect(page.locator(".adm-toasts").getByText("入金を確認しました。出品者に「発送してください」とお知らせしました。")).toBeVisible();
      await expect(table.getByText(code)).toHaveCount(0);

      expect((await orderRow(o.id)).status).toBe("paid");
      expect(await listingStatus(id)).toBe("sold");
      const notes = await notificationsOf(seller.id);
      expect(notes.some((n) => n.title === "入金が確認できました。発送してください")).toBe(true);
    } finally {
      await transferOff();
    }
  });
});

// 2026-11-09 に運営から「購入者側から見るとオプションが入力されてる箇所、されてない箇所があった」。
// 出品者のページ・商品のページの札・購入の欄が、同じ決まり（lib/listing-options.ts）で出す
test.describe("対応オプションの見え方", () => {
  const sellerOptions = (page: Page) => page.getByRole("list", { name: "対応オプション" }).getByRole("listitem");
  const included = (page: Page) => page.getByRole("list", { name: "付いてくる物" }).getByRole("listitem");
  // listings の列は、写真・手紙・即日発送が初めから true。試験の出品は全部外してから印を付ける
  const none = "opt_photo = false, opt_letter = false, same_day = false";

  test("出品者のページは、プロフィールで選んだ物に、公開中の出品で選ばれている物を足して出す", async ({ page }) => {
    const seller = await freshUser("b-opt", { role: "seller" });
    await sql(`update public.profiles set supported_options = array['letter'] where id = ${lit(seller.id)}`);
    const pub = await seedListing(seller, { set: `${none}, opt_video = true, opt_ziplock = true` });
    // 公開していない出品の印は足さない
    const draft = await seedListing(seller, { status: "draft", set: `${none}, opt_card = true` });
    try {
      await page.goto(`/sellers/${seller.id}`);
      await expect(sellerOptions(page)).toHaveText(["💌 手紙", "🎬 着用動画", "🧴 ジップロック梱包"]);
    } finally {
      await setListingStatus([pub, draft], "deleted");
    }
  });

  test("出品者のページは、プロフィールが空でも、出品で選ばれていれば出す", async ({ page }) => {
    const seller = await freshUser("b-opt", { role: "seller" });
    const pub = await seedListing(seller, { set: `${none}, opt_card = true` });
    try {
      await page.goto(`/sellers/${seller.id}`);
      await expect(sellerOptions(page)).toHaveText(["✉️ メッセージカード"]);
      await expect(page.getByText("登録されていません")).toHaveCount(0);
    } finally {
      await setListingStatus([pub], "deleted");
    }
  });

  test("出品者のページは、公開中の出品が200件を超えても、古い出品で選ばれている物を落とさない", async ({ page }) => {
    const seller = await freshUser("b-opt", { role: "seller" });
    const old = await seedListing(seller, { set: `${none}, opt_video = true, published_at = now() - interval '30 days'` });
    // 新しい出品を200件（印なし）。古い1件の印は、新しい順に200件だけ読むと見えなくなる
    await sql(`
      insert into public.listings (seller_id, title, description, category, worn_days, price, image_paths, status, opt_photo, opt_letter, same_day)
      select seller_id, 'E2E多い ' || g, description, category, worn_days, price, image_paths, 'published', false, false, false
      from public.listings, generate_series(1, 200) g
      where id = ${lit(old)}`);
    try {
      await page.goto(`/sellers/${seller.id}`);
      await expect(sellerOptions(page)).toHaveText(["🎬 着用動画"]);
      await expect(page.getByText("登録されていません")).toHaveCount(0);
    } finally {
      await sql(`update public.listings set status = 'deleted' where seller_id = ${lit(seller.id)}`);
    }
  });

  test("DB の seller_listing_option_flags は、見る人が見られない出品（フォロワー限定）の印を数えない", async () => {
    const seller = await freshUser("b-opt", { role: "seller" });
    const buyer = await freshUser("b-opt", { role: "buyer" });
    const open = await seedListing(seller, { set: `${none}, opt_video = true` });
    const fans = await seedListing(seller, { set: `${none}, opt_card = true, followers_only = true` });
    const flagsAs = async (who: Cast) =>
      (await userClient(who)).rpc("seller_listing_option_flags" as never, { p_seller: seller.id } as never) as unknown as Promise<{
        data: { opt_video: boolean; opt_card: boolean }[] | null;
        error: unknown;
      }>;
    try {
      const seen = await flagsAs(buyer);
      expect(seen.error).toBeNull();
      expect(seen.data).toHaveLength(1);
      expect(seen.data?.[0], "フォローしていない人").toMatchObject({ opt_video: true, opt_card: false });
      expect((await flagsAs(seller)).data?.[0], "出品者本人は全部見える").toMatchObject({ opt_video: true, opt_card: true });
    } finally {
      await setListingStatus([open, fans], "deleted");
    }
  });

  test("商品のページは、選べる物だけを追加オプションに出し、ジップロック・メッセージカードは付いてくる物と札に出す", async ({ page, context }) => {
    const seller = await freshUser("b-opt", { role: "seller" });
    const id = await seedListing(seller, { set: "opt_photo = true, opt_letter = false, same_day = false, opt_ziplock = true, opt_card = true" });
    const buyer = await freshUser("b-opt", { role: "buyer" });
    try {
      await loginAs(context, buyer);
      await page.goto(`/items/${id}`);
      const adds = page.getByRole("group", { name: "追加オプション" }).getByRole("button");
      await expect(adds).toHaveCount(1);
      await expect(adds).toHaveText(/^📸 着用写真/);
      await expect(page.getByText(/対応なし/)).toHaveCount(0);
      await expect(included(page)).toHaveText(["🧴 ジップロック梱包", "✉️ メッセージカード"]);
      const badges = page.locator(".badges-row");
      await expect(badges.getByText("🧴 ジップロック梱包")).toBeVisible();
      await expect(badges.getByText("✉️ メッセージカード")).toBeVisible();
    } finally {
      await setListingStatus([id], "deleted");
    }
  });

  test("商品のページは、オプションの無い出品では追加オプションも付いてくる物も出さない", async ({ page, context }) => {
    const seller = await freshUser("b-opt", { role: "seller" });
    const id = await seedListing(seller, { set: none });
    const buyer = await freshUser("b-opt", { role: "buyer" });
    try {
      await loginAs(context, buyer);
      await page.goto(`/items/${id}`);
      await expect(page.getByRole("button", { name: "💳 今すぐ購入する" })).toBeVisible();
      await expect(page.getByText("追加オプション")).toHaveCount(0);
      await expect(page.getByText(/対応なし/)).toHaveCount(0);
      await expect(page.getByRole("list", { name: "付いてくる物" })).toHaveCount(0);
    } finally {
      await setListingStatus([id], "deleted");
    }
  });

  // 配送仕様書 2026-12-21: 代理配送はどの商品でも選べる（購入者の負担）。出品者が「代理配送で送る」を選んだ商品は、選択を出さず出品者の負担。
  // クール便はやめた。名前は「代理配送」
  test("商品のページは配送方法と追加料金を出し、代理配送はチェックで選べる。「代理配送で送る」の商品は出品者の負担と固定で出す", async ({ page, context }) => {
    const seller = await freshUser("b-opt", { role: "seller" });
    const plain = await seedListing(seller, { price: 3000, set: none });
    const sellerPays = await seedListing(seller, { price: 3000, set: `${none}, anonymous_only = true` });
    const buyer = await freshUser("b-opt", { role: "buyer" });
    const [st] = await sql<{ anonymous_fee: number }>("select anonymous_fee from public.site_settings where id");
    const fee = Number(st!.anonymous_fee);
    const y = (n: number) => `¥${n.toLocaleString("ja-JP")}`;
    try {
      await loginAs(context, buyer);
      await page.goto(`/items/${plain}`);
      const ship = page.getByTestId("ship-fees");
      await expect(ship).toContainText("ゆうパック着払い");
      await expect(ship).toContainText("受取時に別途送料がかかります");
      await expect(ship).toContainText(`レターパックライト${y(430)}`);
      await expect(ship).toContainText(`＋代理配送料 ${y(fee)}・レターパックライトは送料2枚分 ${y(860)}`);
      await expect(page.locator("main").getByText(/クール|冷凍|匿名/)).toHaveCount(0);
      const check = page.getByRole("checkbox", { name: /代理配送にする/ });
      await expect(check).not.toBeChecked();
      await check.check();
      await expect(page.locator(".pt-price")).toHaveText(y(3000 + fee));
      await expect(page.getByTestId("anonymous-fee-note")).toContainText("代理配送料は、");

      await page.goto(`/items/${sellerPays}`);
      await expect(page.getByRole("checkbox", { name: /代理配送にする/ })).toHaveCount(0);
      await expect(page.getByTestId("proxy-choice")).toContainText("代理配送で届きます（費用は出品者の負担）");
      await expect(page.getByTestId("ship-fees")).toContainText("この商品は代理配送で届きます（費用は出品者の負担）");
      await expect(page.locator(".badges-row")).toContainText("代理配送（出品者の負担）");
      await expect(page.locator(".pt-price")).toHaveText(y(3000));
    } finally {
      await setListingStatus([plain, sellerPays], "deleted");
    }
  });

  test("商品のページを開いたあとに出品者が「代理配送で送る」を外すと、見積もりのやり直しで選び直しを求め、選ぶまで買えない", async ({ page, context }) => {
    const seller = await freshUser("b-opt2", { role: "seller" });
    const id = await seedListing(seller, { price: 3000, set: "opt_photo = true, opt_letter = false, same_day = false, anonymous_only = true" });
    const buyer = await freshUser("b-opt2", { role: "buyer" });
    const [st] = await sql<{ anonymous_fee: number }>("select anonymous_fee from public.site_settings where id");
    const fee = Number(st!.anonymous_fee);
    const y = (n: number) => `¥${n.toLocaleString("ja-JP")}`;
    try {
      await loginAs(context, buyer);
      await page.goto(`/items/${id}`);
      await expect(page.getByTestId("proxy-choice")).toContainText("代理配送で届きます（費用は出品者の負担）");
      await expect(page.locator(".pt-price")).toHaveText(y(3000));
      // 開いたあとに出品者が指定を外す
      await sql(`update public.listings set anonymous_only = false where id = ${lit(id)}`);
      await page.getByRole("button", { name: /着用写真/ }).click();
      const again = page.getByTestId("proxy-rechoose");
      await expect(again.getByRole("alert")).toContainText("出品者が代理配送の指定を外しました");
      await expect(page.getByTestId("proxy-choice")).not.toContainText("費用は出品者の負担");
      // 商品ページの印と「配送方法と追加料金」も、最新の見積もりにそろえる（3回目の再点検 P2）
      await expect(page.getByTestId("ship-fees")).not.toContainText("この商品は代理配送で届きます（費用は出品者の負担）");
      await expect(page.getByTestId("ship-fees")).toContainText(`＋代理配送料 ${y(fee)}`);
      await expect(page.locator(".badges-row")).not.toContainText("代理配送（出品者の負担）");
      await expect(page.getByRole("button", { name: /カートに入れる/ })).toBeDisabled();
      await again.getByRole("button", { name: "🚚 直接配送にする" }).click();
      await expect(page.getByTestId("proxy-rechoose")).toHaveCount(0);
      const check = page.getByRole("checkbox", { name: /代理配送にする/ });
      await expect(check).not.toBeChecked();
      await expect(page.locator(".pt-price")).toHaveText(y(3000));
      await expect(page.getByRole("button", { name: /カートに入れる/ })).toBeEnabled();
      await check.check();
      await expect(page.locator(".pt-price")).toHaveText(y(3000 + fee));
    } finally {
      await setListingStatus([id], "deleted");
    }
  });

  test("出品者が「代理配送で送る」を外したあと、オプションに触らずにカートに入れようとすると、断って選び直しを求める", async ({ page, context }) => {
    const seller = await freshUser("b-opt3", { role: "seller" });
    const id = await seedListing(seller, { price: 3000, set: `${none}, anonymous_only = true` });
    const buyer = await freshUser("b-opt3", { role: "buyer" });
    try {
      await loginAs(context, buyer);
      await page.goto(`/items/${id}`);
      await expect(page.getByTestId("proxy-choice")).toContainText("代理配送で届きます（費用は出品者の負担）");
      await sql(`update public.listings set anonymous_only = false where id = ${lit(id)}`);
      await page.getByRole("button", { name: /カートに入れる/ }).click();
      await expect(page.getByTestId("proxy-rechoose").getByRole("alert")).toContainText("出品者が代理配送の指定を外しました");
      const rows = await sql<{ n: number }>(`select count(*)::int as n from public.cart_items where listing_id = ${lit(id)}`);
      expect(rows[0]!.n).toBe(0);
      // 直接配送を選んでから入れると、カートに代理配送の印は付かない
      await page.getByTestId("proxy-rechoose").getByRole("button", { name: "🚚 直接配送にする" }).click();
      await expect(page.getByRole("button", { name: /カートに入れる/ })).toBeEnabled();
      await page.getByRole("button", { name: /カートに入れる/ }).click();
      await expect(page.getByText("カートに入れました。")).toBeVisible();
      const [item] = await sql<{ anonymous: string | null; shown_proxy: string | null }>(
        `select options ->> 'anonymous' as anonymous, shown_proxy from public.cart_items where listing_id = ${lit(id)}`,
      );
      expect(item).toMatchObject({ anonymous: null, shown_proxy: "none" });
    } finally {
      await setListingStatus([id], "deleted");
    }
  });

  test("カートに入れたあとで出品者が「代理配送で送る」を外すと、カートで選び直しを求め、選ぶまで購入の画面へ進めない（黙って直接配送にしない）", async ({ page, context }) => {
    const seller = await freshUser("b-opt4", { role: "seller" });
    const id = await seedListing(seller, { price: 3000, set: `${none}, anonymous_only = true` });
    const buyer = await freshUser("b-opt4", { role: "buyer" });
    const [st] = await sql<{ anonymous_fee: number }>("select anonymous_fee from public.site_settings where id");
    const fee = Number(st!.anonymous_fee);
    try {
      await loginAs(context, buyer);
      await page.goto(`/items/${id}`);
      await page.getByRole("button", { name: /カートに入れる/ }).click();
      await expect(page.getByText("カートに入れました。")).toBeVisible();
      const [row] = await sql<{ shown_proxy: string | null }>(`select shown_proxy from public.cart_items where listing_id = ${lit(id)}`);
      expect(row!.shown_proxy).toBe("seller");
      // 入れたあとで出品者が指定を外す
      await sql(`update public.listings set anonymous_only = false where id = ${lit(id)}`);
      await page.goto(`/checkout?items=${id}`);
      await expect(page).toHaveURL(/\/cart$/);
      const line = page.getByTestId(`cart-proxy-rechoose-${id}`);
      await expect(line).toContainText("出品者が代理配送の指定を外しました");
      await line.getByRole("button", { name: /代理配送にする/ }).click();
      await expect(page.getByTestId(`cart-proxy-rechoose-${id}`)).toHaveCount(0);
      const [after] = await sql<{ anonymous: string | null; shown_proxy: string | null }>(
        `select options ->> 'anonymous' as anonymous, shown_proxy from public.cart_items where listing_id = ${lit(id)}`,
      );
      expect(after).toMatchObject({ anonymous: "true", shown_proxy: "buyer" });
      // 選んだあとは購入の画面へ進め、代理配送料は購入者の負担として出る
      await page.goto(`/checkout?items=${id}`);
      await expect(page).toHaveURL(/\/checkout\?items=/);
      await expect(page.getByTestId("checkout-proxy")).toContainText(`¥${fee.toLocaleString("ja-JP")}`);
    } finally {
      await setListingStatus([id], "deleted");
    }
  });

  // 6回目の再点検 P2: 「代理配送で送る」（出品者の負担）の出品で、出品のあとに率が替わって受け取り額が 0 円を下回ると、
  // 何も出ないまま購入の確定で止まっていた。商品ページ・カートで買えないと出し、出品者の画面にも知らせる（保存は止めない）
  test("「代理配送で送る」の出品で、店舗の印を外して受け取り額が 0 円を下回ると、商品ページとカートで買えないと出し、出品者に知らせる", async ({ page, context }) => {
    const seller = await freshUser("b-net", { role: "seller" });
    const buyer = await freshUser("b-net", { role: "buyer" });
    const admin = await cast("admin");
    const [st] = await sql<{ fee: number; rate: string; shop: string }>(
      "select anonymous_fee as fee, fee_rate::text as rate, shop_fee_rate::text as shop from public.site_settings where id",
    );
    const before = Number(st!.fee);
    const rate = Number(st!.rate);
    const shop = Number(st!.shop);
    // 最低の値段（¥500）でも、代理配送料が ¥425 より安いと受け取り額は 0 円を下回らない。この試験のあいだだけ仕様書の ¥600 にし、
    // 終わったら（落ちても）元に戻す
    const fee = 600;
    const net = (p: number, r: number) => p - Math.round(p * r) - fee;
    // 店舗の率なら受け取り額が 0 円以上、個人の率なら 0 円を下回る値段
    let price = 500;
    while (price <= 100000 && !(net(price, shop) >= 0 && net(price, rate) < 0)) price += 100;
    expect(price, "店舗なら出品でき、個人なら 0 円を下回る値段が見つかる").toBeLessThanOrEqual(100000);
    const setShop = (on: boolean) =>
      sql(`select public.admin_set_shop(${lit(admin.id)}, ${lit(seller.id)}, ${on}, ${on ? rate : shop}, ${on ? shop : rate})`);
    const title = `E2E代理配送の品 ${rand()}`;
    let id: string | null = null;
    try {
      await sql(`update public.site_settings set anonymous_fee = ${fee} where id`);
      await setShop(true);
      id = await seedListing(seller, { title, price, set: `${none}, opt_video = true, anonymous_only = true` });
      // 店舗のあいだは買える（カートに入れておく）
      await loginAs(context, buyer);
      await page.goto(`/items/${id}`);
      await expect(page.getByTestId("proxy-choice")).toContainText("代理配送で届きます（費用は出品者の負担）");
      await expect(page.getByTestId("proxy-net-blocked")).toHaveCount(0);
      await page.getByRole("button", { name: /カートに入れる/ }).click();
      await expect(page.getByText("カートに入れました。")).toBeVisible();

      // 店舗の印を外す（15% になり、受け取り額が 0 円を下回る）
      await setShop(false);
      await page.goto(`/items/${id}`);
      await expect(page.getByTestId("proxy-net-blocked")).toContainText("この商品は今は購入できません");
      await expect(page.getByRole("button", { name: /カートに入れる/ })).toBeDisabled();
      // 有料のオプション（動画）を足しても買えないまま（買えるかは商品の値段だけで見る。7回目の再点検 P2）
      const video = page.getByRole("group", { name: "追加オプション" }).getByRole("button", { name: /着用動画/ });
      await video.click();
      await expect(video).toHaveAttribute("aria-pressed", "true");
      await expect(page.getByTestId("proxy-net-blocked")).toContainText("この商品は今は購入できません");
      await expect(page.getByRole("button", { name: /カートに入れる/ })).toBeDisabled();
      await page.goto("/cart");
      await expect(page.getByText("この商品は今は購入できません（出品者が負担する代理配送の費用が、商品の代金を上回っています）。")).toBeVisible();
      await expect(page.getByRole("checkbox", { name: `${title}を購入する` })).toBeDisabled();
      // 購入の画面へは進めない（カートへ戻す）
      await page.goto(`/checkout?items=${id}`);
      await expect(page).toHaveURL(/\/cart$/);

      // 出品者: 自分の商品のページと編集の画面に知らせる（保存は止めない）
      await loginAs(context, seller);
      await page.goto(`/items/${id}`);
      await expect(page.getByTestId("proxy-net-blocked")).toContainText("受け取り額が 0 円を下回るため、購入者はこの商品を買えません");
      await page.goto(`/listings/${id}/edit`);
      await expect(page.getByTestId("proxy-net-stale")).toContainText("受け取り額が 0 円を下回るため、購入者はこの商品を買えません");
    } finally {
      await sql(`update public.site_settings set anonymous_fee = ${before} where id`);
      if (id) await setListingStatus([id], "deleted");
    }
  });
});
