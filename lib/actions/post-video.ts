"use server";
/* つぶやきの動画を上げる（出品者本人）。流れと守りは lib/post-video-server.ts。
   ・上げてよい人はつぶやける人と同じ（出品者・本人確認済み）。置き場所は本人の id のフォルダだけ（呼び手は決められない）
   ・署名つきの URL は1時間20本まで（videoUser）、確かめ（50MB まで読み出す）も1時間20回まで（videoCheckUser）。やめた動画を消すのは画像の上げと同じ枠（uploadUser） */
import { actionViewer, ActionError, assertKyc, runAction, type ActionResult, type Viewer } from "@/lib/auth";
import { discardVideo, signVideoUpload, verifyVideoUpload } from "@/lib/post-video-server";
import { RULES, takeRateLimit } from "@/lib/rate-limit";
import type { LimitRule } from "@/lib/rate-limit-rules";

async function begin(rule: LimitRule): Promise<Viewer> {
  const v = await actionViewer();
  if (v.role !== "seller") throw new ActionError("つぶやきは出品者のアカウントで使えます。");
  assertKyc(v);
  const d = await takeRateLimit([{ rule, kind: "user", id: v.id }], { failClosed: true });
  if (!d.ok) throw new ActionError(d.message);
  return v;
}

/** 動画を上げる前に、本人のフォルダへの署名つきの URL を作る（input は { ext, size }） */
export async function prepareVideoUpload(input: unknown): Promise<ActionResult<{ path: string; token: string }>> {
  return runAction(async () => {
    const v = await begin(RULES.videoUser);
    return { ok: true, data: await signVideoUpload(v.id, input) };
  });
}

/** やめた動画（と最初のコマの絵）を、その場で置き場から消す。本人のフォルダの、どのつぶやきも使っていない物だけ */
export async function discardVideoUpload(input: unknown): Promise<ActionResult> {
  return runAction(async () => {
    const v = await begin(RULES.uploadUser);
    await discardVideo(v.id, input);
    return { ok: true };
  });
}

/** 上げた動画を確かめて、公開の箱へ移す */
export async function finalizeVideoUpload(path: unknown): Promise<ActionResult<{ path: string; url: string }>> {
  return runAction(async () => {
    const v = await begin(RULES.videoCheckUser);
    return { ok: true, data: await verifyVideoUpload(v.id, path) };
  });
}
