/* カート・購入・注文の画面で使う読み込みと表示の手伝い（サーバーだけ）。
   読みは利用者の権限（RLS）。注文は payment_ref・refund_ref が読めない（列の権限）ので、列を必ず並べて読む（* は使わない）。 */
import "server-only";
import type { Quote } from "@/components/catalogue/types";
import { authorsOf, toQuote } from "@/lib/catalogue";
import { dbMessage } from "@/lib/db-errors";
import { displayName } from "@/lib/format";
import { isMedia } from "@/lib/media-category";
import { PAID_OPTION_ID, PAID_OPTION_MAX, toPaidOptions, type PaidOption } from "@/lib/paid-options";
import { cartProxyChanged, PROXY_NAME, PROXY_NET_TEXT, PROXY_UNSET_TEXT } from "@/lib/shipping";
import { listingImage } from "@/lib/storage";
import { createClient } from "@/lib/supabase/server";

/** 1回の購入でまとめられる数（create_checkout と同じ） */
export const MAX_PER_CHECKOUT = 10;

export type ItemOptions = {
  worn_days?: number;
  photo?: boolean;
  letter?: boolean;
  anonymous?: boolean;
  video?: boolean;
  /** 選んだ有料オプションの id（カートは id の並び、注文は名前と料金つきの写しで持つ） */
  extras?: string[];
};

export type CartLine = {
  listingId: string;
  title: string;
  imageUrl: string | null;
  sellerId: string | null;
  sellerName: string;
  options: ItemOptions;
  /** カテゴリ「画像・動画」（配送が無い） */
  media: boolean;
  quote: Quote | null;
  /** 買えない理由（売り切れ・公開終了・オプションが使えなくなった等）。買えるなら null */
  problem: string | null;
  /** 出品者の負担の代理配送と見せて入れたのに、出品者が指定を外した（カートで選び直してもらう。0035） */
  proxyChanged?: boolean;
};

function toOptions(v: unknown): ItemOptions {
  if (!v || typeof v !== "object" || Array.isArray(v)) return {};
  const o = v as Record<string, unknown>;
  const out: ItemOptions = {};
  if (typeof o.worn_days === "number" && Number.isInteger(o.worn_days)) out.worn_days = o.worn_days;
  for (const k of ["photo", "letter", "anonymous", "video"] as const) if (o[k] === true) out[k] = true;
  if (Array.isArray(o.extras)) {
    const ids = o.extras
      .map((x) => (typeof x === "string" ? x : x && typeof x === "object" ? (x as Record<string, unknown>).id : null))
      .filter((x): x is string => typeof x === "string" && PAID_OPTION_ID.test(x));
    const uniq = [...new Set(ids)].slice(0, PAID_OPTION_MAX);
    if (uniq.length) out.extras = uniq;
  }
  return out;
}

/** 注文の options に写した有料オプション（名前と料金。注文のあとに出品者が変えても、買った時の物が残る） */
export function orderExtras(v: unknown): PaidOption[] {
  if (!v || typeof v !== "object" || Array.isArray(v)) return [];
  return toPaidOptions((v as Record<string, unknown>).extras);
}

