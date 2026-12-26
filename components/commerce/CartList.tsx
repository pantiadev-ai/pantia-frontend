"use client";
/* カートの中身。買うものを選んで購入の手続きへ（1回に10点まで）。値段はサーバーが DB で見積もった値を出すだけ。
   行の額は物ごとの見積もり（購入者の負担の代理配送料を含む）。合計は、代理配送料を箱に1回にして出す（0032。DB の create_checkout と同じ）。
   出品者が「代理配送で送る」を選んだ商品が入った箱は、代理配送料は出品者の負担（0035）。商品代金と代理配送料は分けて出す。
   出品者の負担の代理配送と見せて入れた物を、出品者が指定を外したときは、その行で「代理配送にする／直接配送にする」を選び直して
   もらう（選ぶまで買えない。黙って直接配送にして購入者の住所を出品者に見せない。3回目の再点検 P1） */
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { FormMessage, useAction } from "@/components/useAction";
import { rechooseCartProxy, removeFromCart } from "@/lib/actions/cart";
import { yen } from "@/lib/format";
import { ANONYMOUS_FEE_PER_BOX, COD_NOTE, PROXY_FEE_NAME, PROXY_NAME, boxedTotal, proxyFeeYen, type ProxyBy } from "@/lib/shipping";

export type CartRow = {
  listingId: string;
  title: string;
  imageUrl: string | null;
  sellerName: string;
  optionText: string[];
  /** カテゴリ「画像・動画」（送料が無い） */
  media: boolean;
  total: number | null;
  /** 箱（出品者 × 代理配送か）を分けるため */
  sellerId: string | null;
  anonymous: boolean;
  /** 代理配送の負担（"seller" = 出品者が「代理配送で送る」を選んだ商品） */
  anonymousBy: ProxyBy | null;
  /** この物の見積もりに入っている代理配送料（箱に1回にするとき引く） */
  anonymousFee: number;
  problem: string | null;
  /** 出品者が「代理配送で送る」を外した（選び直してもらう） */
  proxyChanged?: boolean;
};

