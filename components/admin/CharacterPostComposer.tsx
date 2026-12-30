"use client";
/* キャラの管理の画面（/admin/characters/<id>）のつぶやきの投稿欄。送り先は管理画面の server action（ADMIN_POST_API）で、
   /admin/tweets の投稿欄と同じ道。関数はサーバーの画面から渡せないので、ここで差し込む */
import PostComposer from "@/components/posts/PostComposer";
import { ADMIN_POST_API } from "./admin-post-api";

export default function CharacterPostComposer({ actAs, listings }: { actAs: string; listings: { id: string; title: string }[] }) {
  return <PostComposer key={actAs} listings={listings} className="pp-in-card" api={ADMIN_POST_API} actAs={actAs} />;
}
