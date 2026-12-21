/* 管理画面からキャラとしてつぶやくときの、投稿欄（PostComposer）の送り先。どれも actAs（キャラの id）を受け、
   キャラの印があるかを server action と DB の両方で確かめる（lib/actions/admin-posts.ts）。 */
import type { PostComposerApi } from "@/components/posts/composer-api";
import {
  adminDiscardCharacterVideo,
  adminFinalizeCharacterVideo,
  adminPrepareCharacterVideo,
  adminUploadCharacterPostImage,
  createCharacterPost,
} from "@/lib/actions/admin-posts";

export const ADMIN_POST_API: PostComposerApi = {
  create: createCharacterPost,
  uploadImage: adminUploadCharacterPostImage,
  prepareVideo: adminPrepareCharacterVideo,
  finalizeVideo: adminFinalizeCharacterVideo,
  discardVideo: adminDiscardCharacterVideo,
};
