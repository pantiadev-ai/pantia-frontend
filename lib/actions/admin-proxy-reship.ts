"use server";
/* 管理画面: 代理配送の到着・再発送・再発送の宛先（DB の admin_proxy_arrived／admin_proxy_reship／admin_proxy_address・0036）。
   守りは lib/actions/admin.ts と同じ: actionAdminStrict（管理者＋二段階認証）と回数の上限で始め、入力は zod で確かめ、
   p_admin には確かめた本人の id だけを入れる（DB も assert_admin で確かめ直す）。
   再発送は購入者にお知らせを出すので、応答のあとにメールを送る（runAction の既定）。到着と宛先はお知らせを作らない。 */
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { ActionError, runAction, type ActionResult } from "@/lib/auth";
import { actionAdminStrict, adminLimit, adminThrowDb, ADMIN_RULES } from "@/lib/admin";
import { dbCode, type DbError } from "@/lib/db-errors";
import {
  isProxyCarrier,
  normalizeProxyNote,
  normalizeTracking,
  parseProxyAddress,
  proxyNoteError,
  proxyOrderNos,
  proxyReshipError,
  TRACKING_RE,
  type ProxyAddress,
} from "@/lib/proxy-reship";
import { isUuid } from "@/lib/search";
import { createServiceClient } from "@/lib/supabase/service";

const Id = z.string().refine((s) => isUuid(s), "対象が見つかりません。画面を読み込み直してください。");

async function begin() {
  const v = await actionAdminStrict();
  await adminLimit(ADMIN_RULES.op, v.id);
  return v;
}

function orderId(v: string): string {
  const r = Id.safeParse(v);
  if (!r.success) throw new ActionError(r.error.issues[0]?.message ?? "対象が見つかりません。");
  return r.data;
}

/** DB が断った理由を、この画面の言い方で返す。知らない物は管理画面の共通の文へ */
function throwProxy(error: DbError): void {
  if (!error) return;
  const why = proxyReshipError(dbCode(error));
  if (why) throw new ActionError(why);
  adminThrowDb(error);
}

function refresh(id: string) {
  revalidatePath("/admin", "layout");
  revalidatePath(`/orders/${id}`);
}

/** 到着を登録する（照合のメモは任意）。同じ箱で同じ荷物（追跡番号が同じ）の発送済みの注文をまとめて */
export async function proxyArrived(id: string, note: string): Promise<ActionResult> {
  return runAction(
    async () => {
      const v = await begin();
      const order = orderId(id);
      const memo = normalizeProxyNote(typeof note === "string" ? note : "");
      const bad = proxyNoteError(memo);
      if (bad) throw new ActionError(bad);
      const { data, error } = await createServiceClient().rpc("admin_proxy_arrived", { p_admin: v.id, p_order: order, p_note: memo });
      throwProxy(error);
      refresh(order);
      return { ok: true, message: `${proxyOrderNos(data)} の到着を登録しました。購入者へ送ったら「発送を完了」を押してください。` };
    },
    { mail: false },
  );
}

/** 再発送を登録する（配送会社・追跡番号）。購入者に追跡番号つきのお知らせ、出品者に終わったことだけのお知らせが届く（0047） */
export async function proxyReship(id: string, carrier: string, tracking: string): Promise<ActionResult> {
  return runAction(async () => {
    const v = await begin();
    const order = orderId(id);
    if (typeof carrier !== "string" || !isProxyCarrier(carrier)) throw new ActionError("配送会社を選んでください。");
    const no = normalizeTracking(typeof tracking === "string" ? tracking : "");
    if (!TRACKING_RE.test(no)) throw new ActionError("追跡番号の形を確かめてください（英数字とハイフン4〜30字）。");
    const { data, error } = await createServiceClient().rpc("admin_proxy_reship", {
      p_admin: v.id,
      p_order: order,
      p_carrier: carrier,
      p_tracking: no,
    });
    throwProxy(error);
    refresh(order);
    return { ok: true, message: `${proxyOrderNos(data)} の代理配送を完了しました。購入者と出品者に知らせました（追跡番号は購入者だけ）。` };
  });
}

/** 再発送の宛先を見る（代理配送の注文・出品者が発送済みの間だけ）。見るたびに order.proxy_address_view が記録に残る */
export async function viewProxyAddress(id: string): Promise<ActionResult<ProxyAddress | null>> {
  return runAction(
    async () => {
      const v = await begin();
      const order = orderId(id);
      const { data, error } = await createServiceClient().rpc("admin_proxy_address", { p_admin: v.id, p_order: order });
      throwProxy(error);
      return { ok: true, data: parseProxyAddress(data) };
    },
    { mail: false },
  );
}
