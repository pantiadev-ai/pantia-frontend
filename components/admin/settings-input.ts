/* サイト設定の画面（SettingsForm）から保存（updateSettings → DB の admin_update_settings）へ送る中身を作る。
   サーバーでもブラウザでも使う（server-only の物は import しない）。
   ・ふつうの項目は、変えた項目だけを送る（開いたままの古い画面で保存しても、ほかの管理者が変えた項目を前の値に戻さない。PR #43 の点検 P2）
   ・振込先（銀行名・支店名・種別・口座番号・名義）は一組。どれか1つでも変えたら5つ全部と、画面を開いたとき（最後に保存したとき）の
     振込先 transferExpected を送る。DB は今の振込先が transferExpected と違えば pantia:settings_conflict で断る
     （古い画面から口座番号だけ直して、ほかの管理者が替えた銀行・支店と混ざるのを防ぐ。PR #43 の点検 Codex P1）
   ・受付をオンにするときも transferExpected を送る（画面に出ている振込先で受付を始める）。オフにするだけなら送らない */
import type { SettingsInput } from "@/lib/actions/admin";
import type { SettingsValues } from "./SettingsForm";

type Key = Exclude<keyof SettingsValues, "bannedWords">;

/** 振込先の一組 */
export const ACCOUNT_KEYS = ["transferBank", "transferBranch", "transferType", "transferNumber", "transferHolder"] as const satisfies readonly Key[];

/** 保存した値から変えたか（文字は前後の空白を除いて比べる） */
export function isChanged(saved: SettingsValues, now: SettingsValues, k: Key): boolean {
  const a = saved[k];
  const b = now[k];
  return typeof a === "string" && typeof b === "string" ? a.trim() !== b.trim() : a !== b;
}

const accountType = (t: string): "ordinary" | "checking" => (t === "checking" ? "checking" : "ordinary");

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
    // 開いたとき（最後に保存したとき）の振込先。DB の値そのままと比べるので、空白は除かない
    transferExpected:
      accountChanged || enabling
        ? {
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
