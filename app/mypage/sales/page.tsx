/* 売上（見本 panel-sales）。数字・振込できる残高・受けた注文・取引と振込の履歴。出品者だけ。
   受けた注文の一覧は components/mypage/SalesOrders.tsx。使える店舗は、キャスト全員の分をまとめた components/shop/ShopSales.tsx を出す */
import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { requireViewer } from "@/lib/auth";
import { num, yen } from "@/lib/format";
import { pendingSales, pendingSalesNote } from "@/lib/pending-sales";
import { getSettings } from "@/lib/settings";
import { withSellerMoney } from "@/lib/seller-money";
import { getShopScope } from "@/lib/shop-scope";
import { createClient } from "@/lib/supabase/server";
import MypageShell from "@/components/mypage/MypageShell";
import LedgerCard from "@/components/mypage/LedgerCard";
import SalesOrders, { salesTabOf } from "@/components/mypage/SalesOrders";
import ShopSales from "@/components/shop/ShopSales";
import { getMyBalance, getSellerStats } from "@/components/mypage/data";

export const metadata: Metadata = { title: "売上", robots: { index: false, follow: false } };

export default async function SalesPage({ searchParams }: PageProps<"/mypage/sales">) {
  const viewer = await requireViewer("/mypage/sales");
  if (viewer.role !== "seller") redirect("/mypage");

  const sp = await searchParams;
  const tab = salesTabOf(sp.status);
  const scope = await getShopScope(viewer, sp.cast);
  if (scope) {
    return (
      <MypageShell active="sales">
        <ShopSales scope={scope} viewerId={viewer.id} tab={tab} />
      </MypageShell>
    );
  }

  const supabase = await createClient();
  const [stats, balance, settings, shippedRes] = await Promise.all([
    getSellerStats("month"),
    getMyBalance(),
    getSettings(),
    // 受け取り待ち：発送済みで、まだ取引が完了していない（売上は完了したときに申請できる額に入る）
    supabase.from("orders").select("id, shipped_at, delivery, anonymous").eq("seller_id", viewer.id).eq("status", "shipped"),
  ]);
  if (shippedRes.error) console.error("[mypage] shipped orders", shippedRes.error.message);
  // 受け取り待ちは、読めなかったときは ¥0 と出さず、行ごと出さない
  const shipped = shippedRes.error ? null : await withSellerMoney(supabase, shippedRes.data ?? []);
  const pending = shipped ? pendingSales(shipped, settings.autoCompleteDays, new Date()) : null;

  return (
    <MypageShell active="sales">
      <div className="sales-summary">
        <div className="ss-card">
          <div className="ss-label">今月の売上</div>
          <div className="ss-num">{yen(stats.salesMonth)}</div>
          <div className="ss-sub">手数料後 {yen(stats.netMonth)}</div>
        </div>
        <div className="ss-card">
          <div className="ss-label">累計売上</div>
          <div className="ss-num">{yen(stats.salesTotal)}</div>
          <div className="ss-sub">{num(stats.countTotal)}件の取引</div>
        </div>
        <div className="ss-card">
          <div className="ss-label">振込申請可能額</div>
          <div className="ss-num">{yen(balance)}</div>
          <div className="ss-sub">{yen(settings.minPayout)}から申請可</div>
        </div>
      </div>

      {/* 振込申請へ */}
      <div className="payout-card">
        <div className="payout-header">
          <div className="payout-title">
            <span className="icon-pill">🏦</span> 振込申請
          </div>
        </div>
        <div style={{ fontSize: 12, color: "var(--text-muted)", fontWeight: 600 }}>現在の振込可能残高</div>
        <div className="balance-big">{yen(balance)}</div>
        {pending && (
          <div style={{ fontSize: 12, color: "var(--text-muted)", margin: "4px 0 12px", lineHeight: 1.6 }}>
            <div style={{ fontWeight: 700 }}>
              受け取り待ち（発送・送付済み）{yen(pending.amount)}
              {pending.count > 0 && `（${num(pending.count)}件）`}
            </div>
            <div style={{ fontSize: 11, fontWeight: 500 }}>※ {pendingSalesNote(settings.autoCompleteDays, pending.earliest, (shippedRes.data ?? []).some((o) => o.delivery === "post_office"), (shippedRes.data ?? []).some((o) => o.anonymous))}</div>
          </div>
        )}
        <Link href="/payout" className="btn-payout">
          🏦 振込申請へ
        </Link>
        <div style={{ fontSize: 11, color: "var(--text-muted)", marginTop: 8, fontWeight: 500 }}>
          ※ 口座の登録・申請・履歴は振込のページで行えます
        </div>
      </div>

      <SalesOrders sellerIds={[viewer.id]} tab={tab} hrefOf={(t) => (t === "all" ? "/mypage/sales" : `/mypage/sales?status=${t}`)} />
      <LedgerCard />
    </MypageShell>
  );
}
