/* つぶやきの動画（ブラウザだけ）。上げる前に、この端末で位置情報などのメタデータを消し（lib/video-meta.ts）、
   一覧で見せる最初のコマの絵（poster）を作り、署名つきの URL へ直接上げる。
   ここで消すのは「うっかり漏れ」を止めるため。サーバーでも同じ箱を読み直して確かめる（lib/post-video-server.ts）。 */
import { createClient } from "@/lib/supabase/browser";
import { VIDEO_MAX_BYTES, VIDEO_MESSAGES, VIDEO_MIME, VideoError, cleanVideo, type VideoExt } from "@/lib/video-meta";

export type PreparedVideo = { blob: Blob; ext: VideoExt; seconds: number };

/** 選んだファイルを読み、メタデータを消した作り直しを返す（だめなら VideoError。画面にそのまま出せる文） */
export async function prepareVideoFile(file: File): Promise<PreparedVideo> {
  if (file.size === 0) throw new VideoError("broken");
  if (file.size > VIDEO_MAX_BYTES) throw new VideoError("big");
  let bytes: Uint8Array;
  try {
    bytes = new Uint8Array(await file.arrayBuffer());
  } catch {
    throw new VideoError("broken");
  }
  const c = cleanVideo(bytes);
  // 映像と音の中身は元のファイルの切り出しのまま（写さない）。書き直した箱と 0 の埋めだけを新しく作る
  const parts: BlobPart[] = c.parts.map((p) =>
    "range" in p ? file.slice(p.range[0], p.range[1]) : "bytes" in p ? (p.bytes as Uint8Array<ArrayBuffer>) : new Uint8Array(p.zeros),
  );
  return { blob: new Blob(parts, { type: VIDEO_MIME[c.ext] }), ext: c.ext, seconds: c.seconds };
}

function within<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((ok, ng) => {
    const t = setTimeout(() => ng(new Error("timeout")), ms);
    p.then(
      (v) => {
        clearTimeout(t);
        ok(v);
      },
      (e) => {
        clearTimeout(t);
        ng(e);
      },
    );
  });
}

/** 最初のあたりのコマを JPEG の絵にする（長辺 720px）。この端末で再生できない形式（Windows の HEVC など）なら null */
export async function posterOf(blob: Blob, maxSide = 720): Promise<Blob | null> {
  const url = URL.createObjectURL(blob);
  const video = document.createElement("video");
  video.muted = true;
  video.playsInline = true;
  video.preload = "auto";
  try {
    const loaded = new Promise<void>((ok, ng) => {
      video.onloadeddata = () => ok();
      video.onerror = () => ng(new Error("decode"));
    });
    video.src = url;
    await within(loaded, 8000);
    const at = Math.min(0.1, Number.isFinite(video.duration) ? video.duration / 2 : 0.1);
    if (at > 0) {
      const seeked = new Promise<void>((ok) => {
        video.onseeked = () => ok();
      });
      video.currentTime = at;
      await within(seeked, 5000);
    }
    const w = video.videoWidth;
    const h = video.videoHeight;
    if (!w || !h) return null;
    const scale = Math.min(1, maxSide / Math.max(w, h));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(w * scale));
    canvas.height = Math.max(1, Math.round(h * scale));
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    return await new Promise<Blob | null>((r) => canvas.toBlob(r, "image/jpeg", 0.85));
  } catch {
    return null;
  } finally {
    video.removeAttribute("src");
    video.load();
    URL.revokeObjectURL(url);
  }
}

/** 署名つきの URL へ上げる（非公開の箱 post-videos-incoming の、サーバーが決めた1つのパスにだけ書ける） */
export async function uploadVideoBlob(path: string, token: string, v: PreparedVideo): Promise<void> {
  const { error } = await createClient()
    .storage.from("post-videos-incoming")
    .uploadToSignedUrl(path, token, v.blob, { contentType: VIDEO_MIME[v.ext], upsert: false });
  if (error) throw new Error(error.message);
}

export { VIDEO_MESSAGES };
