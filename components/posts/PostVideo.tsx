"use client";
/* つぶやきの動画（一覧・個別のページ・出品者のページ・マイページ・管理画面で同じ部品）。
   操作の部品を出し、勝手に再生しない。音は最初は消しておく（muted は属性だけだと付かないことがあるので、読み込んだあとにも入れる）。
   最初のコマの絵（poster）が無いときは #t=0.001 を付け、iPhone でも最初のコマが出るようにする。 */
import { useEffect, useRef } from "react";
import "./post-video.css";

export default function PostVideo({ url, posterUrl, className }: { url: string; posterUrl?: string | null; className?: string }) {
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const v = ref.current;
    if (!v) return;
    v.defaultMuted = true;
    v.muted = true;
  }, []);
  return (
    <div className={`pp-video${className ? ` ${className}` : ""}`}>
      <video
        ref={ref}
        src={posterUrl ? url : `${url}#t=0.001`}
        poster={posterUrl ?? undefined}
        controls
        playsInline
        muted
        preload="metadata"
        controlsList="nodownload"
        aria-label="動画"
      />
    </div>
  );
}
