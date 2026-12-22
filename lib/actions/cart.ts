"use server";
/* カート。中身は利用者の権限（RLS）で書く。オプションの組み合わせは DB の見積もり（quote_listing）で先に確かめる。
   値段はここでは持たない。買うときに create_checkout がその時の値段で計算し直す。 */
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { actionViewer, ActionError, runAction, type ActionResult } from "@/lib/auth";
import { rewriteCartRow } from "@/lib/cart-rewrite";
import { cartProxyChoice } from "@/lib/checkout-input";
import { throwDb } from "@/lib/db-errors";
import { RULES, takeRateLimit } from "@/lib/rate-limit";
import { PAID_OPTION_ID, PAID_OPTION_MAX } from "@/lib/paid-options";
import { PROXY_NET_TEXT, PROXY_UNSET_TEXT, type ShownProxy } from "@/lib/shipping";
import { isUuid } from "@/lib/search";
import { createClient } from "@/lib/supabase/server";

const Options = z
  .object({
    worn_days: z.number().int().min(1).max(30).optional(),
    photo: z.boolean().optional(),
    letter: z.boolean().optional(),
    anonymous: z.boolean().optional(),
    video: z.boolean().optional(),
    // 出品者が決めた有料オプションの id（出品に無い id は DB が bad_options で断る）
    extras: z
      .array(z.string().regex(PAID_OPTION_ID))
      .max(PAID_OPTION_MAX)
      .refine((a) => new Set(a).size === a.length)
      .optional(),
  })
  .strict();

export type CartOptions = z.infer<typeof Options>;

async function checkedOptions(listingId: unknown, options: unknown, shownSellerProxy = false) {
  if (!isUuid(listingId)) throw new ActionError("商品が見つかりません。");
  const parsed = Options.safeParse(options ?? {});
  if (!parsed.success) throw new ActionError("選んだオプションの組み合わせは使えません。");
  const supabase = await createClient();
  // 見えない出品・使えないオプションはここで止まる（pantia:unavailable / bad_options）
  const { data, error } = await supabase.rpc("quote_listing", { p_listing: listingId, p_opts: parsed.data });
  throwDb(error);
  // 商品ページで「出品者の負担の代理配送」と見せた物を、出品者が指定を外したあとに入れようとした。黙って直接配送や購入者の負担に
  // せず、選び直してもらう（2回目の再点検 P2）
  const by = data && typeof data === "object" && !Array.isArray(data) ? (data as { anonymous_by?: unknown }).anonymous_by : null;
  if (shownSellerProxy && by !== "seller") throw new ActionError(PROXY_UNSET_TEXT);
  // 「代理配送で送る」の出品で、今の率と代理配送料では出品者の入金額が 0 円を下回る（買えない物をカートに入れない。6回目の再点検 P2）
  const proxyOk = data && typeof data === "object" && !Array.isArray(data) ? (data as { proxy_ok?: unknown }).proxy_ok : undefined;
  if (proxyOk === false) throw new ActionError(PROXY_NET_TEXT);
  // 見せた区分をカートの行に残す（購入の画面で今の区分と違えば、選び直してもらう。3回目の再点検 P1）
  const shown: ShownProxy = shownSellerProxy ? "seller" : parsed.data.anonymous ? "buyer" : "none";
  return { supabase, id: listingId, options: parsed.data, shown };
}

async function limitCart(userId: string) {
  const limit = await takeRateLimit([{ rule: RULES.cartUser, kind: "user", id: userId }], { failClosed: true });
  if (!limit.ok) throw new ActionError(limit.message);
}

/** カートに入れる（すでに入っていればオプションを置き換える）。shownSellerProxy は、商品ページで「代理配送で届きます
    （費用は出品者の負担）」と見せていたか。見せていたのに出品者が指定を外していれば、PROXY_UNSET_TEXT で断る */
export async function addToCart(listingId: string, options: CartOptions, shownSellerProxy = false): Promise<ActionResult> {
  return runAction(async () => {
    const v = await actionViewer();
    if (v.role !== "buyer") throw new ActionError("購入は購入者のアカウントで行えます。");
    await limitCart(v.id);
    const { supabase, id, options: opts, shown } = await checkedOptions(listingId, options, shownSellerProxy === true);
    const { error } = await supabase.from("cart_items").insert({ listing_id: id, options: opts, shown_proxy: shown });
    if (error?.code === "23505") {
      const { error: e2 } = await supabase
        .from("cart_items")
        .update({ options: opts, shown_proxy: shown })
        .eq("user_id", v.id)
        .eq("listing_id", id);
      throwDb(e2);
    } else {
      throwDb(error, "カートに入れられませんでした。");
    }
    revalidatePath("/cart");
    return { ok: true, message: "カートに入れました。" };
  });
}

export async function updateCartOptions(listingId: string, options: CartOptions): Promise<ActionResult> {
  return runAction(async () => {
    const v = await actionViewer();
    await limitCart(v.id);
    const { supabase, id, options: opts } = await checkedOptions(listingId, options);
    const { error } = await supabase.from("cart_items").update({ options: opts }).eq("user_id", v.id).eq("listing_id", id);
    throwDb(error);
    revalidatePath("/cart");
    return { ok: true };
  });
}

/** カートで配送を選び直す（出品者が「代理配送で送る」を外した物。proxy = 代理配送にする＝購入者の負担）。
    ほかのオプションはそのままにして、代理配送の印と見せた区分だけを替える。書き戻すのは、読んだときのオプションのままの行だけ
    （別のタブで替えた有料のオプションを消さない。行が消えた・替わったときは断る。5回目の再点検 P2） */
export async function rechooseCartProxy(listingId: string, proxy: boolean): Promise<ActionResult> {
  return runAction(async () => {
    // 画面からの値は確かめる（文字の "false"・null・無しで、カートを変えない。4回目の再点検 P2）
    const choice = cartProxyChoice(proxy);
    if (choice === null) throw new ActionError("配送の選び方が正しくありません。カートを読み直してから選んでください。");
    const v = await actionViewer();
    if (v.role !== "buyer") throw new ActionError("購入は購入者のアカウントで行えます。");
    await limitCart(v.id);
    if (!isUuid(listingId)) throw new ActionError("商品が見つかりません。");
    const supabase = await createClient();
    const { data: row, error: readErr } = await supabase
      .from("cart_items")
      .select("options")
      .eq("user_id", v.id)
      .eq("listing_id", listingId)
      .maybeSingle();
    throwDb(readErr);
    if (!row) throw new ActionError("カートの中身が変わりました。カートを確かめてください。");
    const base = row.options && typeof row.options === "object" && !Array.isArray(row.options) ? { ...row.options } : {};
    delete (base as Record<string, unknown>).anonymous;
    const { options: opts, shown } = await checkedOptions(listingId, choice ? { ...base, anonymous: true } : base);
    const { error, changed } = await rewriteCartRow(supabase, v.id, listingId, row.options, { options: opts, shown_proxy: shown });
    throwDb(error);
    revalidatePath("/cart");
    if (changed) throw new ActionError("カートの中身が変わりました。カートを確かめてから、もう一度選んでください。");
    return { ok: true };
  });
}

export async function removeFromCart(listingId: string): Promise<ActionResult> {
  return runAction(async () => {
    const v = await actionViewer();
    if (!isUuid(listingId)) throw new ActionError("商品が見つかりません。");
    const supabase = await createClient();
    const { error } = await supabase.from("cart_items").delete().eq("user_id", v.id).eq("listing_id", listingId);
    throwDb(error);
    revalidatePath("/cart");
    return { ok: true };
  });
}
