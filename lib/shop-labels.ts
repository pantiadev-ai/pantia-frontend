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

/** キャラの上限の幅（DB の shops.cast_limit の check と同じ。社長の決め: 店舗は5人まで・運営のテストは10人まで。既定は5） */
export const CAST_LIMIT_MIN = 1;
export const CAST_LIMIT_MAX = 10;
export const CAST_LIMIT_RANGE = `${CAST_LIMIT_MIN}〜${CAST_LIMIT_MAX}人`;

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

/** 止め: 店舗のキャラを人前に出さない（出品は下書きだけ・つぶやけない）。DB の shop_cast_held と同じ（画面の止めはここ1か所）。
    第1段（0037）で入れ、第2段（0040）で注文・売上・入金の作りを足して外した（false）。また止めるときは、DB と一緒に true にする */
export const SHOP_CAST_HOLD: boolean = false;
export const SHOP_CAST_HOLD_TEXT = "店舗のキャラの公開は、準備ができしだい始まります。今は下書きとして保存できます。";
export const SHOP_CAST_POST_HOLD_TEXT = "店舗のキャラのつぶやきは、準備ができしだい始まります。";

/** マイページのメニューのうち、使える店舗（承認済み。DB の shop_ok）には灰色にして押せなくする項目。
    店舗のつぶやきはキャラごとに /shop から書き、18歳以上の確認は店の承認とキャラごとの記録で済ませるので、店のアカウントでは使わない。
    申込み中・却下・取り消しの人は、ふつうの出品者として使うので止めない */
export function shopNavOff(tab: string, shop: { ok: boolean } | null): boolean {
  return shop?.ok === true && (tab === "tweets" || tab === "kyc");
}

/** キャラ別の売上（DB の shop_sales の1行）のうち、店舗の合計に足す物 */
export type ShopSaleSum = {
  balance: number;
  salesMonth: number;
  netMonth: number;
  countMonth: number;
  salesTotal: number;
  countTotal: number;
  openOrders: number;
};

/** 店舗の合計（キャラ別の行を足す）。残高にはマイナス（返金で引かれた分）もそのまま足す */
export function shopSalesTotal(rows: readonly ShopSaleSum[]): ShopSaleSum {
  const t: ShopSaleSum = { balance: 0, salesMonth: 0, netMonth: 0, countMonth: 0, salesTotal: 0, countTotal: 0, openOrders: 0 };
  for (const r of rows) {
    t.balance += r.balance;
    t.salesMonth += r.salesMonth;
    t.netMonth += r.netMonth;
    t.countMonth += r.countMonth;
    t.salesTotal += r.salesTotal;
    t.countTotal += r.countTotal;
    t.openOrders += r.openOrders;
  }
  return t;
}

/** 店のアカウント自身の出品の画面に出す案内（「本人確認」を押せなくしたので、/kyc へは誘導しない） */
export const SHOP_LIST_FROM_CAST = "店舗の出品は「店舗の管理」でキャラを選び、キャラの画面から行ってください。";
