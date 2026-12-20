/* 配送方法と受け取り方（郵便局留め）。先方の依頼 2026-12-20。
   ・送料の値は DB の public.ship_method_fee と同じ（supabase/migrations/20261220000030・postcheck 37・tests/unit/shipping.test.ts）。
     注文の額は DB が配送方法から決める。画面の値は見せるためだけに使う。
   ・選べるかの決まりは shipAllowed の1か所（DB の public.ship_method_allowed と同じ。社長の答え 2026-12-20）:
     郵便局留めはレターパック（プラス・ライト）だけ／匿名配送は着払いなし／
     クール便の商品が入った箱はクール ヤマト宅急便だけ（匿名配送・郵便局留めとは一緒に選べない）。
   ・発送のまとまり（箱）= 1回の購入 × 出品者 × 匿名配送か。送料は箱に1回（DB の create_checkout）。
   ・郵便局留めの自動の取引完了は発送から14日（DB の public.post_office_auto_complete_days と同じ。postcheck 39）。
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

/** 発送のまとまり（箱）の中身。匿名配送の物か・クール便の商品が入っているか */
export type ShipUnit = { anonymous: boolean; cool: boolean };

/** 郵便局留めで選べる配送方法（着払いは、受け取られずに戻ったときの運賃の負担が決まらないので出さない） */
export const POST_OFFICE_SHIPS: readonly ShipMethod[] = ["letterpack_plus", "letterpack_light"];

/** その箱で選べる配送方法か（決まりはここの1か所。DB の public.ship_method_allowed と同じ） */
export function shipAllowed(value: unknown, delivery: Delivery, unit: ShipUnit): boolean {
  const m = shipMethodOf(value);
  if (!m) return false;
  // クール便の商品が入った箱はクール ヤマト宅急便だけ。入っていない箱はクールを選べない
  if (unit.cool !== (m.value === "yamato_cool_cod")) return false;
  if (delivery === "post_office" && !POST_OFFICE_SHIPS.includes(m.value)) return false;
  // 匿名配送は運営の転送先へ送るので、着払いにすると転送先が送料を払うことになる
  if (unit.anonymous && m.cod) return false;
  return true;
}

/** 箱ごとに選べる配送方法（購入の画面の選択肢） */
export function shipMethodsFor(delivery: Delivery, unit: ShipUnit): ShipMethodInfo[] {
  return SHIP_METHODS.filter((m) => shipAllowed(m.value, delivery, unit));
}

/** 選べる配送方法が1つもない箱の理由（購入の画面に出す）。選べるなら null */
export function shipBlockReason(delivery: Delivery, unit: ShipUnit): string | null {
  if (shipMethodsFor(delivery, unit).length > 0) return null;
  const po = delivery === "post_office";
  const what = [unit.anonymous ? "匿名配送" : null, po ? "郵便局留め" : null].filter(Boolean).join("・");
  const home = "受け取り方を「自宅などで受け取る」にする";
  const fix = unit.anonymous && po ? `カートで匿名配送を外し、${home}` : unit.anonymous ? "カートで匿名配送を外す" : home;
  return `クール便の商品は、クール ヤマト宅急便（送料着払い）だけで送ります。${what}とは一緒に選べません。${fix}と買えます。`;
}

/** 自動の取引完了までの日数（郵便局留めは14日。設定の日数のほうが長ければ設定の日数） */
export const POST_OFFICE_AUTO_COMPLETE_DAYS = 14;
export function autoCompleteDaysFor(delivery: string | null | undefined, days: number): number {
  return delivery === "post_office" ? Math.max(days, POST_OFFICE_AUTO_COMPLETE_DAYS) : days;
}

/** 送料の書き方（購入の画面の選択肢・注文の詳細） */
export function shipFeeText(m: ShipMethodInfo): string {
  return m.cod ? `${yen(0)}（受け取りのときに送料を払う）` : yen(m.fee);
}

/** 郵便局留めの注意書き（購入の画面のフォームの下・購入者の注文の詳細） */
export const POST_OFFICE_NOTES: readonly string[] = [
  "配送方法は、日本郵便のレターパック（プラス・ライト）だけ選べます。クール便の商品は郵便局留めにできません。",
  "受け取りのときに、本人確認書類（運転免許証・マイナンバーカードなど）が要ります。受取人の氏名は、書類と同じフルネームにしてください。",
  "郵便局での保管期限は、原則10日間です。期限を過ぎると、出品者へ戻ります。",
];

/** 出品者への一言（郵便局留めの注文） */
export const SELLER_POST_OFFICE_NOTE = "日本郵便（購入者が選んだレターパック）で発送してください。";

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
  return `送料は、購入の手続きで選ぶ配送方法で決まります。${paid}は商品の代金と一緒にお支払いいただき、着払い（ゆうパック・ヤマト宅急便・クール ヤマト宅急便）は、受け取りのときに配送会社へお支払いいただきます。同じ出品者の商品は、まとめて1回です（1つの箱で届きます。匿名配送の商品は別の箱）。郵便局留めと匿名配送の商品はレターパックだけ選べます。クール便の商品が入るときは、クール ヤマト宅急便だけで送ります（郵便局留め・匿名配送とは一緒に選べません）`;
}
