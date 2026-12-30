"use server";
/* 出品の保存と、状態（公開・非公開・削除）の切り替え。
   書き込みは利用者の権限で行い、DB の RLS と listings_guard（状態の決まり・本人確認）でも止める。
   公開（published）にできるのは本人確認が済んだ出品者だけ（ここと DB の両方で確かめる）。
   「代理配送で送る」（anonymous_only）の商品は、本人の率と今の代理配送料で受け取り額が 0 円以上になる価格だけ（DB の trigger
   listings_proxy_price と同じく、新しく作るとき・価格か印を替えたときだけ見る。DB の pantia:proxy_price_low も文になる）。 */
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getMyProfile } from "@/components/mypage/data";
import { actionViewer, ActionError, runAction, type ActionResult, type Viewer } from "@/lib/auth";
import { throwDb } from "@/lib/db-errors";
import { feeRateFor } from "@/lib/fee-rate";
import {
  INCOMPLETE,
  ListingSchema,
  isComplete,
  listingRow,
  listingRowError,
  proxySaveError,
  type ParsedListing,
} from "@/lib/listing-input";
import { RULES, takeRateLimit } from "@/lib/rate-limit";
import { isUuid } from "@/lib/search";
import { getSettings } from "@/lib/settings";
import { actingSeller, assertActingKyc, type Acting } from "@/lib/shop";
import { characterHref } from "@/lib/operated-character";
import { SHOP_CAST_HOLD, SHOP_CAST_HOLD_TEXT } from "@/lib/shop-labels";
import { createClient } from "@/lib/supabase/server";

/* 入力の確かめ方と DB に渡す列は lib/listing-input.ts（キャラの出品と同じ物を使う） */
export type ListingInput = ParsedListing;

/** draft: 下書きで保存 / publish: 出品する（公開） / keep: 今の状態のまま内容だけ保存（編集のとき） */
const IntentSchema = z.enum(["draft", "publish", "keep"]);
export type ListingIntent = z.infer<typeof IntentSchema>;

function refreshPaths(id: string, who: Acting) {
  revalidatePath("/mypage");
  revalidatePath("/mypage/items");
  revalidatePath(`/items/${id}`);
  revalidatePath(`/listings/${id}/edit`);
  if (who.viaShop) revalidatePath(`/shop/casts/${who.sellerId}`, "layout");
  if (who.viaAdmin) revalidatePath(characterHref(who.sellerId), "layout");
}

/** だれとして出品を扱うか。管理者は、自分が購入者のアカウントでも運営のキャラとしては扱える（0043） */
async function sellerActing(actAs: unknown): Promise<{ v: Viewer; who: Acting }> {
  const v = await actionViewer();
  if (v.role !== "seller" && !(v.isAdmin && actAs)) throw new ActionError("出品は出品者のアカウントで行えます。");
  return { v, who: await actingSeller(v, actAs) };
}

/** 出品を保存する。listingId が null なら新しく作る（insert）、あれば自分の出品を書き換える（update）。
    actAs（キャラの id）を渡すと、店舗がそのキャラとして保存する（承認済みの自分の店のキャラだけ。lib/shop.ts と DB の acting_ids）。
    管理者なら、運営のキャラとして保存する（0043） */
