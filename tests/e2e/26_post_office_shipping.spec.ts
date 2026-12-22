/* 郵便局留めと配送方法（担当 B・0030・0031・0035。先方の依頼と社長の答え 2026-12-20、配送仕様書 2026-12-21）。
   ・購入の画面: 受け取り方に「郵便局留め」。選んだときだけ受取先の欄と注意書きが出て、配送方法はレターパックライトだけになる
   ・配送方法は発送のまとまり（箱 = 出品者 × 代理配送か）ごとに選ぶ。送料は箱に1回。選べるのはゆうパック着払い・レターパックライトの2つ
   ・代理配送（前の匿名配送）でも着払いを選べる。購入者の負担の代理配送のライトは2枚分（出品者 → 運営・運営 → お届け先）。
     出品者が「代理配送で送る」を選んだ商品は、代理配送の費用を出品者が負担する（入金額から引く）。クール便の決まりはやめた
   ・出品者の取引画面: 郵便局留めなら自宅住所ではなく「局の住所・〇〇郵便局留・購入者の氏名」と「日本郵便で発送して」の注意。
     同じ箱の注文はまとめて発送の準備・発送ができる（追跡番号は1つ）
   ・代理配送料も箱に1回（0032。社長の答え 2026-12-20「箱に1回（推奨）」）。カート・購入の画面・取引画面・取り消しの確認で同じ額
   試験の値は作り物（実在しない局・番地）。 */
import type { Page } from "@playwright/test";
import { freshUser, lit, loginAs, seedListing, sql, type Cast } from "./_db";
import { ADDRESS, formAlert, freshPair, rand } from "./_b";
import { asAdmin } from "./_d";
import { expect, test } from "./_fixtures";

/** 作り物の郵便局留めの受取先 */
const PO = {
  postOffice: "試験郵便局",
  postal: "160-0023",
  prefecture: "東京都",
  address1: "新宿区試験町9-9-9",
  name: "試験 花子",
};
const PO_ADDRESS = {
  delivery: "post_office",
  post_office: PO.postOffice,
  name: PO.name,
  postal: PO.postal,
  prefecture: PO.prefecture,
  address1: PO.address1,
  address2: "",
  phone: "",
};

async function seedCart(user: Cast, listingId: string, options: Record<string, unknown> = {}): Promise<void> {
  await sql(
    `insert into public.cart_items (user_id, listing_id, options) values (${lit(user.id)}, ${lit(listingId)}, ${lit(JSON.stringify(options))}::jsonb) on conflict do nothing`,
  );
}

async function fillHome(page: Page): Promise<void> {
  await page.getByLabel("お名前").fill(ADDRESS.name);
  await page.getByLabel("郵便番号").fill(ADDRESS.postal);
  await page.getByLabel("都道府県").selectOption(ADDRESS.prefecture);
  await page.getByLabel("市区町村・番地").fill(ADDRESS.address1);
  await page.getByLabel("電話番号").fill(ADDRESS.phone);
}

async function fillPostOffice(page: Page): Promise<void> {
  await page.getByRole("radio", { name: /郵便局留め/ }).check();
  await page.getByLabel("受取郵便局名").fill(PO.postOffice);
  await page.getByLabel("郵便局の郵便番号").fill(PO.postal);
  await page.getByLabel("郵便局の都道府県").selectOption(PO.prefecture);
  await page.getByLabel("郵便局の住所（市区町村・番地）").fill(PO.address1);
  await page.getByLabel("受取人氏名（フルネーム）").fill(PO.name);
}

/** 支払い済みの注文を DB の関数で作る（配送方法は物ごと。既定は郵便局留め・レターパックライト。直接配送なので画面の送料は送らない） */
async function seedPaid(
  buyer: Cast,
  listingIds: string[],
  ship = "letterpack_light",
  address: Record<string, string> = PO_ADDRESS,
): Promise<{ orderIds: string[]; total: number }> {
  const items = JSON.stringify(listingIds.map((id) => ({ listing_id: id, options: {}, ship })));
  const [c] = await sql<{ group_id: string; total: number; ids: string[] }>(`
    with c as (select public.create_checkout(${lit(buyer.id)}, ${lit(items)}::jsonb, 'mock', ${lit(JSON.stringify(address))}::jsonb) as r)
    select r ->> 'group_id' as group_id, (r ->> 'total')::int as total,
           array(select jsonb_array_elements_text(r -> 'order_ids')) as ids from c`);
  const [m] = await sql<{ r: string }>(`select public.mark_group_paid(${lit(c.group_id)}, 'e2e', ${Number(c.total)}) as r`);
  if (m.r !== "paid") throw new Error(`支払い済みにできませんでした: ${m.r}`);
  return { orderIds: c.ids, total: Number(c.total) };
}

const kv = (page: Page, label: string) =>
  page
    .locator("dt")
    .filter({ hasText: new RegExp(`^${label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`) })
    .locator("xpath=following-sibling::dd[1]");

const submitButton = (page: Page) => page.getByRole("button", { name: "注文を確定してお支払いへ" });
const yen = (n: number) => `¥${n.toLocaleString("ja-JP")}`;
async function proxyFee(): Promise<number> {
  const [st] = await sql<{ anonymous_fee: number }>(`select anonymous_fee from public.site_settings`);
  return Number(st.anonymous_fee);
}

