/* 店舗のダッシュボード（/mypage。使える店舗だけ）。店舗全体の数（対応中の注文・未読・今月の売上・公開中）と、キャストごとの早見。
   数字を押すと、そのキャストで絞った画面へ移る。未読は my_threads（自分とキャストの会話）、売上は shop_sales と seller_stats */
import Link from "next/link";
import { toThreadRow } from "@/components/chat/view";
import OrderRow from "@/components/mypage/OrderRow";
import { getOpenOrderCount, getSellerStats, publicNames } from "@/components/mypage/data";
import { maskName, num, yen } from "@/lib/format";
import { getShopSales } from "@/lib/shop";
import { castFace, type ShopScope } from "@/lib/shop-scope";
import { createClient } from "@/lib/supabase/server";
import { getUnread } from "@/lib/unread";
import { CastIcon } from "./CastSwitch";
import { salesHref } from "./ShopSales";

const ORDER_LIMIT = 5;

export default async function ShopDashboard({ scope, viewerId }: { scope: ShopScope; viewerId: string }) {
  const supabase = await createClient();
  const [sales, own, unread, open, threadsRes, ordersRes] = await Promise.all([
    getShopSales(),
    getSellerStats("month"),
    getUnread(),
    getOpenOrderCount(scope.sellerIds),
    supabase.rpc("my_threads"),
    supabase
      .from("orders")
      .select("id, title, category, image_path, total, status, created_at, buyer_id, seller_id")
      .in("seller_id", scope.sellerIds)
      .in("status", ["paid", "preparing"])
      .order("created_at", { ascending: true })
      .limit(ORDER_LIMIT),
  ]);
  if (threadsRes.error) console.error("[shop] dashboard threads", threadsRes.error.code);
  if (ordersRes.error) console.error("[shop] dashboard orders", ordersRes.error.code);
  const unreadOf = new Map<string, number>();
  for (const t of (threadsRes.data ?? []).map(toThreadRow)) if (t.asId) unreadOf.set(t.asId, (unreadOf.get(t.asId) ?? 0) + t.unread);
  const saleOf = new Map((sales ?? []).map((s) => [s.castId, s]));
  const month = sales ? sales.reduce((n, s) => n + s.salesMonth, own.salesMonth) : null;
  const orders = ordersRes.data ?? [];
  const buyers = await publicNames(orders.map((o) => o.buyer_id));

  return (
    <>
      <div className="stats-grid" data-testid="shop-dash-total">
        <div className="stat-card">
          <div className="stat-card-label">🛍 対応中の注文</div>
          <div className="stat-card-num pk">{num(open)}件</div>
          <div className="stat-card-sub">
            <Link href="/orders?status=active">注文を見る →</Link>
          </div>
        </div>
        <div className="stat-card">
          <div className="stat-card-label">✉️ 未読のメッセージ</div>
          <div className="stat-card-num">{num(unread.messages)}件</div>
          <div className="stat-card-sub">
            <Link href="/messages">メッセージを見る →</Link>
          </div>
        </div>
        <div className="stat-card">
          <div className="stat-card-label">💰 今月の売上</div>
          <div className="stat-card-num pk">{month === null ? "—" : yen(month)}</div>
          <div className="stat-card-sub">
            <Link href="/mypage/sales">売上と振込を見る →</Link>
          </div>
        </div>
        <div className="stat-card">
          <div className="stat-card-label">📦 公開中の出品</div>
          <div className="stat-card-num">{num(scope.casts.reduce((n, c) => n + c.publishedCount, own.published))}件</div>
          <div className="stat-card-sub">
            <Link href="/mypage/items">出品を見る →</Link>
          </div>
        </div>
      </div>

      <div>
        <div className="mp-section-head">
          <h2 className="mp-section-title">
            <span className="icon-pill">🎀</span> キャストごとの早見
          </h2>
          <Link href="/shop" className="mp-more">
            キャストの一覧・登録 →
          </Link>
        </div>
        {scope.casts.length === 0 ? (
          <div className="mp-empty">
            まだキャストはいません。
            <br />
            <Link href="/shop">最初のキャストを登録する →</Link>
          </div>
        ) : (
          <div className="cast-board" data-testid="cast-board">
            {scope.casts.map((c) => {
              const s = saleOf.get(c.id);
              const n = unreadOf.get(c.id) ?? 0;
              const face = castFace(c);
              return (
                <div className="cast-board-row" key={c.id}>
                  {c.status === "active" ? (
                    <Link href={`/shop/casts/${c.id}`} className="shop-card-name">
                      <CastIcon {...face} /> {face.name}
                    </Link>
                  ) : (
                    <span className="shop-card-name">
                      <CastIcon {...face} /> {face.name}（{c.status === "withdrawn" ? "退会" : "停止中"}）
                    </span>
                  )}
                  <dl className="cast-board-nums">
                    <div>
                      <dt>対応中</dt>
                      <dd className={s?.openOrders ? "hot" : undefined}>
                        <Link href={`/orders?cast=${c.id}&status=active`}>{s ? `${num(s.openOrders)}件` : "—"}</Link>
                      </dd>
                    </div>
                    <div>
                      <dt>未読</dt>
                      <dd className={n > 0 ? "hot" : undefined}>
                        <Link href={`/messages?as=${c.id}`}>{num(n)}件</Link>
                      </dd>
                    </div>
                    <div>
                      <dt>公開中</dt>
                      <dd>
                        <Link href={`/mypage/items?cast=${c.id}`}>{num(c.publishedCount)}件</Link>
                      </dd>
                    </div>
                    <div>
                      <dt>今月の売上</dt>
                      <dd>
                        <Link href={salesHref(c.id)}>{s ? yen(s.salesMonth) : "—"}</Link>
                      </dd>
                    </div>
                  </dl>
                  {c.status === "active" && (
                    <div className="cast-board-links">
                      <Link href={`/mypage/tweets?cast=${c.id}`} className="ia-btn">
                        つぶやく
                      </Link>
                      <Link href={`/shop/casts/${c.id}/listings/new`} className="ia-btn">
                        出品する
                      </Link>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      <div>
        <div className="mp-section-head">
          <h2 className="mp-section-title">
            <span className="icon-pill">🛍</span> 対応が必要な注文
            {open > 0 && <span className="side-nav-badge">{num(open)}</span>}
          </h2>
          <Link href="/orders?status=active" className="mp-more">
            全て見る →
          </Link>
        </div>
        {orders.length === 0 ? (
          <div className="mp-empty">今は対応が必要な注文はありません。</div>
        ) : (
          <div className="orders-list">
            {orders.map((o) => (
              <OrderRow
                key={o.id}
                id={o.id}
                title={o.title}
                imagePath={o.image_path}
                price={o.total}
                status={o.status}
                category={o.category}
                createdAt={o.created_at}
                who={maskName(buyers.get(o.buyer_id))}
                cast={{ ...scope.faceOf(o.seller_id), own: o.seller_id === viewerId }}
              />
            ))}
          </div>
        )}
        {open > orders.length && orders.length > 0 && <p className="mp-hint">古い順に {ORDER_LIMIT} 件まで出しています。</p>}
      </div>
    </>
  );
}
