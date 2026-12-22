/* 店舗のキャラ別の売上と残高（店舗プラン・0040）。承認済みの店だけ（ほかは /shop へ）。
   売上の数え方は出品者の売上（seller_stats）と同じ: 小計＋出品者が受け取る送料（代理配送の送料のうち運営の分は入れない）。
   残高は取引が完了した売上の残り。振込の申請（/payout）で、キャラの残高を店にまとめて、店の口座へ一括で振り込む。 */
import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import MypageShell from "@/components/mypage/MypageShell";
import { getMyBalance } from "@/components/mypage/data";
import { requireViewer } from "@/lib/auth";
import { num, yen } from "@/lib/format";
import { getMyShop, getShopSales } from "@/lib/shop";
import { shopSalesTotal } from "@/lib/shop-labels";
import { avatarImage } from "@/lib/storage";

export const metadata: Metadata = { title: "店舗の売上", robots: { index: false, follow: false } };

const CARD = {
  background: "var(--glass-bg)",
  backdropFilter: "blur(20px)",
  border: "1px solid var(--glass-border)",
  borderRadius: "var(--r)",
  padding: 20,
  boxShadow: "var(--glass-shadow)",
} as const;

export default async function ShopSalesPage() {
  await requireViewer("/shop/sales");
  const shop = await getMyShop();
  if (!shop || shop.status !== "approved") redirect("/shop");
  const [sales, ownBalance] = await Promise.all([getShopSales(), getMyBalance()]);
  const total = sales ? shopSalesTotal(sales) : null;

  return (
    <MypageShell active="shop">
      <div className="mp-section-head">
        <h1 className="mp-section-title">
          <span className="icon-pill">💰</span> キャラ別の売上
        </h1>
        <Link href="/shop" className="mp-more">
          店舗の管理へ →
        </Link>
      </div>

      {!sales || !total ? (
        <p className="pt-msg error" role="alert">
          売上を読めませんでした。ページを読み込み直してください。
        </p>
      ) : (
        <>
          <div className="sales-summary" data-testid="shop-sales-total">
            <div className="ss-card">
              <div className="ss-label">今月の売上（店舗の合計）</div>
              <div className="ss-num">{yen(total.salesMonth)}</div>
              <div className="ss-sub">{num(total.countMonth)} 件・入金になる額 {yen(total.netMonth)}</div>
            </div>
            <div className="ss-card">
              <div className="ss-label">振込申請できる額</div>
              <div className="ss-num">{yen(ownBalance + total.balance)}</div>
              <div className="ss-sub">キャラの残高 {yen(total.balance)}・店舗の残高 {yen(ownBalance)}</div>
            </div>
            <div className="ss-card">
              <div className="ss-label">対応中の注文</div>
              <div className="ss-num">{num(total.openOrders)} 件</div>
              <div className="ss-sub">
                <Link href="/orders?status=active">注文を開いて発送 →</Link>
              </div>
            </div>
          </div>

          <div style={CARD}>
            <div className="settings-title" style={{ marginBottom: 12 }}>
              <span className="icon-pill">👥</span> キャラ別
            </div>
            {sales.length === 0 ? (
              <div className="mp-empty">まだキャラはいません。</div>
            ) : (
              <div className="mp-table-wrap">
                <table className="payout-table" data-testid="shop-sales-table">
                  <thead>
                    <tr>
                      <th>キャラ</th>
                      <th>今月の売上</th>
                      <th>これまでの売上</th>
                      <th>残高</th>
                      <th>対応中</th>
                    </tr>
                  </thead>
                  <tbody>
                    {sales.map((s) => {
                      const icon = avatarImage(s.avatarPath);
                      return (
                        <tr key={s.castId}>
                          <td>
                            <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
                              {icon ? <img src={icon} alt="" width={28} height={28} style={{ borderRadius: "50%", objectFit: "cover" }} /> : null}
                              <Link href={`/shop/casts/${s.castId}`} style={{ fontWeight: 700 }}>
                                {s.nickname || "（名前なし）"}
                              </Link>
                            </span>
                          </td>
                          <td>
                            {yen(s.salesMonth)}
                            <br />
                            <small className="mp-muted">{num(s.countMonth)} 件</small>
                          </td>
                          <td>
                            {yen(s.salesTotal)}
                            <br />
                            <small className="mp-muted">{num(s.countTotal)} 件</small>
                          </td>
                          <td>{yen(s.balance)}</td>
                          <td>{num(s.openOrders)} 件</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
            <p className="mp-hint">
              売上は、小計と出品者が受け取る送料の合計です（代理配送の送料のうち運営の分は入りません）。残高は、取引が完了した売上の残りです。
              振込の申請をすると、キャラの残高を店舗にまとめて、店舗の口座へ一括で振り込みます。
            </p>
            <Link href="/payout" className="mp-btn primary" style={{ display: "inline-block", marginTop: 8 }}>
              振込を申請する
            </Link>
          </div>
        </>
      )}
    </MypageShell>
  );
}
