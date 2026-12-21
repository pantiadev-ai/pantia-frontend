/* 運営あての知らせのメールを送る（0039 の claim_admin_mail_batch で拾った分だけ）。lib/mail-dispatch.ts の flushMail の最後で呼ぶ。
   ・宛先は DB が決める（site_settings.admin_mail_to）。空のあいだは DB が拾わずに待たせる（作って3日以内の分は、入れると送られる）。
   ・送った控えは sendMail が mail_outbox に残す（kind は admin.<種類>。MAIL_MODE=mock なら送らずに控えだけ）。
   ・失敗しても呼び手は止めない。送れなかった分は mail_outbox に理由が残る（送り直さない）。
   ・メールの設定がおかしいかどうかは flushMail が先に見る（おかしいあいだはここまで来ない）。 */
import "server-only";
import { sendMail } from "@/lib/adapters/mail";
import { composeAdminMail } from "@/lib/admin-mail";
import type { createServiceClient } from "@/lib/supabase/service";

const BATCH = 20;
/** 1回で拾う回数の上限（20件×3回）。残りは次に呼ばれたときに送る */
const MAX_ROUNDS = 3;

export async function flushAdminMail(db: ReturnType<typeof createServiceClient>, siteUrl: string): Promise<{ sent: number; failed: number }> {
  let sent = 0;
  let failed = 0;
  for (let round = 0; round < MAX_ROUNDS; round++) {
    const { data, error } = await db.rpc("claim_admin_mail_batch", { p_limit: BATCH });
    if (error) {
      console.error("[mail] 運営あての知らせを拾えませんでした", error.message);
      break;
    }
    const rows = data ?? [];
    for (const row of rows) {
      const { subject, text } = composeAdminMail(row, siteUrl);
      try {
        const r = await sendMail({ to: row.to_address, subject, text, userId: null, kind: `admin.${row.kind}` });
        if (r.sent) sent++;
        else failed++;
      } catch (e) {
        failed++;
        console.error("[mail] 運営あての知らせを送れませんでした", e instanceof Error ? e.message : e);
      }
    }
    if (rows.length < BATCH) break;
  }
  return { sent, failed };
}