export default function CartList({ rows, max, canBuy, proxyFee }: { rows: CartRow[]; max: number; canBuy: boolean; proxyFee: number | null }) {
  const router = useRouter();
  const { pending, error, message, run, setError } = useAction();
  const buyable = rows.filter((r) => !r.problem && r.total !== null);
  const [picked, setPicked] = useState<Set<string>>(() => new Set(buyable.slice(0, max).map((r) => r.listingId)));
  const chosen = buyable.filter((r) => picked.has(r.listingId));
  const plain = chosen.reduce((s, r) => s + (r.total ?? 0), 0);
  // 商品代金（代理配送料を除く）
  const goods = chosen.reduce((s, r) => s + (r.total ?? 0) - r.anonymousFee, 0);
  // 代理配送料は箱に1回（同じ出品者の代理配送の物は、最初の物にだけ付く。出品者の負担の箱は 0）
  const sum = boxedTotal(
    chosen.map((r) => ({
      sellerId: r.sellerId,
      anonymous: r.anonymous,
      anonymousBy: r.anonymousBy,
      anonymousFee: r.anonymousFee,
      total: r.total ?? 0,
    })),
  );
  const proxy = sum - goods;
  const anonymousChosen = chosen.some((r) => r.anonymous && r.anonymousFee > 0);
  const sellerProxy = chosen.some((r) => r.anonymous && r.anonymousBy === "seller");

  // 画像・動画だけなら送料の話を出さない（先方の声 ㊷）
  const shipped = chosen.length === 0 || chosen.some((r) => !r.media);

  function toggle(id: string) {
    setError(null);
    if (!picked.has(id) && picked.size >= max) {
      setError(`1回に購入できるのは${max}点までです。`);
      return;
    }
    setPicked((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function remove(id: string) {
    run(
      () => removeFromCart(id),
      () => {
        setPicked((prev) => {
          const next = new Set(prev);
          next.delete(id);
          return next;
        });
        router.refresh();
      },
    );
  }

  function rechoose(id: string, proxy: boolean) {
    run(() => rechooseCartProxy(id, proxy), () => router.refresh());
  }

  function proceed() {
    if (chosen.length === 0) {
      setError("購入する商品を選んでください。");
      return;
    }
    router.push(`/checkout?items=${chosen.map((r) => r.listingId).join(",")}`);
  }

  return (
    <div className="grid-side">
      <div className="card">
        {rows.map((r) => (
          <div className="list-row" key={r.listingId}>
            <input
              type="checkbox"
              aria-label={`${r.title}を購入する`}
              checked={picked.has(r.listingId)}
              disabled={!!r.problem || pending}
              onChange={() => toggle(r.listingId)}
            />
            {r.imageUrl ? (
              <img className="thumb" src={r.imageUrl} alt="" />
            ) : (
              <span className="thumb" aria-hidden="true" />
            )}
            <div className="grow">
              <Link className="strong ellipsis" href={`/items/${r.listingId}`}>
                {r.title}
              </Link>
              <div className="muted">
                {r.sellerName}
                {r.optionText.length > 0 && `　${r.optionText.join("・")}`}
              </div>
              {r.proxyChanged ? (
                <div data-testid={`cart-proxy-rechoose-${r.listingId}`}>
                  <div className="chip danger">{r.problem}</div>
                  <p className="hint">
                    {PROXY_NAME}にするなら、{PROXY_FEE_NAME} {proxyFeeYen(proxyFee)}（レターパックライトは送料2枚分）は購入者の負担です。直接配送なら、お届け先は出品者に伝わります。
                  </p>
                  <div className="row wrap">
                    <button type="button" className="btn small" disabled={pending} onClick={() => rechoose(r.listingId, true)}>
                      📦 {PROXY_NAME}にする（＋{proxyFeeYen(proxyFee)}）
                    </button>
                    <button type="button" className="btn small" disabled={pending} onClick={() => rechoose(r.listingId, false)}>
                      🚚 直接配送にする
                    </button>
                  </div>
                </div>
              ) : r.problem ? (
                <div className="chip danger">{r.problem}</div>
              ) : (
                <div className="price">{yen(r.total)}</div>
              )}
            </div>
            <button type="button" className="btn small" disabled={pending} onClick={() => remove(r.listingId)}>
              削除
            </button>
          </div>
        ))}
      </div>
      <aside className="card">
        <h2 className="section-title">お支払い金額</h2>
        <div className="row between">
          <span className="sub">商品代金（{chosen.length}点）</span>
          <span data-testid="cart-goods">{yen(goods)}</span>
        </div>
        {(proxy > 0 || anonymousChosen) && (
          <div className="row between">
            <span className="sub">{PROXY_FEE_NAME}</span>
            <span data-testid="cart-proxy">{yen(proxy)}</span>
          </div>
        )}
        <div className="row between">
          <span className="sub">{shipped ? "合計（送料は購入手続きで決まります）" : "合計"}</span>
          <span className="price" data-testid="cart-total">
            {yen(sum)}
          </span>
        </div>
        {plain > sum && (
          <p className="hint" data-testid="cart-anonymous-once">
            {PROXY_FEE_NAME}は1つの箱につき1回なので、商品ごとの額の足し算から {yen(plain - sum)} を引いています。
          </p>
        )}
        {anonymousChosen && plain === sum && (
          <p className="hint">
            {PROXY_FEE_NAME}は、{ANONYMOUS_FEE_PER_BOX}。
          </p>
        )}
        {sellerProxy && (
          <p className="hint">出品者が「{PROXY_NAME}で送る」を選んだ商品は、{PROXY_NAME}の費用を出品者が負担します（{PROXY_FEE_NAME}はかかりません）。</p>
        )}
        <p className="hint">オプションを変えるときは、商品のページで選び直してカートに入れてください。</p>
        {shipped && <p className="hint">送料は、購入手続きで選ぶ配送方法で決まります（着払いは、{COD_NOTE}）。</p>}
        <hr className="divider" />
        <FormMessage error={error} message={message} />
        {canBuy ? (
          <button type="button" className="btn primary block" disabled={pending || chosen.length === 0} onClick={proceed}>
            購入手続きへ
          </button>
        ) : (
          <p className="notice warn">購入は、本人確認（18歳以上の確認）が済んだ購入者のアカウントでできます。</p>
        )}
      </aside>
    </div>
  );
}
