"use server";
/* 管理画面: テスト取引として戻す（DB の admin_revert_test_order・0029）。リリースまでの道具。
   注文の取り消し・売上と販売数の戻し・商品を公開に戻す、を DB の関数1回で行う。お知らせ・メール・返金はしない。
   守りは lib/actions/admin.ts と同じ: actionAdminStrict（管理者＋二段階認証）と回数の上限で始め、id は zod で確かめ、
   p_admin には確かめた本人の id だけを入れる（DB も assert_admin で確かめ直す）。 */
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { ActionError, runAction, type ActionResult } from "@/lib/auth";
import { actionAdminStrict, adminLimit, adminThrowDb, ADMIN_RULES } from "@/lib/admin";
import { dbCode } from "@/lib/db-errors";
import { isUuid } from "@/lib/search";
import { createServiceClient } from "@/lib/supabase/service";
import { testRevertDone, testRevertError } from "@/lib/test-revert";

const Id = z.string().refine((s) => isUuid(s), "対象が見つかりません。画面を読み込み直してください。");

export async function revertTestOrder(orderId: string): Promise<ActionResult> {
  // お知らせを作らないので、応答のあとのメールの送り出しも呼ばない
  return runAction(
    async () => {
      const v = await actionAdminStrict();
      await adminLimit(ADMIN_RULES.op, v.id);
      const id = Id.safeParse(orderId);
      if (!id.success) throw new ActionError(id.error.issues[0]?.message ?? "対象が見つかりません。");
      const { data, error } = await createServiceClient().rpc("admin_revert_test_order", { p_admin: v.id, p_order: id.data });
      const why = error ? testRevertError(dbCode(error)) : null;
      if (why) throw new ActionError(why);
      adminThrowDb(error);
      revalidatePath("/admin", "layout");
      return { ok: true, message: testRevertDone(data) };
    },
    { mail: false },
  );
}
