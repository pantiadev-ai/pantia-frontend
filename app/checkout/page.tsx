/* /checkout?items=<出品id,…> 購入の手続き（見本なし。pg-app の型）。
   選んだ商品はカートから読み直す（画面の値段は使わない）。買えない物が混じっていればカートへ戻す。
   代理配送料は箱に1回（0032）。DB の create_checkout と同じく、並べた順（items の順）で箱の最初の物にだけ付けて見せる。
   代理配送かどうか・負担（出品者が「代理配送で送る」を選んだ商品か）は見積もり（quote.anonymous・anonymousBy）で決める（0035。
   カートの印だけだと、「代理配送で送る」の商品を代理配送でない箱に入れてしまう）。商品代金・代理配送料・送料・決済額を分けて出す */
import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import "@/styles/app.css";
import CheckoutForm, { type MethodChoice, type ShipUnitChoice } from "@/components/commerce/CheckoutForm";
import SiteFooter from "@/components/SiteFooter";
import SiteHeader from "@/components/SiteHeader";
import { checkoutMethods } from "@/lib/adapters/payment";
import { requireViewer } from "@/lib/auth";
import { loadCart, MAX_PER_CHECKOUT, optionLabels, savedAddress } from "@/lib/commerce";
import { yen } from "@/lib/format";
import { MEDIA_DELIVERY_NOTE } from "@/lib/media-category";
import { isUuid } from "@/lib/search";
import { getSettings } from "@/lib/settings";
import { ANONYMOUS_FEE_PER_BOX, PROXY_BURDEN_RULE, PROXY_FEE_NAME, PROXY_NAME, chargeByBox, shipBoxKey } from "@/lib/shipping";

export const metadata: Metadata = { title: "購入手続き", robots: { index: false } };

const METHOD_TEXT: Record<MethodChoice["value"], Omit<MethodChoice, "value">> = {
  card: { label: "クレジットカード", note: "Stripe の画面で入力します。30分以内にお支払いください。" },
  bank: { label: "銀行振込（Stripe）", note: "振込先の口座をお知らせします。72時間以内にお振り込みください（振込手数料はご負担ください）。" },
  transfer: {
    label: "銀行振込",
    note: "注文のあとに振込先と振込名義をお知らせします。3日（72時間）以内にお振り込みください（振込手数料はご負担ください）。入金を確かめてから発送されます。",
  },
  paypay: { label: "PayPay", note: "PayPay の画面でお支払いください。30分以内にお支払いください。" },
  mock: { label: "テスト決済", note: "試験用です。本物のお金は動きません（本番では使えません）。" },
};

