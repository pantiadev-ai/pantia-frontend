"use server";
/* 注文を進める（出品者: 準備→発送・取り消し／購入者: 受け取り→レビュー）。
   本人か・今の状態で進めてよいかは DB の関数が確かめる（利用者の権限で呼ぶ）。ここはログイン・入力・回数を見る。
   出品者が取り消したら、その場で返金にかける。決済会社の不調で返せなければ cron（retry-refunds）がやり直す。 */
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { refundOrder } from "@/lib/adapters/payment";
import { actionViewer, ActionError, runAction, type ActionResult } from "@/lib/auth";
import { dbCode, dbMessage, throwDb } from "@/lib/db-errors";
import { parseCancelShown, type CancelShown } from "@/lib/shipping";
import { CARRIERS } from "@/lib/labels";
import { RULES, takeRateLimit } from "@/lib/rate-limit";
import { isUuid } from "@/lib/search";
import { createClient } from "@/lib/supabase/server";

function checkedId(orderId: unknown): string {
  if (!isUuid(orderId)) throw new ActionError("注文が見つかりません。");
  return orderId;
}

function refresh(orderId: string) {
  revalidatePath(`/orders/${orderId}`);
  revalidatePath("/orders");
  revalidatePath("/mypage/sales");
}

/** 出品者: 発送の準備に入る。wholeBox なら同じ箱（同じ購入・同じ出品者・同じ代理配送か）の注文もまとめて（0030） */
export async function prepareOrder(orderId: string, wholeBox = false): Promise<ActionResult> {
  return runAction(async () => {
    await actionViewer();
    const id = checkedId(orderId);
    const supabase = await createClient();
    if (wholeBox === true) {
      const { data, error } = await supabase.rpc("prepare_shipment", { p_order: id });
      throwDb(error);
      refresh(id);
      return { ok: true, message: `同じ箱の注文（${data ?? 1}件）を発送準備中にしました。` };
    }
    const { error } = await supabase.rpc("prepare_order", { p_order: id });
    throwDb(error);
    refresh(id);
    return { ok: true, message: "発送準備中にしました。" };
  });
}

const Ship = z.object({
  carrier: z.enum(CARRIERS.map((c) => c.value) as [string, ...string[]]),
  tracking: z
    .string()
    .transform((s) => s.normalize("NFKC").toUpperCase().replace(/\s+/g, ""))
    .pipe(z.string().regex(/^([0-9A-Z-]{4,30})?$/)),
});

/** 出品者: 発送した（運送会社と追跡番号）。wholeBox なら同じ箱の注文もまとめて（追跡番号は1つ。0030）。
    追跡番号の空を許すのは、店舗が自分の店のキャストの注文を発送するときだけ（決めるのは DB の ship_order。ほかは bad_tracking で断る。0046） */
export async function shipOrder(orderId: string, carrier: string, tracking: string, wholeBox = false): Promise<ActionResult> {
  return runAction(async () => {
    await actionViewer();
    const id = checkedId(orderId);
    const parsed = Ship.safeParse({ carrier, tracking });
    if (!parsed.success) throw new ActionError("運送会社と追跡番号を確かめてください（英数字とハイフン4〜30字）。");
    const args = { p_order: id, p_carrier: parsed.data.carrier, p_tracking: parsed.data.tracking };
    const supabase = await createClient();
    if (wholeBox === true) {
      const { data, error } = await supabase.rpc("ship_shipment", args);
      throwDb(error);
      refresh(id);
      return { ok: true, message: `同じ箱の注文（${data ?? 1}件）を発送済みにしました。購入者にお知らせしました。` };
    }
    const { error } = await supabase.rpc("ship_order", args);
    throwDb(error);
    refresh(id);
    return { ok: true, message: "発送済みにしました。購入者にお知らせしました。" };
  });
}

