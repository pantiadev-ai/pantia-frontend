/* 店舗プラン（0037）の表示の決まり。画面（クライアントの部品）から読むので zod を読まない。
   lib/shop-rules.ts が同じ物を export し直す（サーバーと試験はそちらから読んでよい）。 */
export type ShopStatus = "pending" | "approved" | "rejected" | "revoked";

const STATUS_LABEL: Record<ShopStatus, string> = {
  pending: "審査中",
  approved: "承認済み",
  rejected: "お受けできませんでした",
  revoked: "取り消し",
};

export function shopStatusLabel(s: string): string {
  return STATUS_LABEL[s as ShopStatus] ?? s;
}

/** 18歳以上・本人であることを確かめた方法（DB の shop_casts.check_method と同じ値） */
export const CHECK_METHODS = [
  { value: "in_person_id", label: "対面で身分証を確認した" },
  { value: "id_copy", label: "身分証の写しで確認した" },
  { value: "other", label: "その他（メモに書く）" },
] as const;
export type CheckMethod = (typeof CHECK_METHODS)[number]["value"];

export function checkMethodLabel(v: string): string {
  return CHECK_METHODS.find((m) => m.value === v)?.label ?? v;
}

export function castLimitText(count: number, limit: number): string {
  return `${count} / ${limit}人`;
}

/** 特商法の表記の電話番号の欄（出さないときは開示の約束の文） */
export function legalPhoneText(phone: string | null): string {
  return phone ?? "請求があれば遅滞なく開示します";
}

/** 特商法の文の欄（DB の shop_update_legal が受ける名前） */
export const LEGAL_FIELDS = [
  { key: "legal_price", label: "販売価格" },
  { key: "legal_shipping", label: "送料" },
  { key: "legal_payment", label: "支払いの方法と時期" },
  { key: "legal_delivery", label: "引き渡しの時期" },
  { key: "legal_returns", label: "返品・交換" },
] as const;
export type LegalKey = (typeof LEGAL_FIELDS)[number]["key"];
