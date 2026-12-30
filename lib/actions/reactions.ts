"use server";
/* 通知（フォロー・いいね・お気に入り。0045）の既読。/reactions は利用者の権限で DB の関数を呼び（本人と自分の店のキャストだけ。own_ids）、
   /admin/reactions は二段階認証まで済んだ管理者だけ（運営のキャラの分だけ。DB の admin_reactions_mark_read でも確かめる）。
   開いた画面の未読の印はその場に残すので、ここでは画面を読み直さない */
import { z } from "zod";
import { actionViewer, ActionError, runAction, type ActionResult } from "@/lib/auth";
import { actionAdminStrict, ADMIN_RULES, adminLimit, adminThrowDb } from "@/lib/admin";
import { throwDb } from "@/lib/db-errors";
import { RULES, takeRateLimit } from "@/lib/rate-limit";
import { isUuid } from "@/lib/search";
import { createClient } from "@/lib/supabase/server";
import { createServiceClient } from "@/lib/supabase/service";

const Input = z.object({
  /** だれあてに絞って開いたか（絞っていなければ null） */
  owner: z.string().refine(isUuid).nullable(),
  /** 画面のいちばん新しい行の時刻。それより後に届いた分は未読のまま残す */
  before: z.string().max(40).refine((s) => !Number.isNaN(Date.parse(s))),
});

function parse(input: unknown): z.infer<typeof Input> {
  const parsed = Input.safeParse(input);
  if (!parsed.success) throw new ActionError("通知が見つかりません。");
  return parsed.data;
}

export async function markReactionsRead(input: unknown): Promise<ActionResult> {
  return runAction(async () => {
    const v = await actionViewer();
    const { owner, before } = parse(input);
    const limit = await takeRateLimit([{ rule: RULES.reactUser, kind: "user", id: v.id }], { failClosed: true });
    if (!limit.ok) throw new ActionError(limit.message);
    const supabase = await createClient();
    const { error } = await supabase.rpc("my_reactions_mark_read", { p_owner: owner, p_before: before });
    throwDb(error);
    return { ok: true };
  });
}

export async function adminMarkReactionsRead(input: unknown): Promise<ActionResult> {
  return runAction(async () => {
    const v = await actionAdminStrict();
    const { owner, before } = parse(input);
    await adminLimit(ADMIN_RULES.op, v.id);
    const { error } = await createServiceClient().rpc("admin_reactions_mark_read", { p_admin: v.id, p_owner: owner, p_before: before });
    adminThrowDb(error);
    return { ok: true };
  });
}
