/* つぶやきの入力の整え方（出品者本人の lib/actions/posts.ts と、管理画面のキャラの lib/actions/admin-posts.ts で同じ物を使う）。
   DB の制約（本文の字数・制御文字、paths_ok、posts_video_*）に先に合わせて、わかりやすい文で断る。 */
import "server-only";
import { ActionError } from "@/lib/auth";
import { readVideoInput } from "@/lib/post-video-fields";
import { POST_URL_ERROR, containsUrl } from "@/lib/post-url";
import { VIDEO_PATH_RE } from "@/lib/storage";

/** DB の上限と同じ（posts.body は140字、post_comments.body は200字） */
export const POST_MAX = 140;
export const COMMENT_MAX = 200;
export const IMAGE_MAX = 4;

/** 本文を整える。改行は \n にそろえ、タブは空白に。DB の制約（空白だけ・改行以外の制御文字）に先に合わせて断る */
export function cleanBody(raw: string, max: number, what: string): string {
  const body = raw.replace(/\r\n?/g, "\n").replace(/\t/g, " ").trim();
  if (!body) throw new ActionError(`${what}を入力してください。`);
  if (/[\u0000-\u0009\u000b-\u001f\u007f]/.test(body)) throw new ActionError("使えない文字が含まれています。");
  if (Array.from(body).length > max) throw new ActionError(`${what}は${max}字までです。`);
  return body;
}

/** つぶやきの本文。cleanBody に加えて、URL が入っていれば断る（DB の posts_url_guard と同じ決まり）。
    before（直す前の本文）を渡すと、本文が変わらないときは見ない（前からある URL 入りの投稿の、写真や商品だけの変更を止めない） */
export function cleanPostBody(raw: string, before?: string): string {
  const body = cleanBody(raw, POST_MAX, "本文");
  if (body !== before && containsUrl(body)) throw new ActionError(POST_URL_ERROR);
  return body;
}

/** 画像のパス。自分が上げた物（<本人の id>/<uuid>.webp）だけ。重なりは1つにする */
export function cleanImages(paths: string[], userId: string): string[] {
  const re = new RegExp(`^${userId}/[0-9a-f-]{36}\\.webp$`);
  const out = Array.from(new Set(paths));
  if (out.length > IMAGE_MAX) throw new ActionError(`画像は${IMAGE_MAX}枚までです。`);
  if (out.some((p) => !re.test(p))) throw new ActionError("画像をもう一度選び直してください。");
  return out;
}

/** 動画と最初のコマの絵（poster）のパス。自分のフォルダの物だけ。動画は1本、写真とは一緒にしない（DB の posts_video_*）。
   省いた（undefined）・null は「動画なし」。空文字は入力の誤り（lib/post-video-fields.ts。空の値で今の動画を外さない） */
export function cleanVideo(
  videoPath: string | null | undefined,
  posterPath: string | null | undefined,
  imagePaths: string[],
  userId: string,
): { video: string | null; poster: string | null } {
  const input = readVideoInput(videoPath, posterPath);
  if (input === "bad") throw new ActionError("入力の形が違います。");
  const video = input === "omit" ? null : input.video;
  const poster = input === "omit" ? null : input.poster;
  if (video && (!VIDEO_PATH_RE.test(video) || !video.startsWith(`${userId}/`))) throw new ActionError("動画をもう一度選び直してください。");
  if (poster && !new RegExp(`^${userId}/[0-9a-f-]{36}\\.webp$`).test(poster)) throw new ActionError("動画をもう一度選び直してください。");
  if (video && imagePaths.length > 0) throw new ActionError("写真と動画は一緒に付けられません。どちらかにしてください。");
  return { video, poster };
}