/** 本人のカート。値段は今の値段で DB に見積もらせる（画面では足し算しない） */
export async function loadCart(userId: string): Promise<CartLine[]> {
  const supabase = await createClient();
  const { data: rows, error } = await supabase
    .from("cart_items")
    .select("listing_id, options, added_at, shown_proxy")
    .eq("user_id", userId)
    .order("added_at", { ascending: false })
    .limit(30);
  if (error) throw new Error(error.message);
  if (!rows || rows.length === 0) return [];

  const ids = rows.map((r) => r.listing_id);
  const { data: listings, error: lErr } = await supabase
    .from("listings")
    .select("id, title, category, image_paths, seller_id, status")
    .in("id", ids);
  if (lErr) throw new Error(lErr.message);
  const byId = new Map((listings ?? []).map((l) => [l.id, l]));
  const authors = await authorsOf((listings ?? []).map((l) => l.seller_id));

  return Promise.all(
    rows.map(async (r): Promise<CartLine> => {
      const l = byId.get(r.listing_id);
      const stored = toOptions(r.options);
      // カートに入れたあとに画像・動画へ替わった商品は、着用日数を出さない（0042）
      const options = isMedia(l?.category) ? { ...stored, worn_days: undefined } : stored;
      const base: CartLine = {
        listingId: r.listing_id,
        title: l?.title ?? "見られなくなった商品",
        imageUrl: l ? listingImage(l.image_paths[0]) : null,
        sellerId: l?.seller_id ?? null,
        sellerName: l ? displayName(authors.get(l.seller_id)?.publicName) : "",
        options,
        media: isMedia(l?.category),
        quote: null,
        problem: null,
      };
      if (!l) return { ...base, problem: "この商品は今は見られません。" };
      if (l.status !== "published") return { ...base, problem: l.status === "sold" ? "売り切れました。" : "公開が終わりました。" };
      const { data, error: qErr } = await supabase.rpc("quote_listing", { p_listing: l.id, p_opts: options });
      if (qErr) return { ...base, problem: dbMessage(qErr) };
      const quote = toQuote(data);
      // 出品者の負担と見せて入れた物を、出品者が指定を外した。黙って直接配送・購入者の負担にせず、選び直してもらう（3回目の再点検 P1）
      if (quote && !base.media && cartProxyChanged(r.shown_proxy, quote.anonymous ? quote.anonymousBy : null)) {
        return { ...base, quote, problem: PROXY_UNSET_TEXT, proxyChanged: true };
      }
      // 「代理配送で送る」の出品で、今の率と代理配送料では出品者の入金額が 0 円を下回る（DB の create_checkout も止める。
      // 6回目の再点検 P2）。行ごとの小計で見る（同じ箱のほかの物が負担を受けられる稀な場合も、ここでは止める）
      if (quote && !quote.proxyOk) return { ...base, quote, problem: PROXY_NET_TEXT };
      return { ...base, quote };
    }),
  );
}

/** 本人が保存したお届け先（無ければ null） */
export async function savedAddress(userId: string) {
  const supabase = await createClient();
  const { data } = await supabase
    .from("saved_addresses")
    .select("name, postal, prefecture, address1, address2, phone")
    .eq("user_id", userId)
    .maybeSingle();
  return data ?? null;
}

/** 注文の列（payment_ref・refund_ref は利用者から読めないので入れない）。
    shipping_fee_operator（送料のうち運営の分）・anonymous_by（代理配送の負担）は 0035。
    出品者の手数料の率・手数料・入金額・出品者の負担（fee_rate・fee・seller_net・seller_charge）は表から読まず、
    出品者だけ lib/seller-money.ts で足す（0035 の 13） */
export const ORDER_COLUMNS =
  "id, order_no, group_id, buyer_id, seller_id, listing_id, title, category, image_path, base_price, worn_days, worn_surcharge, options, video_fee, anonymous_fee, extras_fee, subtotal, total, anonymous, payment_method, status, needs_refund, refunded_at, cancel_reason, cancelled_at, paid_at, preparing_at, shipped_at, completed_at, auto_completed, carrier, tracking_no, expires_at, created_at, delivery, shipment_id, ship_method, shipping_fee, shipping_fee_to, shipping_fee_operator, anonymous_by";

/** 選んだオプションの短い言い方。有料オプションの名前は extras（カートは見積もりの物）か、注文の写しから */
export function optionLabels(v: unknown, extras?: PaidOption[]): string[] {
  const o = toOptions(v);
  const out: string[] = [];
  if (o.worn_days) out.push(`着用${o.worn_days}日`);
  if (o.photo) out.push("写真付き");
  if (o.letter) out.push("手紙付き");
  if (o.video) out.push("動画付き");
  if (o.anonymous) out.push(PROXY_NAME);
  for (const x of extras ?? orderExtras(v)) out.push(x.name);
  return out;
}

/** 取り消しの理由の言い方（期限切れ・購入者の取り消しは決まった値。ほかは出品者・運営が書いた文） */
export function cancelReasonLabel(reason: string | null): string {
  if (!reason) return "";
  if (reason === "expired") return "お支払いの期限が過ぎたため";
  if (reason === "buyer_cancelled") return "購入者が取り消したため";
  return reason;
}
