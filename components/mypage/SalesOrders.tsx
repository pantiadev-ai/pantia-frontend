/* 売上の画面の「受けた注文」（状態のタブと一覧）。出品者（/mypage/sales）と店舗（キャスト全員の分）で共用。
   右の額は購入者が払った額（先方の声 ㊳）。その下に1件ごとの内訳（lib/order-money.ts の salesBreakdown）を1行で出す。取り消した注文には出さない */
import Link from "next/link";
import { maskName } from "@/lib/format";
import { salesBreakdown } from "@/lib/order-money";
import { sellerMoneyMap, SELLER_MONEY_UNREAD } from "@/lib/seller-money";
import { createClient } from "@/lib/supabase/server";
import OrderRow from "./OrderRow";
import { publicNames } from "./data";

const TABS = [
  { value: "all", label: "すべて" },
  { value: "open", label: "対応が必要" },
  { value: "shipped", label: "発送・送付済み" },
  { value: "completed", label: "取引完了" },
  { value: "cancelled", label: "キャンセル" },
] as const;
export type SalesTab = (typeof TABS)[number]["value"];

export function salesTabOf(v: unknown): SalesTab {
  return TABS.find((t) => t.value === v)?.value ?? "all";
}

const ORDER_LIMIT = 50;

type Props = {
  sellerIds: readonly string[];
  tab: SalesTab;
  hrefOf: (tab: SalesTab) => string;
  /** 店舗: 行に、だれの注文かの印を出す */
  castOf?: (sellerId: string) => { name: string; icon: string | null; own?: boolean };
};

export default async function SalesOrders({ sellerIds, tab, hrefOf, castOf }: Props) {
  const supabase = await createClient();
  // 支払い待ち（pending）は、まだ注文として確定していないので出さない
  let query = supabase
    .from("orders")
    .select(
      "id, title, category, image_path, total, status, created_at, buyer_id, seller_id, base_price, subtotal, anonymous, anonymous_fee, anonymous_by, shipping_fee, shipping_fee_operator, shipping_fee_to, ship_method",
    )
    .in("seller_id", [...sellerIds]);
  if (tab === "open") query = query.in("status", ["paid", "preparing"]);
  else if (tab === "all") query = query.neq("status", "pending");
  else query = query.eq("status", tab);
  const { data, error } = await query.order("created_at", { ascending: false }).limit(ORDER_LIMIT);
  if (error) console.error("[mypage] sales orders", error.message);
  // 受けた注文は、額を読めなくても一覧を残す（消すと「まだ注文はありません」と出て発送が漏れる）。内訳の代わりに一言を出す
  const orders = data ?? [];
  // 手数料の率・手数料・入金額は表から読まず、出品者の分だけ足す（lib/seller-money.ts。0035 の 13）
  const [money, buyers] = await Promise.all([sellerMoneyMap(supabase, orders), publicNames(orders.map((o) => o.buyer_id))]);
  const detailOf = (o: (typeof orders)[number]) => {
    if (o.status === "cancelled") return undefined;
    const m = money?.get(o.id);
    return m ? salesBreakdown({ ...o, ...m }) : SELLER_MONEY_UNREAD;
  };

  return (
    <div>
      <div className="mp-section-head">
        <h2 className="mp-section-title">
          <span className="icon-pill">🛍</span> 受けた注文
        </h2>
      </div>
      <nav className="mp-tabs" aria-label="注文の状態" style={{ marginBottom: 12 }}>
        {TABS.map((t) => (
          <Link
            key={t.value}
            href={hrefOf(t.value)}
            className={`mp-tab${tab === t.value ? " active" : ""}`}
            aria-current={tab === t.value ? "page" : undefined}
            scroll={false}
          >
            {t.label}
          </Link>
        ))}
      </nav>
      {!money && orders.length > 0 && (
        <p className="mp-hint" role="alert" data-testid="sales-money-unread">
          {SELLER_MONEY_UNREAD}。注文の一覧はそのまま出しています。
        </p>
      )}
      {orders.length === 0 ? (
        <div className="mp-empty">{tab === "all" ? "まだ注文はありません。" : "この状態の注文はありません。"}</div>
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
              detail={detailOf(o)}
              cast={castOf?.(o.seller_id)}
            />
          ))}
        </div>
      )}
      {orders.length >= ORDER_LIMIT && <p className="mp-hint">新しい順に {ORDER_LIMIT} 件まで出しています。</p>}
    </div>
  );
}
