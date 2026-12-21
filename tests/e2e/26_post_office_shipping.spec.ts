/* 郵便局留めと配送方法（担当 B・0030・0031。先方の依頼と社長の答え 2026-12-20）。
   ・購入の画面: 受け取り方に「郵便局留め」。選んだときだけ受取先の欄と注意書きが出て、配送方法はレターパックの2つだけになる
   ・配送方法は発送のまとまり（箱 = 出品者 × 匿名配送か）ごとに選ぶ。送料は箱に1回
   ・匿名配送は着払いなし。クール便の商品はクール ヤマト宅急便だけ（匿名配送・郵便局留めとは一緒に選べない）
   ・出品者の取引画面: 郵便局留めなら自宅住所ではなく「局の住所・〇〇郵便局留・購入者の氏名」と「日本郵便で発送して」の注意。
     同じ箱の注文はまとめて発送の準備・発送ができる（追跡番号は1つ）
   ・匿名配送の料金も箱に1回（0032。社長の答え 2026-12-20「箱に1回（推奨）」）。カート・購入の画面・取引画面・取り消しの確認で同じ額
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

/** 支払い済みの注文を DB の関数で作る（配送方法は物ごと。既定は郵便局留め・レターパックプラス） */
async function seedPaid(
  buyer: Cast,
  listingIds: string[],
  ship = "letterpack_plus",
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

test.describe("郵便局留めと配送方法", () => {
  test("郵便局留めを選ぶと受取先の欄と注意書きが出て、配送方法はレターパックだけ。送料が合計に入って注文できる", async ({ page, context }) => {
    const { seller, buyer } = await freshPair();
    const id = await seedListing(seller, { title: `E2E局留め ${rand()}`, price: 3000 });
    await seedCart(buyer, id);
    await loginAs(context, buyer);
    await page.goto(`/checkout?items=${id}`);

    const ships = page.getByRole("radiogroup", { name: "配送方法" }).getByRole("radio");
    // 自宅などに届けるときは4つ（クール便の商品でないので、クール ヤマト宅急便は出ない）。郵便局留めの欄は出ない
    await expect(ships).toHaveCount(4);
    await expect(page.getByRole("radio", { name: /クール/ })).toHaveCount(0);
    await expect(page.getByLabel("受取郵便局名")).toHaveCount(0);
    await page.getByRole("radio", { name: /送料着払いゆうパック/ }).check();

    await page.getByRole("radio", { name: /郵便局留め/ }).check();
    await expect(ships).toHaveCount(2);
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

    await page.getByRole("radio", { name: /レターパックプラス/ }).check();
    await expect(kv(page, "お支払い合計（税込）")).toHaveText("¥3,600");
    await submitButton(page).click();
    await expect(page).toHaveURL(/\/checkout\/mock\?group=[0-9a-f-]{36}$/);
    const group = new URL(page.url()).searchParams.get("group")!;
    const [o] = await sql<{ id: string; ship_method: string; shipping_fee: number; total: number; seller_net: number; fee: number; delivery: string }>(
      `select id, ship_method, shipping_fee, total, seller_net, fee, delivery from public.orders where group_id = ${lit(group)}`,
    );
    expect(o).toMatchObject({ ship_method: "letterpack_plus", shipping_fee: 600, total: 3600, delivery: "post_office" });
    // 送料の行き先は出品者（手数料なし。決定 2026-12-20 社長）
    expect(o.seller_net).toBe(3000 - o.fee + 600);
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

  test("出品者が違えば箱ごとに配送方法を選び、送料も箱ごと。匿名配送の箱は着払いを出さない", async ({ page, context }) => {
    const { seller, buyer } = await freshPair();
    const other = await freshUser("b-sel", { role: "seller" });
    const a = await seedListing(seller, { price: 3000, set: "anonymous_ok = true" });
    const b = await seedListing(other, { price: 2000 });
    await seedCart(buyer, a, { anonymous: true });
    await seedCart(buyer, b);
    await loginAs(context, buyer);
    await page.goto(`/checkout?items=${a},${b}`);
    await fillHome(page);
    const groups = page.getByRole("radiogroup", { name: /配送方法/ });
    await expect(groups).toHaveCount(2);
    const anon = page.getByRole("radiogroup", { name: /匿名配送/ });
    // 匿名配送の箱はレターパックの2つだけ
    await expect(anon.getByRole("radio")).toHaveCount(2);
    await expect(anon.getByRole("radio", { name: /着払い/ })).toHaveCount(0);
    await anon.getByRole("radio", { name: /レターパックプラス/ }).check();
    // 匿名配送でない箱（別の出品者）は着払いも選べる
    const plain = page.getByRole("radiogroup", { name: /^配送方法（(?!.*匿名配送).*）$/ });
    await expect(plain.getByRole("radio")).toHaveCount(4);
    await plain.getByRole("radio", { name: /レターパックライト/ }).check();
    await expect(kv(page, "送料（2箱分）")).toHaveText("¥1,030");
    await page.getByRole("checkbox", { name: /を確かめました/ }).check();
    await submitButton(page).click();
    await expect(page).toHaveURL(/\/checkout\/mock\?group=[0-9a-f-]{36}$/);
    const group = new URL(page.url()).searchParams.get("group")!;
    const rows = await sql<{ anonymous: boolean; ship_method: string; shipping_fee: number }>(
      `select anonymous, ship_method, shipping_fee from public.orders where group_id = ${lit(group)} order by anonymous`,
    );
    expect(rows).toEqual([
      { anonymous: false, ship_method: "letterpack_light", shipping_fee: 430 },
      { anonymous: true, ship_method: "letterpack_plus", shipping_fee: 600 },
    ]);
  });

  test("クール便の商品はクール ヤマト宅急便だけ。匿名配送・郵便局留めとは一緒に選べず、理由が出る", async ({ page, context }) => {
    const { seller, buyer } = await freshPair();
    const cool = await seedListing(seller, { price: 3000, set: "cool_shipping = true, anonymous_ok = true" });
    await seedCart(buyer, cool);
    await loginAs(context, buyer);
    await page.goto(`/checkout?items=${cool}`);
    const ships = page.getByRole("radiogroup", { name: "配送方法" }).getByRole("radio");
    await expect(ships).toHaveCount(1);
    await expect(ships.first()).toHaveAccessibleName(/クール ヤマト宅急便/);

    // 郵便局留めにすると選べる物が無くなり、理由が出る（注文もできない）
    await fillPostOffice(page);
    await expect(page.getByRole("radiogroup", { name: "配送方法" })).toHaveCount(0);
    const reason = page.getByRole("note", { name: "配送方法の注意" });
    await expect(reason).toContainText("クール便の商品は、クール ヤマト宅急便（送料着払い）だけで送ります。郵便局留めとは一緒に選べません。");
    await page.getByRole("checkbox", { name: /を確かめました/ }).check();
    await submitButton(page).click();
    await expect(formAlert(page)).toContainText("郵便局留めとは一緒に選べません");

    // 匿名配送を付けたカートも同じ
    await sql(`update public.cart_items set options = '{"anonymous":true}'::jsonb where user_id = ${lit(buyer.id)} and listing_id = ${lit(cool)}`);
    await page.goto(`/checkout?items=${cool}`);
    await expect(page.getByRole("note", { name: "配送方法の注意" })).toContainText("匿名配送とは一緒に選べません。カートで匿名配送を外すと買えます。");
  });

  test("出品者の取引画面: 郵便局留めは局の住所・〇〇郵便局留・購入者の氏名と「日本郵便で発送して」が出て、配送会社は日本郵便が選ばれている", async ({ page, context }) => {
    const { seller, buyer } = await freshPair();
    const id = await seedListing(seller, { price: 3000 });
    const {
      orderIds: [orderId],
    } = await seedPaid(buyer, [id]);

    await loginAs(context, seller);
    await page.goto(`/orders/${orderId}`);
    await expect(page.getByText("郵便局留めの注文です。日本郵便（購入者が選んだレターパック）で発送してください。")).toBeVisible();
    await expect(page.getByText(`〒${PO.postal}`)).toBeVisible();
    const address = page.getByTestId("order-address");
    await expect(address).toContainText(`${PO.prefecture}${PO.address1}`);
    await expect(address).toContainText(`${PO.postOffice}留`);
    await expect(address).toContainText(`${PO.name} 様`);
    await expect(page.getByTestId("ship-method")).toContainText("日本郵便 レターパックプラス（4kg以内）");
    await expect(page.getByTestId("ship-method")).toContainText("送料 ¥600 は購入者が払い済みです");
    // 出品者の金額の内訳は、入金額に足す送料（配送仕様書 2026-12-21。components/commerce/OrderMoney）
    await expect(kv(page, "送料（入金額に足す分）")).toHaveText("+¥600");
    await expect(page.getByText(/送料 ¥600 は入金額に入っています/)).toBeVisible();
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

  test("同じ出品者の2点を匿名配送で買うと、匿名配送の料金は箱に1回。取り消すと同じ箱の注文へ移り、確認の文に移る額と返金の額が出る", async ({
    page,
    context,
  }) => {
    const { seller, buyer } = await freshPair();
    const [st] = await sql<{ anonymous_fee: number }>(`select anonymous_fee from public.site_settings`);
    const fee = Number(st.anonymous_fee);
    expect(fee).toBeGreaterThan(0);
    const y = (n: number) => `¥${n.toLocaleString("ja-JP")}`;
    const a = await seedListing(seller, { price: 3000, set: "anonymous_ok = true" });
    const b = await seedListing(seller, { price: 2000, set: "anonymous_ok = true" });
    await seedCart(buyer, a, { anonymous: true });
    await seedCart(buyer, b, { anonymous: true });
    await loginAs(context, buyer);

    // カート: 行は物ごとの見積もり（匿名配送の料金を含む）。合計は箱に1回
    await page.goto("/cart");
    await expect(page.getByTestId("cart-total")).toHaveText(y(3000 + 2000 + fee));
    await expect(page.getByTestId("cart-anonymous-once")).toContainText(y(fee));

    // 購入の画面: 箱は1つ。合計 = 商品 ＋ 匿名配送1回 ＋ 送料1回
    await page.goto(`/checkout?items=${a},${b}`);
    await fillHome(page);
    await expect(page.getByRole("radiogroup", { name: /配送方法/ })).toHaveCount(1);
    await expect(page.getByText("この2点は1つの箱で届き、送料と匿名配送の料金は1回です。")).toBeVisible();
    await expect(page.getByText("＋ 匿名配送 ¥0（同じ箱で1回）")).toBeVisible();
    await page.getByRole("radio", { name: /レターパックプラス/ }).check();
    await expect(kv(page, "商品の合計")).toHaveText(y(3000 + 2000 + fee));
    await expect(kv(page, "お支払い合計（税込）")).toHaveText(y(3000 + 2000 + fee + 600));
    await page.getByRole("checkbox", { name: /を確かめました/ }).check();
    await submitButton(page).click();
    await expect(page).toHaveURL(/\/checkout\/mock\?group=[0-9a-f-]{36}$/);
    const group = new URL(page.url()).searchParams.get("group")!;
    const rows = await sql<{ id: string; order_no: number; listing_id: string; anonymous_fee: number; shipping_fee: number; total: number }>(
      `select id, order_no::int, listing_id, anonymous_fee, shipping_fee, total from public.orders where group_id = ${lit(group)} order by order_no`,
    );
    expect(rows.map((r) => [r.listing_id, r.anonymous_fee, r.shipping_fee, r.total])).toEqual([
      [a, fee, 600, 3000 + fee + 600],
      [b, 0, 0, 2000],
    ]);
    const [m] = await sql<{ r: string }>(`select public.mark_group_paid(${lit(group)}, 'e2e', ${3000 + 2000 + fee + 600}) as r`);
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
    await expect(page.getByText(`送料 ¥600・代理配送料 ${y(fee)} は同じ箱の注文 #${second.order_no} へ移し、返金は ¥3,000 です`)).toBeVisible();
    await page.getByRole("button", { name: "やめる" }).click();

    // 出品者が料金の付いた方を取り消す: 確認の文に移る額と返金の額が出て、DB でも移る
    await loginAs(context, seller);
    await page.goto(`/orders/${first.id}`);
    await page.getByRole("button", { name: /この注文を取り消す/ }).click();
    await expect(page.getByText(`取り消すと、送料 ¥600・代理配送料 ${y(fee)} は同じ箱の注文 #${second.order_no} へ移し、返金は ¥3,000 です。`)).toBeVisible();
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
      [fee, 600, 2000 + fee + 600],
    ]);

    // 購入者への通知とチャット: 実際に返す額と、料金が同じ箱のほかの注文へ移ったこと（0033。「全額返金」と書かない）
    const [note] = await sql<{ body: string }>(
      `select body from public.notifications where user_id = ${lit(buyer.id)} and link = ${lit(`/orders/${first.id}`)} and title = '注文がキャンセルされました'`,
    );
    expect(note?.body).toContain("¥3,000 を返金します。送料・匿名配送の料金は、同じ箱で届くほかの注文に移りました。");
    expect(note?.body).not.toContain("全額");
    const [chat] = await sql<{ body: string }>(
      `select body from public.messages where order_id = ${lit(first.id)} and kind = 'system' and body like '%キャンセルされました%'`,
    );
    expect(chat?.body).toContain("（¥3,000 を返金します。送料・匿名配送の料金は、同じ箱で届くほかの注文に移りました）");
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
