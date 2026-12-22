/* 店舗がキャラとしてつぶやくときの、投稿欄（PostComposer・F の 0038）の送り先。どれも actAs（キャラの id）を受け、
   承認済みの自分の店のキャラかを server action（actingSeller）と DB（acting_ids）の両方で確かめる（lib/actions/shop-posts.ts）。
   写真の上げは出品者本人と同じ uploadImage（FormData の "actAs" でキャラのフォルダへ。lib/actions/upload.ts）。 */
import type { PostComposerApi } from "@/components/posts/composer-api";
import { createCastPost, shopDiscardCastVideo, shopFinalizeCastVideo, shopPrepareCastVideo } from "@/lib/actions/shop-posts";
import { uploadImage } from "@/lib/actions/upload";

export const SHOP_POST_API: PostComposerApi = {
  create: createCastPost,
  uploadImage,
  prepareVideo: shopPrepareCastVideo,
  finalizeVideo: shopFinalizeCastVideo,
  discardVideo: shopDiscardCastVideo,
};
