/* DB の関数が投げる「pantia:〇〇」を、画面に出す日本語に直す。
   知らないエラーは中身を出さない（28 §Q2。テーブル名・制約名を利用者に見せない）。 */
import { ActionError } from "@/lib/auth";
import { POST_URL_ERROR } from "@/lib/post-url";

const MESSAGES: Record<string, string> = {
  post_url: POST_URL_ERROR,
  bad_state: "今の状態ではこの操作はできません。画面を読み込み直してください。",
  not_found: "見つかりませんでした。画面を読み込み直してください。",
  unavailable: "この商品は今は購入できません。",
  not_allowed: "この操作の権限がありません。",
  bad_request: "入力の内容を確かめてください。",
  media_expired: "写真や動画を選んでから時間がたちました。選び直してください。",
  bad_reason: "理由を入力してください。",
  open_orders: "取引中の注文があるため、この操作はできません。取引が終わってからお試しください。",
  payout_open: "振込の申請中のため、この操作はできません。",
  messages_closed: "この相手にはメッセージを送れません。",
  kyc_required: "本人確認（18歳以上の確認）が済んでから使えます。",
  bad_options: "選んだオプションの組み合わせは使えません。",
  bad_message: "メッセージの内容を確かめてください。",
  bad_kyc: "本人確認の内容を確かめてください。",
  bad_items: "カートの中身を確かめてください。",
  too_many_pending: "支払い待ちの注文が多すぎます。先に支払いを済ませるか、時間をおいてください。",
  reserved: "この商品は、ほかの方が購入の手続き中です。",
  request_only: "この商品は、購入の前に出品者へのメッセージが必要です。",
  over_balance: "売上の残高を超えています。",
  not_admin: "権限がありません。",
  no_bank: "先に振込先の口座を登録してください。",
  maintenance: "ただいまメンテナンス中です。しばらくお待ちください。",
  kyc_resubmit_closed: "本人確認の再提出はできません。お問い合わせください。",
  kyc_in_progress: "本人確認の審査中です。結果をお待ちください。",
  cart_full: "カートに入れられるのは30点までです。",
  below_min: "振込申請の最低額に届いていません。",
  balance_left: "売上の残高があるため退会できません。先に振込申請をしてください。",
  bad_tracking: "追跡番号の形を確かめてください（英数字とハイフン4〜30字）。",
  not_reshipped: "代理配送の注文は、運営からお届け先へ発送したあとに受け取りの連絡ができます。",
  bad_review: "評価（1〜5）と内容を確かめてください。",
  bad_report: "通報の内容を確かめてください。",
  bad_method: "この支払い方法は使えません。",
  bad_address: "お届け先を確かめてください。",
  bad_ship:
    "配送方法を確かめてください（選べるのは、ゆうパック着払いとレターパックライトです。郵便局留めはレターパックライトだけ選べます）。画面を読み込み直してから、もう一度お試しください。",
  ship_fee_changed: "送料が変わりました。画面を読み込み直して、金額を確かめてから注文してください。",
  ship_changed: "配送の内容が変わりました（出品者が代理配送の設定かカテゴリを変えました）。画面を読み込み直して、確かめてから注文してください。",
  total_changed: "お支払い合計が変わりました。画面を読み込み直して、金額を確かめてから注文してください。",
  cancel_changed:
    "取り消しで動く額が、確かめたときから変わりました（同じ箱の注文が変わりました）。下の今の額を確かめて、よければもう一度「取り消して返金する」を押してください。",
  proxy_price_low:
    "「代理配送で送る」にすると、代理配送料を引いた受け取り額が 0 円を下回ります。価格を上げるか、「購入者の希望に合わせる」にしてください。",
  proxy_net: "この商品は今は購入できません（出品者が負担する代理配送の費用が、商品の代金を上回っています）。出品者にお問い合わせください。",
  bad_amount: "入金額を確かめてください。",
  busy: "混み合っています。もう一度お試しください。",
  transfer_incomplete: "振込の受付をオンにするには、振込先をすべて入れてください。",
  settings_conflict: "ほかの管理者が先に振込先か振込の受付を変えました。画面を読み込み直して、今の振込先を確かめてから保存してください。",
  fee_rate_changed: "販売手数料の率が変わりました。画面を読み込み直して、今の率を確かめてから操作してください。",
  already_reviewed: "この取引のレビューは投稿済みです。",
  already_requested: "すでに申請しています。結果をお待ちください。",
  already_reported: "この内容はすでに通報済みです。ご協力ありがとうございます。",
  registration_closed: "ただいま新規登録の受付を停止しています。",
  message_consent_required: "送る前に、下の確認に同意してください。",
  banned_word: "使えない言葉が入っています。（送っていません）",
  consent_missing: "どちらかがメッセージの確認に同意していないため、この会話は開けません。",
  view_grant_required: "この会話は開いていないか、開いてから30分を過ぎました。理由を書いて開き直してください。",
  shop_not_approved: "店舗プランの承認が済んでいないか、取り消されています。",
  character_managed: "このキャラは運営がメールなしで作ったため、印を外せません（外すとだれも操作できなくなります）。使わないときは、ユーザーの詳細で利用を止めてください。",
  shop_cast_hold: "この店舗は今は使えないため、キャストの出品・つぶやきを公開できません。下書きとして保存できます。",
  shop_role: "店舗プランの店舗は、購入者に替えられません。替えたいときは運営にお問い合わせください。",
  cast_limit: "キャストの登録の上限に達しています。上限を増やすときは運営にご相談ください。",
};

export type DbError = { message?: string; code?: string; details?: string | null; hint?: string | null } | null | undefined;

/** DB のエラーを画面の文にする */
export function dbMessage(error: DbError, fallback = "うまくいきませんでした。時間をおいて、もう一度お試しください。"): string {
  if (!error) return fallback;
  const m = /pantia:([a-z_]+)/.exec(error.message ?? "");
  if (m && MESSAGES[m[1]!]) return MESSAGES[m[1]!]!;
  switch (error.code) {
    case "42501":
      return "この操作の権限がありません。";
    case "23505":
      return "すでに登録されています。";
    case "23514":
    case "22001":
    case "22P02":
      return "入力の内容を確かめてください。";
    case "PGRST116":
      return "見つかりませんでした。";
  }
  return fallback;
}

/** DB のエラーなら ActionError にして投げる（runAction が画面の文として返す） */
export function throwDb(error: DbError, fallback?: string): void {
  if (!error) return;
  if (!/pantia:/.test(error.message ?? "")) console.error("[db]", error.code, error.message);
  throw new ActionError(dbMessage(error, fallback));
}

/** pantia:〇〇 の名前（画面で分岐したいとき） */
export function dbCode(error: DbError): string | null {
  return /pantia:([a-z_]+)/.exec(error?.message ?? "")?.[1] ?? null;
}
