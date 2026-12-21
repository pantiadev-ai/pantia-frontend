"use client";
/* 出品者のページの頭の写真の下に出るアイコンの丸。押すと全画面の窓（PhotoViewer）でアイコンを大きく見られる。
   2026-12-21 社長「キャラごとのページの画像表示に関して、アイコンの画像をタッチしたら大きく表示されるようにしてほしい」。
   窓の並びはカバー・アイコン・プロフィール写真で、アイコンの位置から開く（前と次の写真で、ほかの写真も送れる）。
   アイコンが無い人（頭文字の代わりの絵）は、今までどおり押せない丸のまま。
   ・押して開くのをやめるとき: app/sellers/[id]/page.tsx で、この部品を元の <div className="profile-avatar"> に戻す */
import { useRef, useState, type ReactNode } from "react";
import PhotoViewer, { type ViewerPhoto } from "./PhotoViewer";

type Props = {
  /** 窓で送る写真の並び（カバー・アイコン・プロフィール写真） */
  photos: ViewerPhoto[];
  /** 並びの中のアイコンの位置。アイコンが無ければ -1 */
  at: number;
  name: string;
  /** アイコンが無いときに丸に出す代わりの絵（頭文字など） */
  fallback: ReactNode;
};

export default function AvatarPhoto({ photos, at, name, fallback }: Props) {
  const [index, setIndex] = useState<number | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const icon = photos[at];

  if (!icon) return <div className="profile-avatar">{fallback}</div>;

  // 閉じたら押したアイコンへフォーカスを戻す。Safari（WebKit）はボタンを押してもフォーカスを移さないので、
  // 窓（dialog）が覚えている「開く前のフォーカス」が無く、自分で戻さないと iPhone で戻らなかった（Chrome は窓が戻す）
  const close = () => {
    setIndex(null);
    button.current?.focus();
  };

  return (
    <>
      <button ref={button} type="button" className="profile-avatar avatar-photo" aria-label={`${name}のアイコンを大きく見る`} onClick={() => setIndex(at)}>
        <img src={icon.src} alt="" />
        {/* 押せる印（頭の写真の「🔍 大きく見る」と同じ考え方）。丸が小さいので虫眼鏡だけを、オンラインの印と反対の左下に出す */}
        <span className="avatar-photo-hint" aria-hidden="true">
          🔍
        </span>
      </button>
      {index !== null ? <PhotoViewer photos={photos} index={index} label={`${name}の写真`} onIndex={setIndex} onClose={close} /> : null}
    </>
  );
}