export default async function CheckoutPage({ searchParams }: PageProps<"/checkout">) {
  const sp = await searchParams;
  const raw = Array.isArray(sp.items) ? sp.items[0] : sp.items;
  const ids = [...new Set((raw ?? "").split(",").filter(isUuid))].slice(0, MAX_PER_CHECKOUT);
  const viewer = await requireViewer(`/checkout${ids.length ? `?items=${ids.join(",")}` : ""}`);
  if (ids.length === 0) redirect("/cart");

  const [cart, settings, address, available] = await Promise.all([
    loadCart(viewer.id),
    getSettings(),
    savedAddress(viewer.id),
    checkoutMethods(),
  ]);
  // 並びは items の順（注文を作る順と同じ。代理配送料を付ける「箱の最初の物」を DB と合わせる）
  const lines = ids.flatMap((id) => cart.filter((l) => l.listingId === id));
  // カートから消えた・買えなくなった物があれば、カートで確かめてもらう
  if (lines.length !== ids.length || lines.some((l) => l.problem || !l.quote)) redirect("/cart");

  // 代理配送料は箱に1回（同じ出品者の代理配送の物は、最初の物にだけ付く。出品者の負担の箱は 0）
  const charges = chargeByBox(
    lines.map((l) => ({
      sellerId: l.sellerId,
      anonymous: l.quote!.anonymous,
      anonymousBy: l.quote!.anonymousBy,
      anonymousFee: l.quote!.anonymousFee,
      total: l.quote!.total,
    })),
  );
  const total = charges.reduce((s, c) => s + c.total, 0);
  const proxyTotal = charges.reduce((s, c) => s + c.anonymousFee, 0);
  const canBuy = viewer.role === "buyer" && viewer.kycStatus === "approved";
  // 画像・動画だけの購入（お届け先・配送方法・送料を出さない。先方の声 ㊷）
  const shipped = lines.some((l) => !l.media);
  const methods: MethodChoice[] = available.map((m) => ({
    value: m,
    ...METHOD_TEXT[m],
    ...(m === "transfer" && !shipped ? { note: METHOD_TEXT.transfer.note.replace("発送されます", "お渡しします") } : {}),
  }));
  const anonymous = lines.some((l) => l.quote!.anonymous);
  // 発送のまとまり（箱）= 出品者 × 代理配送か。DB の create_checkout と同じ分け方で、送料は箱に1回。
  // 出品者が「代理配送で送る」を選んだ商品が1つでもある箱は、出品者の負担
  const units: ShipUnitChoice[] = [];
  for (const l of lines) {
    // 画像・動画は箱に入らないので、1件ずつ（DB の create_checkout と同じ）
    if (l.media) {
      units.push({ key: `${l.listingId}:media`, sellerName: l.sellerName, media: true, anonymous: false, by: null, listingIds: [l.listingId] });
      continue;
    }
    const anon = l.quote!.anonymous;
    const key = shipBoxKey(l.sellerId, anon);
    const u = units.find((x) => x.key === key);
    const by = anon ? (l.quote!.anonymousBy === "seller" ? "seller" : "buyer") : null;
    if (u) {
      u.listingIds.push(l.listingId);
      if (by === "seller") u.by = "seller";
    } else {
      units.push({ key, sellerName: l.sellerName, media: false, anonymous: anon, by, listingIds: [l.listingId] });
    }
  }

  return (
    <div className="pg-app">
      <SiteHeader variant="app" />
      <main className="app-main">
        <nav className="breadcrumb" aria-label="パンくず">
          <Link href="/">ホーム</Link>›<Link href="/cart">カート</Link>›<span>購入手続き</span>
        </nav>
        <h1 className="page-title">購入手続き</h1>
        <p className="page-sub">{shipped ? "受け取り方・お届け先・配送方法・お支払い方法を選んで" : "お支払い方法を選んで"}、注文を確定してください。</p>
        {settings.maintenance && <p className="notice warn">ただいまメンテナンス中のため、購入を受け付けていません。</p>}
        {!canBuy && (
          <p className="notice warn">
            購入は、本人確認（18歳以上の確認）が済んだ購入者のアカウントでできます。<Link href="/kyc">本人確認へ</Link>
          </p>
        )}
        <div className="grid-side">
          <CheckoutForm
            listingIds={ids}
            methods={canBuy ? methods : []}
            initialAddress={address}
            closed={settings.maintenance || !canBuy}
            goodsTotal={total - proxyTotal}
            proxyTotal={proxyTotal}
            units={units}
          />
          <aside className="card">
            <h2 className="section-title">ご注文の内容</h2>
            <div className="stack">
              {lines.map((l, i) => (
                <div key={l.listingId}>
                  <div className="strong ellipsis">{l.title}</div>
                  <div className="muted">
                    {l.sellerName}
                    {optionLabels({ ...l.options, anonymous: l.quote!.anonymous }, l.quote!.extras).length > 0 &&
                      `　${optionLabels({ ...l.options, anonymous: l.quote!.anonymous }, l.quote!.extras).join("・")}`}
                  </div>
                  <div className="row between">
                    <span className="sub">
                      商品 {yen(l.quote!.basePrice)}
                      {l.quote!.wornSurcharge > 0 && ` ＋ 着用延長 ${yen(l.quote!.wornSurcharge)}`}
                      {l.quote!.videoFee > 0 && ` ＋ 動画 ${yen(l.quote!.videoFee)}`}
                      {charges[i]!.anonymousFee > 0 && ` ＋ ${PROXY_FEE_NAME} ${yen(charges[i]!.anonymousFee)}`}
                      {l.quote!.anonymous && units.find((u) => u.listingIds.includes(l.listingId))?.by === "seller"
                        ? `（${PROXY_NAME}の費用は出品者の負担）`
                        : l.quote!.anonymousFee > 0 && charges[i]!.anonymousFee === 0 && ` ＋ ${PROXY_FEE_NAME} ¥0（同じ箱で1回）`}
                      {l.quote!.extrasFee > 0 && ` ＋ 追加オプション ${yen(l.quote!.extrasFee)}`}
                    </span>
                    <span className="strong">{yen(charges[i]!.total)}</span>
                  </div>
                </div>
              ))}
            </div>
            <hr className="divider" />
            <div className="row between">
              <span className="strong">{shipped ? "商品の合計（税込・送料は別）" : "合計（税込）"}</span>
              <span className="price">{yen(total)}</span>
            </div>
            {shipped ? (
              <p className="hint">送料は、選んだ配送方法で決まります（同じ出品者の商品はまとめて1回。着払いは受け取りのときに払います）。</p>
            ) : (
              <p className="hint">{MEDIA_DELIVERY_NOTE}</p>
            )}
            {anonymous && (
              <p className="hint">
                {PROXY_NAME}の商品は、運営の送り先を経由してお届けします。出品者にお名前・ご住所は伝わりません。{PROXY_FEE_NAME}は、
                {ANONYMOUS_FEE_PER_BOX}。{PROXY_BURDEN_RULE}。
              </p>
            )}
            <p className="hint">お支払いの期限までに払われなかった注文は、自動で取り消されます。</p>
          </aside>
        </div>
      </main>
      <SiteFooter variant="app" />
    </div>
  );
}
