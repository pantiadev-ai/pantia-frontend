"use client";
/* 写真を画面いっぱいの窓（dialog）で大きく見る。プロフィール写真（ProfilePhotos）と、出品者のページの頭の写真（HeadPhoto）・アイコンの丸（AvatarPhoto）で使う。
   2枚以上なら「前の写真」「次の写真」と左右の矢印キーで送れる。Esc・「閉じる」・写真の外の暗い所を押すと閉じる。
   開いている間だけ描く（親が usePhotoViewer で index を持つ）。窓は body の直下へ portal で出す（板の backdrop-filter の中に閉じ込めない。MobileMenu と同じ） */
import { useEffect, useRef, useState, type KeyboardEvent, type MouseEvent } from "react";
import { createPortal } from "react-dom";

export type ViewerPhoto = { src: string; alt: string };

/** 窓の開け閉め（開いている写真の番号）。閉じたら押したボタンへフォーカスを戻す。
    Safari（WebKit）はボタンを押してもフォーカスを移さないので、窓（dialog）が覚えている「開く前のフォーカス」が無く、
    窓任せでは iPhone で戻らなかった（Chrome は窓が戻す。2026-12-21）。開くときに押した物を覚えておき、窓が閉じた知らせで戻す */
export function usePhotoViewer() {
  const [index, setIndex] = useState<number | null>(null);
  const opener = useRef<HTMLElement | null>(null);
  const open = (i: number, from: HTMLElement) => {
    opener.current = from;
    setIndex(i);
  };
  const close = () => {
    setIndex(null);
    opener.current?.focus();
  };
  return { index, setIndex, open, close };
}

type Props = {
  photos: ViewerPhoto[];
  index: number;
  /** 窓の名前（読み上げで使う） */
  label: string;
  onIndex: (i: number) => void;
  onClose: () => void;
};

export default function PhotoViewer({ photos, index, label, onIndex, onClose }: Props) {
  const box = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    if (box.current && !box.current.open) box.current.showModal();
  }, []);

  // 閉じるのは dialog の close() に任せ、親へは dialog の onClose だけで知らせる（Esc と同じ道）。
  // 親が先に窓を消すと、開く前に押したボタンへフォーカスが戻らなかった
  const close = () => box.current?.close();
  const many = photos.length > 1;
  const step = (d: -1 | 1) => onIndex((index + d + photos.length) % photos.length);
  const onKey = (e: KeyboardEvent<HTMLDialogElement>) => {
    if (!many) return;
    if (e.key === "ArrowLeft") step(-1);
    if (e.key === "ArrowRight") step(1);
  };
  // 写真の外（暗い所）を押したら閉じる。写真やボタンを押したときは閉じない。
  // 写真の横の余りは窓ではなく中の箱なので、押された物が写真・ボタンかどうかで見分ける（窓そのものだけだと、スマホで押せる所がほとんど無かった）
  const onBackdrop = (e: MouseEvent<HTMLDialogElement>) => {
    if (!(e.target as Element).closest("img, button")) close();
  };
  const photo = photos[index];
  if (!photo) return null;

  return createPortal(
    <dialog ref={box} className="pt-photo-viewer" aria-label={label} onClose={onClose} onKeyDown={onKey} onClick={onBackdrop}>
      <div className="pt-photo-viewer-top">
        <p className="pt-photo-viewer-count">{many ? `${index + 1} / ${photos.length}` : ""}</p>
        <button type="button" className="pt-photo-viewer-close" onClick={close}>
          <span aria-hidden="true">✕</span> 閉じる
        </button>
      </div>
      <div className="pt-photo-viewer-body">
        <img src={photo.src} alt={photo.alt} />
      </div>
      {many ? (
        <div className="pt-photo-viewer-nav">
          <button type="button" onClick={() => step(-1)}>
            <span aria-hidden="true">‹</span> 前の写真
          </button>
          <button type="button" onClick={() => step(1)}>
            次の写真 <span aria-hidden="true">›</span>
          </button>
        </div>
      ) : null}
    </dialog>,
    document.body,
  );
}
