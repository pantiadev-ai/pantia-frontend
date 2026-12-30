/* 店舗の発送の連絡（追跡番号なし）と、店舗の登録の項目（0046。2026-12-30 先方の依頼）。
   ・店舗は、自分の店のキャストの注文を、追跡番号も配送会社も入れずに「発送を連絡する」。購入者・運営の画面に空欄や null が出ない
   ・ふつうの出品者は今までどおり追跡番号が必須
   ・代理配送で別々に発送した店舗の荷物は、運営の画面で1つずつ到着になる
   ・運営は代表者名・振込先の名義なしで店舗を作れ、あとから代表者名を入れると特商法の表記に出る
   だれが追跡番号を空にできるかの細かい場合分けは、DB の試験 37 で見る。 */
import type { Page } from "@playwright/test";
import { admin, cast, freshUser, lit, loginAs, seedListing, sql, type Cast } from "./_db";
import { act, asAdmin, rid } from "./_d";
import { ADDRESS, orderRow, seedPaidOrder } from "./_b";
import { expect, test } from "./_fixtures";

const NOTE_1 = "追跡番号等は店舗様での管理をお願いします。";
const NOTE_2 =
  "購入者側から届いていないと連絡があった場合に、売上をお渡しできなくなってしまうため、エビデンス（送る前の商品写真・伝票・追跡番号等）を保存しておいてください。";

/** 承認済みの店（代表者名・振込先の名義は空＝0046 からの新しい店の形）とキャストを1人 */
async function seedShopWithCast(): Promise<{ owner: Cast; castUser: Cast }> {
  const owner = await freshUser("e-ship-own", { role: "seller" });
  const a = await cast("admin");
  await sql(`
    insert into public.shops (user_id, name, rep_name, address, phone, email, payee_name, status, created_via, decided_at, decided_by)
    values (${lit(owner.id)}, ${lit(`試験の店 ${rid()}`)}, '', '東京都千代田区試験町1-2-3', '0300000000', ${lit(`shop-${rid()}@example.test`)}, '',
            'approved', 'admin', now(), ${lit(a.id)});
    update public.profiles set role = 'seller', is_shop = true where id = ${lit(owner.id)};
  `);
  const nickname = `キャスト${rid()}`;
  const { data, error } = await admin().auth.admin.createUser({
    email: `cast-${crypto.randomUUID()}@cast.test.invalid`,
    email_confirm: true,
    ban_duration: "876000h",
    user_metadata: { nickname, role: "seller", age: "22" },
    app_metadata: { pantia_shop: owner.id },
  });
  if (error || !data.user) throw new Error(`キャストを作れませんでした: ${error?.message}`);
  await sql(`select public.shop_create_cast(${lit(owner.id)}, ${lit(data.user.id)}, (now() at time zone 'Asia/Tokyo')::date, 'in_person_id', '')`);
  return { owner, castUser: { key: nickname, id: data.user.id, email: "", nickname, role: "seller" } };
}

const trackingOf = async (orderId: string) =>
  (await sql<{ carrier: string | null; tracking_no: string | null }>(`select carrier, tracking_no from public.orders where id = ${lit(orderId)}`))[0];

/** 画面に「null」や番号の無い「追跡番号：」が出ていないか */
async function noBrokenTracking(page: Page): Promise<void> {
  const text = await page.locator("main").first().innerText();
  expect(text).not.toMatch(/null|undefined/);
  expect(text).not.toMatch(/追跡番号[：:\s]*(\n|$)/);
}