export async function saveListing(
  listingId: string | null,
  input: ListingInput,
  intent: ListingIntent,
  actAs?: string | null,
): Promise<ActionResult<{ id: string; status: "draft" | "published" | "private" }>> {
  return runAction(async () => {
    const { v, who } = await sellerActing(actAs);
    if (listingId !== null && !isUuid(listingId)) throw new ActionError("出品が見つかりません。");
    const parsedIntent = IntentSchema.safeParse(intent);
    const parsed = ListingSchema.safeParse(input);
    if (!parsed.success || !parsedIntent.success) throw new ActionError("入力の内容を確かめてください。");
    const d = parsed.data;
    const how = parsedIntent.data;

    // 写真は本人のフォルダの物だけ・延長の日数・有料オプション
    const inputError = listingRowError(d, who.sellerId);
    if (inputError) throw new ActionError(inputError);

    const limit = await takeRateLimit([{ rule: RULES.listingUser, kind: "user", id: v.id }], { failClosed: true });
    if (!limit.ok) throw new ActionError(limit.message);

    const supabase = await createClient();

    let current: { id: string; status: string; price: number | null; anonymous_only: boolean } | null = null;
    if (listingId) {
      const { data, error } = await supabase
        .from("listings")
        .select("id, status, price, anonymous_only")
        .eq("id", listingId)
        .eq("seller_id", who.sellerId)
        .maybeSingle();
      throwDb(error);
      if (!data || data.status === "deleted") throw new ActionError("出品が見つかりません。");
      if (data.status === "hidden") throw new ActionError("運営により非公開になっている出品は編集できません。");
      if (data.status === "sold") throw new ActionError("売り切れの出品は編集できません。");
      current = data;
    }

    let status: "draft" | "published" | "private";
    if (how === "publish") {
      status = "published";
    } else if (how === "draft") {
      if (current && current.status !== "draft") throw new ActionError("一度出品した商品は、下書きに戻せません。");
      status = "draft";
    } else {
      if (!current) throw new ActionError("入力の内容を確かめてください。");
      status = current.status as "draft" | "published" | "private";
    }

    // 止め（第2段まで）: 店舗のキャラは公開にしない（DB の listings_shop_hold でも止める）
    if (status === "published" && current?.status !== "published" && who.viaShop && SHOP_CAST_HOLD) throw new ActionError(SHOP_CAST_HOLD_TEXT);
    if (status === "published" && current?.status !== "published") assertActingKyc(v, who);
    if (status !== "draft" && !isComplete(d)) throw new ActionError(INCOMPLETE);

    // 「代理配送で送る」: 受け取り額が 0 円を下回る価格は止める（DB の trigger と同じく、新しく作る・価格か印を替えたときだけ）。
    // 代理配送料を読めないときは、前の既定の額で確かめずに止める。値段と印を替えていなくても、公開の状態にする保存は止める
    // （画面と同じ部品 proxySaveError。6回目・7回目の再点検 P2）
    const proxyChanged = !current || d.price !== current.price || !current.anonymous_only;
    if (d.anonymous_only && (proxyChanged || status === "published")) {
      // 店舗がキャラとして出すときは、承認済みの店のキャラの率（店舗の率。DB の seller_fee_rate と同じ）
      const [settings, me] = await Promise.all([getSettings(), who.viaShop || who.viaAdmin ? null : getMyProfile()]);
      const proxyError = proxySaveError(d, {
        feeRate: who.viaShop ? settings.shopFeeRate : feeRateFor(who.viaAdmin ? who.characterIsShop : me?.is_shop, settings),
        proxyFee: settings.anonymousFee,
        changed: proxyChanged,
        publish: status === "published",
      });
      if (proxyError) throw new ActionError(proxyError);
    }

    // 列を1つずつ選んで渡す（受け取った object をそのまま DB に渡さない）
    const row = listingRow(d);

    let id: string;
    if (current) {
      const patch = how === "keep" ? row : { ...row, status };
      const { error } = await supabase.from("listings").update(patch).eq("id", current.id).eq("seller_id", who.sellerId);
      throwDb(error, "保存できませんでした。入力の内容を確かめてください。");
      id = current.id;
    } else {
      const { data, error } = await supabase
        .from("listings")
        // 代理（店舗・管理者）のときだけ出品者を送る（ふつうの出品は今までどおり DB の既定 auth.uid() に任せ、0037 の前でも通る）
        .insert({ ...row, status, ...(who.viaShop || who.viaAdmin ? { seller_id: who.sellerId } : {}) })
        .select("id")
        .single();
      throwDb(error, "保存できませんでした。入力の内容を確かめてください。");
      if (!data) throw new ActionError("保存できませんでした。");
      id = data.id;
    }

    refreshPaths(id, who);
    revalidatePath("/items");
    const message =
      how === "keep" ? "保存しました。" : status === "published" ? "出品しました。" : "下書きに保存しました。";
    return { ok: true, data: { id, status }, message };
  });
}

/** 自分の出品の状態を変える（公開・非公開・削除）。削除は status を deleted にする（取引の記録は注文の側に残る） */
export async function setListingStatus(
  listingId: string,
  next: "published" | "private" | "deleted",
  actAs?: string | null,
): Promise<ActionResult<{ status: string }>> {
  return runAction(async () => {
    const { v, who } = await sellerActing(actAs);
    if (!isUuid(listingId)) throw new ActionError("出品が見つかりません。");
    const parsed = z.enum(["published", "private", "deleted"]).safeParse(next);
    if (!parsed.success) throw new ActionError("入力の内容を確かめてください。");
    const to = parsed.data;
    if (to === "published" && who.viaShop && SHOP_CAST_HOLD) throw new ActionError(SHOP_CAST_HOLD_TEXT);
    if (to === "published") assertActingKyc(v, who);

    const limit = await takeRateLimit([{ rule: RULES.listingStatusUser, kind: "user", id: v.id }], { failClosed: true });
    if (!limit.ok) throw new ActionError(limit.message);

    const supabase = await createClient();
    const { data: cur, error: readError } = await supabase
      .from("listings")
      .select("id, status, title, description, category, worn_days, price, image_paths")
      .eq("id", listingId)
      .eq("seller_id", who.sellerId)
      .maybeSingle();
    throwDb(readError);
    if (!cur || cur.status === "deleted") throw new ActionError("出品が見つかりません。");
    if (cur.status === "hidden") throw new ActionError("運営により非公開になっている出品は変更できません。");
    if (cur.status === to) return { ok: true, data: { status: to } };

    if (to === "published") {
      if (cur.status !== "draft" && cur.status !== "private") throw new ActionError("今の状態では公開できません。");
      if (!isComplete(cur)) throw new ActionError(`${INCOMPLETE}編集の画面から入れてください。`);
    }
    if (to === "private" && cur.status !== "published") throw new ActionError("公開中の出品だけ非公開にできます。");

    // 削除は DB の関数で（本人にも deleted の行は見えないので、RLS 越しの update では通らない。支払い待ちの注文がある商品も断る）
    const { error } =
      to === "deleted"
        ? await supabase.rpc("delete_my_listing", { p_listing: cur.id })
        : await supabase.from("listings").update({ status: to }).eq("id", cur.id).eq("seller_id", who.sellerId);
    throwDb(error, "変更できませんでした。時間をおいて、もう一度お試しください。");

    refreshPaths(cur.id, who);
    revalidatePath("/items");
    const message = to === "published" ? "公開しました。" : to === "private" ? "非公開にしました。" : "削除しました。";
    return { ok: true, data: { status: to }, message };
  });
}
