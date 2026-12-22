/* 毎日の cleanup（app/api/cron/cleanup）で、どのつぶやきも使っていない置き場の物（動画・最初のコマの絵・写真）を消す。
   どれを消すかは DB の post_media_orphans が決める（1日より古く、どのつぶやきも使っていない物。0038）。
   読めなかった・消せなかった箱があれば media_failed に数え、呼び手が cron の失敗として記録する
   （cron_runs の last_ok が false になり、続けば health が外形監視に知らせる）。パスはログに出さない。 */
import { VIDEO_PATH_RE } from "./storage.ts";

const IMAGE_PATH_RE = /^[0-9a-f-]{36}\/[0-9a-f-]{36}\.webp$/;

const BUCKETS = [
  ["post-videos-incoming", VIDEO_PATH_RE],
  ["post-videos", VIDEO_PATH_RE],
  ["post-images", IMAGE_PATH_RE],
] as const;

/** 使う所だけの形（service role の Supabase。試験では作り物を渡す） */
export type SweepDb = {
  rpc: (fn: "post_media_orphans", args: { p_limit: number }) => PromiseLike<{ data: unknown; error: { message: string } | null }>;
  storage: { from: (bucket: string) => { remove: (paths: string[]) => PromiseLike<{ error: { message: string } | null }> } };
};

export type SweepResult = Record<string, number> & { media_failed: number };

export async function sweepPostMedia(db: SweepDb, limit = 500): Promise<SweepResult> {
  const { data, error } = await db.rpc("post_media_orphans", { p_limit: limit });
  if (error) {
    console.error("[cron] cleanup: 使われなくなった置き場の物を読めませんでした", error.message);
    return { media_failed: 1 };
  }
  const lists = data && typeof data === "object" && !Array.isArray(data) ? (data as Record<string, unknown>) : {};
  const out: SweepResult = { media_failed: 0 };
  for (const [bucket, re] of BUCKETS) {
    const raw = lists[bucket];
    const paths = (Array.isArray(raw) ? raw : []).filter((p): p is string => typeof p === "string" && re.test(p));
    if (paths.length === 0) {
      out[`${bucket}_removed`] = 0;
      continue;
    }
    const { error: rmError } = await db.storage.from(bucket).remove(paths);
    if (rmError) {
      console.error("[cron] cleanup: 置き場の物を消せませんでした", bucket, rmError.message);
      out.media_failed++;
    }
    out[`${bucket}_removed`] = rmError ? 0 : paths.length;
  }
  return out;
}

/** 失敗があれば Error を投げる（runCron が last_ok: false で記録する）。数だけを文に入れる */
export function assertSweepOk(r: SweepResult): void {
  if (r.media_failed === 0) return;
  const detail = Object.entries(r)
    .map(([k, n]) => `${k}=${n}`)
    .join(" ");
  throw new Error(`post media cleanup failed: ${detail}`);
}