test.describe("店舗の発送の連絡（追跡番号なし）", () => {
  test("店舗はキャストの注文を、追跡番号も配送会社も入れずに発送を連絡でき、購入者と運営の画面に空欄が出ない", async ({ page, context, browser }) => {
    page.on("dialog", (d) => void d.accept());
    const { owner, castUser } = await seedShopWithCast();
    const buyer = await freshUser("e-ship-buy", { role: "buyer" });
    const { orderId } = await seedPaidOrder(buyer, await seedListing(castUser, { price: 3000 }));
    // 購入の画面から買った注文と同じく、配送方法を残す（配送会社はここから決まる）
    await sql(`update public.orders set ship_method = 'letterpack_light' where id = ${lit(orderId)}`);

    await loginAs(context, owner);
    await page.goto(`/orders/${orderId}`);
    await expect(page.getByText(ADDRESS.address1)).toBeVisible();
    await page.getByRole("button", { name: "発送の準備を始める" }).click();
    await expect(page.getByTestId("ship-step-1")).toContainText("済み");
    const step = page.getByTestId("ship-step-2");
    await expect(step.getByTestId("shop-ship-note")).toContainText(NOTE_1);
    await expect(step.getByTestId("shop-ship-note")).toContainText(NOTE_2);
    await expect(step.getByLabel("追跡番号")).toHaveCount(0);
    await expect(step.getByLabel("配送会社")).toHaveCount(0);
    await step.getByRole("button", { name: "発送を連絡する" }).click();
    await expect.poll(async () => (await orderRow(orderId)).status).toBe("shipped");
    expect(await trackingOf(orderId)).toEqual({ carrier: "japanpost", tracking_no: null });
    await page.goto(`/orders/${orderId}`);
    await expect(page.getByText("追跡番号は店舗で管理")).toBeVisible();
    await noBrokenTracking(page);

    // 購入者の注文の画面と、取引のメッセージ
    const bc = await browser.newContext();
    try {
      await loginAs(bc, buyer);
      const bp = await bc.newPage();
      await bp.goto(`/orders/${orderId}`);
      await expect(bp.getByText("追跡番号は出品した店舗が管理しています。", { exact: false })).toBeVisible();
      await noBrokenTracking(bp);
      const [t] = await sql<{ id: string; body: string }>(
        `select thread_id as id, body from public.messages where order_id = ${lit(orderId)} and body like '発送完了しました%'`,
      );
      expect(t.body).not.toMatch(/追跡番号：|null/);
      await bp.goto(`/messages/${t.id}`);
      await expect(bp.getByText("追跡番号は出品した店舗が管理しています。", { exact: false }).first()).toBeVisible();
    } finally {
      await bc.close();
    }

    // 運営の注文の画面
    const ac = await browser.newContext();
    try {
      await asAdmin(ac);
      const ap = await ac.newPage();
      await ap.goto(`/admin/orders/${orderId}`);
      await expect(ap.getByText("なし（店舗が管理）")).toBeVisible();
    } finally {
      await ac.close();
    }
  });

  test("ふつうの出品者は、今までどおり追跡番号が要る", async ({ page, context }) => {
    page.on("dialog", (d) => void d.accept());
    const seller = await freshUser("e-ship-solo", { role: "seller" });
    const buyer = await freshUser("e-ship-buy", { role: "buyer" });
    const { orderId } = await seedPaidOrder(buyer, await seedListing(seller, { price: 3000 }));
    await loginAs(context, seller);
    await page.goto(`/orders/${orderId}`);
    await page.getByRole("button", { name: "発送の準備を始める" }).click();
    await expect(page.getByTestId("ship-step-1")).toContainText("済み");
    await expect(page.getByTestId("shop-ship-note")).toHaveCount(0);
    await page.getByLabel("配送会社").selectOption("japanpost");
    await page.getByRole("button", { name: "発送を連絡する" }).click();
    await expect(page.locator("p.pt-msg.error")).toContainText("追跡番号を入れてください。");
    expect((await orderRow(orderId)).status).toBe("preparing");
    await page.getByLabel("追跡番号").fill("E2E-7001");
    await page.getByRole("button", { name: "発送を連絡する" }).click();
    await expect.poll(async () => (await orderRow(orderId)).status).toBe("shipped");
    expect(await trackingOf(orderId)).toEqual({ carrier: "japanpost", tracking_no: "E2E-7001" });
  });
});

