"use client";
/* 出品者のページの頭の写真（カバー、無ければアイコン）。大きく出し、押すと全画面の窓で見られる（カバーとアイコンの両方があれば窓で送れる）。
   2026-12-20 先方「女の子のTOP画像を大きく見たい。以前変えてもらったが、小さくてこれでは購入しないかなと思った」。
   本番の出品者の多くはカバーが無く、頭は飾りの帯・女の子の写真は 88px の丸だけだった。
   ・大きく出すのだけやめるとき: styles/seller-profile.css の「頭の写真」の塊を消す
   ・押して開くのだけやめるとき: 下の button を div にして aria-label と onClick を外し、PhotoViewer を消す */
import { useState } from "react";
import PhotoViewer, { type ViewerPhoto } from "./PhotoViewer";

export default function HeadPhoto({ photos, name }: { photos: ViewerPhoto[]; name: string }) {
  const [index, setIndex] = useState<number | null>(null);
  const head = photos[0];

  // 写真が1枚も無いときは、今までどおりの飾りの帯（大きくしない）
  if (!head) return <div className="cover-img">🌸 💕 ✨ 🎀 💗</div>;

  return (
    <>
      <button type="button" className="cover-img cover-photo" aria-label={`${name}の写真を大きく見る`} onClick={() => setIndex(0)}>
        {/* 写真は切らずに全体を出し、左右（上下）の余りは同じ写真をぼかして埋める */}
        <img src={head.src} alt="" aria-hidden="true" className="cover-photo-bg" decoding="async" />
        <img src={head.src} alt="" className="cover-photo-img" fetchPriority="high" />
        <span className="cover-photo-hint" aria-hidden="true">
          🔍 大きく見る
        </span>
      </button>
      {index !== null ? <PhotoViewer photos={photos} index={index} label={`${name}の写真`} onIndex={setIndex} onClose={() => setIndex(null)} /> : null}
    </>
  );
}
