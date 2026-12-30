"use client";
/* 店舗がキャストとしてつぶやく投稿欄（/shop/casts/<id>）。F（0038）の PostComposer に、店舗の送り先（SHOP_POST_API）とキャストの id を渡す。
   本文140字・写真4枚まで か 動画1本・商品の紐づけ。キャストを替えたら欄ごと作り直す（key）。 */
import PostComposer from "@/components/posts/PostComposer";
import { SHOP_POST_API } from "./shop-post-api";

export default function ShopPostComposer({ actAs, listings }: { actAs: string; listings: { id: string; title: string }[] }) {
  return <PostComposer key={actAs} listings={listings} api={SHOP_POST_API} actAs={actAs} />;
}
