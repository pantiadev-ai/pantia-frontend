/* つぶやきの動画の置き場（サーバーだけ）。呼ぶ前に、呼び手がその人（owner）の名前で上げてよいかを必ず確かめておくこと
   （出品者本人は lib/actions/post-video.ts、管理画面のキャラは lib/actions/admin-posts.ts）。

   ▼流れ（写真と違い、Vercel の関数は 4.5MB までしか受けられないので、動画はサーバーを通さない）
   ① signVideoUpload: サーバーがパス <owner>/<uuid>.<ext> を決め、非公開の箱 post-videos-incoming への署名つきの URL を作る。
      ブラウザはその1つのパスにだけ書ける（storage.objects に方針が無いので、ほかの所には書けない）。
   ② ブラウザが位置情報を消してから（lib/video-meta.ts の cleanVideo）、署名つきの URL へ直接上げる。
   ③ verifyVideoUpload: サーバーが incoming から読み直し、大きさ・置いたときの種類・中身の形式・長さ・位置情報などの
      メタデータが残っていないか（inspectVideo）を確かめる。だめなら incoming から消して断る。
      通ったら公開の箱 post-videos へ移す。つぶやきに付けられるのは post-videos にある物だけ（DB の posts_video_guard）。 */
import "server-only";
import { z } from "zod";
import { ActionError } from "@/lib/auth";
import { postVideo, VIDEO_PATH_RE } from "@/lib/storage";
import { removeImages } from "@/lib/storage-server";
import { createServiceClient } from "@/lib/supabase/service";
import { VIDEO_EXTS, VIDEO_MAX_BYTES, VIDEO_MESSAGES, VIDEO_MIME, VideoError, inspectVideo, type VideoExt } from "@/lib/video-meta";

export const VIDEO_INCOMING = "post-videos-incoming";
export const VIDEO_BUCKET = "post-videos";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export const VideoPrepareSchema = z
  .object({
    ext: z.enum(VIDEO_EXTS as [VideoExt, ...VideoExt[]], VIDEO_MESSAGES.format),
    size: z.number().int().positive(VIDEO_MESSAGES.broken).max(VIDEO_MAX_BYTES, VIDEO_MESSAGES.big),
  })
  .strict();

export type VideoPrepareInput = z.infer<typeof VideoPrepareSchema>;

function ownerOk(owner: string) {
  if (!UUID_RE.test(owner)) throw new Error("動画の置き場所の形が違います");
}

/** ① 署名つきの URL を作る。戻り値の path と token でブラウザが uploadToSignedUrl する */
export async function signVideoUpload(owner: string, input: unknown): Promise<{ path: string; token: string }> {
  ownerOk(owner);
  const parsed = VideoPrepareSchema.safeParse(input);
  if (!parsed.success) throw new ActionError(parsed.error.issues[0]?.message ?? VIDEO_MESSAGES.format);
  const path = `${owner}/${crypto.randomUUID()}.${parsed.data.ext}`;
  const { data, error } = await createServiceClient().storage.from(VIDEO_INCOMING).createSignedUploadUrl(path);
  if (error || !data?.token) {
    console.error("[video] 署名つきの URL を作れませんでした", error?.message);
    throw new ActionError("動画を上げる準備ができませんでした。時間をおいて、もう一度お試しください。");
  }
  return { path, token: data.token };
}

/** ③ 上がった動画を確かめて、公開の箱へ移す。戻り値は公開のパスと URL */
export async function verifyVideoUpload(owner: string, rawPath: unknown): Promise<{ path: string; url: string }> {
  ownerOk(owner);
  const path = typeof rawPath === "string" ? rawPath : "";
  if (!VIDEO_PATH_RE.test(path) || !path.startsWith(`${owner}/`)) throw new ActionError("動画をもう一度選び直してください。");
  const ext = path.slice(path.lastIndexOf(".") + 1) as VideoExt;
  const store = createServiceClient().storage;

  const { data, error } = await store.from(VIDEO_INCOMING).download(path);
  if (error || !data) throw new ActionError("動画が見つかりません。もう一度選び直してください。");

  const drop = async () => {
    const r = await store.from(VIDEO_INCOMING).remove([path]);
    if (r.error) console.error("[video] 確かめを通らなかった動画を消せませんでした", r.error.message);
  };
  const refuse = async (message: string, why: string): Promise<never> => {
    await drop();
    console.warn("[video] 動画を断りました", why);
    throw new ActionError(message);
  };

  if (data.size > VIDEO_MAX_BYTES) await refuse(VIDEO_MESSAGES.big, "size");
  // 置いたときの種類（Content-Type）も、拡張子と合っていること（公開の箱はこの種類で配る）
  const type = (data.type ?? "").split(";")[0]!.trim().toLowerCase();
  if (type !== VIDEO_MIME[ext]) await refuse(VIDEO_MESSAGES.format, `type ${type}`);
  try {
    inspectVideo(new Uint8Array(await data.arrayBuffer()), ext);
  } catch (e) {
    if (e instanceof VideoError) await refuse(e.message, `${e.code} ${String(e.cause ?? "")}`);
    // 思わない失敗でも incoming に残さない（同じパスで確かめを繰り返させない）
    await drop();
    throw e;
  }

  const moved = await store.from(VIDEO_INCOMING).move(path, path, { destinationBucket: VIDEO_BUCKET });
  if (moved.error) {
    console.error("[video] 公開の箱へ移せませんでした", moved.error.message);
    await refuse("動画を置けませんでした。時間をおいて、もう一度お試しください。", "move");
  }
  return { path, url: postVideo(path) ?? "" };
}

