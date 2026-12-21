"use server";
/* 管理画面: 運営あての知らせのメールの宛先（site_settings.admin_mail_to。0039）を変える。
   年齢確認の申請が届いた、などの知らせがこの宛先へ届く。空にすると送らずに待たせる（作って3日以内の分は、入れると送られる）。
   守りは lib/actions/admin.ts と同じ: actionAdminStrict（管理者＋二段階認証）と回数の上限で始め、値は zod で確かめ、
   p_admin には確かめた本人の id だけを入れる（DB も assert_admin と形を確かめ直す）。
   admin_update_settings（サイト設定の一括の保存）とは別の関数にしてある（ほかの設定の作り直しとぶつけないため）。 */
import { revalidatePath } from "next/cache";
import { ActionError, runAction, type ActionResult } from "@/lib/auth";
import { actionAdminStrict, adminLimit, adminThrowDb, ADMIN_RULES } from "@/lib/admin";
import { ADMIN_MAIL_TO_BAD, adminMailToInput } from "@/lib/admin-mail";
import { dbCode } from "@/lib/db-errors";
import { createServiceClient } from "@/lib/supabase/service";

export async function saveAdminMailTo(to: string): Promise<ActionResult> {
  // 成功したら、応答のあとにメールの送り出しが走る（runAction）。宛先を入れると、待たせていた3日以内の分がすぐ送られる
  return runAction(async () => {
    const v = await actionAdminStrict();
    await adminLimit(ADMIN_RULES.op, v.id);
    const parsed = adminMailToInput.safeParse(to);
    if (!parsed.success) throw new ActionError(ADMIN_MAIL_TO_BAD);
    const { error } = await createServiceClient().rpc("admin_set_admin_mail_to", { p_admin: v.id, p_to: parsed.data });
    if (error && dbCode(error) === "bad_request") throw new ActionError(ADMIN_MAIL_TO_BAD);
    adminThrowDb(error);
    revalidatePath("/admin", "layout");
    return {
      ok: true,
      message: parsed.data === "" ? "宛先を空にしました。届いた知らせは、宛先を入れるまで送らずに待たせます。" : "運営あての知らせの宛先を保存しました。",
    };
  });
}
