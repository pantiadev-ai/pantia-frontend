"use client";
/* 商品ページの右側: 値段・オプションの選択・合計・カート／購入のボタン。
   値段の計算は DB（quote_listing）だけが行う。選び直すたびにサーバーに聞き直し、画面では足し算しない。
   代理配送（配送仕様書 2026-12-21）: どの商品でも選べる。出品者が「代理配送で送る」を選んだ商品（anonymousOnly）は選択を出さず、
   代理配送で届く（費用は出品者の負担）と固定で出す。そうでない商品は「代理配送にする」のチェック（費用は購入者の負担）。
   クール便はやめた。
   ページを開いたあとに出品者が指定を変えたときは、最新の見積もりの負担（anonymousBy）を正にする。出品者の負担だと思って
   聞いたのに出品者の負担でない答えが返ってきたら、黙って足さずに「代理配送にする／直接配送にする」を選び直してもらう。
   出品者の指定と購入者の選択は分けて持つ: 見積もりとカートに「代理配送」の印を付けるのは購入者が選んだときだけ（出品者の指定の
   商品は、印が無くても DB が代理配送にする）。カートに入れるときも、見せた区分（出品者の負担）をサーバーで最新の見積もりと照らし、
   外れていれば PROXY_UNSET_TEXT で断って選び直しを出す（2回目の再点検 P2）。 */
import { useEffect, useRef, useState, useTransition, type ReactNode } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { addToCart } from "@/lib/actions/cart";
import { quoteListing } from "@/lib/actions/catalogue";
import { FormMessage, useAction } from "@/components/useAction";
import { yen } from "@/lib/format";
import { ANONYMOUS_FEE_PER_BOX, PROXY_FEE_NAME, PROXY_NAME, PROXY_NET_OWN_TEXT, PROXY_NET_TEXT, PROXY_UNSET_TEXT, boxShipFee, proxyFeeYen } from "@/lib/shipping";
import { optionLabel, type OptionKey } from "@/lib/listing-options";
import type { PaidOption } from "@/lib/paid-options";
import MessageButton from "./MessageButton";
import { useSetSellerProxy } from "./ProxyDesignation";
import type { Quote, QuoteOptions } from "./types";

/** buy: 購入者 / login: ログインしていない / seller: 出品者の役割 / own: 自分の出品 / unavailable: 売り切れ・非公開 */
export type PurchaseMode = "buy" | "login" | "seller" | "own" | "unavailable";

type AddKey = "photo" | "letter" | "video";

type Props = {
  listingId: string;
  sellerId: string;
  mode: PurchaseMode;
  /** unavailable のときに出す理由 */
  unavailableText?: string;
  /** カテゴリ「画像・動画」（配送が無いので、代理配送の選択と追跡番号の文を出さない） */
  media: boolean;
  /** 標準の着用日数（null なら日数の欄を出さない） */
  wornDays: number | null;
  /** 日数を選び直せるか（opt_extend）。選べるのは 1〜maxDays */
  extendable: boolean;
  maxDays: number;
  extendFee: number;
  videoFee: number;
  /** 代理配送料（設定の anonymous_fee。読めないときは null で、額を出さない） */
  anonymousFee: number | null;
  /** 出品者が「代理配送で送る（費用は出品者の負担）」を選んだ商品（listings.anonymous_only） */
  anonymousOnly: boolean;
  supports: Record<AddKey, boolean>;
  /** 選ばなくても付いてくる物（ジップロック梱包・メッセージカード） */
  included: OptionKey[];
  /** 出品者が決めた有料オプション（名前と料金） */
  paidOptions: PaidOption[];
  initialQuote: Quote | null;
  /** 見積もりが取れない（売り切れ・非公開）ときに出す、出品の値段 */
  fallbackPrice: number | null;
  kycApproved: boolean;
  requestOnly: boolean;
  /** メッセージのボタンを出すか（購入者・ログインしていない人だけ） */
  canMessage: boolean;
  loggedIn: boolean;
  /** 値段の下に並べる札（即日発送など。サーバーで作る） */
  badges: ReactNode;
  /** 今選べる支払い方法の名前（「銀行振込」など。サーバーで作る）。空なら出さない */
  payText: string;
};

