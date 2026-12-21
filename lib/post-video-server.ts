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
    throw e;
  }

  const moved = await store.from(VIDEO_INCOMING).move(path, path, { destinationBucket: VIDEO_BUCKET });
  if (moved.error) {
    console.error("[video] 公開の箱へ移せませんでした", moved.error.message);
    await refuse("動画を置けませんでした。時間をおいて、もう一度お試しください。", "move");
  }
  return { path, url: postVideo(path) ?? "" };
}

/** 公開の箱の動画を消す（つぶやきを消した・動画を替えた）。消せなくても、毎日の cleanup がもう一度拾う */
export async function removeVideos(paths: (string | null | undefined)[]): Promise<void> {
  const ok = paths.filter((p): p is string => !!p && VIDEO_PATH_RE.test(p));
  if (ok.length === 0) return;
  const { error } = await createServiceClient().storage.from(VIDEO_BUCKET).remove(ok);
  if (error) console.error("[video] 動画を消せませんでした", error.message);
}
