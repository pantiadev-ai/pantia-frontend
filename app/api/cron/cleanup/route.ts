/* 保存期間を過ぎたものを消す（毎日）。
   ・DB の行（通知・回数制限の記録・期限切れの下書きなど）は cleanup_retention がまとめて消す。
   ・本人確認の書類の写真は、判定から7日で消す。先に画像を消し、消せたものだけ「消した」と記録する
     （逆にすると、記録だけ残って写真が残る）。消せなかったものは翌日にやり直す。
   ・つぶやきの動画・最初のコマの絵・写真のうち、どのつぶやきも使っていない1日より古い物を消す（post_media_orphans。0038）。
     退会・やめた投稿・確かめを通らなかった上げの残りを拾う。1回に各500件まで（残りは翌日）。 */
import { cronGuard, runCron } from "@/lib/cron";
import { isUuid } from "@/lib/search";
import { removeImages } from "@/lib/storage-server";
import { VIDEO_PATH_RE } from "@/lib/storage";
import { createServiceClient } from "@/lib/supabase/service";
import type { Json } from "@/lib/database.types";

export const dynamic = "force-dynamic";

type Purge = { app_id: string; paths: string[] };

function purgeList(result: Json): Purge[] {
  if (!result || typeof result !== "object" || Array.isArray(result)) return [];
  const list = (result as Record<string, Json | undefined>).kyc_purge;
  if (!Array.isArray(list)) return [];
  const out: Purge[] = [];
  for (const item of list) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const appId = item.app_id;
    const paths = Array.isArray(item.paths) ? item.paths.filter((p): p is string => typeof p === "string") : [];
    if (isUuid(appId)) out.push({ app_id: appId, paths });
  }
  return out;
}

export async function GET(req: Request) {
  const denied = cronGuard(req);
  if (denied) return denied;
  return runCron("cleanup", async () => {
    const db = createServiceClient();
    const { data, error } = await db.rpc("cleanup_retention");
    if (error) throw new Error(error.message);
    let purged = 0;
    let failed = 0;
    for (const p of purgeList(data)) {
      const removed = await removeImages("kyc-documents", p.paths);
      if (removed.error) {
        failed++;
        console.error("[cron] cleanup: 本人確認の写真を消せませんでした", p.app_id, removed.error);
        continue;
      }
      const { error: markError } = await db.rpc("kyc_mark_purged", { p_app: p.app_id });
      if (markError) {
        failed++;
        console.error("[cron] cleanup: 消した記録を書けませんでした", p.app_id, markError.message);
        continue;
      }
      purged++;
    }
    const counts = data && typeof data === "object" && !Array.isArray(data) ? { ...data, kyc_purge: null } : {};
    const media = await sweepPostMedia(db);
    return { ...counts, kyc_purged: purged, kyc_failed: failed, ...media };
  });
}

const IMAGE_PATH_RE = /^[0-9a-f-]{36}\/[0-9a-f-]{36}\.webp$/;

/** 使われなくなったつぶやきの動画・絵・写真を置き場から消す。数だけを返す（パスはログに出さない） */
async function sweepPostMedia(db: ReturnType<typeof createServiceClient>): Promise<Record<string, number>> {
  const { data, error } = await db.rpc("post_media_orphans", { p_limit: 500 });
  if (error) {
    console.error("[cron] cleanup: 使われなくなった置き場の物を読めませんでした", error.message);
    return { media_failed: 1 };
  }
  const lists = data && typeof data === "object" && !Array.isArray(data) ? (data as Record<string, Json | undefined>) : {};
  const out: Record<string, number> = {};
  const buckets = [
    ["post-videos-incoming", VIDEO_PATH_RE],
    ["post-videos", VIDEO_PATH_RE],
    ["post-images", IMAGE_PATH_RE],
  ] as const;
  for (const [bucket, re] of buckets) {
    const raw = lists[bucket];
    const paths = (Array.isArray(raw) ? raw : []).filter((p): p is string => typeof p === "string" && re.test(p));
    if (paths.length === 0) {
      out[`${bucket}_removed`] = 0;
      continue;
    }
    const { error: rmError } = await db.storage.from(bucket).remove(paths);
    if (rmError) console.error("[cron] cleanup: 置き場の物を消せませんでした", bucket, rmError.message);
    out[`${bucket}_removed`] = rmError ? 0 : paths.length;
  }
  return out;
}