test.describe("店舗の登録（代表者名・振込先の名義を聞かない）", () => {
  test("運営は2項目なしで店舗を作れ、詳細に未登録の案内が出る。あとから代表者名を入れると特商法の表記に出る", async ({ page, context, browser }) => {
    await asAdmin(context);
    const name = `試験の店 ${rid()}`;
    await page.goto("/admin/shops");
    await expect(page.getByLabel(/代表者名/)).toHaveCount(0);
    await expect(page.getByLabel(/振込先の名義/)).toHaveCount(0);
    await expect(page.locator("main")).not.toContainText("キャラ");
    await page.getByLabel(/^ログインのメールアドレス/).fill(`e2e-shop-${rid()}@example.test`);
    await page.getByLabel(/^アカウントの呼び名/).fill(`みせ${rid()}`);
    await page.getByLabel(/^店舗名（屋号・法人名）/).fill(name);
    await page.getByLabel(/^所在地/).fill("東京都港区試験町4-5-6");
    await page.getByLabel(/^電話番号/).fill("03-0000-0000");
    await page.getByLabel(/^連絡先のメールアドレス/).fill(`shop-${rid()}@example.test`);
    await page.getByRole("button", { name: "店舗を作る（承認済み）" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "作る", exact: true }).click();
    await expect(page.getByRole("dialog").getByRole("heading", { name: "店舗を作りました" })).toBeVisible();
    const [s] = await sql<{ id: string; rep_name: string; payee_name: string }>(
      `select user_id as id, rep_name, payee_name from public.shops where name = ${lit(name)}`,
    );
    expect(s).toMatchObject({ rep_name: "", payee_name: "" });

    const ac = await browser.newContext();
    try {
      const ap = await ac.newPage();
      await ap.goto(`/shops/${s.id}/legal`);
      await expect(ap.getByText("販売業者").first()).toBeVisible();
      await expect(ap.getByText("代表者", { exact: true })).toHaveCount(0);

      await page.goto(`/admin/shops/${s.id}`);
      await expect(page.getByText("代表者名が未登録です", { exact: false })).toBeVisible();
      await expect(page.locator("main")).not.toContainText("キャラ");
      await page.getByLabel(/^代表者名/).fill("試験 代表");
      await page.getByRole("button", { name: "情報を直す" }).click();
      await expect(page.locator(".adm-toasts").getByText("店舗の情報を直しました。")).toBeVisible();
      await ap.goto(`/shops/${s.id}/legal`);
      await expect(ap.getByText("代表者", { exact: true })).toBeVisible();
      await expect(ap.getByText("試験 代表")).toBeVisible();
    } finally {
      await ac.close();
    }
  });

  test("名義の無い店舗でも、特商法の設定と振込の画面に空の行や「名義（）」が出ない", async ({ page, context }) => {
    const { owner } = await seedShopWithCast();
    await loginAs(context, owner);
    await page.goto("/shop/legal");
    await expect(page.getByText("販売業者", { exact: true })).toBeVisible();
    await expect(page.getByText("代表者", { exact: true })).toHaveCount(0);
    await page.goto("/payout");
    await expect(page.getByTestId("shop-payout-note")).toContainText("振込先は、店舗の名義か代表者の名義の口座を登録してください。");
    await expect(page.getByTestId("shop-payout-note")).not.toContainText("（）");
  });
});

test("代理配送で別々に発送した店舗の荷物は、運営の画面で1つずつ到着になる", async ({ page, context }) => {
  const { owner, castUser } = await seedShopWithCast();
  const buyer = await freshUser("e-ship-buy", { role: "buyer" });
  const ids = [await seedListing(castUser, { price: 3000 }), await seedListing(castUser, { price: 3000 })];
  const items = JSON.stringify(ids.map((id) => ({ listing_id: id, options: { anonymous: true }, ship: "letterpack_light", ship_fee: 860 })));
  const [r] = await sql<{ g: string; total: number; ids: string }>(`
    with c as (select public.create_checkout(${lit(buyer.id)}, ${lit(items)}::jsonb, 'mock', ${lit(JSON.stringify(ADDRESS))}::jsonb) as r)
    select r ->> 'group_id' as g, (r ->> 'total')::int as total, (r -> 'order_ids')::text as ids from c`);
  await sql(`select public.mark_group_paid(${lit(r.g)}, 'e2e', ${r.total})`);
  const [a, b] = JSON.parse(r.ids) as [string, string];
  const as = `select set_config('request.jwt.claims', '{"sub":"${owner.id}","role":"authenticated"}', true)`;
  for (const id of [a, b]) await sql(`begin; ${as}; select public.ship_order(${lit(id)}, 'japanpost', ''); commit;`);

  await asAdmin(context);
  await page.goto(`/admin/orders/${a}`);
  await act(page, page, { button: "到着を登録", confirm: "到着を登録する", done: /到着/ });
  const arrived = await sql<{ order_id: string }>(`select order_id from public.proxy_reships where order_id in (${lit(a)}, ${lit(b)}) and arrived_at is not null`);
  expect(arrived).toEqual([{ order_id: a }]);
});
