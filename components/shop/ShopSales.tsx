/* 店舗の売上（/mypage/sales。使える店舗だけ）。店舗の合計・キャスト別の表・受けた注文・店舗の台帳を1ページで見る。
   キャスト別の数は DB の shop_sales、店舗のアカウント自身の分（店舗になる前の売上）は seller_stats。どちらも小計＋出品者が受け取る送料で数える。
   振込は店舗でまとめて申請する（/payout。申請のときに、キャストの残高を店舗へまとめる） */
import Link from "next/link";
import LedgerCard from "@/components/mypage/LedgerCard";
import SalesOrders, { type SalesTab } from "@/components/mypage/SalesOrders";
import { getMyBalance, getSellerStats } from "@/components/mypage/data";
import { displayName, num, yen } from "@/lib/format";
import { getShopSales } from "@/lib/shop";
import { CAST_OWN, shopSalesTotal, type ShopSaleSum } from "@/lib/shop-labels";
import { castSwitchItems, type ShopScope } from "@/lib/shop-scope";
import { avatarImage } from "@/lib/storage";
import CastSwitch, { CastIcon } from "./CastSwitch";

export function salesHref(cast: string, tab: SalesTab = "all"): string {
  const p = new URLSearchParams();
  if (cast) p.set("cast", cast);
  if (tab !== "all") p.set("status", tab);
  return p.size ? `/mypage/sales?${p}` : "/mypage/sales";
}

export default async function ShopSales({ scope, viewerId, tab }: { scope: ShopScope; viewerId: string; tab: SalesTab }) {
  const [sales, own, ownBalance] = await Promise.all([getShopSales(), getSellerStats("month"), getMyBalance()]);
  const ownSum: ShopSaleSum = { ...own, balance: ownBalance };
  const hasOwn = own.countTotal > 0 || own.openOrders > 0;
  const total = sales ? shopSalesTotal([...sales, ownSum]) : null;
  const shown = scope.pick === "" ? total : scope.pick === CAST_OWN ? ownSum : (sales?.find((s) => s.castId === scope.pick) ?? null);
  const who = scope.pick === "" ? "店舗の合計" : scope.pick === CAST_OWN ? "店舗" : displayName(scope.cast?.nickname);

  return (
    <>
      <CastSwitch items={castSwitchItems(scope, (c) => salesHref(c, tab), hasOwn)} active={scope.pick} />

      {!sales || !total || !shown ? (
        <p className="pt-msg error" role="alert">
          売上を読めませんでした。ページを読み込み直してください。
        </p>
      ) : (
        <>
          <div className="sales-summary" data-testid="shop-sales-total">
            <div className="ss-card">
              <div className="ss-label">今月の売上（{who}）</div>
              <div className="ss-num">{yen(shown.salesMonth)}</div>
              <div className="ss-sub">
                {num(shown.countMonth)} 件・入金になる額 {yen(shown.netMonth)}
              </div>
            </div>
            <div className="ss-card">
              <div className="ss-label">これまでの売上（{who}）</div>
              <div className="ss-num">{yen(shown.salesTotal)}</div>
              <div className="ss-sub">{num(shown.countTotal)} 件の取引</div>
            </div>
            <div className="ss-card">
              <div className="ss-label">{scope.pick === "" ? "振込申請できる額" : `残高（${who}）`}</div>
              <div className="ss-num">{yen(shown.balance)}</div>
              <div className="ss-sub">
                <Link href="/payout">{scope.pick === "" ? "振込を申請する →" : "振込は店舗でまとめて申請 →"}</Link>
              </div>
            </div>
          </div>

          {scope.pick === "" && (
            <div className="shop-card">
              <div className="shop-card-head">
                <h2 className="mp-section-title">
                  <span className="icon-pill">👥</span> キャスト別の売上
                </h2>
              </div>
              {sales.length === 0 ? (
                <div className="mp-empty">
                  まだキャストはいません。<Link href="/shop">キャストを登録する →</Link>
                </div>
              ) : (
                <>
                <p className="shop-sales-swipe">表は横に動かせます（残高・対応中は右）。</p>
                <div className="mp-table-wrap">
                  <table className="payout-table shop-sales-wide" data-testid="shop-sales-table">
                    <thead>
                      <tr>
                        <th>キャスト</th>
                        <th>今月の売上</th>
                        <th>これまでの売上</th>
                        <th>残高</th>
                        <th>対応中</th>
                      </tr>
                    </thead>
                    <tbody>
                      {sales.map((s) => (
                        <SalesRow key={s.castId} name={displayName(s.nickname)} icon={avatarImage(s.avatarPath)} href={salesHref(s.castId)} s={s} />
                      ))}
                      {(hasOwn || ownBalance !== 0) && <SalesRow name="店舗" icon={null} own href={salesHref(CAST_OWN)} s={ownSum} />}
                    </tbody>
                  </table>
                </div>
                </>
              )}
              <p className="mp-hint">
                売上は、小計と出品者が受け取る送料の合計です（代理配送の送料のうち運営の分は入りません）。残高は、取引が完了した売上の残りです。
                振込の申請をすると、キャストの残高を店舗にまとめて、店舗の口座へ一括で振り込みます。
              </p>
            </div>
          )}
        </>
      )}

      <SalesOrders
        sellerIds={scope.sellerIds}
        tab={tab}
        hrefOf={(t) => salesHref(scope.pick, t)}
        castOf={(id) => ({ ...scope.faceOf(id), own: id === viewerId })}
      />
      {scope.pick === "" && <LedgerCard hint="店舗の残高の動きです。キャストの売上は、振込を申請したときに店舗へまとまります。" />}
    </>
  );
}

function SalesRow({ name, icon, own = false, href, s }: { name: string; icon: string | null; own?: boolean; href: string; s: ShopSaleSum }) {
  return (
    <tr>
      <td>
        <span className="cast-cell">
          <CastIcon name={name} icon={icon} own={own} />
          <Link href={href}>{name}</Link>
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
}
