/* 店舗プラン（0037）の決まりのうち、画面とサーバーの両方で使う物。DB の shop_clean_info・shop_create_cast・shop_legal と同じ形。
   node:test から読めるよう、import は相対パスと zod だけ。 */
import { z } from "zod";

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

function hasCtrl(s: string): boolean {
  for (const ch of s) {
    const n = ch.codePointAt(0) ?? 0;
    if (n < 0x20 || (n >= 0x7f && n <= 0x9f)) return true;
  }
  return false;
}

/** 全角の数字を半角にし、ハイフン・空白・かっこを外す */
export function normalizePhone(s: string): string {
  return s
    .replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
    .replace(/[-‐－ー―\s　()（）]/g, "");
}

const PHONE_RE = /^0[0-9]{9,10}$/;
const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

const text = (label: string, max: number) =>
  z
    .string()
    .trim()
    .min(1, `${label}を入力してください。`)
    .max(max, `${label}は${max}文字以内で入力してください。`)
    .refine((s) => !hasCtrl(s), `${label}に使えない文字があります。`);

const phone = z
  .string()
  .transform(normalizePhone)
  .refine((s) => PHONE_RE.test(s), "電話番号は 0 から始まる10〜11桁で入力してください。");

const email = z
  .string()
  .trim()
  .toLowerCase()
  .max(254, "メールアドレスが長すぎます。")
  .refine((s) => EMAIL_RE.test(s), "メールアドレスの形を確かめてください。");

/** 店舗の情報（申込み・運営の修正）。DB の shops の check と同じ長さ */
export const ShopInfoShape = {
  name: text("店舗名（屋号・法人名）", 60),
  repName: text("代表者名", 40),
  address: text("所在地", 200),
  phone,
  email,
  payeeName: text("振込先の名義", 60),
};

export const ShopApplySchema = z.object({
  ...ShopInfoShape,
  agree: z.literal(true, { error: "店舗の情報を特定商取引法の表記に出すことと、キャストの確認のお約束に同意してください。" }),
});
export type ShopApplyInput = z.input<typeof ShopApplySchema>;

/** 運営が直接作る・直すときの形（同意の欄は無い） */
export const ShopInfoSchema = z.object(ShopInfoShape);
export const ShopInfoPatchSchema = z.object(ShopInfoShape).partial();

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export const CastCreateSchema = z
  .object({
    nickname: text("キャラの名前", 20),
    age: z.number().int().min(18, "年齢は18〜99で入力してください。").max(99, "年齢は18〜99で入力してください。"),
    checkedOn: z.string().regex(DATE_RE, "確認した日を選んでください。"),
    method: z.enum(["in_person_id", "id_copy", "other"], { error: "確認の方法を選んでください。" }),
    note: z.string().trim().max(200, "メモは200文字以内で入力してください。"),
    confirmed: z.literal(true, { error: "18歳以上であることと本人であることを、登録の前に確かめたことを確認してください。" }),
  })
  .refine((v) => v.method !== "other" || v.note.replace(/[\s　]/g, "") !== "", {
    message: "「その他」のときは、確認の方法をメモに書いてください。",
    path: ["note"],
  });
export type CastCreateInput = z.input<typeof CastCreateSchema>;

/** 日本の今日（YYYY-MM-DD）。DB も (now() at time zone 'Asia/Tokyo')::date で比べる */
export function todayJst(now: Date = new Date()): string {
  return new Date(now.getTime() + 9 * 3600 * 1000).toISOString().slice(0, 10);
}

/** 確認した日の誤り（無ければ null）。今日より先・10年（3650日）より前は断る */
export function checkedOnError(day: string, today: string): string | null {
  if (!DATE_RE.test(day) || Number.isNaN(Date.parse(`${day}T00:00:00Z`))) return "確認した日を選んでください。";
  const diff = (Date.parse(`${today}T00:00:00Z`) - Date.parse(`${day}T00:00:00Z`)) / 86400000;
  if (diff < 0) return "確認した日に、今日より先の日は選べません。";
  if (diff > 3650) return "確認した日が古すぎます。もう一度確かめてから登録してください。";
  return null;
}

/** まだキャラを足せるか */
export function canAddCast(count: number, limit: number): boolean {
  return count < limit;
}

export function castLimitText(count: number, limit: number): string {
  return `${count} / ${limit}人`;
}

/** キャラのログインに使わないメールアドレス。届かない予約のドメイン（.invalid）。キャラ宛てのお知らせは店舗のメールへ送る（claim_mail_batch） */
export function castEmail(): string {
  return `cast-${crypto.randomUUID()}@cast.pantia.invalid`;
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

export const LegalSchema = z.object({
  legal_price: z.string().trim().min(1, "販売価格を入力してください。").max(500, "500文字以内で入力してください。"),
  legal_shipping: z.string().trim().min(1, "送料を入力してください。").max(500, "500文字以内で入力してください。"),
  legal_payment: z.string().trim().min(1, "支払いの方法を入力してください。").max(500, "500文字以内で入力してください。"),
  legal_delivery: z.string().trim().min(1, "引き渡しの時期を入力してください。").max(500, "500文字以内で入力してください。"),
  legal_returns: z.string().trim().min(1, "返品・交換を入力してください。").max(500, "500文字以内で入力してください。"),
  legal_phone_public: z.boolean(),
});
export type LegalInput = z.infer<typeof LegalSchema>;
