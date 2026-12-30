/* 代理配送の到着と再発送（0036。先方の配送仕様書 2026-12-21「05」の運営・代理配送）。
   出品者が運営の転送先へ送ったあと、運営が管理画面で「到着を登録」→「再発送を登録」すると、
   購入者の取引画面に運営からの追跡番号が出て受け取りの連絡ができるようになる。出品者の画面には追跡番号もメモも出ない。
   試験の値は作り物（実在しない番地）。 */
import { lit, loginAs, seedListing, sql } from "./_db";
import { ADDRESS, freshPair, rand, seedShipped } from "./_b";
import { asAdmin, notificationsOf, rowOf } from "./_d";
import { expect, test } from "./_fixtures";

async function one<T>(q: string): Promise<T> {
  const rows = await sql<Record<string, T>>(q);
  return Object.values(rows[0] ?? {})[0] as T;
}

test.describe("代理配送の到着と再発送", () => {
  test("運営が到着→再発送を登録すると、購入者の取引画面に追跡番号が出て受け取れる。出品者の画面には出ない", async ({ page, context }) => {
    const r = rand();
    const title = `E2E代理配送${r}`;
    const memo = `中身そろい照合${r}`;
    const tracking = `RS-${r.toUpperCase()}-01`;
    const { seller, buyer } = await freshPair();
    const listingId = await seedListing(seller, { title, price: 3000, set: "anonymous_ok = true" });
    // 購入者の負担の代理配送＋レターパックライト（画面に出した箱の送料は2枚分。レターパックプラスは 0035 で選べなくなった）
    const items = JSON.stringify([{ listing_id: listingId, options: { anonymous: true }, ship: "letterpack_light", ship_fee: 860 }]);
    const [c] = await sql<{ group_id: string; id: string; total: number }>(`
      with c as (select public.create_checkout(${lit(buyer.id)}, ${lit(items)}::jsonb, 'mock', ${lit(JSON.stringify(ADDRESS))}::jsonb) as r)
      select r ->> 'group_id' as group_id, r -> 'order_ids' ->> 0 as id, (r ->> 'total')::int as total from c`);
    await sql(`select public.mark_group_paid(${lit(c.group_id)}, 'e2e', ${c.total})`);
    // 運営: 依頼のメールが積まれ、一覧の「依頼」に出る。お届け先の住所・氏名は書かない（0047）
    const mailOf = (kind: string) =>
      one<string>(`select subject || chr(10) || body || chr(10) || link from public.admin_mail_queue where kind = ${lit(kind)} and dedupe_key = ${lit(`${kind}:${c.id}`)}`);
    const request = await mailOf("proxy_request");
    for (const s of ["代理配送の依頼が入りました", title, seller.nickname, buyer.nickname, `/admin/orders/${c.id}`]) expect(request).toContain(s);
    await asAdmin(context);
    await page.goto("/admin/orders/reship?tab=requested");
    await expect(rowOf(page, title)).toContainText(seller.nickname);
    await expect(rowOf(page, title)).toContainText(buyer.nickname);
    await expect(rowOf(page, title).getByRole("button")).toHaveCount(0);

    // 出品者が運営の転送先へ発送した形
    await seedShipped(c.id);
    const work = await mailOf("proxy_arrive");
    for (const s of ["代理配送の作業が発生しました", title, seller.nickname, buyer.nickname, "追跡番号"]) expect(work).toContain(s);
    for (const s of [ADDRESS.name, ADDRESS.address1, ADDRESS.phone]) expect(`${request}${work}`).not.toContain(s);

    // 購入者: 運営に届く前は、再発送の欄が「待っています」で、受け取りのボタンは出ない
    await loginAs(context, buyer);
    await page.goto(`/orders/${c.id}`);
    const card = page.getByTestId("proxy-reship");
    await expect(card).toContainText("運営に届くのを待っています");
    await expect(page.getByRole("button", { name: "受け取りました" })).toHaveCount(0);

    // 運営: 一覧の「運営に未着」から詳細へ
    await asAdmin(context);
    await page.goto("/admin/orders");
    await expect(page.getByTestId("proxy-reship-link")).toContainText("運営に未着");
    await page.goto("/admin/orders/reship");
    const row = rowOf(page, title);
    await expect(row.getByText("運営に未着", { exact: true })).toBeVisible();
    // 一覧だけで、だれから・どの荷物で・何が・だれあてか分かり、行の中のボタンで登録できる。左のメニューに件数が出る
    await expect(row).toContainText(seller.nickname);
    await expect(row).toContainText(buyer.nickname);
    await expect(row.getByRole("button", { name: "到着を登録", exact: true })).toBeVisible();
    await expect(page.locator(".adm-nav").getByLabel(/^作業待ち [0-9]+件$/)).toBeVisible();
    await row.getByRole("link", { name: "詳細" }).click();
    await expect(page).toHaveURL(new RegExp(`/admin/orders/${c.id}$`));

    // 到着の前は再発送のボタンが無い
    await expect(page.getByRole("button", { name: "発送を完了", exact: true })).toHaveCount(0);
    await page.getByRole("button", { name: "到着を登録", exact: true }).click();
    const arrive = page.getByRole("dialog", { name: "到着を登録しますか？" });
    await expect(arrive).toContainText("中身を照らし合わせてから押してください");
    await arrive.getByLabel("照合のメモ（任意）").fill(memo);
    await arrive.getByRole("button", { name: "到着を登録する", exact: true }).click();
    await expect(arrive).toBeHidden();
    await expect(page.locator(".adm-toasts").getByText(/の到着を登録しました/)).toBeVisible();
    // メモはカードと監査の欄（管理者だけ）に出る。カードの方を見る
    await expect(page.getByText(memo, { exact: true })).toBeVisible();

    // 宛先は押したときだけ出る（見た記録が残る）
    await page.getByRole("button", { name: "宛先を表示", exact: true }).click();
    await expect(page.getByTestId("proxy-address")).toContainText(`${ADDRESS.name} 様`);
    expect(await one<number>(`select count(*)::int from public.audit_logs where action = 'order.proxy_address_view' and target_id = ${lit(c.id)}`)).toBe(1);

    // 完了は一覧の行のボタンから
    await page.goto("/admin/orders/reship?tab=arrived");
    await rowOf(page, title).getByRole("button", { name: "発送を完了", exact: true }).click();
    const reship = page.getByRole("dialog", { name: "発送を完了しますか？" });
    await reship.getByRole("button", { name: "発送を完了する", exact: true }).click();
    await expect(reship.getByRole("alert")).toHaveText("配送会社を選んでください。");
    await reship.getByLabel("配送会社").selectOption("japanpost");
    await reship.getByLabel("追跡番号").fill(tracking.toLowerCase());
    await reship.getByRole("button", { name: "発送を完了する", exact: true }).click();
    await expect(reship).toBeHidden();
    await expect(page.locator(".adm-toasts").getByText(/の代理配送を完了しました。購入者と出品者に知らせました/)).toBeVisible();
    await page.goto(`/admin/orders/${c.id}`);
    await expect(page.getByTestId("proxy-reship-tracking")).toContainText(tracking);

    // 記録・お知らせ・メールの控え
    const [rec] = await sql<{ carrier: string; tracking_no: string; check_note: string }>(
      `select carrier, tracking_no, check_note from public.proxy_reships where order_id = ${lit(c.id)}`,
    );
    expect(rec).toEqual({ carrier: "japanpost", tracking_no: tracking, check_note: memo });
    const notes = await notificationsOf(buyer.id);
    expect(notes.find((n) => n.title === "運営から商品を発送しました")?.body).toContain(tracking);
    const sellerNotes = await notificationsOf(seller.id);
    expect(sellerNotes.filter((n) => n.title === "運営が購入者へ発送しました（代理配送）")).toHaveLength(1);
    expect(sellerNotes.some((n) => n.body.includes(tracking))).toBe(false);
    const mailOn =
      (await one<boolean>(`select mail_order from public.site_settings limit 1`)) === true &&
      (await one<boolean>(`select notify_order from public.profiles where id = ${lit(buyer.id)}`)) === true;
    if (mailOn) {
      // メールは応答のあとに控えへ入る（MAIL_MODE=mock なので送らない）。注文のメールは題とリンクだけ
      await expect
        .poll(
          () =>
            one<number>(
              `select count(*)::int from public.mail_outbox where user_id = ${lit(buyer.id)} and kind = 'notice.order' and subject like '%運営から商品を発送しました%'`,
            ),
          { timeout: 15_000 },
        )
        .toBe(1);
    }

    // 購入者: 運営からの追跡番号が出て、受け取りを連絡できる
    await loginAs(context, buyer);
    await page.goto(`/orders/${c.id}`);
    await expect(page.getByTestId("proxy-reship-sent")).toContainText(tracking);
    await expect(page.getByTestId("proxy-reship-sent")).toContainText("日本郵便");
    await expect(page.getByRole("button", { name: "受け取りました" })).toBeVisible();
    // 照合のメモは運営の控え（購入者にも出さない）
    await expect(page.getByText(memo)).toHaveCount(0);

    // 出品者: 再発送の欄・追跡番号・メモは出ない
    await loginAs(context, seller);
    await page.goto(`/orders/${c.id}`);
    await expect(page.getByRole("heading", { name: "注文の詳細" })).toBeVisible();
    await expect(page.getByTestId("proxy-reship")).toHaveCount(0);
    await expect(page.locator("body")).not.toContainText(tracking);
    await expect(page.locator("body")).not.toContainText(memo);
  });
});
