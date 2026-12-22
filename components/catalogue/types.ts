/* 商品・出品者の表示に使う形。サーバーとブラウザの両方から読む（ここには型だけを置く） */
import type { PaidOption } from "@/lib/paid-options";

/** 一覧のカード1枚（search_listings・weekly_ranking の1件を読みやすい名前にした物） */
export type ListingCard = {
  id: string;
  title: string;
  category: string;
  price: number;
  wornDays: number;
  imagePath: string | null;
  sameDay: boolean;
  optPhoto: boolean;
  optLetter: boolean;
  anonymousOk: boolean;
  preMessageOk: boolean;
  coolShipping: boolean;
  followersOnly: boolean;
  likeCount: number;
  publishedAt: string | null;
  sellerId: string;
  sellerName: string | null;
  sellerAvatar: string | null;
  sellerOnline: boolean;
  /** 売り切れ（ランキングだけ sold も返る） */
  soldOut: boolean;
  /** 取引中: 入金待ちの注文が押さえている1点物（詳細の「⏳ 取引中」と同じ判定。search_listings の reserved・0025） */
  reserved: boolean;
};

/** 商品ページで選ぶオプション（addToCart・quote_listing に渡す形と同じ名前） */
export type QuoteOptions = {
  worn_days?: number;
  photo?: boolean;
  letter?: boolean;
  anonymous?: boolean;
  video?: boolean;
  /** 出品者が決めた有料オプションのうち、選んだ物の id */
  extras?: string[];
};

/** quote_listing の答え */
export type Quote = {
  wornDays: number;
  basePrice: number;
  wornSurcharge: number;
  videoFee: number;
  /** 代理配送か（出品者が「代理配送で送る」を選んだ商品は、選ばなくても true。0035） */
  anonymous: boolean;
  /** 代理配送の負担（"seller" = 出品者が「代理配送で送る」を選んだ商品・"buyer" = 購入者が選んだ・null = 代理配送でない。0035） */
  anonymousBy: "buyer" | "seller" | null;
  /** 購入者が払う代理配送料（出品者の負担なら 0。箱に1回にするのは lib/shipping.ts の chargeByBox） */
  anonymousFee: number;
  /** 選んだ有料オプション（名前と料金は DB が出品から写した物） */
  extras: PaidOption[];
  extrasFee: number;
  subtotal: number;
  total: number;
  /** 買えるか（「代理配送で送る」の出品で、今の率と代理配送料では出品者の入金額が 0 円を下回るときは false。
      listing_quote の proxy_ok。6回目の再点検 P2） */
  proxyOk: boolean;
};
