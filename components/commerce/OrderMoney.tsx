/* 取引の画面（/orders/<id>）の金額の内訳。購入者と出品者で見せる額を分ける（配送仕様書 2026-12-21。分け方は lib/order-money.ts）。
   ・どちらにも: 商品・着用の延長・動画・有料オプション（買った時の写し）
   ・購入者: 商品代金（オプションがあるとき）・代理配送料（購入者の負担のときだけ。出品者の負担なら ¥0 と一言）・送料・お支払い合計・お支払い方法
   ・出品者: 商品代金・販売手数料（率）・入金額に足す送料・代理配送の負担・入金額。運営の分の送料と購入者が払った代理配送料は入れない
   入金前（pending）の出品者にも同じ物を出す（先方の声 ㊳ 2026-12-04）。サーバーの部品 */
import { Fragment } from "react";
import { orderExtras } from "@/lib/commerce";
import { yen } from "@/lib/format";
import { labelOf, PAYMENT_METHODS } from "@/lib/labels";
import { buyerMoneyLines, sellerMoneyLines, sellerMoneyNotes, type OrderMoneyRow } from "@/lib/order-money";

type Props = {
  order: OrderMoneyRow & { worn_surcharge: number; video_fee: number; options: unknown; payment_method: string };
  as: "buyer" | "seller";
  /** 同じ箱にほかの注文がある（料金の付いていない注文に「同じ箱の注文」と出す） */
  boxed: boolean;
  /** 代理配送料を同じ箱のほかの注文が払っている（この注文は ¥0。0032） */
  proxyPaidInBox: boolean;
};

export default function OrderMoney({ order, as, boxed, proxyPaidInBox }: Props) {
  const extras = orderExtras(order.options);
  const box = { boxed, proxyPaidInBox };
  const lines = as === "seller" ? sellerMoneyLines(order, box) : buyerMoneyLines(order, box);
  return (
    <>
      <dl className="kv" data-testid="order-money">
        <dt>商品</dt>
        <dd>{yen(order.base_price)}</dd>
        {order.worn_surcharge > 0 && (
          <>
            <dt>着用の延長</dt>
            <dd>{yen(order.worn_surcharge)}</dd>
          </>
        )}
        {order.video_fee > 0 && (
          <>
            <dt>動画</dt>
            <dd>{yen(order.video_fee)}</dd>
          </>
        )}
        {extras.map((x) => (
          <Fragment key={x.id}>
            <dt>{x.name}</dt>
            <dd>{yen(x.price)}</dd>
          </Fragment>
        ))}
        {lines.map((l) => (
          <Fragment key={l.label}>
            <dt>{l.label}</dt>
            <dd className={l.strong ? "strong" : undefined}>{l.value}</dd>
          </Fragment>
        ))}
        {as === "buyer" && (
          <>
            <dt>お支払い方法</dt>
            <dd>{labelOf(PAYMENT_METHODS, order.payment_method)}</dd>
          </>
        )}
      </dl>
      {as === "seller" &&
        sellerMoneyNotes(order).map((t) => (
          <p className="hint" key={t}>
            {t}
          </p>
        ))}
    </>
  );
}