const POSTER_RE = /^[0-9a-f-]{36}\/[0-9a-f-]{36}\.webp$/;

export const VideoDiscardSchema = z
  .object({
    path: z.string().regex(VIDEO_PATH_RE),
    posterPath: z.string().regex(POSTER_RE).nullable().optional(),
  })
  .strict();

/** やめた動画（欄が消えたあと＝編集をやめた・キャラを替えたあとに上げ終わった物）を、その場で消す。
   incoming の物は消し、公開の箱の動画と最初のコマの絵は、その人のどのつぶやきも使っていない物だけ消す（dropUnusedPostMedia）。
   消せるのは owner のフォルダの物だけ（他人の物は形で断る）。消せなくても、毎日の cleanup が拾う */
export async function discardVideo(owner: string, input: unknown): Promise<void> {
  ownerOk(owner);
  const parsed = VideoDiscardSchema.safeParse(input);
  if (!parsed.success) throw new ActionError("動画の形が違います。");
  const { path, posterPath } = parsed.data;
  if (!path.startsWith(`${owner}/`) || (posterPath && !posterPath.startsWith(`${owner}/`))) throw new ActionError("動画の形が違います。");
  const r = await createServiceClient().storage.from(VIDEO_INCOMING).remove([path]);
  if (r.error) console.error("[video] やめた動画を incoming から消せませんでした", r.error.message);
  await dropUnusedPostMedia(owner, { videos: [path], images: posterPath ? [posterPath] : [] });
}

/** つぶやきから外れた写真・最初のコマの絵（post-images）と動画（post-videos）のうち、その人のどのつぶやきも使っていない物だけを
   置き場から消す。同じパスを2つのつぶやきが使っていても（送り直しで2つできた、など）、片方を消したときにもう片方を壊さない。
   パスは作者のフォルダにしか置けない（posts の check）ので、照らすのは作者のつぶやきだけ。行を消した・書き換えたあとに呼ぶ。
   確かめられないときは消さない（毎日の cleanup の post_media_orphans が、どこにも使われていない物を拾う） */
export async function dropUnusedPostMedia(
  authorId: string,
  media: { images?: (string | null | undefined)[]; videos?: (string | null | undefined)[] },
): Promise<void> {
  const mine = (xs: (string | null | undefined)[] = []) => [...new Set(xs.filter((p): p is string => !!p && p.startsWith(`${authorId}/`)))];
  const images = mine(media.images);
  const videos = mine(media.videos).filter((p) => VIDEO_PATH_RE.test(p));
  if (images.length === 0 && videos.length === 0) return;
  const db = createServiceClient();
  const pick = "image_paths, video_path, video_poster_path";
  const [asImage, asPoster, asVideo] = await Promise.all([
    images.length ? db.from("posts").select(pick).eq("author_id", authorId).overlaps("image_paths", images) : null,
    images.length ? db.from("posts").select(pick).eq("author_id", authorId).in("video_poster_path", images) : null,
    videos.length ? db.from("posts").select(pick).eq("author_id", authorId).in("video_path", videos) : null,
  ]);
  if (asImage?.error || asPoster?.error || asVideo?.error) {
    console.error("[video] 使っているかを確かめられないので、置き場の物を残します");
    return;
  }
  const used = new Set<string>();
  for (const r of [...(asImage?.data ?? []), ...(asPoster?.data ?? []), ...(asVideo?.data ?? [])]) {
    for (const p of r.image_paths) used.add(p);
    if (r.video_path) used.add(r.video_path);
    if (r.video_poster_path) used.add(r.video_poster_path);
  }
  const dropImages = images.filter((p) => !used.has(p));
  if (dropImages.length) {
    const r = await removeImages("post-images", dropImages);
    if (r.error) console.error("[video] 写真・最初のコマの絵を消せませんでした", r.error);
  }
  await removeVideos(videos.filter((p) => !used.has(p)));
}

/** 退会（本人・強制）で消す動画。withdraw_internal の戻り値の purge_paths["post-videos"] を、形の合うパスだけ消す。消せなかった数を返す */
export async function purgeWithdrawnVideos(result: unknown): Promise<number> {
  const obj = (v: unknown) => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
  const list = obj(obj(result).purge_paths)[VIDEO_BUCKET];
  const paths = Array.isArray(list) ? list.filter((p): p is string => typeof p === "string" && VIDEO_PATH_RE.test(p)) : [];
  if (paths.length === 0) return 0;
  const store = createServiceClient().storage.from(VIDEO_BUCKET);
  let failed = 0;
  for (let i = 0; i < paths.length; i += 500) {
    const chunk = paths.slice(i, i + 500);
    const { error } = await store.remove(chunk);
    if (error) {
      console.error("[video] 退会した人の動画を消せませんでした", chunk.length, error.message);
      failed += chunk.length;
    }
  }
  return failed;
}

/** 公開の箱の動画を消す（使っていないと確かめた物だけを渡す）。消せなくても、毎日の cleanup がもう一度拾う */
export async function removeVideos(paths: (string | null | undefined)[]): Promise<void> {
  const ok = paths.filter((p): p is string => !!p && VIDEO_PATH_RE.test(p));
  if (ok.length === 0) return;
  const { error } = await createServiceClient().storage.from(VIDEO_BUCKET).remove(ok);
  if (error) console.error("[video] 動画を消せませんでした", error.message);
}