const ADDS: { key: AddKey; label: string }[] = [
  { key: "photo", label: "📸 着用写真" },
  { key: "letter", label: "💌 手紙同封" },
  { key: "video", label: "🎬 着用動画" },
];

function dayLabel(d: number, standard: number, fee: number): string {
  if (d === standard) return `${d}日 (標準)`;
  if (d < standard) return `${d}日 (+¥0)`;
  return `${d}日 (+${yen((d - standard) * fee)})`;
}

export default function PurchasePanel(p: Props) {
  const router = useRouter();
  const [days, setDays] = useState<number | null>(p.wornDays);
  const [adds, setAdds] = useState<Record<AddKey, boolean>>({ photo: false, letter: false, video: false });
  /** 購入者が代理配送を選んだか（「代理配送で送る」の商品では使わない） */
  const [proxy, setProxy] = useState(false);
  /** 出品者の負担の代理配送に決まっているか（初めは出品の印。そのあとは最新の見積もりの anonymousBy） */
  const [fixedProxy, setFixedProxy] = useState(p.anonymousOnly || p.initialQuote?.anonymousBy === "seller");
  /** 出品者が代理配送の指定を外したので、購入者に選び直してもらう */
  const [needProxyChoice, setNeedProxyChoice] = useState(false);
  const [extras, setExtras] = useState<string[]>([]);
  const [quote, setQuote] = useState<Quote | null>(p.initialQuote);
  const [quoteError, setQuoteError] = useState<string | null>(null);
  const [quoting, startQuote] = useTransition();
  const seq = useRef(0);
  const cart = useAction();

  const selectable = p.mode !== "unavailable";
  // 出品が対応している物だけを並べる（対応していない物は出さない）
  const visibleAdds = ADDS.filter((a) => p.supports[a.key]);
  const fee = (k: AddKey) => (k === "video" ? p.videoFee : 0);
  // 「代理配送で送る」の商品（最新の見積もりで決める。選び直しを待つ間は出さない）
  const sellerProxy = fixedProxy && !needProxyChoice;
  // 商品ページの印と「配送方法と追加料金」も同じ区分にする（components/catalogue/ProxyDesignation）
  const setPageSellerProxy = useSetSellerProxy();
  useEffect(() => setPageSellerProxy(sellerProxy), [sellerProxy, setPageSellerProxy]);
  // 購入者の負担の代理配送＋レターパックライトの送料（2枚分）
  const proxyLightFee = boxShipFee("letterpack_light", true, "buyer");

  function optionsOf(d: number | null, a: Record<AddKey, boolean>, x: string[], px: boolean): QuoteOptions {
    const o: QuoteOptions = {};
    if (d !== null) o.worn_days = d;
    for (const k of Object.keys(a) as AddKey[]) if (a[k] && p.supports[k]) o[k] = true;
    // 印は購入者が選んだときだけ。「代理配送で送る」の商品は、印が無くても DB が代理配送（出品者の負担）にする。
    // 出品者が指定を外したあとに、出品者の指定の印が購入者の選択として残らないようにする
    if (px) o.anonymous = true;
    // 出品の並びの順で渡す（選んだ順にしない）
    const picked = p.paidOptions.filter((po) => x.includes(po.id)).map((po) => po.id);
    if (picked.length) o.extras = picked;
    return o;
  }

  function requote(d: number | null, a: Record<AddKey, boolean>, x: string[], px: boolean, fixed: boolean = fixedProxy) {
    setDays(d);
    setAdds(a);
    setExtras(x);
    setProxy(px);
    setQuoteError(null);
    cart.setError(null);
    cart.setMessage(null);
    // 押す速さに返事が追いつかないとき、古い返事で上書きしない
    const mine = ++seq.current;
    startQuote(async () => {
      try {
        const r = await quoteListing(p.listingId, optionsOf(d, a, x, px));
        if (mine !== seq.current) return;
        if (r.ok && r.data) {
          setQuote(r.data);
          if (r.data.anonymousBy === "seller") {
            // 出品者が「代理配送で送る」にした（開いたあとに付けたときも）。費用は出品者の負担
            setFixedProxy(true);
            setNeedProxyChoice(false);
          } else if (fixed) {
            // 出品者の負担だと思って聞いたのに、購入者の負担が返ってきた（出品者が指定を外した）。選び直してもらう
            setFixedProxy(false);
            setProxy(false);
            setNeedProxyChoice(true);
          }
        } else if (!r.ok) setQuoteError(r.error);
      } catch {
        if (mine === seq.current) setQuoteError("値段を計算できませんでした。通信の良い所でもう一度お試しください。");
      }
    });
  }

  const opts = optionsOf(days, adds, extras, proxy);
  // 「代理配送で送る」の出品で、今の率と代理配送料では出品者の入金額が 0 円を下回る（DB の create_checkout も止める）
  const proxyBlocked = !!quote && !quote.proxyOk;
  const canOrder = p.mode === "buy" && !!quote && !quoteError && !quoting && !needProxyChoice && !proxyBlocked;
  /** カートに入れる。見せた区分（出品者の負担）が古ければ、サーバーが PROXY_UNSET_TEXT で断るので、選び直しを出す */
  async function addChecked() {
    const r = await addToCart(p.listingId, opts, sellerProxy);
    if (!r.ok && r.error === PROXY_UNSET_TEXT) {
      setFixedProxy(false);
      setNeedProxyChoice(true);
      requote(days, adds, extras, false, false);
    }
    return r;
  }
  /** 選び直しのボタン（どちらも見積もりを取り直す） */
  function chooseProxy(px: boolean) {
    setNeedProxyChoice(false);
    requote(days, adds, extras, px, false);
  }

  // DB の listing_quote と同じ範囲: 延長できる出品は 1〜上限、できない出品は標準の日数だけ
  const std = p.wornDays;
  const dayChoices: number[] = [];
  if (std !== null) {
    if (p.extendable) for (let d = 1; d <= Math.max(p.maxDays, std); d++) dayChoices.push(d);
    else dayChoices.push(std);
  }

  const breakdown =
    quote && (quote.wornSurcharge || quote.videoFee || quote.anonymousFee || quote.extrasFee)
      ? [
          `本体 ${yen(quote.basePrice)}`,
          quote.wornSurcharge ? `日数の延長 ${yen(quote.wornSurcharge)}` : "",
          quote.videoFee ? `動画 ${yen(quote.videoFee)}` : "",
          quote.anonymousFee ? `${PROXY_FEE_NAME} ${yen(quote.anonymousFee)}` : "",
          quote.extrasFee ? `有料オプション ${yen(quote.extrasFee)}` : "",
        ]
          .filter(Boolean)
          .join(" ＋ ")
      : "";

  return (
    <>
      <div className="item-price-row">
        <div className="item-price">{quote ? yen(quote.subtotal) : p.fallbackPrice != null ? yen(p.fallbackPrice) : "価格は相談"}</div>
        {quote || p.fallbackPrice != null ? <div className="item-price-tax">税込</div> : null}
      </div>
      {p.badges}

      {/* 代理配送はどの商品でも選べるので、買える商品ではいつも出す（画像・動画は配送が無いので、選ぶ物があるときだけ） */}
      {selectable && (!p.media || p.paidOptions.length > 0) ? (
        <div className="options-card">
          <div className="opt-title">オプションを選択</div>
          {dayChoices.length > 0 && std !== null ? (
            <div className="opt-group">
              <div className="opt-label">
                着用日数
                <span className="opt-required">必須</span>
              </div>
              <div className="opt-chips" role="radiogroup" aria-label="着用日数">
                {dayChoices.map((d) => (
                  <button
                    key={d}
                    type="button"
                    role="radio"
                    aria-checked={days === d}
                    className={`opt-chip${days === d ? " selected" : ""}`}
                    onClick={() => days !== d && requote(d, adds, extras, proxy)}
                  >
                    {dayLabel(d, std, p.extendFee)}
                  </button>
                ))}
              </div>
            </div>
          ) : null}
          {visibleAdds.length > 0 ? (
            <div className="opt-group">
              <div className="opt-label">
                追加オプション
                <span className="opt-optional">任意・複数可</span>
              </div>
              <div className="opt-chips" role="group" aria-label="追加オプション">
                {visibleAdds.map((a) => {
                  const on = adds[a.key];
                  const f = fee(a.key);
                  return (
                    <button
                      key={a.key}
                      type="button"
                      aria-pressed={on}
                      className={`opt-chip${on ? " selected" : ""}`}
                      onClick={() => requote(days, { ...adds, [a.key]: !adds[a.key] }, extras, proxy)}
                    >
                      {a.label} ({f ? `+${yen(f)}` : "無料"})
                    </button>
                  );
                })}
              </div>
            </div>
          ) : null}
          {p.included.length > 0 ? (
            <div className="opt-group">
              <div className="opt-label">
                付いてくる物
                <span className="opt-optional">選ばなくても付きます</span>
              </div>
              <ul className="opt-chips opt-included" aria-label="付いてくる物">
                {p.included.map((k) => (
                  <li key={k} className="opt-chip included">
                    {optionLabel(k)}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          {p.paidOptions.length > 0 ? (
            <div className="opt-group">
              <div className="opt-label">
                有料オプション
                <span className="opt-optional">任意・複数可</span>
              </div>
              <div className="opt-chips" role="group" aria-label="有料オプション">
                {p.paidOptions.map((po) => {
                  const on = extras.includes(po.id);
                  return (
                    <button
                      key={po.id}
                      type="button"
                      aria-pressed={on}
                      className={`opt-chip${on ? " selected" : ""}`}
                      onClick={() => requote(days, adds, on ? extras.filter((x) => x !== po.id) : [...extras, po.id], proxy)}
                    >
                      {po.name} (+{yen(po.price)})
                    </button>
                  );
                })}
              </div>
            </div>
          ) : null}
          {p.media ? null : (
            <div className="opt-group" data-testid="proxy-choice">
              <div className="opt-label">
                配送
                <span className="opt-optional">{needProxyChoice ? "選び直してください" : sellerProxy ? "出品者が決めています" : "任意"}</span>
              </div>
              {needProxyChoice ? (
                <div data-testid="proxy-rechoose">
                  <p className="pt-msg error" role="alert">
                    出品者が{PROXY_NAME}の指定を外しました。{PROXY_NAME}にするなら{PROXY_FEE_NAME} {proxyFeeYen(p.anonymousFee)}
                    （レターパックライトは送料2枚分 {yen(proxyLightFee)}）は購入者の負担です。どちらで届けるかを選び直してください。
                  </p>
                  <div className="opt-chips" role="group" aria-label="配送の選び直し">
                    <button type="button" className="opt-chip" onClick={() => chooseProxy(true)}>
                      📦 {PROXY_NAME}にする（＋{proxyFeeYen(p.anonymousFee)}）
                    </button>
                    <button type="button" className="opt-chip" onClick={() => chooseProxy(false)}>
                      🚚 直接配送にする
                    </button>
                  </div>
                </div>
              ) : sellerProxy ? (
                <div className="opt-proxy-fixed">📦 {PROXY_NAME}で届きます（費用は出品者の負担）</div>
              ) : (
                <label className="opt-proxy">
                  <input
                    type="checkbox"
                    checked={proxy}
                    onChange={() => requote(days, adds, extras, !proxy)}
                  />
                  <span>
                    📦 {PROXY_NAME}にする
                    <span className="opt-proxy-fee">
                      （＋{PROXY_FEE_NAME} {proxyFeeYen(p.anonymousFee)}・レターパックライトは送料2枚分 {yen(proxyLightFee)}）
                    </span>
                  </span>
                </label>
              )}
            </div>
          )}
        </div>
      ) : null}

      <div className="purchase-card">
        <div className="purchase-total">
          <span className="pt-label">合計金額</span>
          <span className="pt-price" aria-live="polite">
            {quoting ? "計算中…" : quote ? yen(quote.total) : "—"}
          </span>
        </div>
        {breakdown ? <div className="purchase-note">🧾 <span>{breakdown}</span></div> : null}
        {quote && quote.anonymousFee > 0 ? (
          <div className="purchase-note" data-testid="anonymous-fee-note">
            📦 <span>
              {PROXY_FEE_NAME}は、{ANONYMOUS_FEE_PER_BOX}。
            </span>
          </div>
        ) : null}
        {quoteError ? (
          <p className="pt-msg error" role="alert">
            {quoteError}
          </p>
        ) : null}
        {proxyBlocked && (p.mode === "buy" || p.mode === "login") ? (
          <div className="cat-notice" data-testid="proxy-net-blocked">
            {PROXY_NET_TEXT}
          </div>
        ) : null}
        {proxyBlocked && p.mode === "own" ? (
          <div className="cat-notice" data-testid="proxy-net-blocked">
            {PROXY_NET_OWN_TEXT}
          </div>
        ) : null}

        {p.requestOnly && p.mode !== "own" && p.mode !== "unavailable" ? (
          <div className="cat-notice info">
            この商品は購入の前に、出品者へメッセージでの相談が必要です。希望の内容を伝えてから購入してください。
          </div>
        ) : null}

        {p.mode === "buy" ? (
          <>
            {!p.kycApproved ? (
              <div className="cat-notice">
                購入には本人確認（18歳以上の確認）が必要です。カートには先に入れておけます。
              </div>
            ) : null}
            {p.kycApproved ? (
              <button
                type="button"
                className="btn-buy"
                disabled={!canOrder || cart.pending}
                onClick={() => cart.run(addChecked, () => router.push(`/checkout?items=${p.listingId}`))}
              >
                💳 今すぐ購入する
              </button>
            ) : (
              <Link href="/kyc" className="btn-buy">
                🛡 本人確認をする
              </Link>
            )}
            <button type="button" className="btn-cart" disabled={!canOrder || cart.pending} onClick={() => cart.run(addChecked)}>
              🛍 カートに入れる
            </button>
            <FormMessage error={cart.error} message={cart.message} />
            {cart.message ? (
              <div className="purchase-note">
                🛒{" "}
                <span>
                  <Link href="/cart">カートを見る</Link>
                </span>
              </div>
            ) : null}
          </>
        ) : null}

        {p.mode === "login" ? (
          <>
            <Link href={`/auth?next=${encodeURIComponent(`/items/${p.listingId}`)}`} className="btn-buy">
              💳 ログインして購入する
            </Link>
            <Link href={`/auth?next=${encodeURIComponent(`/items/${p.listingId}`)}`} className="btn-cart">
              🛍 ログインしてカートに入れる
            </Link>
          </>
        ) : null}

        {p.mode === "seller" ? (
          <div className="cat-notice">出品者のアカウントでは購入できません。購入には購入者のアカウントが必要です。</div>
        ) : null}

        {p.mode === "own" ? (
          <>
            <div className="cat-notice info">あなたの出品です。</div>
            <Link href={`/listings/${p.listingId}/edit`} className="btn-buy">
              ✏️ 編集する
            </Link>
          </>
        ) : null}

        {p.mode === "unavailable" ? (
          <>
            <div className="cat-notice">{p.unavailableText ?? "この商品は今は購入できません。"}</div>
            <button type="button" className="btn-buy" disabled>
              購入できません
            </button>
          </>
        ) : null}

        {p.requestOnly && p.canMessage && (p.mode === "buy" || p.mode === "login") ? (
          <MessageButton sellerId={p.sellerId} loggedIn={p.loggedIn} className="btn-cart" label="✉ 出品者に相談する" />
        ) : null}

        <div className="purchase-notes">
          {p.payText ? (
            <div className="purchase-note">
              🔒 <span>お支払いは{p.payText}に対応しています</span>
            </div>
          ) : null}
          <div className="purchase-note">
            {p.media ? "💬" : "📦"} <span>{p.media ? "お支払いの確認後に、取引のメッセージでお渡しします（送料なし）" : "発送後に追跡番号をお知らせします（店舗の商品は、出ないことがあります）"}</span>
          </div>
          <div className="purchase-note">
            ⚠️ <span>{p.media ? "画像・動画の性質上、お渡し後の返品はお受けできません" : "商品の性質上、発送後の返品はお受けできません"}</span>
          </div>
        </div>
      </div>
    </>
  );
}