test.describe("郵便局留めと配送方法", () => {
  test("郵便局留めを選ぶと受取先の欄と注意書きが出て、配送方法はレターパックライトだけ。送料が合計に入って注文できる", async ({ page, context }) => {
    const { seller, buyer } = await freshPair();
    const id = await seedListing(seller, { title: `E2E局留め ${rand()}`, price: 3000 });
    await seedCart(buyer, id);
    await loginAs(context, buyer);
    await page.goto(`/checkout?items=${id}`);

    const ships = page.getByRole("radiogroup", { name: "配送方法" }).getByRole("radio");
    // 自宅などに届けるときは2つ（ゆうパック着払い・レターパックライト。プラス・ヤマトは出ない）。郵便局留めの欄は出ない
    await expect(ships).toHaveCount(2);
    await expect(page.getByRole("radio", { name: /クール|ヤマト|レターパックプラス/ })).toHaveCount(0);
    await expect(page.getByLabel("受取郵便局名")).toHaveCount(0);
    await page.getByRole("radio", { name: /送料着払いゆうパック/ }).check();

    await page.getByRole("radio", { name: /郵便局留め/ }).check();
    await expect(ships).toHaveCount(1);
    await expect(page.getByRole("radio", { name: /ヤマト|ゆうパック/ })).toHaveCount(0);
    // 自宅のお届け先の欄は消え、郵便局の欄と注意書きが出る
    await expect(page.getByLabel("お名前")).toHaveCount(0);
    const note = page.getByRole("note", { name: "郵便局留めの注意" });
    await expect(note).toContainText("レターパック");
    await expect(note).toContainText("本人確認書類");
    await expect(note).toContainText("原則10日間");
    await expect(page.getByLabel("電話番号（任意）")).toBeVisible();

    // 欄の誤りは郵便局留めの欄の名前で返す
    await page.getByRole("checkbox", { name: /を確かめました/ }).check();
    await submitButton(page).click();
    await expect(formAlert(page)).toHaveText("受取郵便局名は「〇〇郵便局」の形で入れてください（30字まで）。");

    await fillPostOffice(page);
    await submitButton(page).click();
    // 郵便局留めに切り替えたので、選んでいた着払いゆうパックは外れている
    await expect(formAlert(page)).toHaveText("配送方法を選んでください。");

    await page.getByRole("radio", { name: /レターパックライト/ }).check();
    await expect(kv(page, "お支払い合計（税込）")).toHaveText("¥3,430");
    await submitButton(page).click();
    await expect(page).toHaveURL(/\/checkout\/mock\?group=[0-9a-f-]{36}$/);
    const group = new URL(page.url()).searchParams.get("group")!;
    const [o] = await sql<{ id: string; ship_method: string; shipping_fee: number; total: number; seller_net: number; fee: number; delivery: string }>(
      `select id, ship_method, shipping_fee, total, seller_net, fee, delivery from public.orders where group_id = ${lit(group)}`,
    );
    expect(o).toMatchObject({ ship_method: "letterpack_light", shipping_fee: 430, total: 3430, delivery: "post_office" });
    // 送料の行き先は出品者（手数料なし。決定 2026-12-20 社長）
    expect(o.seller_net).toBe(3000 - o.fee + 430);
    const [a] = await sql<{ delivery: string; post_office: string; name: string; postal: string; phone: string }>(
      `select delivery, post_office, name, postal, phone from public.order_addresses where order_id = ${lit(o.id)}`,
    );
    expect(a).toEqual({ delivery: "post_office", post_office: PO.postOffice, name: PO.name, postal: PO.postal, phone: "" });
    // 郵便局留めは「次回のために保存」しない
    const [saved] = await sql<{ n: number }>(`select count(*)::int as n from public.saved_addresses where user_id = ${lit(buyer.id)}`);
    expect(saved.n).toBe(0);
  });

  test("同じ出品者の2点は1つの箱で、送料は1回（レターパックライト ¥430）", async ({ page, context }) => {
    const { seller, buyer } = await freshPair();
    const a = await seedListing(seller, { price: 3000 });
    const b = await seedListing(seller, { price: 2000 });
    await seedCart(buyer, a);
    await seedCart(buyer, b);
    await loginAs(context, buyer);
    await page.goto(`/checkout?items=${a},${b}`);
    await fillHome(page);
    // 箱は1つなので、配送方法の欄も1つ
    await expect(page.getByRole("radiogroup", { name: /配送方法/ })).toHaveCount(1);
    await expect(page.getByText("この2点は1つの箱で届き、送料は1回です。")).toBeVisible();
    await page.getByRole("radio", { name: /レターパックライト/ }).check();
    await expect(kv(page, "送料")).toHaveText("¥430");
    await expect(kv(page, "お支払い合計（税込）")).toHaveText("¥5,430");
    await page.getByRole("checkbox", { name: /を確かめました/ }).check();
    await submitButton(page).click();
    await expect(page).toHaveURL(/\/checkout\/mock\?group=[0-9a-f-]{36}$/);
    const group = new URL(page.url()).searchParams.get("group")!;
    const rows = await sql<{ shipping_fee: number; total: number; ship_method: string; same_box: boolean }>(
      `select shipping_fee, total, ship_method,
              (select count(distinct shipment_id) = 1 from public.orders where group_id = ${lit(group)}) as same_box
       from public.orders where group_id = ${lit(group)} order by total`,
    );
    expect(rows).toEqual([
      { shipping_fee: 0, total: 2000, ship_method: "letterpack_light", same_box: true },
      { shipping_fee: 430, total: 3430, ship_method: "letterpack_light", same_box: true },
    ]);
  });

  test("出品者が違えば箱ごとに配送方法を選び、送料も箱ごと。代理配送の箱も着払いを選べ、ライトは2枚分", async ({ page, context }) => {
    const { seller, buyer } = await freshPair();
    const other = await freshUser("b-sel", { role: "seller" });
    // 出品者が何も選んでいない商品でも、購入者は代理配送を選べる（配送仕様書 2026-12-21）
    const a = await seedListing(seller, { price: 3000 });
    const b = await seedListing(other, { price: 2000 });
    await seedCart(buyer, a, { anonymous: true });
    await seedCart(buyer, b);
    await loginAs(context, buyer);
    await page.goto(`/checkout?items=${a},${b}`);
    await fillHome(page);
    const groups = page.getByRole("radiogroup", { name: /配送方法/ });
    await expect(groups).toHaveCount(2);
    const anon = page.getByRole("radiogroup", { name: /代理配送/ });
    // 代理配送の箱も2つ（代理配送＋着払い・代理配送＋ライト）
    await expect(anon.getByRole("radio")).toHaveCount(2);
    await expect(anon.getByRole("radio", { name: /代理配送＋日本郵便 送料着払いゆうパック/ })).toHaveCount(1);
    await anon.getByRole("radio", { name: /代理配送＋日本郵便 レターパックライト/ }).check();
    // 代理配送でない箱（別の出品者）
    const plain = page.getByRole("radiogroup", { name: /^配送方法（(?!.*代理配送).*）$/ });
    await expect(plain.getByRole("radio")).toHaveCount(2);
    await plain.getByRole("radio", { name: /レターパックライト/ }).check();
    // 送料 = 代理配送のライト2枚分 ¥860 ＋ 直接配送のライト ¥430
    await expect(kv(page, "送料（2箱分）")).toHaveText("¥1,290");
    await expect(page.getByTestId("checkout-total")).toHaveText(yen(3000 + 2000 + (await proxyFee()) + 1290));
    await page.getByRole("checkbox", { name: /を確かめました/ }).check();
    await submitButton(page).click();
    await expect(page).toHaveURL(/\/checkout\/mock\?group=[0-9a-f-]{36}$/);
    const group = new URL(page.url()).searchParams.get("group")!;
    const rows = await sql<{ anonymous: boolean; ship_method: string; shipping_fee: number }>(
      `select anonymous, ship_method, shipping_fee from public.orders where group_id = ${lit(group)} order by anonymous`,
    );
    expect(rows).toEqual([
      { anonymous: false, ship_method: "letterpack_light", shipping_fee: 430 },
      { anonymous: true, ship_method: "letterpack_light", shipping_fee: 860 },
    ]);
  });

  // 社長の答え 2026-12-21「クール便をやめる」: 前にクール便の印を付けた商品も、ほかの商品と同じ2つから選ぶ
  test("代理配送＋着払い: 決済は 商品代金＋代理配送料 で、受取時に別途送料の一言が出る（クール便の印の商品も同じ）", async ({ page, context }) => {
    const { seller, buyer } = await freshPair();
    const fee = await proxyFee();
    const cool = await seedListing(seller, { price: 3000, set: "cool_shipping = true" });
    await seedCart(buyer, cool, { anonymous: true });
    await loginAs(context, buyer);
    await page.goto(`/checkout?items=${cool}`);
    const ships = page.getByRole("radiogroup", { name: "配送方法" }).getByRole("radio");
    await expect(ships).toHaveCount(2);
    await expect(page.getByRole("radio", { name: /クール|ヤマト|レターパックプラス/ })).toHaveCount(0);
    await expect(page.getByRole("note", { name: "配送方法の注意" })).toHaveCount(0);
    // 郵便局留めにすると、代理配送でもライトだけ
    await page.getByRole("radio", { name: /郵便局留め/ }).check();
    await expect(ships).toHaveCount(1);
    await expect(ships.first()).toHaveAccessibleName(/代理配送＋日本郵便 レターパックライト/);
    await page.getByRole("radio", { name: /自宅などで受け取る/ }).check();
    await fillHome(page);
    await page.getByRole("radio", { name: /代理配送＋日本郵便 送料着払いゆうパック/ }).check();
    // 商品代金・代理配送料・送料・決済額を分けて出す（配送仕様書 05）
    await expect(page.getByTestId("checkout-goods")).toHaveText("¥3,000");
    await expect(page.getByTestId("checkout-proxy")).toHaveText(yen(fee));
    await expect(page.getByTestId("checkout-shipping")).toContainText("受取時に別途送料がかかります");
    await expect(page.getByTestId("checkout-total")).toHaveText(yen(3000 + fee));
    await expect(page.getByTestId("checkout-cod-note")).toContainText("受取時に別途送料がかかります");
    await page.getByRole("checkbox", { name: /を確かめました/ }).check();
    await submitButton(page).click();
    await expect(page).toHaveURL(/\/checkout\/mock\?group=[0-9a-f-]{36}$/);
    const group = new URL(page.url()).searchParams.get("group")!;
    const [o] = await sql<Record<string, unknown>>(
      `select anonymous, anonymous_by, ship_method, shipping_fee, shipping_fee_operator, anonymous_fee, seller_charge, total
       from public.orders where group_id = ${lit(group)}`,
    );
    expect(o).toEqual({
      anonymous: true,
      anonymous_by: "buyer",
      ship_method: "yupack_cod",
      shipping_fee: 0,
      shipping_fee_operator: 0,
      anonymous_fee: fee,
      seller_charge: 0,
      total: 3000 + fee,
    });
  });

  test("出品者が「代理配送で送る」を選んだ商品は、購入者は直接配送と同じ額だけ払い、出品者の入金額から代理配送の費用を引く", async ({
    page,
    context,
  }) => {
    const { seller, buyer } = await freshPair();
    const fee = await proxyFee();
    const id = await seedListing(seller, { price: 3000, set: "anonymous_only = true" });
    await seedCart(buyer, id);
    await loginAs(context, buyer);
    await page.goto(`/checkout?items=${id}`);
    await fillHome(page);
    const ships = page.getByRole("radiogroup", { name: "配送方法" });
    await expect(ships.getByRole("radio")).toHaveCount(2);
    await ships.getByRole("radio", { name: /代理配送＋日本郵便 レターパックライト/ }).check();
    // 購入者は直接配送と同じ額（ライト1枚分）。代理配送料は出品者の負担
    await expect(page.getByTestId("checkout-shipping")).toHaveText("¥430");
    await expect(page.getByTestId("checkout-proxy")).toContainText("¥0");
    await expect(page.getByTestId("checkout-proxy")).toContainText("出品者の負担");
    await expect(page.getByTestId("checkout-total")).toHaveText("¥3,430");
    await page.getByRole("checkbox", { name: /を確かめました/ }).check();
    await submitButton(page).click();
    await expect(page).toHaveURL(/\/checkout\/mock\?group=[0-9a-f-]{36}$/);
    const group = new URL(page.url()).searchParams.get("group")!;
    const [o] = await sql<{ id: string; fee: number; seller_net: number } & Record<string, unknown>>(
      `select id, anonymous, anonymous_by, ship_method, shipping_fee, shipping_fee_operator, anonymous_fee, seller_charge, total, fee, seller_net
       from public.orders where group_id = ${lit(group)}`,
    );
    expect(o).toMatchObject({
      anonymous: true,
      anonymous_by: "seller",
      ship_method: "letterpack_light",
      shipping_fee: 430,
      shipping_fee_operator: 0,
      anonymous_fee: 0,
      seller_charge: fee + 430,
      total: 3430,
    });
    // 入金額 = 商品代金 − 手数料 ＋ ライト1枚分 − （代理配送料 ＋ 運営からお届け先への1枚分）
    expect(o.seller_net).toBe(3000 - o.fee + 430 - (fee + 430));
    const [m] = await sql<{ r: string }>(`select public.mark_group_paid(${lit(group)}, 'e2e', 3430) as r`);
    expect(m.r).toBe("paid");

    // 出品者の取引画面: 代理配送の負担を入金額から引いて見せる
    await loginAs(context, seller);
    await page.goto(`/orders/${o.id}`);
    await expect(kv(page, "代理配送の負担")).toContainText(`−${yen(fee + 430)}`);
    await expect(kv(page, "入金額")).toHaveText(yen(o.seller_net));
  });

  test("出品者の取引画面: 郵便局留めは局の住所・〇〇郵便局留・購入者の氏名と「日本郵便で発送して」が出て、配送会社は日本郵便が選ばれている", async ({ page, context }) => {
    const { seller, buyer } = await freshPair();
    const id = await seedListing(seller, { price: 3000 });
    const {
      orderIds: [orderId],
    } = await seedPaid(buyer, [id]);

    await loginAs(context, seller);
    await page.goto(`/orders/${orderId}`);
    await expect(page.getByText("郵便局留めの注文です。日本郵便（購入者が選んだレターパックライト）で発送してください。")).toBeVisible();
    await expect(page.getByText(`〒${PO.postal}`)).toBeVisible();
    const address = page.getByTestId("order-address");
    await expect(address).toContainText(`${PO.prefecture}${PO.address1}`);
    await expect(address).toContainText(`${PO.postOffice}留`);
    await expect(address).toContainText(`${PO.name} 様`);
    await expect(page.getByTestId("ship-method")).toContainText("日本郵便 レターパックライト（厚さ3cm以内・4kg以内）");
    await expect(page.getByTestId("ship-method")).toContainText("送料 ¥430 は購入者が払い済みです");
    // 出品者の金額の内訳は、入金額に足す送料（配送仕様書 2026-12-21。components/commerce/OrderMoney）
    await expect(kv(page, "送料（入金額に足す分）")).toHaveText("+¥430");
    await expect(page.getByText(/送料 ¥430 は入金額に入っています/)).toBeVisible();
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
    const {
      orderIds: [orderId],
      total,
    } = await seedPaid(buyer, [id], "yupack_cod", ADDRESS);
    expect(total).toBe(3000);
    await loginAs(context, seller);
    await page.goto(`/orders/${orderId}`);
    await expect(page.getByTestId("ship-method")).toContainText("送料着払いで発送してください");
    await expect(kv(page, "送料（入金額に足す分）")).toHaveText("¥0（着払い）");
  });

  test("出品者は同じ箱の注文を、まとめて発送の準備・発送できる（追跡番号は1つ）", async ({ page, context }) => {
    const { seller, buyer } = await freshPair();
    const a = await seedListing(seller, { price: 3000 });
    const b = await seedListing(seller, { price: 2000 });
    const { orderIds } = await seedPaid(buyer, [a, b], "letterpack_light", ADDRESS);
    page.on("dialog", (d) => void d.accept());
    await loginAs(context, seller);
    await page.goto(`/orders/${orderIds[1]}`);
    // 送料の付いていない方の注文: 同じ箱の注文と、送料は払い済みの一言が出る
    await expect(page.getByTestId("box-orders")).toBeVisible();
    await expect(page.getByTestId("ship-method")).toContainText("送料は同じ箱の注文で払い済みです");
    const together = page.getByRole("checkbox", { name: /同じ箱の注文（ほか1件）もまとめて進める/ });
    await expect(together).toBeChecked();
    await page.getByRole("button", { name: "発送の準備を始める" }).click();
    await expect(page.getByText("同じ箱の注文（2件）を発送準備中にしました。")).toBeVisible();
    await page.getByLabel("追跡番号").fill("E2E-BOX-0001");
    await page.getByRole("button", { name: "発送を連絡する" }).click();
    await expect(page.getByText("同じ箱の注文（2件）を発送済みにしました。購入者にお知らせしました。")).toBeVisible();
    const rows = await sql<{ status: string; tracking_no: string; carrier: string }>(
      `select status, tracking_no, carrier from public.orders where id in (${orderIds.map(lit).join(", ")})`,
    );
    expect(rows).toEqual([
      { status: "shipped", tracking_no: "E2E-BOX-0001", carrier: "japanpost" },
      { status: "shipped", tracking_no: "E2E-BOX-0001", carrier: "japanpost" },
    ]);
  });

  test("同じ出品者の2点を代理配送で買うと、代理配送料は箱に1回。取り消すと同じ箱の注文へ移り、確認の文に移る額と返金の額が出る", async ({
    page,
    context,
  }) => {
    const { seller, buyer } = await freshPair();
    const [st] = await sql<{ anonymous_fee: number }>(`select anonymous_fee from public.site_settings`);
    const fee = Number(st.anonymous_fee);
    expect(fee).toBeGreaterThan(0);
    const y = (n: number) => `¥${n.toLocaleString("ja-JP")}`;
    const a = await seedListing(seller, { price: 3000 });
    const b = await seedListing(seller, { price: 2000 });
    await seedCart(buyer, a, { anonymous: true });
    await seedCart(buyer, b, { anonymous: true });
    await loginAs(context, buyer);

    // カート: 行は物ごとの見積もり（代理配送料を含む）。商品代金と代理配送料を分け、代理配送料は箱に1回
    await page.goto("/cart");
    await expect(page.getByTestId("cart-goods")).toHaveText(y(3000 + 2000));
    await expect(page.getByTestId("cart-proxy")).toHaveText(y(fee));
    await expect(page.getByTestId("cart-total")).toHaveText(y(3000 + 2000 + fee));
    await expect(page.getByTestId("cart-anonymous-once")).toContainText(y(fee));

    // 購入の画面: 箱は1つ。合計 = 商品 ＋ 代理配送料1回 ＋ 送料1回（代理配送のライトは2枚分 ¥860）
    await page.goto(`/checkout?items=${a},${b}`);
    await fillHome(page);
    await expect(page.getByRole("radiogroup", { name: /配送方法/ })).toHaveCount(1);
    await expect(page.getByText("この2点は1つの箱で届き、送料と代理配送料は1回です。")).toBeVisible();
    await expect(page.getByText("＋ 代理配送料 ¥0（同じ箱で1回）")).toBeVisible();
    await page.getByRole("radio", { name: /代理配送＋日本郵便 レターパックライト/ }).check();
    await expect(kv(page, "商品代金")).toHaveText(y(3000 + 2000));
    await expect(kv(page, "代理配送料")).toHaveText(y(fee));
    await expect(kv(page, "送料")).toHaveText("¥860");
    await expect(kv(page, "お支払い合計（税込）")).toHaveText(y(3000 + 2000 + fee + 860));
    await page.getByRole("checkbox", { name: /を確かめました/ }).check();
    await submitButton(page).click();
    await expect(page).toHaveURL(/\/checkout\/mock\?group=[0-9a-f-]{36}$/);
    const group = new URL(page.url()).searchParams.get("group")!;
    const rows = await sql<{ id: string; order_no: number; listing_id: string; anonymous_fee: number; shipping_fee: number; total: number }>(
      `select id, order_no::int, listing_id, anonymous_fee, shipping_fee, total from public.orders where group_id = ${lit(group)} order by order_no`,
    );
    expect(rows.map((r) => [r.listing_id, r.anonymous_fee, r.shipping_fee, r.total])).toEqual([
      [a, fee, 860, 3000 + fee + 860],
      [b, 0, 0, 2000],
    ]);
    const [m] = await sql<{ r: string }>(`select public.mark_group_paid(${lit(group)}, 'e2e', ${3000 + 2000 + fee + 860}) as r`);
    expect(m.r).toBe("paid");
    const [first, second] = rows;

    // 取引画面: 料金の付いていない方は「同じ箱の注文で払い済み」。箱の一言は「料金の付いた注文1件」
    await page.goto(`/orders/${second.id}`);
    await expect(kv(page, "代理配送料")).toHaveText("¥0（同じ箱の注文で払い済み）");
    await expect(page.getByTestId("box-orders")).toContainText("送料と代理配送料は箱に1回で、箱のうち料金の付いた注文1件に入っています");

    // 管理の取り消しの確認: 料金が同じ箱の注文へ移ることと、実際の返金の額
    await asAdmin(context);
    await page.goto(`/admin/orders/${first.id}`);
    await page.getByRole("button", { name: "注文をキャンセル" }).click();
    await expect(page.getByText(`送料 ¥860・代理配送料 ${y(fee)} は同じ箱の注文 #${second.order_no} へ移し、返金は ¥3,000 です`)).toBeVisible();
    await page.getByRole("button", { name: "やめる" }).click();

    // 出品者が料金の付いた方を取り消す: 確認の文に移る額と返金の額が出て、DB でも移る
    await loginAs(context, seller);
    await page.goto(`/orders/${first.id}`);
    await page.getByRole("button", { name: /この注文を取り消す/ }).click();
    await expect(page.getByText(`取り消すと、送料 ¥860・代理配送料 ${y(fee)} は同じ箱の注文 #${second.order_no} へ移し、返金は ¥3,000 です。`)).toBeVisible();
    await page.getByLabel("取り消す理由").fill("在庫の都合（試験）");
    const dialog = new Promise<string>((resolve) => page.once("dialog", (d) => { resolve(d.message()); void d.accept(); }));
    await page.getByRole("button", { name: "取り消して返金する" }).click();
    expect(await dialog).toContain(`代理配送料 ${y(fee)} は同じ箱の注文 #${second.order_no} へ移し、返金は ¥3,000 です`);
    await expect
      .poll(async () => (await sql<{ status: string }>(`select status from public.orders where id = ${lit(first.id)}`))[0]?.status)
      .toBe("cancelled");
    const after = await sql<{ id: string; anonymous_fee: number; shipping_fee: number; total: number }>(
      `select id, anonymous_fee, shipping_fee, total from public.orders where group_id = ${lit(group)} order by order_no`,
    );
    expect(after.map((r) => [r.anonymous_fee, r.shipping_fee, r.total])).toEqual([
      [0, 0, 3000],
      [fee, 860, 2000 + fee + 860],
    ]);

    // 購入者への通知とチャット: 実際に返す額と、料金が同じ箱のほかの注文へ移ったこと（0033。「全額返金」と書かない）
    const [note] = await sql<{ body: string }>(
      `select body from public.notifications where user_id = ${lit(buyer.id)} and link = ${lit(`/orders/${first.id}`)} and title = '注文がキャンセルされました'`,
    );
    expect(note?.body).toContain("¥3,000 を返金します。送料・代理配送料は、同じ箱で届くほかの注文に移りました。");
    expect(note?.body).not.toContain("全額");
    const [chat] = await sql<{ body: string }>(
      `select body from public.messages where order_id = ${lit(first.id)} and kind = 'system' and body like '%キャンセルされました%'`,
    );
    expect(chat?.body).toContain("（¥3,000 を返金します。送料・代理配送料は、同じ箱で届くほかの注文に移りました）");
  });

  test("同じ箱の注文を別のタブで取り消したあと、古いタブから続けて取り消すと、動く額が変わったと止めて今の額を見せ、確かめ直してから取り消す", async ({
    page,
    context,
  }) => {
    const { seller, buyer } = await freshPair();
    const a = await seedListing(seller, { price: 4000, set: "anonymous_only = true" });
    const b = await seedListing(seller, { price: 500 });
    const c = await seedListing(seller, { price: 500 });
    // 1つの箱（出品者の「代理配送で送る」・着払い）。¥4,000 に出品者の負担が付き、¥500 の1つ（b）だけ取引完了
    const items = JSON.stringify([
      { listing_id: a, options: {}, ship: "yupack_cod", ship_fee: 0 },
      { listing_id: b, options: { anonymous: true }, ship: "yupack_cod", ship_fee: 0 },
      { listing_id: c, options: { anonymous: true }, ship: "yupack_cod", ship_fee: 0 },
    ]);
    const home = JSON.stringify({ delivery: "home", ...ADDRESS });
    const [co] = await sql<{ group_id: string; total: number; ids: string[] }>(`
      with c as (select public.create_checkout(${lit(buyer.id)}, ${lit(items)}::jsonb, 'mock', ${lit(home)}::jsonb) as r)
      select r ->> 'group_id' as group_id, (r ->> 'total')::int as total, array(select jsonb_array_elements_text(r -> 'order_ids')) as ids from c`);
    const [m] = await sql<{ r: string }>(`select public.mark_group_paid(${lit(co.group_id)}, 'e2e', ${Number(co.total)}) as r`);
    expect(m.r).toBe("paid");
    const [oa, ob, oc] = co.ids;
    await sql(`update public.orders set status = 'shipped', shipped_at = now() where id = ${lit(ob)}`);
    await sql(`select public.finish_order(${lit(ob)}, false)`);
    const ledger = async () =>
      Number((await sql<{ s: number }>(`select coalesce(sum(amount), 0)::int as s from public.ledger_entries where order_id = ${lit(ob)}`))[0]?.s);
    const status = async (id: string) => (await sql<{ status: string }>(`select status from public.orders where id = ${lit(id)}`))[0]?.status;

    // 古いタブ: ¥500（c）を開いたときは何も移らない（全額の返金）
    await loginAs(context, seller);
    page.on("dialog", (d) => void d.accept());
    await page.goto(`/orders/${oc}`);
    await page.getByRole("button", { name: /この注文を取り消す/ }).click();
    await expect(page.getByText("取り消すと全額を返金し、商品は非公開に戻ります。")).toBeVisible();

    // 別のタブで ¥4,000 を取り消す: 出品者の負担が c へ移り、残りは完了した b の売上から引く
    const tab = await context.newPage();
    tab.on("dialog", (d) => void d.accept());
    await tab.goto(`/orders/${oa}`);
    await tab.getByRole("button", { name: /この注文を取り消す/ }).click();
    await tab.getByLabel("取り消す理由").fill("在庫の都合（試験）");
    await tab.getByRole("button", { name: "取り消して返金する" }).click();
    await expect.poll(() => status(oa)).toBe("cancelled");
    await tab.close();
    const [now] = await sql<{ chg: number }>(`select seller_charge as chg from public.orders where id = ${lit(oc)}`);
    const before = await ledger();
    const clawed = Math.min(Number(now.chg), before);
    expect(Number(now.chg)).toBeGreaterThan(0);
    expect(clawed).toBeGreaterThan(0);

    // 古いタブから続けて取り消す: 確認に出ていない額（完了した b の売上から引く）は動かさず、今の額を見せて止める
    await page.getByLabel("取り消す理由").fill("在庫の都合（試験）");
    await page.getByRole("button", { name: "取り消して返金する" }).click();
    await expect(formAlert(page)).toContainText("取り消しで動く額が、確かめたときから変わりました");
    const [nb] = await sql<{ no: number }>(`select order_no as no from public.orders where id = ${lit(ob)}`);
    const shownNow = `出品者の負担 ${yen(clawed)} は、同じ箱の完了した注文 #${nb.no} の売上から差し引きます`;
    await expect(page.getByTestId("cancel-note")).toContainText(shownNow);
    if (Number(now.chg) > clawed) await expect(page.getByTestId("cancel-note")).toContainText(`出品者の負担のうち ${yen(Number(now.chg) - clawed)} は運営が負担します`);
    expect(await status(oc)).toBe("paid");
    expect(await ledger()).toBe(before);

    // 今の額で確かめ直すと取り消せる（確認の窓にも今の額が出る）
    const dialog = new Promise<string>((resolve) => page.once("dialog", (d) => resolve(d.message())));
    await page.getByRole("button", { name: "取り消して返金する" }).click();
    expect(await dialog).toContain(shownNow);
    await expect.poll(() => status(oc)).toBe("cancelled");
    expect(await ledger()).toBe(before - clawed);
  });

  test("管理の画面を開いたあとに同じ箱の注文が取り消されると、運営の取り消しも動く額が変わったと止めて今の額を見せ、確かめ直してから取り消す（5回目の再点検 P1）", async ({
    page,
    context,
  }) => {
    const { seller, buyer } = await freshPair();
    const a = await seedListing(seller, { price: 4000, set: "anonymous_only = true" });
    const b = await seedListing(seller, { price: 500 });
    const c = await seedListing(seller, { price: 500 });
    // 前の試験と同じ箱（出品者の「代理配送で送る」・着払い）。¥4,000 に出品者の負担が付き、¥500 の1つ（b）だけ取引完了
    const items = JSON.stringify([
      { listing_id: a, options: {}, ship: "yupack_cod", ship_fee: 0 },
      { listing_id: b, options: { anonymous: true }, ship: "yupack_cod", ship_fee: 0 },
      { listing_id: c, options: { anonymous: true }, ship: "yupack_cod", ship_fee: 0 },
    ]);
    const home = JSON.stringify({ delivery: "home", ...ADDRESS });
    const [co] = await sql<{ group_id: string; total: number; ids: string[] }>(`
      with c as (select public.create_checkout(${lit(buyer.id)}, ${lit(items)}::jsonb, 'mock', ${lit(home)}::jsonb) as r)
      select r ->> 'group_id' as group_id, (r ->> 'total')::int as total, array(select jsonb_array_elements_text(r -> 'order_ids')) as ids from c`);
    const [m] = await sql<{ r: string }>(`select public.mark_group_paid(${lit(co.group_id)}, 'e2e', ${Number(co.total)}) as r`);
    expect(m.r).toBe("paid");
    const [oa, ob, oc] = co.ids;
    await sql(`update public.orders set status = 'shipped', shipped_at = now() where id = ${lit(ob)}`);
    await sql(`select public.finish_order(${lit(ob)}, false)`);
    const ledger = async () =>
      Number((await sql<{ s: number }>(`select coalesce(sum(amount), 0)::int as s from public.ledger_entries where order_id = ${lit(ob)}`))[0]?.s);
    const status = async (id: string) => (await sql<{ status: string }>(`select status from public.orders where id = ${lit(id)}`))[0]?.status;
    const [cRow] = await sql<{ total: number }>(`select total from public.orders where id = ${lit(oc)}`);

    // 管理の画面で ¥500（c）を開いたときは何も移らない（全額の返金）
    await asAdmin(context);
    await page.goto(`/admin/orders/${oc}`);
    await page.getByRole("button", { name: "注文をキャンセル" }).click();
    const modal = page.getByRole("dialog");
    await expect(modal.getByTestId("action-body")).toContainText(`支払い済みの ${yen(Number(cRow.total))} を購入者に返金し`);
    await modal.getByLabel(/キャンセルの理由/).fill("運営の判断（試験）");

    // その間に、出品者が別のタブで ¥4,000 を取り消す: 出品者の負担が c へ移り、残りは完了した b の売上から引く。
    // DB で出品者として取り消しの中身を直に呼ぶ（画面の入口は見せた額が要り、前の呼び方は post-deploy の 20 で閉じてある）
    const claims = JSON.stringify({ sub: seller.id, role: "authenticated" });
    await sql(`begin;
      select set_config('request.jwt.claims', ${lit(claims)}, true);
      select public.seller_cancel_order_run(${lit(oa)}, '在庫の都合（試験）', null);
      commit;`);
    expect(await status(oa)).toBe("cancelled");
    const [now] = await sql<{ chg: number }>(`select seller_charge as chg from public.orders where id = ${lit(oc)}`);
    const before = await ledger();
    const clawed = Math.min(Number(now.chg), before);
    expect(clawed).toBeGreaterThan(0);

    // 古い確認のまま押す: 確認に出ていない額（完了した b の売上から引く）は動かさず、今の額を見せて止める
    await modal.getByRole("button", { name: "キャンセルする" }).click();
    await expect(modal.getByRole("alert")).toContainText("取り消しで動く額が、確かめたときから変わりました");
    const [nb] = await sql<{ no: number }>(`select order_no as no from public.orders where id = ${lit(ob)}`);
    const shownNow = `出品者の負担 ${yen(clawed)} は、同じ箱の完了した注文 #${nb.no} の売上から差し引きます`;
    await expect(modal.getByTestId("action-body")).toContainText(shownNow);
    if (Number(now.chg) > clawed) await expect(modal.getByTestId("action-body")).toContainText(`出品者の負担のうち ${yen(Number(now.chg) - clawed)} は運営が負担します`);
    expect(await status(oc)).toBe("paid");
    expect(await ledger()).toBe(before);

    // 今の額で確かめ直すと取り消せる
    await modal.getByRole("button", { name: "キャンセルする" }).click();
    await expect.poll(() => status(oc)).toBe("cancelled");
    expect(await ledger()).toBe(before - clawed);
  });

  // 配送仕様書 2026-12-21: クール便はやめた（欄が無い）。名前は「代理配送」で、出品者は2択から選ぶ（はじめは「購入者の希望に合わせる」）
  test("出品の画面の価格設定に送料の行き先の一言が出て、クール便の欄は無く、代理配送は2択", async ({ page, context }) => {
    const seller = await freshUser("b-sel", { role: "seller" });
    await loginAs(context, seller);
    await page.goto("/listings/new");
    const form = page.locator("main");
    await expect(form.getByText(/ライト1枚分の送料（¥430）が受け取り額に足されます（手数料はかかりません）/)).toBeVisible();
    await expect(form.getByText(/クール|冷凍/)).toHaveCount(0);
    await expect(form.getByText(/匿名/)).toHaveCount(0);
    const proxy = page.getByRole("radiogroup", { name: "📦 代理配送" });
    await expect(proxy.getByRole("radio")).toHaveCount(2);
    await expect(proxy.getByRole("radio", { name: "購入者の希望に合わせる" })).toBeChecked();
    await expect(proxy.getByRole("radio", { name: "代理配送で送る（費用は出品者の負担）" })).not.toBeChecked();
  });
});
