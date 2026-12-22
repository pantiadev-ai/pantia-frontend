/* 運営の設定のうち、誰でも読める列（手数料・最低振込額・メンテナンス中・お知らせ）。
   代理配送（DB の名前は匿名配送）の送り先（forwarding_address）などの非公開の列は、ここでは読まない（列の権限も無い）。
   anonymousFee は代理配送料（site_settings.anonymous_fee）。読めないときは null（前の既定の額を出さない。画面は額の入った文を
   出さず、出品の保存は「代理配送で送る」を止める。6回目の再点検 P2） */
import "server-only";
import { cache } from "react";
import { createClient } from "@/lib/supabase/server";

export type PublicSettings = {
  feeRate: number;
  /** 店舗の出品者の販売手数料の率（0034）。出品者ごとの率は lib/fee-rate.ts の feeRateFor */
  shopFeeRate: number;
  /** 代理配送料。読めないときは null（額を出さない） */
  anonymousFee: number | null;
  minPayout: number;
  payoutFee: number;
  autoCompleteDays: number;
  videoFee: number;
  extendFeePerDay: number;
  registrationOpen: boolean;
  maintenance: boolean;
  notice: string;
  /** ログイン中の表示（緑の点・「オンライン」「○○前にログイン」・オンラインの絞り込み）を公開の画面に出すか（改修リスト 行9） */
  showPresence: boolean;
};

const FALLBACK: PublicSettings = {
  feeRate: 0.15,
  shopFeeRate: 0.1,
  // 代理配送料は運営が替える（300 → 900 → 600）。前の額を出さない
  anonymousFee: null,
  minPayout: 3000,
  payoutFee: 0,
  autoCompleteDays: 7,
  videoFee: 800,
  extendFeePerDay: 500,
  registrationOpen: true,
  maintenance: false,
  notice: "",
  // 読めないときは隠す側に倒す（DB の既定と同じ）
  showPresence: false,
};

export const getSettings = cache(async (): Promise<PublicSettings> => {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("site_settings")
    .select(
      "fee_rate, shop_fee_rate, anonymous_fee, min_payout, payout_fee, auto_complete_days, video_fee, extend_fee_per_day, registration_open, maintenance, notice, show_presence",
    )
    .maybeSingle();
  if (error || !data) {
    // 読めないときに「登録受付中・メンテなし」へ倒すのは表示だけ。実際の受付・購入は DB 側で止まる
    console.error("[settings]", error?.message ?? "行がありません");
    return FALLBACK;
  }
  return {
    feeRate: Number(data.fee_rate),
    shopFeeRate: Number(data.shop_fee_rate),
    anonymousFee: data.anonymous_fee,
    minPayout: data.min_payout,
    payoutFee: data.payout_fee,
    autoCompleteDays: data.auto_complete_days,
    videoFee: data.video_fee,
    extendFeePerDay: data.extend_fee_per_day,
    registrationOpen: data.registration_open,
    maintenance: data.maintenance,
    notice: data.notice,
    showPresence: data.show_presence === true,
  };
});
