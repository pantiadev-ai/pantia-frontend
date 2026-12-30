/* マイページ。使える店舗はキャスト全員をまとめたダッシュボード、出品者はダッシュボード（売上・対応が要る注文・最近の出品）、購入者は最近の注文・お気に入り・フォロー中 */
import type { Metadata } from "next";
import { requireViewer } from "@/lib/auth";
import MypageShell from "@/components/mypage/MypageShell";
import SellerDashboard from "@/components/mypage/SellerDashboard";
import BuyerHome from "@/components/mypage/BuyerHome";
import ShopDashboard from "@/components/shop/ShopDashboard";
import { getShopScope } from "@/lib/shop-scope";

export const metadata: Metadata = { title: "マイページ", robots: { index: false, follow: false } };

export default async function MypagePage({ searchParams }: PageProps<"/mypage">) {
  const viewer = await requireViewer("/mypage");
  const sp = await searchParams;
  const period = sp.period === "week" || sp.period === "year" ? sp.period : "month";
  const scope = await getShopScope(viewer, "");

  return (
    <MypageShell active="dashboard">
      {scope ? <ShopDashboard scope={scope} viewerId={viewer.id} /> : viewer.role === "seller" ? <SellerDashboard viewer={viewer} period={period} /> : <BuyerHome viewer={viewer} />}
    </MypageShell>
  );
}
