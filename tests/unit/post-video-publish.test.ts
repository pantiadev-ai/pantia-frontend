/* 上がった動画を確かめて公開の箱へ置く（lib/post-video-publish.ts）。npm run test:unit で流す。
   置き場は作り物（バケットごとの Map）。確かめの最中に incoming の物を消して上げ直されても、
   公開の箱に入るのは確かめた中身そのものであることを見る（PR #47 の点検・Codex 3回目の 1）。 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { cleanVideo, hasBytes, joinParts } from "../../lib/video-meta.ts";
import { VIDEO_BUCKET, VIDEO_INCOMING, VideoRefused, publishVideo, type VideoStore } from "../../lib/post-video-publish.ts";

const fixture = (name: string) => new Uint8Array(readFileSync(join(import.meta.dirname, "..", "fixtures", "video", name)));
const LAT = new Uint8Array(Buffer.from("139.6917", "latin1"));

type Buckets = Record<string, Map<string, Blob>>;

/** 作り物の置き場。afterDownload は、確かめる側が中身を読み終えた直後に走る（その間に消して上げ直す、を作る）。
   reads は読み出した回数（読み出しは 50MB まで。同じパスで何度も読ませない） */
function fakeStore(buckets: Buckets, afterDownload?: () => void, reads = { n: 0 }): VideoStore {
  const of = (b: string) => (buckets[b] ??= new Map());
  return {
    from: (bucket: string) => ({
      async exists(path: string) {
        return { data: of(bucket).has(path), error: null };
      },
      async download(path: string) {
        reads.n++;
        const blob = of(bucket).get(path);
        if (!blob) return { data: null, error: { message: "not found" } };
        queueMicrotask(() => afterDownload?.());
        return { data: blob, error: null };
      },
      async upload(path: string, body: Uint8Array, options: { contentType: string; upsert: boolean }) {
        if (of(bucket).has(path) && !options.upsert) return { error: { message: "Duplicate" } };
        of(bucket).set(path, new Blob([Buffer.from(body)], { type: options.contentType }));
        return { error: null };
      },
      async remove(paths: string[]) {
        for (const p of paths) of(bucket).delete(p);
        return { error: null };
      },
    }),
  } as VideoStore;
}

const PATH = "11111111-1111-4111-8111-111111111111/22222222-2222-4222-8222-222222222222.mov";
const good = () => {
  const src = fixture("loc.mov");
  return joinParts(src, cleanVideo(src).parts);
};
const blob = (b: Uint8Array) => new Blob([Buffer.from(b)], { type: "video/quicktime" });

test("確かめた中身そのものを公開の箱に置き、incoming からは消す", async () => {
  const ok = good();
  const buckets: Buckets = { [VIDEO_INCOMING]: new Map([[PATH, blob(ok)]]) };
  await publishVideo(fakeStore(buckets), PATH, "mov");
  const pub = buckets[VIDEO_BUCKET]?.get(PATH);
  assert.ok(pub, "公開の箱にある");
  assert.deepEqual(Buffer.from(await pub.arrayBuffer()), Buffer.from(ok));
  assert.equal(pub.type, "video/quicktime", "置いたときの種類は拡張子の種類");
  assert.equal(buckets[VIDEO_INCOMING]!.has(PATH), false, "incoming には残さない");
});

test("確かめの最中に incoming の物を消して位置情報つきの動画を上げ直されても、公開の箱に入るのは確かめた中身", async () => {
  const ok = good();
  const bad = fixture("loc.mov");
  assert.ok(hasBytes(bad, LAT), "試験の形: 上げ直す動画には位置情報がある");
  const buckets: Buckets = { [VIDEO_INCOMING]: new Map([[PATH, blob(ok)]]) };
  // 読み終えた直後に、同じパスの物を消して上げ直す（本人が discardVideo で消し、同じ署名つきの URL で上げ直す、の形）
  const store = fakeStore(buckets, () => buckets[VIDEO_INCOMING]!.set(PATH, blob(bad)));
  await publishVideo(store, PATH, "mov");
  const pub = buckets[VIDEO_BUCKET]?.get(PATH);
  assert.ok(pub, "公開の箱にある");
  const bytes = new Uint8Array(await pub.arrayBuffer());
  assert.ok(!hasBytes(bytes, LAT), "上げ直した位置情報つきの動画は公開されない");
  assert.deepEqual(Buffer.from(bytes), Buffer.from(ok), "確かめた中身と同じ");
});

test("確かめを通らない動画は断り、incoming から消して、公開の箱には置かない", async () => {
  const buckets: Buckets = { [VIDEO_INCOMING]: new Map([[PATH, blob(fixture("loc.mov"))]]) };
  await assert.rejects(publishVideo(fakeStore(buckets), PATH, "mov"), VideoRefused);
  assert.equal(buckets[VIDEO_INCOMING]!.has(PATH), false);
  assert.equal(buckets[VIDEO_BUCKET]?.has(PATH) ?? false, false);
});

test("公開の箱にもう置いた動画は、読み出す前に断る（同じ署名つきの URL で上げ直して、50MB の確かめを繰り返させない）", async () => {
  const ok = good();
  const reads = { n: 0 };
  const buckets: Buckets = { [VIDEO_INCOMING]: new Map([[PATH, blob(ok)]]) };
  const store = fakeStore(buckets, undefined, reads);
  await publishVideo(store, PATH, "mov");
  assert.equal(reads.n, 1, "試験の形: 1回目は読み出して置いた");
  for (let i = 0; i < 3; i++) {
    // 同じパスの incoming に上げ直して、もう一度確かめを頼む
    buckets[VIDEO_INCOMING]!.set(PATH, blob(ok));
    await assert.rejects(publishVideo(store, PATH, "mov"), VideoRefused);
    assert.equal(buckets[VIDEO_INCOMING]!.has(PATH), false, "上げ直した物も incoming から消す");
  }
  assert.equal(reads.n, 1, "2回目からは読み出さない");
});

test("公開の箱に同じパスの物があれば、上書きせずに断る", async () => {
  const ok = good();
  const before = blob(new Uint8Array([1, 2, 3]));
  const buckets: Buckets = { [VIDEO_INCOMING]: new Map([[PATH, blob(ok)]]), [VIDEO_BUCKET]: new Map([[PATH, before]]) };
  await assert.rejects(publishVideo(fakeStore(buckets), PATH, "mov"), VideoRefused);
  assert.equal(buckets[VIDEO_BUCKET]!.get(PATH), before, "前の物はそのまま");
});
