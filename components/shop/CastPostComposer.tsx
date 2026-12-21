"use client";
/* 店舗がキャラとしてつぶやく投稿欄（/shop/casts/<id>）。本文（140字）・画像（4枚まで）・商品の紐づけ。
   つなぎの部品: F（0038）の PostComposer が main に入ったら、<PostComposer key={actAs} api={SHOP_POST_API} actAs={actAs} /> に替えて、
   この部品は消す（動画もそこで使えるようになる）。送り先 createCastPost は F の PostComposerApi.create と同じ形。 */
import { useState } from "react";
import { useRouter } from "next/navigation";
import ImageUploader, { type UploadedImage } from "@/components/ImageUploader";
import { FormMessage, useAction } from "@/components/useAction";
import { createCastPost } from "@/lib/actions/shop-posts";

const MAX = 140;

export default function CastPostComposer({ actAs, listings }: { actAs: string; listings: { id: string; title: string }[] }) {
  const router = useRouter();
  const { pending, error, message, run } = useAction();
  const [text, setText] = useState("");
  const [images, setImages] = useState<UploadedImage[]>([]);
  const [listingId, setListingId] = useState("");

  const count = Array.from(text).length;
  const over = count > MAX;
  const empty = text.trim() === "";

  function submit() {
    if (empty || over || pending) return;
    run(
      () => createCastPost({ body: text, imagePaths: images.map((i) => i.path), listingId: listingId || null }, actAs),
      () => {
        setText("");
        setImages([]);
        setListingId("");
        router.refresh();
      },
    );
  }

  return (
    <div className="mp-form">
      <div className="mp-field">
        <label className="mp-label" htmlFor={`cp-${actAs}`}>
          本文
        </label>
        <textarea
          id={`cp-${actAs}`}
          className="mp-textarea"
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder="いまどうしてる？"
          disabled={pending}
        />
        <span className="mp-hint" aria-live="polite" style={over ? { color: "var(--danger, #d33)" } : undefined}>
          {count}/{MAX}字
        </span>
      </div>
      <div className="mp-field">
        <span className="mp-label">写真（4枚まで）</span>
        <ImageUploader kind="post" value={images} onChange={setImages} max={4} disabled={pending} label="写真を追加" actAs={actAs} />
      </div>
      {listings.length > 0 && (
        <div className="mp-field">
          <label className="mp-label" htmlFor={`cpl-${actAs}`}>
            商品を紐づける（任意）
          </label>
          <select id={`cpl-${actAs}`} className="mp-select" value={listingId} onChange={(e) => setListingId(e.target.value)} disabled={pending}>
            <option value="">紐づけない</option>
            {listings.map((l) => (
              <option key={l.id} value={l.id}>
                {l.title}
              </option>
            ))}
          </select>
        </div>
      )}
      <FormMessage error={error} message={message} />
      <div className="mp-actions">
        <button type="button" className="mp-btn primary" onClick={submit} disabled={empty || over || pending}>
          {pending ? "送信中…" : "このキャラでつぶやく"}
        </button>
      </div>
    </div>
  );
}
