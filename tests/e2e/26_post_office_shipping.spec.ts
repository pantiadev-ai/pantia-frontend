/* 郵便局留めと配送方法（担当 B・0030。先方の依頼 2026-12-20）。
   ・購入の画面: 受け取り方に「郵便局留め」。選んだときだけ受取先の欄と注意書きが出て、配送方法は日本郵便の3つだけになる
   ・配送方法で送料が決まり、合計に足される（商品1点ごと）
   ・出品者の取引画面: 郵便局留めなら自宅住所ではなく「局の住所・〇〇郵便局留・購入者の氏名」と「日本郵便で発送して」の注意
   試験の値は作り物（実在しない局・番地）。 */
import type { Page } from "@playwright/test";
import { freshUser, lit, loginAs, seedListing, sql, type Cast } from "./_db";
import { ADDRESS, formAlert, freshPair, rand } from "./_b";
import { expect, test } from "./_fixtures";

/** 作り物の郵便局留めの受取先 */
const PO = {
  postOffice: "試験郵便局",
  postal: "160-0023",
  prefecture: "東京都",
  address1: "新宿区試験町9-9-9",
  name: "試験 花子",
};

async function seedCart(user: Cast, listingId: string): Promise<void> {
  await sql(`insert into public.cart_items (user_id, listing_id) values (${lit(user.id)}, ${lit(listingId)}) on conflict do nothing`);
}

async function fillPostOffice(page: Page): Promise<void> {
  await page.getByRole("radio", { name: /郵便局留め/ }).check();
  await page.getByLabel("受取郵便局名").fill(PO.postOffice);
  await page.getByLabel("郵便局の郵便番号").fill(PO.postal);
  await page.getByLabel("郵便局の都道府県").selectOption(PO.prefecture);
  await page.getByLabel("郵便局の住所（市区町村・番地）").fill(PO.address1);
  await page.getByLabel("受取人氏名（フルネーム）").fill(PO.name);
}

/** 郵便局留め・支払い済みの注文を DB の関数で作る */
async function seedPaidPostOffice(buyer: Cast, listingId: string, ship = "letterpack_plus"): Promise<{ orderId: string; total: number }> {
  const items = JSON.stringify([{ listing_id: listingId, options: {} }]);
  const addr = JSON.stringify({ delivery: "post_office", post_office: PO.postOffice, name: PO.name, postal: PO.postal,
    prefecture: PO.prefecture, address1: PO.address1, address2: "", phone: "", ship });
  const [c] = await sql<{ group_id: string; total: number; id: string }>(`
    with c as (select public.create_checkout(${lit(buyer.id)}, ${lit(items)}::jsonb, 'mock', ${lit(addr)}::jsonb) as r)
    select r ->> 'group_id' as group_id, (r ->> 'total')::int as total, r -> 'order_ids' ->> 0 as id from c`);
  const [m] = await sql<{ r: string }>(`select public.mark_group_paid(${lit(c.group_id)}, 'e2e', ${Number(c.total)}) as r`);
  if (m.r !== "paid") throw new Error(`支払い済みにできませんでした: ${m.r}`);
  return { orderId: c.id, total: Number(c.total) };
}

const kv = (page: Page, label: string) =>
  page
    .locator("dt")
    .filter({ hasText: new RegExp(`^${label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`) })
    .locator("xpath=following-sibling::dd[1]");

