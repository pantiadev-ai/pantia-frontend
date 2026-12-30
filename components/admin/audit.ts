/* 操作の記録（audit_logs）を、管理画面で読める1行の文にする。ダッシュボードとログの画面で使う。
   detail は DB が決まった形で入れる jsonb。形が違っても落ちないよう、1つずつ型を確かめて読む。 */
import { REPORT_TYPES } from "@/lib/labels";
import { feePercentLabel } from "@/lib/fee-rate";
import { dateTimeJst, san, yen } from "@/lib/format";
import { describeCharacterAudit } from "./audit-character";
import { describeShopAudit } from "./audit-shop";
import { REPORT_STATUS_LABEL } from "./badges";

export type AuditRow = {
  action: string;
  target_type: string | null;
  target_id: string | null;
  detail: unknown;
};

export type AuditView = {
  icon: string;
  tone: "pk" | "green" | "yellow" | "red" | "blue";
  tag: string;
  text: string;
  href: string | null;
};

function obj(v: unknown): Record<string, unknown> {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}
function str(v: unknown): string {
  return typeof v === "string" ? v : typeof v === "number" ? String(v) : "";
}
function int(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** 対象へのリンク（管理画面の中だけ） */
function linkOf(type: string | null, id: string | null): string | null {
  if (!type || !id || !UUID.test(id)) return null;
  switch (type) {
    case "user":
      return `/admin/users/${id}`;
    case "order":
      return `/admin/orders/${id}`;
    case "kyc":
      return `/admin/kyc/${id}`;
    case "listing":
      return `/admin/items?q=${id}`;
    case "payout":
      return "/admin/sales?status=all";
    case "post":
    case "comment":
      return "/admin/moderation";
    case "message":
      return `/admin/moderation/thread/${id}`;
    case "shop":
      return `/admin/shops/${id}`;
    default:
      return null;
  }
}

/** 記録の種類の絞り込み（ログの画面の選択肢）。value は action の頭 */
export const AUDIT_KINDS = [
  { value: "", label: "全種別" },
  { value: "user.", label: "ユーザー" },
  { value: "kyc.", label: "本人確認" },
  { value: "listing.", label: "商品" },
  { value: "order.", label: "取引" },
  { value: "payment.", label: "決済" },
  { value: "payout.", label: "振込" },
  { value: "ledger.", label: "台帳" },
  { value: "report.", label: "通報" },
  { value: "moderation.", label: "モデレーション" },
  { value: "thread.", label: "会話の確認" },
  { value: "message_terms.", label: "メッセージの同意" },
  { value: "review.", label: "レビュー" },
  { value: "settings.", label: "設定" },
  { value: "ranking.", label: "ランキング" },
  { value: "recommendation.", label: "おすすめ" },
  { value: "shop.", label: "店舗" },
  { value: "character.", label: "キャラとしての操作" },
] as const;

/** who は操作した人の名前（自動の処理なら null） */
export function describeAudit(row: AuditRow, who: string | null): AuditView {
  const d = obj(row.detail);
  const by = who ? `${san(who)}が` : "";
  const no = int(d.order_no);
  const orderLabel = no != null ? `注文 #${no}` : "注文";
  const href = linkOf(row.target_type, row.target_id);
  const reason = str(d.reason);
  const why = reason ? `（理由: ${reason}）` : "";
  const v = (icon: string, tone: AuditView["tone"], tag: string, text: string): AuditView => ({ icon, tone, tag, text, href });

  switch (row.action) {
    case "user.register":
      return v("👥", "green", "登録", `新しい${d.role === "seller" ? "出品者" : "購入者"}が登録しました`);
    case "user.warn":
      return v("⚠️", "yellow", "警告", `${by}利用者に警告しました${why}`);
    case "user.suspend":
      return v("🚫", "red", "停止", `${by || "自動の処理で"}利用者を停止しました${why}`);
    case "user.unsuspend":
      return v("✅", "green", "停止解除", `${by}利用者の停止を解除しました`);
    case "user.withdraw":
      return d.by_admin === true
        ? v("🚪", "red", "退会", `${by}利用者を強制退会にしました${why}`)
        : v("🚪", "yellow", "退会", `${by}退会しました`);
    case "user.profile_edit":
      return v("✏️", "blue", "プロフィール", `${by}プロフィールを直しました${why}`);
    case "user.role_request":
      return v("🔄", "blue", "ロール", `${by}${d.to === "seller" ? "出品者" : "購入者"}への変更を申請しました`);
    case "user.role_approve":
      return v("🔄", "green", "ロール", `${by}ロールの変更を承認しました`);
    case "user.role_reject":
      return v("🔄", "red", "ロール", `${by}ロールの変更を却下しました`);
    case "user.proxy_register":
      return v("🤝", "blue", "代理登録", `${by}${d.role === "seller" ? "出品者" : "購入者"}を代理で登録しました`);
    case "user.proxy_link":
      return v("🔗", "blue", "代理登録", `${by}パスワードを決めるリンクを作りました（${int(d.count) ?? 1}回目）`);
    case "user.proxy_handover":
      return v("🤝", "green", "代理登録", `${by}パスワードを決めました（本人に渡りました）`);
    case "user.character_create":
      return v("🎭", "blue", "キャラ", `${by}キャラを作りました${d.managed === true ? "（運営が管理・ログインなし）" : ""}`);
    case "user.character_link":
      return v("🔗", "blue", "キャラ", `${by}キャラのパスワードを決めるリンクを作りました（${int(d.count) ?? 1}回目）`);
    case "user.character_password":
      return v("🎭", "green", "キャラ", "キャラのパスワードが決まりました");
    case "user.character_mark": {
      // detail は {note, from_proxy}（0024）。0017 のころの記録は from_proxy が無いので、ふつうの売手として読む
      const note = str(d.note);
      const memo = note ? `（メモ: ${note}）` : "";
      return v("🎭", "blue", "キャラ", `${by}${d.from_proxy === true ? "代理登録の人" : "売手"}をキャラにしました${memo}`);
    }
    case "user.character_unmark":
      return v("🎭", "yellow", "キャラ", `${by}キャラを外しました`);
    // 店舗の印（0034）。detail は {fee_rate}（替えたあとの率）
    case "user.shop_on":
    case "user.shop_off": {
      const rate = typeof d.fee_rate === "number" && Number.isFinite(d.fee_rate) ? `（販売手数料 ${feePercentLabel(d.fee_rate)}）` : "";
      return row.action === "user.shop_on"
        ? v("🏪", "blue", "店舗", `${by}出品者を店舗にしました${rate}`)
        : v("🏪", "yellow", "店舗", `${by}店舗の印を外しました${rate}`);
    }
    case "listing.publish":
      return v("📦", "pk", "出品", `${by}「${str(d.title)}」を出品しました`);
    case "listing.hidden":
      return v("🙈", "red", "商品", `${by}「${str(d.title)}」を非表示にしました${why}`);
    case "listing.deleted":
      return v("🗑", "red", "商品", `${by}「${str(d.title)}」を削除しました${why}`);
    case "listing.published":
      return v("📦", "green", "商品", `${by}「${str(d.title)}」を公開に戻しました`);
    case "listing.private":
      return v("📦", "blue", "商品", `${by}「${str(d.title)}」を非公開に戻しました`);
    case "listing.manual_sold":
      return v("🏷", "yellow", "商品", `${by}「${str(d.title)}」を売り切れにしました（手動）${why}`);
    case "listing.manual_unsold":
      return v("🏷", "green", "商品", `${by}「${str(d.title)}」の売り切れを戻しました（${str(d.to) === "private" ? "非公開" : "公開"}）`);
    case "listing.published_at":
      return v("📅", "blue", "商品", `${by}「${str(d.title)}」の出品日を変えました（${dateTimeJst(str(d.from))} → ${dateTimeJst(str(d.to))}）`);
    case "order.paid":
      return v("💳", "yellow", "購入", `${by}${yen(int(d.total))}の支払いを済ませました（${orderLabel}）`);
    case "order.complete":
      return v("🤝", "green", "取引", `${orderLabel}が取引完了になりました${d.auto === true ? "（自動）" : ""}`);
    case "order.cancel":
      return v("❌", "red", "注文", `${by}${orderLabel}をキャンセルしました${d.refund === true ? "（返金あり）" : ""}${why}`);
    case "order.test_revert": {
      // detail は {prev_status, listing_to, ledger, ...}（0029）
      const ledger = int(d.ledger) ?? 0;
      return v("🧪", "yellow", "注文", `${by}${orderLabel}をテスト取引として戻しました${ledger < 0 ? `（売上の残高から ${yen(-ledger)} を引いた）` : ""}`);
    }
    case "order.shipping_moved":
    case "order.anonymous_fee_moved": {
      // detail は {order_no, to_order_no, shipping_fee | anonymous_fee, via}（0030・0032）。via は 'cancel'（取り消し）か 'late_payment'（遅れた入金）
      // 0035 から送料の記録に shipping_fee_operator（うち運営の分）が付く
      const op = int(d.shipping_fee_operator) ?? 0;
      const what =
        row.action === "order.shipping_moved"
          ? `送料 ${yen(int(d.shipping_fee))}${op > 0 ? `（うち運営の分 ${yen(op)}）` : ""}`
          : `代理配送料 ${yen(int(d.anonymous_fee))}`;
      const to = int(d.to_order_no);
      const when = str(d.via) === "late_payment" ? "（遅れた入金で返金になったため）" : "（取り消しのため）";
      return v("📦", "blue", "注文", `${orderLabel}の${what}を、同じ箱の${to != null ? `注文 #${to}` : "注文"}へ移しました${when}`);
    }
    // 代理配送の到着・再発送・宛先を見た（0036）。照合のメモと追跡番号は管理画面だけに出る
    case "order.proxy_arrived":
      return v("📥", "blue", "代理配送", `${by}${orderLabel}の運営への到着を登録しました${str(d.note) ? `（メモ: ${str(d.note).slice(0, 60)}）` : ""}`);
    case "order.proxy_reshipped":
      return v("📦", "green", "代理配送", `${by}${orderLabel}を購入者へ発送しました（代理配送の完了。追跡番号 ${str(d.tracking_no)}）`);
    case "order.proxy_address_view":
      return v("👁", "blue", "代理配送", `${by}${orderLabel}の再発送の宛先を見ました`);
    case "order.seller_cancel":
      return v("❌", "yellow", "注文", `${by}${orderLabel}をキャンセルしました（${d.via_shop === true ? "店舗がキャストの注文を" : d.via_admin === true ? "運営がキャラの注文を" : "出品者"}）${why}`);
    case "order.buyer_cancel_pending":
      return v("❌", "yellow", "注文", `${by}支払い前の注文を${int(d.count) ?? ""}件取り消しました`);
    case "order.seller_charge_moved": {
      // 出品者の負担（代理配送）を同じ箱の注文へ移した（0035）。detail は {order_no, to_order_no, seller_charge（取引中の注文へ移した額）,
      // clawed（同じ箱の完了した注文の売上から台帳で引いた額）, waived（運営がかぶった額）, via}
      const moved = int(d.seller_charge) ?? 0;
      const clawed = int(d.clawed) ?? 0;
      const waived = int(d.waived) ?? 0;
      const to = int(d.to_order_no);
      const when = str(d.via) === "late_payment" ? "（遅れた入金で返金になったため）" : "（取り消しのため）";
      const bits = [
        // to_order_no は移した先（送料・代理配送料の移す先で、出品者の負担もまずここへ。足りない分は同じ箱のほかの取引中の注文へ）
        moved > 0 ? `${yen(moved)} を同じ箱の取引中の注文へ移しました${to != null ? `（移した先: 注文 #${to} など）` : ""}` : "",
        clawed > 0 ? `${yen(clawed)} を同じ箱の完了した注文の売上から差し引きました` : "",
        waived > 0 ? `${yen(waived)} は売上が足りないため運営の負担にしました` : "",
      ].filter(Boolean);
      const text = `${orderLabel}の出品者の負担: ${bits.length ? bits.join("。") : "移す額はありませんでした"}`;
      return v("📦", "blue", "注文", `${text}${when}`);
    }
    case "payment.amount_mismatch":
      return v("⚠️", "red", "決済", `決済の金額が合いません（請求 ${yen(int(d.expected))}・受け取り ${yen(int(d.received))}）`);
    case "payment.late_refund_needed":
      return v("⚠️", "red", "決済", `期限が切れた後に支払いが届きました。返金が要ります（${orderLabel}）`);
    case "payout.request":
      return v("💰", "green", "振込", `${by}${yen(int(d.amount))}の振込を申請しました${d.shop === true ? `（店舗の一括。キャストの売上 ${yen(int(d.swept))} をまとめた）` : ""}`);
    case "payout.pay":
      return v("✅", "green", "振込", `${by}${yen(int(d.amount))}を振込済みにしました`);
    case "payout.reject":
      return v("❌", "red", "振込", `${by}${yen(int(d.amount))}の振込申請を却下しました${why}`);
    case "ledger.adjust": {
      const amount = int(d.amount) ?? 0;
      return v("🧾", "blue", "台帳", `${by}台帳を ${amount > 0 ? "+" : ""}${amount.toLocaleString("ja-JP")}円 調整しました（${str(d.note)}）`);
    }
    case "kyc.submit":
      return v("🪪", "pk", "KYC", `${by}本人確認を申請しました`);
    case "kyc.proxy_submit":
      return v("🪪", "blue", "KYC", `${by}本人確認を代理で提出しました${d.status === "rejected_underage" ? "（18歳未満のため否認・停止）" : ""}`);
    case "kyc.proxy_skip":
      return v("🪪", "green", "KYC", `${by}代理登録のため、本人確認を省きました（確認済み）`);
    case "kyc.view_documents":
      return v("👁", "blue", "KYC", `${by}本人確認の書類を見ました`);
    case "kyc.approve":
      return v("✅", "green", "KYC", `${by}本人確認を承認しました`);
    case "kyc.reject":
      return v("❌", "red", "KYC", `${by}本人確認を否認しました${d.underage === true ? "（18歳未満）" : ""}`);
    case "kyc.underage":
      return v("🚫", "red", "KYC", "18歳未満のため、自動で否認・停止しました");
    case "kyc.allow_resubmit":
      return v("🔁", "blue", "KYC", `${by}本人確認の再申請を受け付けました`);
    case "report.file":
      return v("🚩", "red", "通報", `${by}${REPORT_TYPES[row.target_type ?? ""] ?? ""}を通報しました（#R${str(d.report_no)}）`);
    case "review.post":
      return v("⭐", "blue", "レビュー", `${by}★${int(d.rating) ?? ""}のレビューを投稿しました（${orderLabel}）`);
    case "settings.update": {
      // 禁止ワードは語を残さず、語の数だけ（DB の admin_update_settings が書く）
      const words = int(d.banned_words);
      return v("⚙️", "pk", "設定", `${by}サイト設定を変えました${words != null ? `（禁止ワード ${words}語）` : ""}`);
    }
    case "message_terms.agree":
      return v("✍️", "blue", "同意", `${by}メッセージの確認に同意しました`);
    case "message_terms.withdraw":
      return v("↩️", "yellow", "同意", `${by}メッセージの確認への同意を取り消しました`);
    case "thread.viewed":
      return v("👁", "yellow", "会話", `${by}通報・保留のメッセージの前後の会話を見ました`);
    case "thread.opened":
      return v("🔓", "red", "会話", `${by}利用者同士の会話を開きました（理由: ${str(d.reason)}）`);
    case "thread.read":
      return v("👁", "yellow", "会話", `${by}開いた会話の中身を見ました`);
    case "moderation.held":
      return v("🛡", "yellow", "モデレ", `${REPORT_TYPES[row.target_type ?? ""] ?? "投稿"}を自動で保留にしました`);
    case "moderation.approve":
      return v("✅", "green", "モデレ", `${by}保留の${REPORT_TYPES[row.target_type ?? ""] ?? "投稿"}を公開しました`);
    case "moderation.hide":
      return v("🙈", "red", "モデレ", `${by}${REPORT_TYPES[row.target_type ?? ""] ?? "投稿"}を非表示にしました`);
    // 週間ランキングの順位の操作（0027）と、おすすめ（0044）。detail は {kind, position?, target}
    case "ranking.pin":
    case "ranking.unpin": {
      const what = d.kind === "listings" ? "商品" : "女の子";
      return row.action === "ranking.pin"
        ? v("👑", "blue", "ランキング", `${by}${what}を${int(d.position) ?? "?"}位に固定しました`)
        : v("👑", "yellow", "ランキング", `${by}${int(d.position) ?? "?"}位の${what}の固定を外しました`);
    }
    case "recommendation.add":
      return v("⭐", "blue", "おすすめ", `${by}${d.kind === "listings" ? "商品" : "女の子"}をおすすめに選びました`);
    case "recommendation.remove":
      return v("⭐", "yellow", "おすすめ", `${by}${d.kind === "listings" ? "商品" : "女の子"}をおすすめから外しました`);
    default:
      if (row.action.startsWith("shop.") || row.action === "kyc.shop_confirm") {
        const shop = describeShopAudit(row.action, d, by, v);
        if (shop) return shop;
      }
      if (row.action.startsWith("character.")) {
        const chara = describeCharacterAudit(row.action, d, by, v);
        if (chara) return chara;
      }
      if (row.action.startsWith("report.")) {
        const s = row.action.slice("report.".length);
        return v("🚩", "blue", "通報", `${by}通報 #R${str(d.report_no)} を「${REPORT_STATUS_LABEL[s] ?? s}」にしました`);
      }
      return v("📋", "blue", "記録", `${by}${row.action}`);
  }
}
