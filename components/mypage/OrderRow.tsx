/* 注文の1行（見本の .order-item）。押すと /orders/<id> へ */
import Link from "next/link";
import { dateTimeJst, yen } from "@/lib/format";
import { orderStatusLabel } from "@/lib/labels";
import { listingImage } from "@/lib/storage";
import { orderStatusClass } from "./ui";

type Props = {
  id: string;
  title: string;
  imagePath: string | null;
  /** 購入者が払った額（orders.total。オプション込み）。出品者の側も同じ額を出す（先方の声 ㊳ 2026-12-04） */
  price: number;
  status: string;
  category: string | null;
  createdAt: string;
  /** 相手の名前（出品者から見るときは maskName を通した物） */
  who: string;
  /** 金額の内訳の1行（売上の画面。lib/order-money.ts の salesBreakdown）。無ければ出さない */
  detail?: string;
};

export default function OrderRow({ id, title, imagePath, price, status, category, createdAt, who, detail }: Props) {
  const img = listingImage(imagePath);
  return (
    <Link href={`/orders/${id}`} className="order-item">
      <div className="order-thumb">
        {img ? <img src={img} alt="" className="order-img" loading="lazy" /> : <div className="mp-noimg">♡</div>}
      </div>
      <div className="order-info">
        <div className="order-name">{title}</div>
        <div className="order-meta">
          {who} ・ {dateTimeJst(createdAt)}
        </div>
        {detail && (
          <div className="order-meta" data-testid="order-breakdown">
            {detail}
          </div>
        )}
      </div>
      <div className="order-price">{yen(price)}</div>
      <div className={orderStatusClass(status)}>{orderStatusLabel(status, category)}</div>
    </Link>
  );
}
