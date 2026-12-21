/* サイト設定の画面（SettingsForm）から保存（updateSettings → DB の admin_update_settings）へ送る中身を作る。
   サーバーでもブラウザでも使う（server-only の物は import しない）。
   ・ふつうの項目は、変えた項目だけを送る（開いたままの古い画面で保存しても、ほかの管理者が変えた項目を前の値に戻さない。PR #43 の点検 P2）
   ・振込先（銀行名・支店名・種別・口座番号・名義）は一組。どれか1つでも変えたら5つ全部と、画面を開いたとき（最後に保存したとき）の
     振込先 transferExpected を送る。DB は今の振込先が transferExpected と違えば pantia:settings_conflict で断る
     （古い画面から口座番号だけ直して、ほかの管理者が替えた銀行・支店と混ざるのを防ぐ。PR #43 の点検 Codex P1）
   ・transferExpected には開いたときの受付の状態（transferEnabled）も入れる。受付オフのつもりで直した口座が、
     ほかの管理者が受付をオンにしたあとで、そのまま購入者に出ないように（PR #43 の再点検 P1）
   ・受付をオンにするときも transferExpected を送る（画面に出ている振込先で受付を始める。DB も必ず求める。再点検 P2）。オフにするだけなら送らない
   ・保存のあとは DB から読み直した今の値（settingsValuesOf）で、入力欄と比べる元をそろえる（再点検 P2） */
import type { SettingsInput } from "@/lib/actions/admin";
import { feePercent } from "../../lib/fee-rate.ts";
import type { SettingsValues } from "./SettingsForm";

function accountType(t: string): "ordinary" | "checking" {
  return t === "checking" ? "checking" : "ordinary";
}

/** 画面が読む site_settings の列（保存のあとの読み直しにも使う） */
export const SETTINGS_COLUMNS =
  "fee_rate, shop_fee_rate, anonymous_fee, video_fee, extend_fee_per_day, min_payout, payout_fee, auto_complete_days, registration_open, maintenance, notice, mail_order, mail_kyc, mail_payout, mod_spam_filter, show_presence, forwarding_address, transfer_enabled, transfer_bank, transfer_branch, transfer_type, transfer_number, transfer_holder, banned_words";

export type SettingsRow = {
  fee_rate: number;
  shop_fee_rate: number;
  anonymous_fee: number;
  video_fee: number;
  extend_fee_per_day: number;
  min_payout: number;
  payout_fee: number;
  auto_complete_days: number;
  registration_open: boolean;
  maintenance: boolean;
  notice: string;
  mail_order: boolean;
  mail_kyc: boolean;
  mail_payout: boolean;
  mod_spam_filter: boolean;
  show_presence: boolean;
  forwarding_address: string;
  transfer_enabled: boolean;
  transfer_bank: string;
  transfer_branch: string;
  transfer_type: string;
  transfer_number: string;
  transfer_holder: string;
  banned_words: string[];
};

/** DB の行を画面の値にする（率は %。種別は普通・当座のどちらか） */
export function settingsValuesOf(st: SettingsRow): SettingsValues {
  return {
    feePercent: feePercent(st.fee_rate),
    shopFeePercent: feePercent(st.shop_fee_rate),
    anonymousFee: st.anonymous_fee,
    videoFee: st.video_fee,
    extendFeePerDay: st.extend_fee_per_day,
    minPayout: st.min_payout,
    payoutFee: st.payout_fee,
    autoCompleteDays: st.auto_complete_days,
    registrationOpen: st.registration_open,
    maintenance: st.maintenance,
    mailOrder: st.mail_order,
    mailKyc: st.mail_kyc,
    mailPayout: st.mail_payout,
    modSpamFilter: st.mod_spam_filter,
    showPresence: st.show_presence,
    notice: st.notice,
    forwardingAddress: st.forwarding_address,
    transferEnabled: st.transfer_enabled,
    transferBank: st.transfer_bank,
    transferBranch: st.transfer_branch,
    transferType: accountType(st.transfer_type),
    transferNumber: st.transfer_number,
    transferHolder: st.transfer_holder,
    bannedWords: st.banned_words,
  };
}

type Key = Exclude<keyof SettingsValues, "bannedWords">;

/** 振込先の一組 */
export const ACCOUNT_KEYS = ["transferBank", "transferBranch", "transferType", "transferNumber", "transferHolder"] as const satisfies readonly Key[];

/** 保存した値から変えたか（文字は前後の空白を除いて比べる） */
export function isChanged(saved: SettingsValues, now: SettingsValues, k: Key): boolean {
  const a = saved[k];
  const b = now[k];
  return typeof a === "string" && typeof b === "string" ? a.trim() !== b.trim() : a !== b;
}

/** 保存へ送る中身（送らない項目は undefined） */
export function settingsInput(saved: SettingsValues, now: SettingsValues): SettingsInput {
  const pick = <K extends Key>(k: K) => (isChanged(saved, now, k) ? now[k] : undefined);
  const accountChanged = ACCOUNT_KEYS.some((k) => isChanged(saved, now, k));
  const enabling = now.transferEnabled && !saved.transferEnabled;
  const account = <K extends (typeof ACCOUNT_KEYS)[number]>(k: K) => (accountChanged ? now[k] : undefined);
  return {
    feePercent: pick("feePercent"),
    shopFeePercent: pick("shopFeePercent"),
    anonymousFee: pick("anonymousFee"),
    videoFee: pick("videoFee"),
    extendFeePerDay: pick("extendFeePerDay"),
    minPayout: pick("minPayout"),
    payoutFee: pick("payoutFee"),
    autoCompleteDays: pick("autoCompleteDays"),
    registrationOpen: pick("registrationOpen"),
    maintenance: pick("maintenance"),
    notice: pick("notice"),
    mailOrder: pick("mailOrder"),
    mailKyc: pick("mailKyc"),
    mailPayout: pick("mailPayout"),
    modSpamFilter: pick("modSpamFilter"),
    showPresence: pick("showPresence"),
    forwardingAddress: pick("forwardingAddress"),
    transferEnabled: pick("transferEnabled"),
    transferBank: account("transferBank"),
    transferBranch: account("transferBranch"),
    transferType: accountChanged ? accountType(now.transferType) : undefined,
    transferNumber: account("transferNumber"),
    transferHolder: account("transferHolder"),
    // 開いたとき（最後に保存したとき）の振込先と受付の状態。DB の値そのままと比べるので、空白は除かない
    transferExpected:
      accountChanged || enabling
        ? {
            transferEnabled: saved.transferEnabled,
            transferBank: saved.transferBank,
            transferBranch: saved.transferBranch,
            transferType: saved.transferType,
            transferNumber: saved.transferNumber,
            transferHolder: saved.transferHolder,
          }
        : undefined,
    bannedWords: now.bannedWords.join("\n") !== saved.bannedWords.join("\n") ? now.bannedWords : undefined,
  };
}
