/* 上がった動画を確かめて、公開の箱へ置く（lib/post-video-server.ts の verifyVideoUpload から呼ぶ）。
   置き場（Supabase Storage の service role）は外から渡す。試験では作り物を渡す（tests/unit/post-video-publish.test.ts）。
   断るときは VideoRefused を投げる（呼び手が画面の文にする）。incoming の物は、断っても通っても消す。
   ▼公開の箱には「確かめた中身そのもの」を書く（incoming のパスを move しない）
   確かめの最中に incoming の物が消されて同じパスへ上げ直されると、move では確かめていない中身が公開される
   （署名つきの URL は中身を決めない）。読んだバイトをそのまま公開の箱へ書けば、その道は無い。
   ▼もう公開の箱にあるパスは、読み出す前に断る
   署名つきの URL は2時間使えるので、同じパスへ上げ直しては確かめを頼める。確かめのたびに 50MB を読み出させないよう、
   置き終えたパスは読まずに断る（回数の枠は、呼び手の videoCheckUser。lib/rate-limit-rules.ts） */
import { VIDEO_MAX_BYTES, VIDEO_MESSAGES, VIDEO_MIME, VideoError, inspectVideo, type VideoExt } from "./video-meta.ts";

type StoreError = { message: string } | null;

/** 使う所だけの形（createServiceClient().storage と同じ） */
export type VideoStore = {
  from: (bucket: string) => {
    exists: (path: string) => PromiseLike<{ data: boolean | null; error: StoreError }>;
    download: (path: string) => PromiseLike<{ data: Blob | null; error: StoreError }>;
    upload: (path: string, body: Uint8Array, options: { contentType: string; upsert: boolean }) => PromiseLike<{ error: StoreError }>;
    remove: (paths: string[]) => PromiseLike<{ error: StoreError }>;
  };
};

export class VideoRefused extends Error {}

export const VIDEO_INCOMING = "post-videos-incoming";
export const VIDEO_BUCKET = "post-videos";

/** incoming の path を読み直して確かめ、通れば、確かめた中身を公開の箱の同じ path へ書く（上書きはしない） */
export async function publishVideo(store: VideoStore, path: string, ext: VideoExt): Promise<void> {
  const drop = async () => {
    const r = await store.from(VIDEO_INCOMING).remove([path]);
    if (r.error) console.error("[video] incoming の動画を消せませんでした", r.error.message);
  };
  // 置き終えたパス（公開の箱にある）は、読み出す前に断る。上げ直された incoming の物も消す。
  // 確かめられないとき（置き場の不調）は先へ進む（公開の箱へは上書きしないので、置き終えた物は変わらない）
  const done = await Promise.resolve(store.from(VIDEO_BUCKET).exists(path)).catch(() => null);
  if (done?.data === true) {
    await drop();
    console.warn("[video] 置き終えたパスの確かめを断りました");
    throw new VideoRefused("動画をもう一度選び直してください。");
  }

  const { data, error } = await store.from(VIDEO_INCOMING).download(path);
  if (error || !data) throw new VideoRefused("動画が見つかりません。もう一度選び直してください。");
  const refuse = async (message: string, why: string): Promise<never> => {
    await drop();
    console.warn("[video] 動画を断りました", why);
    throw new VideoRefused(message);
  };

  if (data.size > VIDEO_MAX_BYTES) await refuse(VIDEO_MESSAGES.big, "size");
  // 置いたときの種類（Content-Type）も、拡張子と合っていること（公開の箱はこの種類で配る）
  const type = (data.type ?? "").split(";")[0]!.trim().toLowerCase();
  if (type !== VIDEO_MIME[ext]) await refuse(VIDEO_MESSAGES.format, `type ${type}`);
  const bytes = new Uint8Array(await data.arrayBuffer());
  try {
    inspectVideo(bytes, ext);
  } catch (e) {
    if (e instanceof VideoError) await refuse(e.message, `${e.code} ${String(e.cause ?? "")}`);
    // 思わない失敗でも incoming に残さない（同じパスで確かめを繰り返させない）
    await drop();
    throw e;
  }

  const put = await store.from(VIDEO_BUCKET).upload(path, bytes, { contentType: VIDEO_MIME[ext], upsert: false });
  if (put.error) {
    console.error("[video] 公開の箱へ置けませんでした", put.error.message);
    await refuse("動画を置けませんでした。時間をおいて、もう一度お試しください。", "upload");
  }
  // 確かめ終えた incoming の物は消す（消せなくても使われない。毎日の cleanup が拾う）
  await drop();
}
