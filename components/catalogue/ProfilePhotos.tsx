"use client";
/* 出品者のページの自己紹介の下に並ぶプロフィール写真（最大6枚）。押すと画面いっぱいの窓（PhotoViewer）で大きく見られ、
   「前の写真」「次の写真」で送れる。左右の矢印キーでも送れ、Esc と「閉じる」と写真の外を押すと閉じる */
import { useState } from "react";
import PhotoViewer from "./PhotoViewer";

export default function ProfilePhotos({ urls }: { urls: string[] }) {
  const [index, setIndex] = useState<number | null>(null);

  if (urls.length === 0) return null;

  return (
    <>
      <ul className="profile-photos" aria-label="プロフィール写真">
        {urls.map((url, i) => (
          <li key={url}>
            <button type="button" className="profile-photo" aria-label={`写真 ${i + 1} を大きく見る`} onClick={() => setIndex(i)}>
              <img src={url} alt="" loading="lazy" decoding="async" />
            </button>
          </li>
        ))}
      </ul>
      {index !== null ? (
        <PhotoViewer
          photos={urls.map((src, i) => ({ src, alt: `写真 ${i + 1}` }))}
          index={index}
          label="プロフィール写真"
          onIndex={setIndex}
          onClose={() => setIndex(null)}
        />
      ) : null}
    </>
  );
}
