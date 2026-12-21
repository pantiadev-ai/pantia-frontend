/* 運営あての知らせのメールを送る（0039 の claim_admin_mail_batch で拾った分だけ）。lib/mail-dispatch.ts の flushMail の最後で呼ぶ。
   ・宛先は DB が決める（site_settings.admin_mail_to）。空のあいだは DB が拾わずに待たせる（作って3日以内の分は、入れると送られる）。
   ・DB は同じ種類を1時間に1回分しか拾わない。拾った分は種類ごとに1通にまとめて送る（1回の実行で拾うのも1回だけ）。
   ・送った控えは sendMail が mail_outbox に残す（kind は admin.<種類>。MAIL_MODE=mock なら送らずに控えだけ）。
   ・失敗しても呼び手は止めない。送れなかった分は mail_outbox に理由が残る（送り直さない。お知らせのメールと同じ）。
   ・メールの設定がおかしいかどうかは flushMail が先に見る（おかしいあいだはここまで来ない）。 */
import "server-only";
import { sendMail } from "@/lib/adapters/mail";
import { composeAdminMail, groupAdminMail } from "@/lib/admin-mail";
import type { createServiceClient } from "@/lib/supabase/service";

/** 1回で拾う上限（同じ種類の残りは、1時間後の1通にまとめる） */
const BATCH = 50;

export async function flushAdminMail(db: ReturnType<typeof createServiceClient>, siteUrl: string): Promise<{ sent: number; failed: number }> {
  let sent = 0;
  let failed = 0;
  const { data, error } = await db.rpc("claim_admin_mail_batch", { p_limit: BATCH });
  if (error) {
    console.error("[mail] 運営あての知らせを拾えませんでした", error.message);
    return { sent, failed };
  }
  for (const group of groupAdminMail(data ?? [])) {
    const head = group[0];
    const { subject, text } = composeAdminMail(group, siteUrl);
    try {
      const r = await sendMail({ to: head.to_address, subject, text, userId: null, kind: `admin.${head.kind}` });
      if (r.sent) sent++;
      else failed++;
    } catch (e) {
      failed++;
      console.error("[mail] 運営あての知らせを送れませんでした", e instanceof Error ? e.message : e);
    }
  }
  return { sent, failed };
}