/** 出品者: 画像・動画を取引のメッセージで送った（発送の代わり。画像・動画の注文だけ。0042） */
export async function deliverMediaOrder(orderId: string): Promise<ActionResult> {
  return runAction(async () => {
    await actionViewer();
    const id = checkedId(orderId);
    const { error } = await (await createClient()).rpc("deliver_media_order", { p_order: id });
    throwDb(error);
    refresh(id);
    return { ok: true, message: "画像・動画を送ったことを、購入者にお知らせしました。" };
  });
}

/** 購入者: 受け取った（取引完了。出品者の売上が残高に入る） */
export async function completeOrder(orderId: string): Promise<ActionResult> {
  return runAction(async () => {
    await actionViewer();
    const id = checkedId(orderId);
    const { error } = await (await createClient()).rpc("complete_order", { p_order: id });
    throwDb(error);
    refresh(id);
    return { ok: true, message: "受け取りを連絡しました。よろしければレビューをお願いします。" };
  });
}

/** 取り消しで動く額が、確かめたときから変わったときの結果（DB が返した今の額。画面はこれを見せて、もう一度押してもらう） */
export type SellerCancelResult = ActionResult | { ok: false; error: string; changed: CancelShown };

/** 出品者: 発送の前に取り消す（その注文の代金を返金。送料・代理配送料・出品者の負担は、同じ箱の取引中の注文があればそちらへ移る。0032・0033・0035）。
    shown は確認で見せた額（lib/shipping.ts の CancelShown）。DB は実際に動く額と照らし、違えば止めて今の額を返す（4回目の再点検 P1） */
export async function sellerCancelOrder(orderId: string, reason: string, shown: CancelShown): Promise<SellerCancelResult> {
  return runAction<undefined>(async () => {
    await actionViewer();
    const id = checkedId(orderId);
    const r = String(reason ?? "").trim();
    if (r.length < 1 || r.length > 200) throw new ActionError("取り消しの理由を200字以内で入力してください。");
    const seen = parseCancelShown(shown);
    if (!seen) throw new ActionError("取り消しの額を確かめられませんでした。ページを読み直してから取り消してください。");
    const { error } = await (await createClient()).rpc("seller_cancel_order_shown", { p_order: id, p_reason: r, p_shown: seen });
    if (dbCode(error) === "cancel_changed") {
      let now: CancelShown | null = null;
      try {
        now = parseCancelShown(JSON.parse(error?.details ?? ""));
      } catch {
        now = null;
      }
      refresh(id);
      // 今の額を読めなければ、ページを読み直してもらう（画面は読み直したときの額で確かめ直す）
      if (!now) throw new ActionError(dbMessage(error));
      const changed = { ok: false as const, error: dbMessage(error), changed: now };
      return changed;
    }
    throwDb(error);
    const refund = await refundOrder(id);
    refresh(id);
    if (!refund.ok && refund.manual) {
      return { ok: true, message: "注文を取り消しました。銀行振込の注文なので、運営が購入者へ返金の振込をします。" };
    }
    if (!refund.ok) {
      console.error("[orders] 取り消しのあとの返金に失敗（cron でやり直し）", id, refund.error);
      return { ok: true, message: "注文を取り消しました。返金の手続きは自動でやり直します。" };
    }
    return { ok: true, message: "注文を取り消し、購入者へ返金しました。" };
  });
}

/** 購入者: 取引完了のあとにレビューを書く */
export async function postReview(orderId: string, rating: number, body: string): Promise<ActionResult> {
  return runAction(async () => {
    const v = await actionViewer();
    const id = checkedId(orderId);
    if (!Number.isInteger(rating) || rating < 1 || rating > 5) throw new ActionError("評価を1〜5で選んでください。");
    const text = String(body ?? "").trim();
    if (text.length > 500) throw new ActionError("レビューは500字以内で書いてください。");
    const limit = await takeRateLimit([{ rule: RULES.commentUser, kind: "user", id: v.id }], { failClosed: true });
    if (!limit.ok) throw new ActionError(limit.message);
    const { error } = await (await createClient()).rpc("post_review", { p_order: id, p_rating: rating, p_body: text });
    throwDb(error);
    refresh(id);
    return { ok: true, message: "レビューを投稿しました。" };
  });
}
