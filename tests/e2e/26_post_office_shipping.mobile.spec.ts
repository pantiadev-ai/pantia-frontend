/* 郵便局留めと配送方法（0030）のスマホの見た目。購入の画面と出品者の取引画面が横にはみ出さない */
import { lit, loginAs, seedListing, sql } from "./_db";
import { overflowOf } from "./_a";
import { freshPair } from "./_b";
import { expect, test } from "./_fixtures";

test("購入の画面で郵便局留めを選んでも、出品者の取引画面でも、横にはみ出さない", async ({ page, context }) => {
  const { seller, buyer } = await freshPair();
  const id = await seedListing(seller, { price: 3000 });
  await sql(`insert into public.cart_items (user_id, listing_id) values (${lit(buyer.id)}, ${lit(id)}) on conflict do nothing`);
  await loginAs(context, buyer);
  await page.goto(`/checkout?items=${id}`);
  await page.getByRole("radio", { name: /郵便局留め/ }).check();
  await expect(page.getByLabel("受取郵便局名")).toBeVisible();
  await page.getByRole("radio", { name: /レターパックライト/ }).check();
  let o = await overflowOf(page);
  expect(o.scrollWidth, `購入の画面が横にはみ出している: ${o.culprits.join(" / ")}`).toBeLessThanOrEqual(o.innerWidth + 1);

  // 出品者の取引画面（郵便局留め・支払い済み）
  const items = JSON.stringify([{ listing_id: id, options: {}, ship: "letterpack_light" }]);
  const addr = JSON.stringify({ delivery: "post_office", post_office: "試験郵便局", name: "試験 花子", postal: "160-0023",
    prefecture: "東京都", address1: "新宿区試験町9-9-9", address2: "", phone: "" });
  const [c] = await sql<{ group_id: string; total: number; id: string }>(`
    with c as (select public.create_checkout(${lit(buyer.id)}, ${lit(items)}::jsonb, 'mock', ${lit(addr)}::jsonb) as r)
    select r ->> 'group_id' as group_id, (r ->> 'total')::int as total, r -> 'order_ids' ->> 0 as id from c`);
  await sql(`select public.mark_group_paid(${lit(c.group_id)}, 'e2e', ${Number(c.total)})`);
  await loginAs(context, seller);
  await page.goto(`/orders/${c.id}`);
  await expect(page.getByText(/郵便局留めの注文です。/)).toBeVisible();
  o = await overflowOf(page);
  expect(o.scrollWidth, `取引画面が横にはみ出している: ${o.culprits.join(" / ")}`).toBeLessThanOrEqual(o.innerWidth + 1);
});
