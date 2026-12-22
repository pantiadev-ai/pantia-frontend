"use server";
/* 店舗がキャラとしてつぶやく・消す（店舗プラン・0037）。
   形は F（0038）の投稿欄の送り先 PostComposerApi に合わせた（create(input, actAs)）。F が main に入ったら、
   components/shop/shop-post-api.ts を作って PostComposer の api に渡し、動画（prepareVideo・finalizeVideo）を足す。
   本文と画像の確かめも、そのとき lib/post-input.ts（F）の cleanBody・cleanImages・cleanVideo に替える。

   ▼守り
   ・actAs（キャラの id）は actingSeller が DB（shop_cast_profile）に「承認済みの自分の店のキャラか」を確かめる
   ・書き込みはログイン中の店舗の権限で行う。RLS（posts_insert_own・posts_delete_own）が acting_ids で通し、
     本人確認（キャラは店舗の確認の記録）・紐づける商品がそのキャラの物かも RLS が確かめ直す
   ・誰がどのキャラで書いたかは、DB の trigger（shop_act_log）が監査ログ shop.post_insert・shop.post_delete に残す */
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { actionViewer, ActionError, runAction, type ActionResult } from "@/lib/auth";
import { throwDb } from "@/lib/db-errors";
import { RULES, takeRateLimit } from "@/lib/rate-limit";
import { isUuid } from "@/lib/search";
import { actingSeller, assertActingKyc } from "@/lib/shop";
import { SHOP_CAST_HOLD, SHOP_CAST_POST_HOLD_TEXT } from "@/lib/shop-labels";
import { removeImages } from "@/lib/storage-server";
import { createClient } from "@/lib/supabase/server";

/** DB の上限と同じ（posts.body は140字・画像は4枚。lib/actions/posts.ts と同じ） */
const POST_MAX = 140;
const IMAGE_MAX = 4;
const LINKABLE = ["published", "private", "sold"];
const HELD_POST = "投稿を受け付けました。確認のあと公開されます。";

const schema = z
  .object({
    body: z.string().max(4000),
    imagePaths: z.array(z.string().max(120)).max(IMAGE_MAX * 2),
    listingId: z.string().max(64).nullable(),
  })
  .strict();

function cleanBody(raw: string): string {
  const body = raw.replace(/\r\n?/g, "\n").replace(/\t/g, " ").trim();
  if (!body) throw new ActionError("本文を入力してください。");
  if (/[\u0000-\u0009\u000b-\u001f\u007f]/.test(body)) throw new ActionError("使えない文字が含まれています。");
  if (Array.from(body).length > POST_MAX) throw new ActionError(`本文は${POST_MAX}字までです。`);
  return body;
}

/** 画像のパス。キャラのフォルダに上げた物（<キャラの id>/<uuid>.webp）だけ */
function cleanImages(paths: string[], ownerId: string): string[] {
  const re = new RegExp(`^${ownerId}/[0-9a-f-]{36}\\.webp$`);
  const out = Array.from(new Set(paths));
  if (out.length > IMAGE_MAX) throw new ActionError(`画像は${IMAGE_MAX}枚までです。`);
  if (out.some((p) => !re.test(p))) throw new ActionError("画像をもう一度選び直してください。");
  return out;
}

async function limit(id: string) {
  // キャラごとに数える（ふつうの出品者1人と同じ枠）
  const d = await takeRateLimit([{ rule: RULES.postUser, kind: "user", id }], { failClosed: true });
  if (!d.ok) throw new ActionError(d.message);
}

function refresh(castId: string, postId?: string) {
  revalidatePath("/tweets");
  revalidatePath("/timeline");
  revalidatePath(`/shop/casts/${castId}`);
  revalidatePath(`/sellers/${castId}`);
  if (postId) revalidatePath(`/tweets/${postId}`);
}

/** キャラとしてつぶやく。actAs は必須（本人としてつぶやくときは lib/actions/posts.ts の createPost） */
export async function createCastPost(input: unknown, actAs?: string): Promise<ActionResult<{ id: string; held: boolean }>> {
  return runAction(async () => {
    const v = await actionViewer();
    if (!actAs) throw new ActionError("キャラを選んでください。");
    const who = await actingSeller(v, actAs);
    // 止め（第2段まで）: 店舗のキャラはつぶやかない（DB の posts_shop_hold でも止める）
    if (SHOP_CAST_HOLD) throw new ActionError(SHOP_CAST_POST_HOLD_TEXT);
    assertActingKyc(v, who);
    const parsed = schema.safeParse(input);
    if (!parsed.success) throw new ActionError("入力の形が違います。");
    const body = cleanBody(parsed.data.body);
    const imagePaths = cleanImages(parsed.data.imagePaths, who.sellerId);
    await limit(who.sellerId);

    const supabase = await createClient();
    let listingId: string | null = null;
    if (parsed.data.listingId !== null) {
      if (!isUuid(parsed.data.listingId)) throw new ActionError("紐づける商品が見つかりません。");
      const { data: l, error: le } = await supabase
        .from("listings")
        .select("id")
        .eq("id", parsed.data.listingId)
        .eq("seller_id", who.sellerId)
        .in("status", LINKABLE)
        .maybeSingle();
      throwDb(le);
      if (!l) throw new ActionError("紐づける商品が見つかりません。");
      listingId = l.id;
    }
    const { data, error } = await supabase
      .from("posts")
      .insert({ author_id: who.sellerId, body, image_paths: imagePaths, listing_id: listingId })
      .select("id, status")
      .single();
    throwDb(error, "つぶやけませんでした。時間をおいて、もう一度お試しください。");
    if (!data) throw new ActionError("つぶやけませんでした。時間をおいて、もう一度お試しください。");
    refresh(who.sellerId, data.id);
    const held = data.status === "held";
    return { ok: true, data: { id: data.id, held }, message: held ? HELD_POST : "つぶやきました。" };
  });
}

/** キャラのつぶやきを消す。使われなくなった画像も置き場から消す（そのキャラのほかの投稿が使っている物は残す） */
export async function deleteCastPost(postId: unknown, actAs?: string): Promise<ActionResult> {
  return runAction(async () => {
    const v = await actionViewer();
    if (!actAs) throw new ActionError("キャラを選んでください。");
    if (!isUuid(postId)) throw new ActionError("見つかりませんでした。");
    const who = await actingSeller(v, actAs);
    const d = await takeRateLimit([{ rule: RULES.reactUser, kind: "user", id: v.id }], { failClosed: true });
    if (!d.ok) throw new ActionError(d.message);
    const supabase = await createClient();
    const { data, error } = await supabase.from("posts").delete().eq("id", postId).eq("author_id", who.sellerId).select("id, image_paths");
    throwDb(error, "削除できませんでした。時間をおいて、もう一度お試しください。");
    const row = data?.[0];
    if (!row) throw new ActionError("見つかりませんでした。");

    const mine = row.image_paths.filter((p) => p.startsWith(`${who.sellerId}/`));
    if (mine.length > 0) {
      const { data: still, error: se } = await supabase.from("posts").select("image_paths").eq("author_id", who.sellerId).overlaps("image_paths", mine);
      if (!se) {
        const used = new Set((still ?? []).flatMap((r) => r.image_paths));
        const drop = mine.filter((p) => !used.has(p));
        if (drop.length > 0) {
          const r = await removeImages("post-images", drop);
          if (r.error) console.error("[shop] 画像を消せませんでした", r.error);
        }
      }
    }
    refresh(who.sellerId, postId);
    return { ok: true, message: "削除しました。" };
  });
}
