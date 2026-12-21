"use client";
/* つぶやきに付ける動画を選ぶ欄（1本まで。投稿欄・マイページの編集・管理画面で同じ部品）。
   ① この端末で、撮った場所などのメタデータを消す（lib/video-client.ts）・最初のコマの絵を作る
   ② 送り先に署名つきの URL を頼み、直接上げる → ③ サーバーが確かめて公開の箱へ移す → ④ 絵を写真と同じ道で上げる
   どこかで断られたら、その文を出す（サーバーの文はそのまま、通信の失敗は言い換える）。
   欄が消えたら（編集をやめた・キャラを替えた）、次の送りはしない。上げ終わった物は、その場で消すよう送り先に頼む（discardVideo）。 */
import { useEffect, useRef, useState } from "react";
import { VIDEO_MAX_BYTES, VIDEO_MAX_SECONDS, VIDEO_SIZE_HINT, VideoError } from "@/lib/video-meta";
import { posterOf, prepareVideoFile, uploadVideoBlob } from "@/lib/video-client";
import type { PostComposerApi } from "./composer-api";
import PostVideo from "./PostVideo";

export type PostVideoValue = { path: string; url: string; posterPath: string | null; posterUrl: string | null };

const ACCEPT = "video/mp4,video/quicktime,.mp4,.mov";

class Refused extends Error {}

export default function VideoPicker({
  value,
  onChange,
  api,
  actAs,
  disabled = false,
  blockedReason = null,
  onBusy,
}: {
  value: PostVideoValue | null;
  onChange: (next: PostVideoValue | null) => void;
  api: Pick<PostComposerApi, "prepareVideo" | "finalizeVideo" | "uploadImage" | "discardVideo">;
  actAs?: string;
  disabled?: boolean;
  /** 選べない理由（写真を付けているときなど）。あれば選ぶボタンを止めて、この文を出す */
  blockedReason?: string | null;
  onBusy?: (busy: boolean) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusyText] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // 欄が消えたあと（編集をやめた・キャラを替えた）は、次の送り（上げ・確かめ・絵）をせず、結果も親に渡さない。
  // 上げた物はその場で消す（翌日の cleanup まで公開の箱に残さない）
  const alive = useRef(false);
  // この欄で上げた動画（つぶやきに付く前の物）。外したら、置き場からその場で消す（元から付いていた動画は、保存のときにサーバーが消す）
  const mine = useRef(new Set<string>());
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      onBusy?.(false);
    };
  }, [onBusy]);

  function setBusy(text: string | null) {
    if (!alive.current) return;
    setBusyText(text);
    onBusy?.(text !== null);
  }

  async function pick(file: File) {
    setError(null);
    setBusy("この端末で、撮った場所などの情報を消しています…");
    const stopped = () => !alive.current;
    // 署名つきの URL をもらったあとは、うまくいって親に渡すまで、ここに上げ先を持つ（やめた・失敗したら消す）
    let pending: { path: string; posterPath: string | null } | null = null;
    let failed = false;
    try {
      const v = await prepareVideoFile(file);
      const poster = await posterOf(v.blob);
      if (stopped()) return;
      setBusy("動画を上げています…");
      const prep = await api.prepareVideo({ ext: v.ext, size: v.blob.size }, actAs);
      if (stopped()) return;
      if (!prep.ok || !prep.data) throw new Refused(prep.ok ? "動画を上げる準備ができませんでした。" : prep.error);
      pending = { path: prep.data.path, posterPath: null };
      try {
        await uploadVideoBlob(prep.data.path, prep.data.token, v);
      } catch {
        throw new Refused("動画を上げられませんでした。通信の良い所で、もう一度お試しください。");
      }
      if (stopped()) return;
      setBusy("サーバーで確かめています…");
      const fin = await api.finalizeVideo(prep.data.path, actAs);
      if (stopped()) return;
      if (!fin.ok || !fin.data) throw new Refused(fin.ok ? "動画を確かめられませんでした。" : fin.error);
      let posterUrl: string | null = null;
      if (poster) {
        const fd = new FormData();
        fd.set("kind", "post");
        fd.set("file", new File([poster], "poster.jpg", { type: "image/jpeg" }));
        if (actAs) fd.set("actAs", actAs);
        // 絵は無くても動画は使える（一覧では最初のコマを読み込んで出す）
        const r = await api.uploadImage(fd).catch(() => null);
        if (r?.ok && r.data) {
          pending.posterPath = r.data.path;
          posterUrl = r.data.url;
        }
      }
      if (stopped()) return;
      mine.current.add(fin.data.path);
      onChange({ path: fin.data.path, url: fin.data.url, posterPath: pending.posterPath, posterUrl });
      pending = null;
    } catch (e) {
      failed = true;
      if (alive.current) setError(e instanceof VideoError || e instanceof Refused ? e.message : "動画を読み込めませんでした。別の動画でお試しください。");
    } finally {
      // やめた・途中で失敗した動画は、親に渡していないので使われない。置き場からその場で消す（無い物を消しても害は無い）
      if (pending && (stopped() || failed)) void api.discardVideo?.(pending, actAs).catch(() => null);
      setBusy(null);
      if (input.current) input.current.value = "";
    }
  }

  const off = disabled || busy !== null || !!blockedReason;

  function remove() {
    if (value && mine.current.delete(value.path)) void api.discardVideo?.({ path: value.path, posterPath: value.posterPath }, actAs).catch(() => null);
    onChange(null);
  }

  return (
    <div className="pp-vpick">
      {value ? (
        <>
          <PostVideo url={value.url} posterUrl={value.posterUrl} className="small" />
          <div className="pp-vpick-row">
            <button type="button" className="pp-vpick-remove" onClick={remove} disabled={disabled}>
              動画を外す
            </button>
          </div>
        </>
      ) : (
        <div className="pp-vpick-row">
          <label className="pp-vpick-btn" aria-disabled={off}>
            🎬 動画を選ぶ
            <input
              ref={input}
              type="file"
              accept={ACCEPT}
              aria-label="動画を選ぶ"
              disabled={off}
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void pick(f);
              }}
            />
          </label>
          {busy && (
            <span className="pp-vpick-busy" role="status">
              {busy}
            </span>
          )}
        </div>
      )}
      {blockedReason && !value && <p className="pp-vpick-note">{blockedReason}</p>}
      {error && (
        <p className="pp-vpick-error" role="alert">
          {error}
        </p>
      )}
      <p className="pp-vpick-note">
        動画は1本・{VIDEO_MAX_SECONDS}秒・{VIDEO_MAX_BYTES / 1024 / 1024}MBまで（MP4・MOV）。{VIDEO_SIZE_HINT}撮った場所の情報（位置情報）は、上げる前にこの端末で消します。顔・住所・他人が写らないようにしてください。
      </p>
    </div>
  );
}
