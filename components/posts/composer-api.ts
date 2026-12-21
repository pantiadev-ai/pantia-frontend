/* つぶやきの投稿欄（PostComposer）の送り先。既定は出品者本人の server action。
   管理画面（キャラとしてつぶやく）や店舗（店舗のキャラとしてつぶやく）は、同じ形の送り先と、出品者の id（actAs）を渡す。
   actAs は各関数の最後の引数で渡す（写真の上げは FormData の "actAs"）。だれとして書いてよいかは、送り先の server action が確かめる。 */
import type { ActionResult } from "@/lib/action-result";
import { createPost, type PostInput } from "@/lib/actions/posts";
import { discardVideoUpload, finalizeVideoUpload, prepareVideoUpload } from "@/lib/actions/post-video";
import { uploadImage } from "@/lib/actions/upload";
import type { VideoExt } from "@/lib/video-meta";

export type VideoPrepare = { ext: VideoExt; size: number };

export type PostComposerApi = {
  create: (input: PostInput, actAs?: string) => Promise<ActionResult<{ id: string; held: boolean }>>;
  uploadImage: (form: FormData) => Promise<ActionResult<{ path: string; url: string }>>;
  prepareVideo: (input: VideoPrepare, actAs?: string) => Promise<ActionResult<{ path: string; token: string }>>;
  finalizeVideo: (path: string, actAs?: string) => Promise<ActionResult<{ path: string; url: string }>>;
  /** やめた動画（欄が消えたあとに上げ終わった物）を、その場で消す。無い送り先では、毎日の cleanup が消す */
  discardVideo?: (input: { path: string; posterPath?: string | null }, actAs?: string) => Promise<ActionResult>;
};

/** 出品者本人の送り先 */
export const SELLER_API: PostComposerApi = {
  create: createPost,
  uploadImage,
  prepareVideo: prepareVideoUpload,
  finalizeVideo: finalizeVideoUpload,
  discardVideo: discardVideoUpload,
};
