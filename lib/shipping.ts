/* 配送方法と受け取り方（郵便局留め）。先方の依頼 2026-12-20。
   ・送料の値は DB の public.ship_method_fee と同じ（supabase/migrations/20261220000030・postcheck 37・tests/unit/shipping.test.ts）。
     注文の額は DB が配送方法から決める。画面の値は見せるためだけに使う。
   ・郵便局留めは日本郵便の3つだけ選べる（DB の public.ship_method_japanpost と同じ）。
   ・送料の行き先（売上に入れるか）は lib/price-estimate.ts の SHIPPING_FEE_TO。
   ・サーバーの部品を読まない形にしてある（tests/unit から直に試すため）。 */
import { yen } from "./format.ts";

export type ShipMethod = "yupack_cod" | "letterpack_plus" | "letterpack_light" | "yamato_cod" | "yamato_cool_cod";
export type Delivery = "home" | "post_office";

export type ShipMethodInfo = {
  value: ShipMethod;
  carrier: "japanpost" | "yamato";
  label: string;
  /** 商品の代金と一緒に払う送料。着払いは 0 */
  fee: number;
  /** 着払い（受け取りのときに購入者が配送会社へ払う） */
  cod: boolean;
};

// 並びと名前は先方の文のとおり
export const SHIP_METHODS: readonly ShipMethodInfo[] = [
  { value: "yupack_cod", carrier: "japanpost", label: "日本郵便 送料着払いゆうパック", fee: 0, cod: true },
  { value: "letterpack_plus", carrier: "japanpost", label: "日本郵便 レターパックプラス（4kg以内）", fee: 600, cod: false },
  { value: "letterpack_light", carrier: "japanpost", label: "日本郵便 レターパックライト（厚さ3cm以内・4kg以内）", fee: 430, cod: false },
  { value: "yamato_cod", carrier: "yamato", label: "ヤマト［送料着払い］ヤマト宅急便", fee: 0, cod: true },
  { value: "yamato_cool_cod", carrier: "yamato", label: "ヤマト［送料着払い］クール ヤマト宅急便", fee: 0, cod: true },
];

export const SHIP_VALUES = SHIP_METHODS.map((m) => m.value) as [ShipMethod, ...ShipMethod[]];

export function shipMethodOf(v: unknown): ShipMethodInfo | null {
  return SHIP_METHODS.find((m) => m.value === v) ?? null;
}

/** 受け取り方で選べる配送方法（郵便局留めは日本郵便だけ） */
export function shipMethodsFor(delivery: Delivery): ShipMethodInfo[] {
  return SHIP_METHODS.filter((m) => delivery === "home" || m.carrier === "japanpost");
}

/** 送料の書き方（購入の画面の選択肢・注文の詳細） */
export function shipFeeText(m: ShipMethodInfo): string {
  return m.cod ? `${yen(0)}（受け取りのときに送料を払う）` : yen(m.fee);
}

/** 郵便局留めの注意書き（購入の画面のフォームの下・購入者の注文の詳細） */
export const POST_OFFICE_NOTES: readonly string[] = [
  "日本郵便の配送方法（ゆうパック・レターパック）だけ選べます。",
  "受け取りのときに、本人確認書類（運転免許証・マイナンバーカードなど）が要ります。受取人の氏名は、書類と同じフルネームにしてください。",
  "郵便局での保管期限は、原則10日間です。期限を過ぎると、出品者へ戻ります。",
];

/** 出品者への一言（郵便局留めの注文） */
export const SELLER_POST_OFFICE_NOTE = "日本郵便（ゆうパック・レターパック等）で発送してください。";

/** 郵便局名をそろえる（前後の空白・末尾の「留」「留め」を落とす）。「〇〇郵便局」の形・30字までなければ null */
export function normalizePostOffice(s: string): string | null {
  const v = s.trim().replace(/留め?$/, "").trim();
  const chars = Array.from(v);
  // 改行などの制御文字は入れない（DB も [[:cntrl:]] で止める）
  if (chars.some((c) => c.charCodeAt(0) < 0x20 || c.charCodeAt(0) === 0x7f)) return null;
  const n = chars.length;
  return n >= 4 && n <= 30 && v.endsWith("郵便局") ? v : null;
}

/** 宛名に書く「〇〇郵便局留」 */
export function postOfficeLabel(name: string): string {
  return `${name}留`;
}

/** 規約・表記・購入の流れの、送料の文（配送方法から作る） */
export function shippingChargeText(): string {
  const paid = SHIP_METHODS.filter((m) => !m.cod)
    .map((m) => `${m.label.replace(/^日本郵便 /, "").replace(/（.*$/, "")} ${yen(m.fee)}`)
    .join("・");
  return `送料は、購入の手続きで選ぶ配送方法で決まります。${paid}は商品の代金と一緒にお支払いいただき、着払い（ゆうパック・ヤマト宅急便・クール ヤマト宅急便）は、受け取りのときに配送会社へお支払いいただきます。まとめて買うときは、商品1点ごとにかかります`;
}
