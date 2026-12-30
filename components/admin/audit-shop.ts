/* 店舗プラン（0037）の操作の記録を、管理画面で読める1行の文にする（audit.ts の describeAudit から呼ぶ）。
   shop.* と kyc.shop_confirm。店舗がキャストとして書いた物（shop.listing_* など）は、actor が店舗のユーザー、detail.cast_id がキャスト。
   キャストの注文の操作（shop.order_*。0040）は、detail.seller がキャスト。 */
// 単体の試験（node --test）から読めるように、相対の道で読む（@/ は Next の中でだけ解ける）
import { checkMethodLabel } from "../../lib/shop-labels.ts";

type Tone = "pk" | "green" | "yellow" | "red" | "blue";
type Make<T> = (icon: string, tone: Tone, tag: string, text: string) => T;

function str(v: unknown): string {
  return typeof v === "string" ? v : typeof v === "number" ? String(v) : "";
}

/** 店舗プランの記録でなければ null */
export function describeShopAudit<T>(action: string, d: Record<string, unknown>, by: string, v: Make<T>): T | null {
  const why = str(d.reason) ? `（理由: ${str(d.reason)}）` : "";
  switch (action) {
    case "shop.apply":
      return v("🏪", "blue", "店舗", `${by}店舗プランに${d.again === true ? "申し込み直しました" : "申し込みました"}（${str(d.name)}）`);
    case "shop.approve":
      return v("🏪", "green", "店舗", `${by}店舗プランの申込みを承認しました`);
    case "shop.reject":
      return v("🏪", "red", "店舗", `${by}店舗プランの申込みをお断りしました${why}`);
    case "shop.revoke":
      return v("🏪", "red", "店舗", `${by}店舗プランの承認を取り消しました${why}`);
    case "shop.limit":
      return v("🏪", "blue", "店舗", `${by}キャストの上限を ${str(d.from)}人 から ${str(d.to)}人 にしました`);
    case "shop.create":
      return v("🏪", "green", "店舗", `${by}承認済みの店舗を作りました（${str(d.name)}・上限 ${str(d.cast_limit)}人）`);
    case "shop.update":
      return v("🏪", "blue", "店舗", `${by}店舗の情報を直しました`);
    case "shop.link":
      return v("🔗", "blue", "店舗", `${by}店舗のパスワードを決めるリンクを作りました`);
    // ログインのメールの変更は、替える前（try）・替えたあと・替えられなかった、の3つ（#48 の点検 P2）
    case "shop.email_change_try":
      return v("✉️", "blue", "店舗", `${by}店舗のログインのメールアドレスを替えようとしました`);
    case "shop.email_change":
      return v("✉️", "yellow", "店舗", `${by}店舗のログインのメールアドレスを替えました`);
    case "shop.email_change_failed":
      return v("✉️", "red", "店舗", `${by}店舗のログインのメールアドレスを替えようとしましたが、替えられませんでした`);
    case "shop.legal_update":
      return v("📜", "blue", "店舗", `${by}特定商取引法の表記を直しました`);
    case "shop.cast_create":
      return v("🎀", "green", "店舗", `${by}キャストを登録しました`);
    case "shop.cast_messages_on":
      return v("💬", "blue", "店舗", `${by}キャストのメッセージの受付を ON にしました（既定の変更による一括の切り替え）`);
    case "kyc.shop_confirm":
      return v("🪪", "green", "KYC", `${by}キャストの18歳以上・本人の確認を記録しました（${checkMethodLabel(str(d.method))}・${str(d.checked_on)}）`);
    case "shop.listing_insert":
      return v("📦", "pk", "店舗", `${by}キャストとして出品しました`);
    case "shop.listing_update":
      return v("📦", "blue", "店舗", `${by}キャストの出品を直しました`);
    case "shop.post_insert":
      return v("💭", "pk", "店舗", `${by}キャストとしてつぶやきました`);
    case "shop.post_update":
      return v("💭", "blue", "店舗", `${by}キャストのつぶやきを直しました`);
    case "shop.post_delete":
      return v("💭", "yellow", "店舗", `${by}キャストのつぶやきを消しました`);
    case "shop.message_send":
      return v("💬", "pk", "店舗", `${by}キャストとしてメッセージを送りました${d.status === "held" ? "（確認待ちで止まっています）" : ""}`);
    case "shop.profile_update":
      return v("🌸", "blue", "店舗", `${by}キャストのプロフィールを直しました`);
    case "shop.order_prepare":
      return v("📦", "blue", "店舗", `${by}キャストの注文 #${str(d.order_no)} を発送の準備にしました`);
    case "shop.order_ship":
      return v("🚚", "green", "店舗", `${by}キャストの注文 #${str(d.order_no)} を発送しました`);
    case "shop.order_deliver":
      return v("🎞", "green", "店舗", `${by}キャストの注文 #${str(d.order_no)} の画像・動画を送ったと連絡しました`);
    default:
      return null;
  }
}
