/* 店舗の特定商取引法の表記を整える（店舗プラン・0037）。承認済みの店だけ。
   販売業者・代表者・所在地・メールは申込みの内容（直すときは運営へ）。ここでは価格・送料・支払い・引き渡し・返品の文と、電話番号を出すかを決める。
   公開の表記は /shops/<店の id>/legal。キャストのページと商品のページの下からリンクする。 */
import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import "@/components/shop/shop.css";
import MypageShell from "@/components/mypage/MypageShell";
import ShopLegalForm from "@/components/shop/ShopLegalForm";
import { requireViewer } from "@/lib/auth";
import { getMyShop } from "@/lib/shop";

export const metadata: Metadata = { title: "店舗情報（特定商取引法の表記）", robots: { index: false, follow: false } };

export default async function ShopLegalSettingsPage() {
  const viewer = await requireViewer("/shop/legal");
  const shop = await getMyShop();
  if (!shop?.ok) redirect("/shop");

  return (
    <MypageShell active="shop-info">
      <div className="mp-section-head">
        <h1 className="mp-section-title">
          <span className="icon-pill">🏪</span> 店舗情報
        </h1>
        <Link href={`/shops/${viewer.id}/legal`} className="mp-more">
          公開中の表記を見る →
        </Link>
      </div>
      <div className="settings-section">
        <div className="settings-title">
          <span className="icon-pill">📄</span> 申込みの内容（特定商取引法の表記にそのまま出ます）
        </div>
        <dl className="mp-hint" style={{ display: "grid", gridTemplateColumns: "auto 1fr", gap: "6px 14px", margin: 0 }}>
          <dt>販売業者</dt>
          <dd style={{ margin: 0 }}>{shop.name}</dd>
          {/* 代表者名は登録で聞かない（0046）。運営が入れた店だけ出す */}
          {shop.repName && (
            <>
              <dt>代表者</dt>
              <dd style={{ margin: 0 }}>{shop.repName}</dd>
            </>
          )}
          <dt>所在地</dt>
          <dd style={{ margin: 0 }}>{shop.address}</dd>
          <dt>メール</dt>
          <dd style={{ margin: 0 }}>{shop.email}</dd>
        </dl>
        <p className="mp-hint">この内容を直すときや、代表者名を載せるときは、運営にお問い合わせください。</p>
      </div>
      <div className="settings-section">
        <div className="settings-title">
          <span className="icon-pill">📜</span> 特定商取引法の表記（店舗が書く欄）
        </div>
        <ShopLegalForm initial={shop.legal} />
      </div>
      <div className="settings-section">
        <div className="settings-title">
          <span className="icon-pill">🌸</span> 店舗アカウントのプロフィール
        </div>
        <p className="mp-hint shop-text-link">
          店舗アカウント自身の名前とアイコンは<Link href="/mypage/profile">プロフィールの編集</Link>で替えられます。キャストのプロフィールは
          <Link href="/shop">キャスト</Link>から編集します。
        </p>
      </div>
    </MypageShell>
  );
}
