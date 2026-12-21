/* 年齢確認（本人確認）の申請が届いたら、運営あてに知らせのメールを送る（0039）。MAIL_MODE=mock なので送らずに控え（mail_outbox）だけ。
   宛先（site_settings.admin_mail_to）はこのファイルの中だけ例のアドレスに替え、終わったら（落ちても）元の値に戻す。
   本人確認の状態を変えるので、必ず使い捨ての利用者で行う。 */
import type { Page } from "@playwright/test";
import { formAlert, jpegWithExif, pngImage } from "./_b";
import { asAdmin, closeKyc, rid, seedKyc } from "./_d";
import { freshUser, lit, loginAs, sql } from "./_db";
import { expect, test } from "./_fixtures";

const TO = "ops-kyc@example.com";
let savedTo: string | null = null;

test.beforeEach(async () => {
  savedTo = (await sql<{ admin_mail_to: string }>(`select admin_mail_to from public.site_settings where id`))[0]?.admin_mail_to ?? null;
  await sql(`update public.site_settings set admin_mail_to = ${lit(TO)} where id`);
  // ほかの試験が積んだ分（宛先が空のあいだの申請）と「同じ種類は1時間に1通まで」の待ちを片付けて、この試験の申請だけにする
  await sql(`update public.admin_mail_queue set mailed_at = now() - interval '2 hours' where mailed_at is null or mailed_at > now() - interval '2 hours'`);
});

test.afterEach(async () => {
  if (savedTo === null) return;
  await sql(`update public.site_settings set admin_mail_to = ${lit(savedTo)} where id`);
  savedTo = null;
});

type Outbox = { to_address: string; kind: string; subject: string; body: string; mode: string; user_id: string | null };

/** その申請の分の、運営あての控え */
async function adminMails(appId: string): Promise<Outbox[]> {
  return sql<Outbox>(
    `select to_address, kind, subject, body, mode, user_id from public.mail_outbox where kind = 'admin.kyc' and body like ${lit(`%/admin/kyc/${appId}%`)}`,
  );
}

async function fillAndSubmit(page: Page, birth: string) {
  await page.getByLabel("書類の種類").selectOption("license");
  await page.getByLabel("生年月日").fill(birth);
  await page.getByRole("checkbox", { name: /プライバシーポリシー/ }).check();
  await page.getByLabel("書類の表").setInputFiles({ name: "front.jpg", mimeType: "image/jpeg", buffer: await jpegWithExif() });
  await page.getByLabel("書類を持った自撮り").setInputFiles({ name: "selfie.png", mimeType: "image/png", buffer: await pngImage("#c9f") });
  await page.getByRole("button", { name: "提出する" }).click();
}

test.describe("運営あての知らせのメール", () => {
  test("年齢確認を出すと、運営あてに1通届き、本文に生年月日・書類・メールアドレスは載らない", async ({ page, context }) => {
    const seller = await freshUser("g-kyc", { role: "seller", kyc: "unsubmitted", nickname: `G申請${rid()}` });
    await loginAs(context, seller);
    await page.goto("/kyc");
    await fillAndSubmit(page, "1990-01-01");
    await expect(page.getByText("⏳ 審査中")).toBeVisible();

    const [app] = await sql<{ id: string }>(`select id from public.kyc_applications where user_id = ${lit(seller.id)}`);
    // メールは応答のあとに控えへ入る
    await expect.poll(async () => (await adminMails(app.id)).length, { timeout: 15_000 }).toBe(1);
    const [m] = await adminMails(app.id);
    expect(m.to_address).toBe(TO);
    expect(m.mode).toBe("mock");
    expect(m.user_id).toBeNull();
    expect(m.subject).toBe("【パンティア】年齢確認の申請が届きました");
    expect(m.body).toMatch(/申請番号: #\d+/);
    expect(m.body).toContain(`ニックネーム: ${seller.nickname}`);
    expect(m.body).toMatch(/申請の日時: \d{4}\/\d{2}\/\d{2} \d{2}:\d{2}/);
    expect(m.body).toContain(`/admin/kyc/${app.id}`);
    expect(m.body).not.toContain("1990");
    expect(m.body).not.toContain(seller.email);
    expect(m.body).not.toContain(seller.id);
    expect(m.body).not.toContain(".webp");
    // 同じ申請で積み直さない（審査を始めた・判定した、でも増えない）のは DB の試験 30 番で見る
  });

  test("18歳未満で断られた申請は、運営に知らせない", async ({ page, context }) => {
    const buyer = await freshUser("g-kyc", { role: "buyer", kyc: "unsubmitted" });
    await loginAs(context, buyer);
    await page.goto("/kyc");
    const d = new Date();
    d.setFullYear(d.getFullYear() - 18);
    d.setDate(d.getDate() + 5);
    await fillAndSubmit(page, d.toISOString().slice(0, 10));
    await expect(formAlert(page)).toHaveText("18歳未満の方はご利用いただけません。");
    expect(await sql(`select 1 from public.admin_mail_queue q join public.kyc_applications a on a.id::text = q.dedupe_key where a.user_id = ${lit(buyer.id)}`)).toHaveLength(0);
  });

  test("管理画面で宛先を変えられ、空のあいだに届いた申請は、宛先を入れると送られる", async ({ page, context }) => {
    const u = await freshUser("g-kycw", { role: "seller", kyc: "unsubmitted", nickname: `G待ち${rid()}` });
    await sql(`update public.site_settings set admin_mail_to = '' where id`);
    const app = await seedKyc(u);
    try {
      expect(await sql(`select 1 from public.admin_mail_queue where kind = 'kyc' and dedupe_key = ${lit(app.id)} and mailed_at is null`)).toHaveLength(1);

      await asAdmin(context);
      await page.goto("/admin/settings");
      const input = page.getByLabel("知らせの宛先（メールアドレス1件）");
      await expect(input).toHaveValue("");
      await input.fill("運営 <a@example.com>");
      await page.getByRole("button", { name: "宛先を保存する" }).click();
      await expect(page.getByRole("alert").filter({ hasText: "メールアドレスを1件だけ" })).toBeVisible();

      const next = `ops-${rid()}@example.com`;
      await input.fill(next);
      await page.getByRole("button", { name: "宛先を保存する" }).click();
      await expect(page.locator(".adm-toasts").getByText("運営あての知らせの宛先を保存しました。")).toBeVisible();
      expect((await sql<{ admin_mail_to: string }>(`select admin_mail_to from public.site_settings where id`))[0].admin_mail_to).toBe(next);

      // 保存のあとの送り出しで、待たせていた分が新しい宛先へ届く（控え）
      await expect.poll(async () => (await adminMails(app.id)).map((m) => m.to_address), { timeout: 15_000 }).toEqual([next]);
    } finally {
      await closeKyc(app.id);
    }
  });
});
