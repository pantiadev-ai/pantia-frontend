"use client";
/* つぶやきの投稿欄（見本 tweets.html の composer）。/tweets・/timeline・/mypage/tweets で使う。
   本文（DB の上限140字）・画像（4枚まで）か動画（1本）・商品の紐づけ。投稿したら欄を空にして画面を読み直す。
   出品者でない・本人確認の前などは、action が返した文をそのまま出す。
   送り先（api）と出品者の id（actAs）を渡すと、管理画面・店舗からキャラとしてつぶやける（既定は本人の server action）。
   上げ終わって投稿していない動画は、欄が消えたら（管理画面でキャラを替えた・画面を離れた）置き場からその場で消す。
   閉じた・読み込み直したときなど、ここで消せなかった物は、定期の掃除（post_media_orphans・20 時間より前の物）が消す。 */
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import ImageUploader, { type UploadedImage } from "@/components/ImageUploader";
import { FormMessage, useAction } from "@/components/useAction";
import { POST_URL_ERROR, containsUrl } from "@/lib/post-url";
import { SELLER_API, type PostComposerApi } from "./composer-api";
import VideoPicker, { type PostVideoValue } from "./VideoPicker";

export type PostComposerProps = {
  /** 紐づけられる自分の出品（公開中のもの） */
  listings: { id: string; title: string }[];
  /** 見本のクラスに合わせるときの囲いのクラス（composer に足す） */
  className?: string;
  /** 送り先（既定は出品者本人） */
  api?: PostComposerApi;
  /** だれとしてつぶやくか（キャラの id）。送り先の各関数の最後の引数に渡す */
  actAs?: string;
};

const MAX = 140;
const WARN = 120;

export default function PostComposer({ listings, className, api = SELLER_API, actAs }: PostComposerProps) {
  const router = useRouter();
  const { pending, error, message, run } = useAction();
  const [text, setText] = useState("");
  const [images, setImages] = useState<UploadedImage[]>([]);
  const [listingId, setListingId] = useState("");
  const [showImages, setShowImages] = useState(false);
  const [showListing, setShowListing] = useState(false);
  const [video, setVideo] = useState<PostVideoValue | null>(null);
  const [showVideo, setShowVideo] = useState(false);
  const [videoBusy, setVideoBusy] = useState(false);
  const [imageBusy, setImageBusy] = useState(false);
  const area = useRef<HTMLTextAreaElement>(null);

  // 投稿したら video は空になる（下の submit）。残っていれば、つぶやきに付いていない動画（と最初のコマの絵）
  const dropUnposted = useEffectEvent(() => {
    if (video) void api.discardVideo?.({ path: video.path, posterPath: video.posterPath }, actAs).catch(() => null);
  });
  useEffect(() => () => dropUnposted(), []);

  const count = Array.from(text).length;
  const empty = text.trim() === "";
  const over = count > MAX;
  const hasUrl = containsUrl(text);

  function addHashtag() {
    setText((t) => (t === "" || /\s$/.test(t) ? `${t}#` : `${t} #`));
    area.current?.focus();
  }

  function submit() {
    if (empty || over || hasUrl || pending || videoBusy || imageBusy) return;
    run(
      () =>
        api.create(
          {
            body: text,
            imagePaths: images.map((i) => i.path),
            listingId: listingId || null,
            videoPath: video?.path ?? null,
            posterPath: video?.posterPath ?? null,
          },
          actAs,
        ),
      () => {
        setText("");
        setImages([]);
        setVideo(null);
        setShowVideo(false);
        setListingId("");
        setShowImages(false);
        setShowListing(false);
        router.refresh();
      },
    );
  }

  return (
    <div className={`composer${className ? ` ${className}` : ""}`}>
      <div className="composer-top">
        <div className="comp-avatar" aria-hidden="true">
          ✏️
        </div>
        <textarea
          ref={area}
          className="comp-textarea"
          placeholder="今日のことをつぶやいてみよう🌸 出品のお知らせ、日常のひとことなど気軽に投稿してね"
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) submit();
          }}
          aria-label="つぶやきの本文"
          disabled={pending}
        />
      </div>

      {(showImages || images.length > 0) && (
        <div className="comp-img-preview">
          <ImageUploader
            kind="post"
            value={images}
            onChange={setImages}
            max={4}
            disabled={pending || !!video || videoBusy}
            onBusy={setImageBusy}
            label="写真を追加"
            upload={(fd) => {
              if (actAs) fd.set("actAs", actAs);
              return api.uploadImage(fd);
            }}
          />
        </div>
      )}

      {(showVideo || video) && (
        <VideoPicker
          value={video}
          onChange={setVideo}
          api={api}
          actAs={actAs}
          disabled={pending || imageBusy}
          blockedReason={images.length > 0 ? "写真と動画は一緒に付けられません。動画にするときは、先に写真を外してください。" : null}
          onBusy={setVideoBusy}
        />
      )}

      {showListing && (
        <div className="pp-comp-listing">
          {listings.length === 0 ? (
            <p className="pp-note">紐づけられる公開中の出品がありません。</p>
          ) : (
            <select
              className="pp-select"
              value={listingId}
              onChange={(e) => setListingId(e.target.value)}
              aria-label="紐づける商品"
              disabled={pending}
            >
              <option value="">商品を紐づけない</option>
              {listings.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.title}
                </option>
              ))}
            </select>
          )}
        </div>
      )}

      <div className="comp-footer">
        <div className="comp-tools">
          <button
            type="button"
            className={`comp-tool${showImages || images.length > 0 ? " on" : ""}`}
            title="画像を追加"
            aria-label="画像を追加"
            onClick={() => setShowImages((s) => !s || images.length > 0)}
            disabled={!!video || videoBusy}
          >
            🖼
          </button>
          <button
            type="button"
            className={`comp-tool${showVideo || video ? " on" : ""}`}
            title="動画を追加"
            aria-label="動画を追加"
            onClick={() => setShowVideo((s) => !s || !!video || videoBusy)}
            disabled={images.length > 0 || imageBusy}
          >
            🎬
          </button>
          <button
            type="button"
            className={`comp-tool${showListing || listingId ? " on" : ""}`}
            title="商品を添付"
            aria-label="商品を添付"
            onClick={() => setShowListing((s) => !s || listingId !== "")}
          >
            🛍
          </button>
          <button type="button" className="comp-tool" title="ハッシュタグ" aria-label="ハッシュタグ" onClick={addHashtag}>
            ＃
          </button>
        </div>
        <div className="comp-right">
          <span className={`comp-count${over ? " over" : count > WARN ? " warn" : ""}`} aria-live="polite">
            {count}/{MAX}
          </span>
          <button type="button" className="btn-post" onClick={submit} disabled={empty || over || hasUrl || pending || videoBusy || imageBusy}>
            {pending ? "送信中…" : "つぶやく"}
          </button>
        </div>
      </div>
      <FormMessage error={hasUrl ? POST_URL_ERROR : error} message={message} />
    </div>
  );
}
