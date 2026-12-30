/* 店舗のキャストなら、その店舗の特定商取引法の表記へのリンクを小さく出す（出品者のページ・商品のページの下）。
   店舗の販売では、販売業者は店舗（メルカリShops と同じ考え方）。承認済みの店のキャストでなければ何も出さない（0037 の seller_shop）。 */
import "server-only";
import Link from "next/link";
import { cache } from "react";
import { createClient } from "@/lib/supabase/server";

/** 出品者が承認済みの店のキャストなら、その店（id と店名）。ほかは null */
export const sellerShop = cache(async (sellerId: string): Promise<{ id: string; name: string } | null> => {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("seller_shop", { p_seller: sellerId });
  if (error) {
    console.error("[shop] seller_shop", error.code);
    return null;
  }
  const r = (Array.isArray(data) ? data[0] : data) as { shop_id: string; shop_name: string } | undefined;
  return r ? { id: r.shop_id, name: r.shop_name } : null;
});

export default async function ShopLegalLink({ sellerId }: { sellerId: string }) {
  const shop = await sellerShop(sellerId);
  if (!shop) return null;
  return (
    <p className="cat-shop-legal" style={{ fontSize: 12, margin: "10px 0 0", color: "var(--text-sub)" }}>
      販売者: {shop.name}{" "}
      <Link href={`/shops/${shop.id}/legal`} style={{ textDecoration: "underline" }}>
        特定商取引法に基づく表記
      </Link>
    </p>
  );
}
