"use server";
/* 管理画面のつぶやき（/admin/tweets）。運営のキャラ（character_accounts）を選び、そのキャラとしてつぶやく・キャラのつぶやきを消す。
   本物の売手の名前ではつぶやけない（なりすましを作らない）。本物の売手の投稿は、モデレーションの非表示で扱う。

   ▼守り（28 §B1・§B6。lib/actions/admin.ts と同じ）
   ・すべて actionAdminStrict()（管理者＋二段階認証）と回数の上限から始める。
   ・だれとしてつぶやくか（actAs）は、キャラの印がある人だけ。DB の admin_create_character_post でも確かめ直す。
   ・写真・動画・最初のコマの絵は、キャラのフォルダ（<キャラの id>/）にだけ置く。動画の確かめは出品者と同じ（lib/post-video-server.ts）。
   ・投稿と削除は監査ログに、操作した管理者の id で残る（post.character_create・post.character_delete）。 */
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { ActionError, runAction, type ActionResult } from "@/lib/auth";
import { actionAdminStrict, adminLimit, adminThrowDb, ADMIN_RULES } from "@/lib/admin";
import { dbCode } from "@/lib/db-errors";
import { ImageError, processImage } from "@/lib/images";
import { IMAGE_MAX, POST_MAX, cleanBody, cleanImages, cleanVideo } from "@/lib/post-input";
import { discardVideo, removeVideos, signVideoUpload, verifyVideoUpload } from "@/lib/post-video-server";
import { isUuid } from "@/lib/search";
import { publicImageUrl } from "@/lib/storage";
import { putImage, removeImages } from "@/lib/storage-server";
import { createServiceClient } from "@/lib/supabase/service";
import type { PostInput } from "@/lib/actions/posts";

const NOT_CHARACTER = "キャラの印が無い相手です。画面を読み込み直してください。";

async function begin() {
  const v = await actionAdminStrict();
  await adminLimit(ADMIN_RULES.op, v.id);
  return v;
}

/** actAs がキャラ（運営で入れた売手）なら、その id */
async function character(actAs: unknown): Promise<string> {
  if (!isUuid(actAs)) throw new ActionError(NOT_CHARACTER);
  const { data, error } = await createServiceClient().from("character_accounts").select("user_id").eq("user_id", actAs).maybeSingle();
  adminThrowDb(error);
  if (!data) throw new ActionError(NOT_CHARACTER);
  return actAs;
}

function refresh(authorId: string, postId?: string) {
  revalidatePath("/tweets");
  revalidatePath("/timeline");
  revalidatePath(`/sellers/${authorId}`);
  if (postId) revalidatePath(`/tweets/${postId}`);
  revalidatePath("/admin", "layout");
}

/** キャラのつぶやきの写真・最初のコマの絵を、キャラのフォルダ（post-images の <キャラの id>/）へ上げる。FormData は kind・file・actAs */
export async function adminUploadCharacterPostImage(form: FormData): Promise<ActionResult<{ path: string; url: string }>> {
  return runAction(async () => {
    await begin();
    const id = await character(form.get("actAs"));
    let data: Buffer;
    try {
      ({ data } = await processImage(form.get("file"), "post"));
    } catch (e) {
      if (e instanceof ImageError) throw new ActionError(e.message);
      throw e;
    }
    const path = await putImage("post-images", id, data);
    return { ok: true, data: { path, url: publicImageUrl("post-images", path) ?? "" } };
  });
}

/** キャラのフォルダへの、動画の署名つきの URL を作る */
export async function adminPrepareCharacterVideo(input: unknown, actAs: unknown): Promise<ActionResult<{ path: string; token: string }>> {
  return runAction(async () => {
    await begin();
    const id = await character(actAs);
    return { ok: true, data: await signVideoUpload(id, input) };
  });
}

/** 上げたキャラの動画を確かめて、公開の箱へ移す */
export async function adminFinalizeCharacterVideo(path: unknown, actAs: unknown): Promise<ActionResult<{ path: string; url: string }>> {
  return runAction(async () => {
    await begin();
    const id = await character(actAs);
    return { ok: true, data: await verifyVideoUpload(id, path) };
  });
}

/** やめたキャラの動画（と最初のコマの絵）を、その場で置き場から消す。キャラのフォルダの、どのつぶやきも使っていない物だけ */
export async function adminDiscardCharacterVideo(input: unknown, actAs: unknown): Promise<ActionResult> {
  return runAction(async () => {
    await begin();
    const id = await character(actAs);
    await discardVideo(id, input);
    return { ok: true };
  });
}

