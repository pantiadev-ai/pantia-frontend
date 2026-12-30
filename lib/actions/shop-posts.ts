"use server";
/* 店舗がキャラとしてつぶやく・消す（店舗プラン・0037。動画は 0040 の第2段で足した）。
   投稿欄は F（0038）の PostComposer に、送り先 components/shop/shop-post-api.ts（SHOP_POST_API）を渡して使う。
   本文・画像・動画の確かめは、出品者本人・管理画面のキャラと同じ lib/post-input.ts（cleanPostBody・cleanImages・cleanVideo）。
   動画の上げと確かめは lib/post-video-server.ts（置き場はキャラのフォルダ <キャラの id>/ だけ）。

   ▼守り
   ・actAs（キャラの id）は actingSeller が DB（shop_cast_profile）に「承認済みの自分の店のキャラか」を確かめる
   ・書き込みはログイン中の店舗の権限で行う。RLS（posts_insert_own・posts_delete_own）が acting_ids で通し、
     本人確認（キャラは店舗の確認の記録）・紐づける商品がそのキャラの物かも RLS が確かめ直す
   ・誰がどのキャラで書いたかは、DB の trigger（shop_act_log）が監査ログ shop.post_insert・shop.post_delete に残す
   ・回数の上限: つぶやきはキャラごと（ふつうの出品者1人と同じ枠）。動画の上げ・確かめ・やめた動画の消しは店舗ごと（スタッフの操作の枠） */
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { actionViewer, ActionError, runAction, type ActionResult } from "@/lib/auth";
import { throwDb } from "@/lib/db-errors";
import { IMAGE_MAX, cleanImages, cleanPostBody, cleanVideo } from "@/lib/post-input";
import { discardVideo, dropUnusedPostMedia, signVideoUpload, verifyVideoUpload } from "@/lib/post-video-server";
import { RULES, takeRateLimit } from "@/lib/rate-limit";
import type { LimitRule } from "@/lib/rate-limit-rules";
import { isUuid } from "@/lib/search";
import { actingSeller, assertActingKyc, type Acting } from "@/lib/shop";
import { SHOP_CAST_HOLD, SHOP_CAST_POST_HOLD_TEXT } from "@/lib/shop-labels";
import { createClient } from "@/lib/supabase/server";

const LINKABLE = ["published", "private", "sold"];
const HELD_POST = "投稿を受け付けました。確認のあと公開されます。";

const schema = z
  .object({
    body: z.string().max(4000),
    imagePaths: z.array(z.string().max(120)).max(IMAGE_MAX * 2),
    listingId: z.string().max(64).nullable(),
    videoPath: z.string().max(120).nullable().optional(),
    posterPath: z.string().max(120).nullable().optional(),
  })
  .strict();

async function limit(rule: LimitRule, id: string) {
  const d = await takeRateLimit([{ rule, kind: "user", id }], { failClosed: true });
  if (!d.ok) throw new ActionError(d.message);
}

/** だれとしてつぶやくか（キャラ）を確かめる。actAs は必須（本人としてつぶやくときは lib/actions/posts.ts） */
async function castOf(actAs: unknown): Promise<{ viewerId: string; who: Acting }> {
  const v = await actionViewer();
  if (!actAs) throw new ActionError("キャストを選んでください。");
  const who = await actingSeller(v, actAs);
  if (!who.viaShop) throw new ActionError("キャストを選んでください。");
  // 止め: 店舗のキャラはつぶやかない（DB の posts_shop_hold でも止める。lib/shop-labels.ts）
  if (SHOP_CAST_HOLD) throw new ActionError(SHOP_CAST_POST_HOLD_TEXT);
  assertActingKyc(v, who);
  return { viewerId: v.id, who };
}

function refresh(castId: string, postId?: string) {
  revalidatePath("/tweets");
  revalidatePath("/timeline");
  revalidatePath("/mypage/tweets");
  revalidatePath(`/shop/casts/${castId}`);
  revalidatePath(`/sellers/${castId}`);
  if (postId) revalidatePath(`/tweets/${postId}`);
}