test.describe("郵便局留めと配送方法", () => {
  test("郵便局留めを選ぶと受取先の欄と注意書きが出て、配送方法は日本郵便だけ。レターパックの送料が合計に入って注文できる", async ({ page, context }) => {
    const { seller, buyer } = await freshPair();
    const id = await seedListing(seller, { title: `E2E局留め ${rand()}`, price: 3000 });
    await seedCart(buyer, id);
    await loginAs(context, buyer);
    await page.goto(`/checkout?items=${id}`);

    const ships = page.getByRole("radiogroup", { name: "配送方法" }).getByRole("radio");
    // 自宅などに届けるときは5つ。郵便局留めの欄は出ない
    await expect(ships).toHaveCount(5);
    await expect(page.getByLabel("受取郵便局名")).toHaveCount(0);
    await page.getByRole("radio", { name: /ヤマト宅急便/ }).first().check();

    await page.getByRole("radio", { name: /郵便局留め/ }).check();
    await expect(ships).toHaveCount(3);
    await expect(page.getByRole("radio", { name: /ヤマト/ })).toHaveCount(0);
    // 自宅のお届け先の欄は消え、郵便局の欄と注意書きが出る
    await expect(page.getByLabel("お名前")).toHaveCount(0);
    const note = page.getByRole("note", { name: "郵便局留めの注意" });
    await expect(note).toContainText("日本郵便");
    await expect(note).toContainText("本人確認書類");
    await expect(note).toContainText("原則10日間");
    await expect(page.getByLabel("電話番号（任意）")).toBeVisible();

    // 欄の誤りは郵便局留めの欄の名前で返す
    await page.getByRole("checkbox", { name: /を確かめました/ }).check();
    const submit = page.getByRole("button", { name: "注文を確定してお支払いへ" });
    await submit.click();
    await expect(formAlert(page)).toHaveText("受取郵便局名は「〇〇郵便局」の形で入れてください（30字まで）。");

    await fillPostOffice(page);
    await submit.click();
    // 郵便局留めに切り替えたので、選んでいたヤマトは外れている
    await expect(formAlert(page)).toHaveText("配送方法を選んでください。");

    await page.getByRole("radio", { name: /レターパックプラス/ }).check();
    await expect(kv(page, "お支払い合計（税込）")).toHaveText("¥3,600");
    await submit.click();
    await expect(page).toHaveURL(/\/checkout\/mock\?group=[0-9a-f-]{36}$/);
    const group = new URL(page.url()).searchParams.get("group")!;
    const [o] = await sql<{ id: string; ship_method: string; shipping_fee: number; total: number; seller_net: number; fee: number }>(
      `select id, ship_method, shipping_fee, total, seller_net, fee from public.orders where group_id = ${lit(group)}`,
    );
    expect(o).toMatchObject({ ship_method: "letterpack_plus", shipping_fee: 600, total: 3600 });
    // 送料の行き先は仮に出品者（手数料なし）
    expect(o.seller_net).toBe(3000 - o.fee + 600);
    const [a] = await sql<{ delivery: string; post_office: string; name: string; postal: string; phone: string }>(
      `select delivery, post_office, name, postal, phone from public.order_addresses where order_id = ${lit(o.id)}`,
    );
    expect(a).toEqual({ delivery: "post_office", post_office: PO.postOffice, name: PO.name, postal: PO.postal, phone: "" });
    // 郵便局留めは「次回のために保存」しない
    const [saved] = await sql<{ n: number }>(`select count(*)::int as n from public.saved_addresses where user_id = ${lit(buyer.id)}`);
    expect(saved.n).toBe(0);
  });

  test("まとめ買いでは送料が1点ごとにかかり、合計に出る（レターパックライト × 2点）", async ({ page, context }) => {
    const { seller, buyer } = await freshPair();
    const a = await seedListing(seller, { price: 3000 });
    const b = await seedListing(seller, { price: 2000 });
    await seedCart(buyer, a);
    await seedCart(buyer, b);
    await loginAs(context, buyer);
    await page.goto(`/checkout?items=${a},${b}`);
    await page.getByLabel("お名前").fill(ADDRESS.name);
    await page.getByLabel("郵便番号").fill(ADDRESS.postal);
    await page.getByLabel("都道府県").selectOption(ADDRESS.prefecture);
    await page.getByLabel("市区町村・番地").fill(ADDRESS.address1);
    await page.getByLabel("電話番号").fill(ADDRESS.phone);
    await page.getByRole("radio", { name: /レターパックライト/ }).check();
    await expect(kv(page, "送料（¥430 × 2点）")).toHaveText("¥860");
    await expect(kv(page, "お支払い合計（税込）")).toHaveText("¥5,860");
    await page.getByRole("checkbox", { name: /を確かめました/ }).check();
    await page.getByRole("button", { name: "注文を確定してお支払いへ" }).click();
    await expect(page).toHaveURL(/\/checkout\/mock\?group=[0-9a-f-]{36}$/);
    const group = new URL(page.url()).searchParams.get("group")!;
    const rows = await sql<{ shipping_fee: number; total: number }>(
      `select shipping_fee, total from public.orders where group_id = ${lit(group)} order by total`,
    );
    expect(rows).toEqual([
      { shipping_fee: 430, total: 2430 },
      { shipping_fee: 430, total: 3430 },
    ]);
  });

  test("出品者の取引画面: 郵便局留めは局の住所・〇〇郵便局留・購入者の氏名と「日本郵便で発送して」が出て、配送会社は日本郵便が選ばれている", async ({ page, context }) => {
    const { seller, buyer } = await freshPair();
    const id = await seedListing(seller, { price: 3000 });
    const { orderId } = await seedPaidPostOffice(buyer, id);

    await loginAs(context, seller);
    await page.goto(`/orders/${orderId}`);
    await expect(page.getByText("郵便局留めの注文です。日本郵便（ゆうパック・レターパック等）で発送してください。")).toBeVisible();
    await expect(page.getByText(`〒${PO.postal}`)).toBeVisible();
    const address = page.getByTestId("order-address");
    await expect(address).toContainText(`${PO.prefecture}${PO.address1}`);
    await expect(address).toContainText(`${PO.postOffice}留`);
    await expect(address).toContainText(`${PO.name} 様`);
    await expect(page.getByTestId("ship-method")).toContainText("日本郵便 レターパックプラス（4kg以内）");
    await expect(page.getByTestId("ship-method")).toContainText("送料 ¥600 は購入者が払い済みです");
    await expect(kv(page, "送料（日本郵便 レターパックプラス（4kg以内））")).toHaveText("¥600");
    await expect(page.getByText(/送料 ¥600 は売上になる額に入っています/)).toBeVisible();
    await expect(page.getByLabel("配送会社")).toHaveValue("japanpost");
    // 自宅の住所（試験の ADDRESS）はどこにも出ない
    await expect(page.getByText(ADDRESS.address1)).toHaveCount(0);

    // 購入者には注意書きが出る
    await loginAs(context, buyer);
    await page.goto(`/orders/${orderId}`);
    await expect(page.getByTestId("order-address")).toContainText(`${PO.postOffice}留`);
    await expect(page.getByText(/保管期限は、原則10日間/)).toBeVisible();
  });

  test("着払いの注文は、出品者に「送料着払いで発送して」と出て、合計に送料は入らない", async ({ page, context }) => {
    const { seller, buyer } = await freshPair();
    const id = await seedListing(seller, { price: 3000 });
    const { orderId, total } = await seedPaidPostOffice(buyer, id, "yupack_cod");
    expect(total).toBe(3000);
    await loginAs(context, seller);
    await page.goto(`/orders/${orderId}`);
    await expect(page.getByTestId("ship-method")).toContainText("送料着払いで発送してください");
    await expect(kv(page, "送料（日本郵便 送料着払いゆうパック）")).toHaveText("着払い（受け取りのときに払う）");
  });

  test("出品の画面の価格設定に、送料の行き先の一言が出る", async ({ page, context }) => {
    const seller = await freshUser("b-sel", { role: "seller" });
    await loginAs(context, seller);
    await page.goto("/listings/new");
    await expect(page.getByText(/送料（¥600・¥430）が受け取り額に足されます（手数料はかかりません）/)).toBeVisible();
  });
});
