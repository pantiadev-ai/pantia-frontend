"use client";
/* 管理画面のつぶやきの投稿欄。上でキャラを選び、下はふつうの投稿欄（PostComposer）と同じ（文・写真・動画・商品の紐づけ）。
   送り先は管理画面の server action（ADMIN_POST_API）で、選んだキャラの id を actAs で渡す。
   だれとしてつぶやくかは URL（/admin/tweets?as=<キャラの id>）だけで決める。選ぶ欄を替えると URL を替え、サーバーがそのキャラを
   確かめて出し直す。一覧のキャラの名前を押したときも同じ道になり、選んだキャラと投稿者がずれない（画面の中に別の状態を持たない）。 */
import { useRouter } from "next/navigation";
import { useTransition } from "react";
import PostComposer from "@/components/posts/PostComposer";
import { ADMIN_POST_API } from "./admin-post-api";
import PostAuthorPicker, { type PostAuthorOption } from "./PostAuthorPicker";

export default function AdminPostPanel({
  options,
  listings,
  actAs,
}: {
  options: PostAuthorOption[];
  /** 選んだキャラの公開中の出品（紐づけ用） */
  listings: { id: string; title: string }[];
  /** 選んだキャラの id（選べないキャラ・未選択なら ""） */
  actAs: string;
}) {
  const router = useRouter();
  const [moving, startMoving] = useTransition();
  return (
    <div className="adm-post-panel">
      <PostAuthorPicker
        options={options}
        value={actAs}
        disabled={moving}
        onChange={(id) => startMoving(() => router.push(id ? `/admin/tweets?as=${id}` : "/admin/tweets"))}
      />
      {actAs ? (
        <div className="pg-mypage adm-post-composer">
          {/* キャラを替えたら欄を作り直す（前のキャラのフォルダに上げた写真・動画を持ち越さない） */}
          <PostComposer key={actAs} listings={listings} className="pp-in-card" api={ADMIN_POST_API} actAs={actAs} />
        </div>
      ) : (
        <p className="adm-hint">キャラを選ぶと、投稿欄が出ます。</p>
      )}
    </div>
  );
}