const PostSchema = z
  .object({
    body: z.string().max(4000),
    imagePaths: z.array(z.string().max(120)).max(IMAGE_MAX * 2),
    listingId: z.string().max(64).nullable(),
    videoPath: z.string().max(120).nullable().optional(),
    posterPath: z.string().max(120).nullable().optional(),
  })
  .strict();

/** キャラとしてつぶやく。通知（フォロワーの新着）は出品者本人のつぶやきと同じく DB が出す */
export async function createCharacterPost(input: PostInput, actAs: unknown): Promise<ActionResult<{ id: string; held: boolean }>> {
  return runAction(async () => {
    const v = await begin();
    const id = await character(actAs);
    const parsed = PostSchema.safeParse(input);
    if (!parsed.success) throw new ActionError("入力の形が違います。");
    const body = cleanBody(parsed.data.body, POST_MAX, "本文");
    const imagePaths = cleanImages(parsed.data.imagePaths, id);
    const media = cleanVideo(parsed.data.videoPath, parsed.data.posterPath, imagePaths, id);
    const listingId = parsed.data.listingId;
    if (listingId !== null && !isUuid(listingId)) throw new ActionError("紐づける商品が見つかりません。");

    const { data, error } = await createServiceClient().rpc("admin_create_character_post", {
      p_admin: v.id,
      p_author: id,
      p_body: body,
      p_image_paths: imagePaths,
      p_video_path: media.video,
      p_poster_path: media.poster,
      p_listing: listingId,
    });
    if (error && dbCode(error) === "bad_state") {
      throw new ActionError("キャラの印が無いか、キャラが今は人前に出せない状態です（停止中・本人確認の前など）。画面を読み込み直してください。");
    }
    if (error && dbCode(error) === "bad_request") {
      throw new ActionError("紐づける商品か動画が見つかりません。選び直してください。");
    }
    adminThrowDb(error, "つぶやけませんでした。入力の内容を確かめてください。");
    if (typeof data !== "string" || !isUuid(data)) throw new ActionError("つぶやけませんでした。");
    refresh(id, data);
    return { ok: true, data: { id: data, held: false }, message: "キャラとしてつぶやきました。" };
  });
}

/** キャラのつぶやきを消す（理由は任意・200字まで）。写真・動画・最初のコマの絵は、ほかのつぶやきが使っていない物だけ
   置き場から消す（どれが使われていないかは DB の admin_delete_character_post が返す） */
export async function deleteCharacterPost(postId: unknown, reason: unknown): Promise<ActionResult> {
  return runAction(async () => {
    const v = await begin();
    const input = z
      .object({
        postId: z.string().refine((s) => isUuid(s), "見つかりませんでした。画面を読み込み直してください。"),
        reason: z.string().trim().max(200, "理由は200文字以内で入力してください。"),
      })
      .safeParse({ postId, reason: typeof reason === "string" ? reason : "" });
    if (!input.success) throw new ActionError(input.error.issues[0]?.message ?? "入力の内容を確かめてください。");
    const service = createServiceClient();
    const { data: row } = await service.from("posts").select("author_id").eq("id", input.data.postId).maybeSingle();
    const { data, error } = await service.rpc("admin_delete_character_post", {
      p_admin: v.id,
      p_post: input.data.postId,
      p_reason: input.data.reason,
    });
    if (error && dbCode(error) === "bad_state") throw new ActionError("キャラのつぶやきだけ、ここから消せます。");
    adminThrowDb(error, "消せませんでした。時間をおいて、もう一度お試しください。");

    const paths = data && typeof data === "object" && !Array.isArray(data) ? (data as Record<string, unknown>) : {};
    const images = Array.isArray(paths.images) ? paths.images.filter((x): x is string => typeof x === "string") : [];
    const poster = typeof paths.poster === "string" ? [paths.poster] : [];
    const removed = await removeImages("post-images", [...images, ...poster]);
    if (removed.error) console.error("[admin] つぶやきの写真を消せませんでした", removed.error);
    await removeVideos([typeof paths.video === "string" ? paths.video : null]);
    if (row?.author_id) refresh(row.author_id, input.data.postId);
    else revalidatePath("/admin", "layout");
    return { ok: true, message: "つぶやきを消しました。" };
  });
}
