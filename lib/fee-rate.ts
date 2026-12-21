/* 出品者ごとの販売手数料の率（0034）。DB の public.seller_fee_rate と同じ決まり:
   店舗の印（profiles.is_shop）がある出品者は店舗の率（site_settings.shop_fee_rate・既定 10%）、ほかは全体の率（fee_rate・既定 15%）。
   印を読めなかったときは全体の率（DB も知らない id は全体の率）。

   ・注文の手数料を決めるのは DB（create_checkout の中の seller_fee_rate）。ここは画面の見積もり・表示だけに使う
   ・店舗の印は本人が書けない（列の権限なし＋trigger）。本人の印は my_profile() の is_shop で読む（components/mypage/data.ts の getMyProfile）
   ・server-only にしない（出品のフォームなどのクライアントの部品からも使う） */

export type FeeRates = {
  /** 全体（個人）の率。0.15 のような小数 */
  feeRate: number;
  /** 店舗の率。0.1 のような小数 */
  shopFeeRate: number;
};

/** その出品者の販売手数料の率（小数） */
export function feeRateFor(isShop: boolean | null | undefined, rates: FeeRates): number {
  return isShop === true ? rates.shopFeeRate : rates.feeRate;
}

/** 率（小数）を % の数にする（小数第1位まで。0.15 → 15） */
export function feePercent(rate: number): number {
  return Math.round(rate * 1000) / 10;
}

/** 画面に出す形（0.1 → "10%"） */
export function feePercentLabel(rate: number): string {
  return `${feePercent(rate)}%`;
}
