"use client";
/* 管理画面のつぶやきの投稿欄。上でキャラを選び、下はふつうの投稿欄（PostComposer）と同じ（文・写真・動画・商品の紐づけ）。
   送り先は管理画面の server action（ADMIN_POST_API）で、選んだキャラの id を actAs で渡す。 */
import { useState } from "react";
import PostComposer from "@/components/posts/PostComposer";
import { ADMIN_POST_API } from "./admin-post-api";
import PostAuthorPicker, { type PostAuthorOption } from "./PostAuthorPicker";

export default function AdminPostPanel({
  options,
  listings,
  initial,
}: {
  options: PostAuthorOption[];
  /** キャラごとの公開中の出品（紐づけ用） */
  listings: Record<string, { id: string; title: string }[]>;
  initial: string;
}) {
  const [actAs, setActAs] = useState(options.some((o) => o.id === initial && !o.blocked) ? initial : "");
  return (
    <div className="adm-post-panel">
      <PostAuthorPicker options={options} value={actAs} onChange={setActAs} />
      {actAs ? (
        <div className="pg-mypage adm-post-composer">
          {/* キャラを替えたら欄を作り直す（前のキャラのフォルダに上げた写真・動画を持ち越さない） */}
          <PostComposer key={actAs} listings={listings[actAs] ?? []} className="pp-in-card" api={ADMIN_POST_API} actAs={actAs} />
        </div>
      ) : (
        <p className="adm-hint">キャラを選ぶと、投稿欄が出ます。</p>
      )}
    </div>
  );
}
