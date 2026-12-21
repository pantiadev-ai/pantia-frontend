/* 毎日の cleanup で、使われなくなったつぶやきの動画・絵・写真を消す（lib/post-media-sweep.ts）。
   消せなかった・読めなかったときに、cron の失敗として記録されること（PR #47 の点検 P2-8） */
import { test } from "node:test";
import assert from "node:assert/strict";
import { assertSweepOk, sweepPostMedia, type SweepDb } from "../../lib/post-media-sweep.ts";

const U = "11111111-1111-4111-8111-111111111111";
const vid = `${U}/22222222-2222-4222-8222-222222222222.mp4`;
const img = `${U}/33333333-3333-4333-8333-333333333333.webp`;

function fakeDb(opts: { rpcError?: boolean; failBucket?: string }) {
  const removed: Record<string, string[]> = {};
  const db: SweepDb = {
    rpc: async () =>
      opts.rpcError
        ? { data: null, error: { message: "rpc down" } }
        : { data: { "post-videos-incoming": [vid], "post-videos": [vid, "../etc/passwd"], "post-images": [img] }, error: null },
    storage: {
      from: (bucket: string) => ({
        remove: async (paths: string[]) => {
          if (bucket === opts.failBucket) return { error: { message: "storage down" } };
          removed[bucket] = paths;
          return { error: null };
        },
      }),
    },
  };
  return { db, removed };
}

test("使われなくなった物を箱ごとに消し、形の違うパスは消さない", async () => {
  const { db, removed } = fakeDb({});
  const r = await sweepPostMedia(db);
  assert.deepEqual(removed, { "post-videos-incoming": [vid], "post-videos": [vid], "post-images": [img] });
  assert.equal(r.media_failed, 0);
  assert.doesNotThrow(() => assertSweepOk(r));
});

test("消せなかった箱があれば失敗として数え、cron の失敗にする（ほかの箱は消す）", async () => {
  const { db, removed } = fakeDb({ failBucket: "post-videos" });
  const r = await sweepPostMedia(db);
  assert.equal(r.media_failed, 1);
  assert.equal(r["post-videos_removed"], 0);
  assert.deepEqual(removed["post-images"], [img], "ほかの箱は続けて消す");
  assert.throws(() => assertSweepOk(r), /post media cleanup failed: .*media_failed=1/);
});

test("消す物を読めなければ失敗にする", async () => {
  const { db } = fakeDb({ rpcError: true });
  const r = await sweepPostMedia(db);
  assert.equal(r.media_failed, 1);
  assert.throws(() => assertSweepOk(r));
});