/** キャラとしてつぶやく（本文・写真4枚まで か 動画1本・商品の紐づけ） */
export async function createCastPost(input: unknown, actAs?: string): Promise<ActionResult<{ id: string; held: boolean }>> {
  return runAction(async () => {
    const { who } = await castOf(actAs);
    const parsed = schema.safeParse(input);
    if (!parsed.success) throw new ActionError("入力の形が違います。");
    const body = cleanPostBody(parsed.data.body);
    const imagePaths = cleanImages(parsed.data.imagePaths, who.sellerId);
    const media = cleanVideo(parsed.data.videoPath, parsed.data.posterPath, imagePaths, who.sellerId);
    await limit(RULES.postUser, who.sellerId);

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
      .insert({
        author_id: who.sellerId,
        body,
        image_paths: imagePaths,
        listing_id: listingId,
        video_path: media.video,
        video_poster_path: media.poster,
      })
      .select("id, status")
      .single();
    throwDb(error, "つぶやけませんでした。時間をおいて、もう一度お試しください。");
    if (!data) throw new ActionError("つぶやけませんでした。時間をおいて、もう一度お試しください。");
    refresh(who.sellerId, data.id);
    const held = data.status === "held";
    return { ok: true, data: { id: data.id, held }, message: held ? HELD_POST : "つぶやきました。" };
  });
}

/** キャラのフォルダへの、動画の署名つきの URL を作る（input は { ext, size }） */
export async function shopPrepareCastVideo(input: unknown, actAs?: string): Promise<ActionResult<{ path: string; token: string }>> {
  return runAction(async () => {
    const { viewerId, who } = await castOf(actAs);
    await limit(RULES.videoUser, viewerId);
    return { ok: true, data: await signVideoUpload(who.sellerId, input) };
  });
}

/** 上げたキャラの動画を確かめて、公開の箱へ移す */
export async function shopFinalizeCastVideo(path: unknown, actAs?: string): Promise<ActionResult<{ path: string; url: string }>> {
  return runAction(async () => {
    const { viewerId, who } = await castOf(actAs);
    await limit(RULES.videoCheckUser, viewerId);
    return { ok: true, data: await verifyVideoUpload(who.sellerId, path) };
  });
}

/** やめたキャラの動画（と最初のコマの絵）を、その場で置き場から消す。キャラのフォルダの、どのつぶやきも使っていない物だけ */
export async function shopDiscardCastVideo(input: unknown, actAs?: string): Promise<ActionResult> {
  return runAction(async () => {
    const { viewerId, who } = await castOf(actAs);
    await limit(RULES.uploadUser, viewerId);
    await discardVideo(who.sellerId, input);
    return { ok: true };
  });
}

/** キャラのつぶやきを消す。使われなくなった写真・動画・最初のコマの絵も置き場から消す（ほかのつぶやきが使っている物は残す） */
export async function deleteCastPost(postId: unknown, actAs?: string): Promise<ActionResult> {
  return runAction(async () => {
    const v = await actionViewer();
    if (!actAs) throw new ActionError("キャストを選んでください。");
    if (!isUuid(postId)) throw new ActionError("見つかりませんでした。");
    const who = await actingSeller(v, actAs);
    if (!who.viaShop) throw new ActionError("キャストを選んでください。");
    await limit(RULES.reactUser, v.id);
    const supabase = await createClient();
    const { data, error } = await supabase
      .from("posts")
      .delete()
      .eq("id", postId)
      .eq("author_id", who.sellerId)
      .select("id, image_paths, video_path, video_poster_path");
    throwDb(error, "削除できませんでした。時間をおいて、もう一度お試しください。");
    const row = data?.[0];
    if (!row) throw new ActionError("見つかりませんでした。");
    await dropUnusedPostMedia(who.sellerId, { images: [...row.image_paths, row.video_poster_path], videos: [row.video_path] });
    refresh(who.sellerId, postId);
    return { ok: true, message: "削除しました。" };
  });
}
