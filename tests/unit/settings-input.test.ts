/* サイト設定の画面から保存へ送る中身（components/admin/settings-input.ts）
   ・ふつうの項目は変えた項目だけ（PR #43 の点検 P2）
   ・振込先（銀行名・支店名・種別・口座番号・名義）は一組。どれかを変えたら5つ全部と、開いたときの振込先と受付の状態を送る（PR #43 の点検 Codex P1・再点検 P1）
   ・保存のあとは、DB から読み直した今の値で入力欄と比べる元をそろえる（再点検 P2。settingsValuesOf）
   値はすべて架空の物 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { settingsInput, settingsValuesOf } from "../../components/admin/settings-input.ts";
import type { SettingsValues } from "../../components/admin/SettingsForm";

const SAVED: SettingsValues = {
  feePercent: 15,
  shopFeePercent: 10,
  anonymousFee: 300,
  videoFee: 800,
  extendFeePerDay: 500,
  minPayout: 3000,
  payoutFee: 0,
  autoCompleteDays: 7,
  registrationOpen: true,
  maintenance: false,
  mailOrder: true,
  mailKyc: true,
  mailPayout: true,
  modSpamFilter: true,
  showPresence: false,
  notice: "",
  forwardingAddress: "",
  transferEnabled: false,
  transferBank: "テスト銀行",
  transferBranch: "本店",
  transferType: "ordinary",
  transferNumber: "1111111",
  transferHolder: "カ）テスト",
  bannedWords: ["LINE"],
};

const SEEN = {
  transferEnabled: false,
  transferBank: "テスト銀行",
  transferBranch: "本店",
  transferType: "ordinary",
  transferNumber: "1111111",
  transferHolder: "カ）テスト",
};

/** undefined の項目を落とす（送られない項目） */
function sent(input: object): Record<string, unknown> {
  return Object.fromEntries(Object.entries(input).filter(([, v]) => v !== undefined));
}

test("ふつうの項目は、変えた項目だけを送る（振込先は送らない）", () => {
  assert.deepEqual(sent(settingsInput(SAVED, { ...SAVED, autoCompleteDays: 8 })), { autoCompleteDays: 8 });
});

test("口座番号だけを直しても、振込先の5つ全部と開いたときの振込先を送る", () => {
  assert.deepEqual(sent(settingsInput(SAVED, { ...SAVED, transferNumber: "3333333" })), {
    transferBank: "テスト銀行",
    transferBranch: "本店",
    transferType: "ordinary",
    transferNumber: "3333333",
    transferHolder: "カ）テスト",
    transferExpected: SEEN,
  });
});

test("種別だけを直しても一組で送る（種別は普通・当座のどちらかに直す）", () => {
  const input = settingsInput(SAVED, { ...SAVED, transferType: "checking" });
  assert.equal(input.transferType, "checking");
  assert.equal(input.transferBank, "テスト銀行");
  assert.equal(input.transferNumber, "1111111");
  assert.deepEqual(input.transferExpected, SEEN);
});

test("振込先とほかの項目を一緒に変えたら、両方を送る", () => {
  const input = sent(settingsInput(SAVED, { ...SAVED, feePercent: 12, transferHolder: "カ）ミホン" }));
  assert.equal(input.feePercent, 12);
  assert.equal(input.transferHolder, "カ）ミホン");
  assert.equal(input.transferBranch, "本店");
  assert.deepEqual(input.transferExpected, SEEN);
});

test("前後の空白だけの違いは、振込先を変えたことにしない", () => {
  assert.deepEqual(sent(settingsInput(SAVED, { ...SAVED, transferBank: " テスト銀行 ", minPayout: 5000 })), { minPayout: 5000 });
});

test("受付をオンにするときは、開いたときの振込先も送る（画面に出ている振込先で受付を始める）", () => {
  assert.deepEqual(sent(settingsInput(SAVED, { ...SAVED, transferEnabled: true })), { transferEnabled: true, transferExpected: SEEN });
});

test("受付をオフにするだけなら、振込先は送らない", () => {
  const on = { ...SAVED, transferEnabled: true };
  assert.deepEqual(sent(settingsInput(on, { ...on, transferEnabled: false })), { transferEnabled: false });
});

test("禁止ワードは、変えたときだけ送る", () => {
  assert.deepEqual(sent(settingsInput(SAVED, { ...SAVED, bannedWords: ["LINE", "カカオ"] })), { bannedWords: ["LINE", "カカオ"] });
  assert.deepEqual(sent(settingsInput(SAVED, { ...SAVED })), {});
});

test("受付オンの画面で振込先を直したら、開いたときの受付の状態（オン）も送る（受付をあとから替えられていたら DB が断る）", () => {
  const on = { ...SAVED, transferEnabled: true };
  const input = settingsInput(on, { ...on, transferNumber: "3333333" });
  assert.equal(input.transferEnabled, undefined);
  assert.deepEqual(input.transferExpected, { ...SEEN, transferEnabled: true });
});

test("DB の行を画面の値にする（率は %・種別は普通か当座・語の並びはそのまま）", () => {
  const row = {
    fee_rate: 0.15,
    shop_fee_rate: 0.08,
    anonymous_fee: 600,
    video_fee: 800,
    extend_fee_per_day: 500,
    min_payout: 3000,
    payout_fee: 0,
    auto_complete_days: 9,
    registration_open: true,
    maintenance: false,
    notice: "",
    mail_order: true,
    mail_kyc: true,
    mail_payout: true,
    mod_spam_filter: true,
    show_presence: false,
    forwarding_address: "",
    transfer_enabled: true,
    transfer_bank: "あおば銀行",
    transfer_branch: "北支店",
    transfer_type: "checking",
    transfer_number: "4444444",
    transfer_holder: "カ）アオバ",
    banned_words: ["LINE", "カカオ"],
  };
  const v = settingsValuesOf(row);
  assert.equal(v.feePercent, 15);
  assert.equal(v.shopFeePercent, 8);
  assert.equal(v.autoCompleteDays, 9);
  assert.equal(v.transferType, "checking");
  assert.equal(v.transferEnabled, true);
  assert.deepEqual(v.bannedWords, ["LINE", "カカオ"]);
  assert.equal(settingsValuesOf({ ...row, transfer_type: "savings" }).transferType, "ordinary");
  // 読み直した値を比べる元にすると、ほかの管理者が替えた率（8%）に戻すのは「変えた」にならず、10% にするのは「変えた」になる
  assert.deepEqual(sent(settingsInput(v, { ...v, shopFeePercent: 8 })), {});
  assert.equal(settingsInput(v, { ...v, shopFeePercent: 10 }).shopFeePercent, 10);
});
