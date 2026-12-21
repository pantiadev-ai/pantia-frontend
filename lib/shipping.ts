/* 配送方法と受け取り方（郵便局留め）・代理配送。先方の依頼 2026-12-20、配送仕様書 2026-12-21 改訂。
   ・送料の値は DB の public.ship_method_fee・ship_box_fee・ship_operator_fee と同じ（supabase/migrations/20261220000030・
     20261221000035・postcheck 37・43・tests/unit/shipping.test.ts）。注文の額は DB が配送方法から決める。画面の値は見せるためと、
     画面に出した額を DB に確かめさせるため（create_checkout の "ship_fee"）に使う。
   ・「代理配送」は DB の匿名配送（orders.anonymous・site_settings.anonymous_fee）のこと。画面と文の名前は「代理配送」にそろえる。
   ・選べるかの決まりは shipAllowed の1か所（DB の public.ship_method_allowed と同じ）:
     レターパックプラスは新しい購入で選べない（社長 2026-12-21「レターパックプラスはなくしていい」）／
     郵便局留めはレターパックライトだけ／代理配送は着払いも選べる（0035）／
     クール便の商品が入った箱はクール ヤマト宅急便だけ（代理配送・郵便局留めとは一緒に選べない）。
   ・代理配送＋ライトの送料は2枚分（出品者 → 運営・運営 → 購入者）。出品者の売上に入るのは1枚分、もう1枚分は運営の受け取り
     （boxShipFee・operatorShipFee）。代理配送＋着払いは、出品者が運営の送り先へ着払いで送る（【仮】社長に聞いている。
     出品者への一言は SELLER_PROXY_COD_NOTE の1か所）。
   ・発送のまとまり（箱）= 1回の購入 × 出品者 × 代理配送か。送料と代理配送料は箱に1回（DB の create_checkout。
     代理配送料は 0032）。画面の合計は chargeByBox・boxedTotal・boxShipFee で同じ付け方にする。
   ・取り消しで箱の料金が同じ箱の残りへ移る決まりは boxFeeMove（DB の public.box_fee_target・box_fee_give と同じ）。
   ・郵便局留めの自動の取引完了は発送から14日（DB の public.post_office_auto_complete_days と同じ。postcheck 39）。
   ・送料の行き先（売上に入れるか）は lib/price-estimate.ts の SHIPPING_FEE_TO。
   ・サーバーの部品を読まない形にしてある（tests/unit から直に試すため）。 */
import { orderNo, yen } from "./format.ts";

export type ShipMethod = "yupack_cod" | "letterpack_plus" | "letterpack_light" | "yamato_cod" | "yamato_cool_cod";
export type Delivery = "home" | "post_office";

export type ShipMethodInfo = {
  value: ShipMethod;
  carrier: "japanpost" | "yamato";
  label: string;
  /** 1枚（1個口）の送料。商品の代金と一緒に払う。着払いは 0。代理配送の箱の額は boxShipFee */
  fee: number;
  /** 着払い（受け取りのときに購入者が配送会社へ払う） */
  cod: boolean;
  /** 新しい購入で選べるか（レターパックプラスは古い注文の表示のためだけに残す） */
  offered: boolean;
};

// 並びと名前は先方の文のとおり。レターパックプラスは古い注文の表示のためだけに残す（選べない）
export const SHIP_METHODS: readonly ShipMethodInfo[] = [
  { value: "yupack_cod", carrier: "japanpost", label: "日本郵便 送料着払いゆうパック", fee: 0, cod: true, offered: true },
  { value: "letterpack_plus", carrier: "japanpost", label: "日本郵便 レターパックプラス（4kg以内）", fee: 600, cod: false, offered: false },
  { value: "letterpack_light", carrier: "japanpost", label: "日本郵便 レターパックライト（厚さ3cm以内・4kg以内）", fee: 430, cod: false, offered: true },
  { value: "yamato_cod", carrier: "yamato", label: "ヤマト［送料着払い］ヤマト宅急便", fee: 0, cod: true, offered: true },
  { value: "yamato_cool_cod", carrier: "yamato", label: "ヤマト［送料着払い］クール ヤマト宅急便", fee: 0, cod: true, offered: true },
];

/** 新しい購入で選べる配送方法 */
export const OFFERED_SHIP_METHODS: readonly ShipMethodInfo[] = SHIP_METHODS.filter((m) => m.offered);
export const SHIP_VALUES = OFFERED_SHIP_METHODS.map((m) => m.value) as [ShipMethod, ...ShipMethod[]];

/** 配送方法の中身（古い注文のレターパックプラスも返す。表示のため） */
export function shipMethodOf(v: unknown): ShipMethodInfo | null {
  return SHIP_METHODS.find((m) => m.value === v) ?? null;
}

/** レターパックライト1枚の送料（販売者が使うライト1枚分を入金額に足す。出品の画面の見込み・規約の文） */
export const LIGHT_FEE = 430;

/** 名前（画面と文） */
export const PROXY_NAME = "代理配送";
/** 代理配送料の名前 */
export const PROXY_FEE_NAME = "代理配送料";
/** 着払いの一言（購入の画面・カート・商品の詳細） */
export const COD_NOTE = "受取時に別途送料がかかります";

/** 箱の送料（DB の public.ship_box_fee と同じ）。代理配送で送料のかかる方法は2枚分。着払い・配送方法なしは 0 */
export function boxShipFee(value: unknown, anonymous: boolean): number {
  const m = shipMethodOf(value);
  if (!m) return 0;
  return m.fee * (anonymous ? 2 : 1);
}

/** 箱の送料のうち運営の分（DB の public.ship_operator_fee と同じ。代理配送の、運営 → 購入者の1枚分） */
export function operatorShipFee(value: unknown, anonymous: boolean): number {
  const m = shipMethodOf(value);
  return m && anonymous ? m.fee : 0;
}

/** 箱の送料のうち出品者の分（売上に足す額） */
export function sellerShipFee(value: unknown, anonymous: boolean): number {
  return boxShipFee(value, anonymous) - operatorShipFee(value, anonymous);
}

/** 発送のまとまり（箱）の中身。代理配送の物か・クール便の商品が入っているか */
export type ShipUnit = { anonymous: boolean; cool: boolean };

/** 郵便局留めで選べる配送方法（着払いは、受け取られずに戻ったときの運賃の負担が決まらないので出さない） */
export const POST_OFFICE_SHIPS: readonly ShipMethod[] = ["letterpack_light"];

/** その箱で選べる配送方法か（決まりはここの1か所。DB の public.ship_method_allowed と同じ） */
export function shipAllowed(value: unknown, delivery: Delivery, unit: ShipUnit): boolean {
  const m = shipMethodOf(value);
  if (!m || !m.offered) return false;
  // クール便の商品は代理配送にできない（冷蔵・冷凍のまま運営の送り先を通せない）
  if (unit.anonymous && unit.cool) return false;
  // クール便の商品が入った箱はクール ヤマト宅急便だけ。入っていない箱はクールを選べない
  if (unit.cool !== (m.value === "yamato_cool_cod")) return false;
  if (delivery === "post_office" && !POST_OFFICE_SHIPS.includes(m.value)) return false;
  return true;
}

/** 箱ごとに選べる配送方法（購入の画面の選択肢） */
export function shipMethodsFor(delivery: Delivery, unit: ShipUnit): ShipMethodInfo[] {
  return OFFERED_SHIP_METHODS.filter((m) => shipAllowed(m.value, delivery, unit));
}

/** 選べる配送方法が1つもない箱の理由（購入の画面に出す）。選べるなら null */
export function shipBlockReason(delivery: Delivery, unit: ShipUnit): string | null {
  if (shipMethodsFor(delivery, unit).length > 0) return null;
  const po = delivery === "post_office";
  const what = [unit.anonymous ? PROXY_NAME : null, po ? "郵便局留め" : null].filter(Boolean).join("・");
  const home = "受け取り方を「自宅などで受け取る」にする";
  const fix = unit.anonymous && po ? `商品のページで${PROXY_NAME}を外し、${home}` : unit.anonymous ? `商品のページで${PROXY_NAME}を外す` : home;
  return `クール便の商品は、クール ヤマト宅急便（送料着払い）だけで送ります。${what}とは一緒に選べません。${fix}と買えます。`;
}

/** 購入の画面の選択肢の名前（代理配送の箱は「代理配送＋」を頭に付ける） */
export function shipChoiceLabel(m: ShipMethodInfo, anonymous: boolean): string {
  return anonymous ? `${PROXY_NAME}＋${m.label}` : m.label;
}

/** 送料の書き方（購入の画面の選択肢・注文の詳細）。代理配送のライトは2枚分と書く */
export function shipFeeText(m: ShipMethodInfo, anonymous = false): string {
  if (m.cod) return `送料 ${yen(0)}（着払い。${COD_NOTE}）`;
  if (anonymous) return `送料 ${yen(boxShipFee(m.value, true))}（${yen(m.fee)} × 2枚。出品者 → 運営・運営 → お届け先）`;
  return `送料 ${yen(m.fee)}`;
}

/** 自動の取引完了までの日数（郵便局留めは14日。設定の日数のほうが長ければ設定の日数） */
export const POST_OFFICE_AUTO_COMPLETE_DAYS = 14;
export function autoCompleteDaysFor(delivery: string | null | undefined, days: number): number {
  return delivery === "post_office" ? Math.max(days, POST_OFFICE_AUTO_COMPLETE_DAYS) : days;
}

/** 郵便局留めの注意書き（購入の画面のフォームの下・購入者の注文の詳細） */
export const POST_OFFICE_NOTES: readonly string[] = [
  "配送方法は、日本郵便のレターパックライトだけ選べます（代理配送でも選べます）。クール便の商品は郵便局留めにできません。",
  "受け取りのときに、本人確認書類（運転免許証・マイナンバーカードなど）が要ります。受取人の氏名は、書類と同じフルネームにしてください。",
  "郵便局での保管期限は、原則10日間です。期限を過ぎると、出品者へ戻ります。",
];

/** 出品者への一言（郵便局留めの注文） */
export const SELLER_POST_OFFICE_NOTE = "日本郵便（購入者が選んだレターパックライト）で発送してください。";

/** 出品者への一言（代理配送＋着払いの注文）。【仮】社長に聞いている（出品者は運営へ着払いで送り、運営が払う）。替えるときはここだけ */
export const SELLER_PROXY_COD_NOTE = "運営の送り先へ、着払いで送ってください（送料は運営が払います）。";
/** 出品者への一言（代理配送＋ライトの注文） */
export const SELLER_PROXY_LIGHT_NOTE = "レターパックライトで、運営の送り先へ送ってください（ライト1枚分の送料は売上に入っています）。";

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

/** 規約・表記・購入の流れの、送料の文（配送方法から作る。代理配送料の額は設定から渡す） */
export function shippingChargeText(proxyFee?: number): string {
  const proxy = proxyFee === undefined ? PROXY_FEE_NAME : `${PROXY_FEE_NAME}（${yen(proxyFee)}）`;
  return (
    `送料は、購入の手続きで選ぶ配送方法で決まります。レターパックライトは ${yen(LIGHT_FEE)} で、商品の代金と一緒にお支払いいただきます。` +
    `着払い（ゆうパック・ヤマト宅急便・クール ヤマト宅急便）は、受け取りのときに配送会社へお支払いいただきます。` +
    `${PROXY_NAME}（運営の送り先を経由して、出品者に住所を知らせずに届ける）を選ぶと${proxy}がかかり、` +
    `${PROXY_NAME}＋レターパックライトの送料は2枚分の ${yen(LIGHT_FEE * 2)}（出品者 → 運営・運営 → お届け先）です。` +
    `同じ出品者の商品は、まとめて1回です（1つの箱で届きます。${PROXY_NAME}の商品は別の箱）。` +
    `郵便局留めはレターパックライトだけ選べます。クール便の商品が入るときは、クール ヤマト宅急便だけで送ります（郵便局留め・${PROXY_NAME}とは一緒に選べません）`
  );
}

/* 代理配送料は箱に1回（0032） ------------------------------------------------------------------ */

/** 代理配送料の決まりの一言（規約・ヘルプ・購入の流れ・特商法・商品ページ・購入の画面で同じ文。額は書かない） */
export const ANONYMOUS_FEE_PER_BOX = "同じ出品者の商品をまとめて買うときは、1つの箱につき1回です";
/** かっこの中に書く短い形 */
export const ANONYMOUS_FEE_PER_BOX_SHORT = "同じ出品者の商品は1つの箱につき1回";

/** 発送のまとまり（箱）の鍵。DB の create_checkout と同じ（出品者:代理配送か） */
export function shipBoxKey(sellerId: string | null, anonymous: boolean): string {
  return `${sellerId ?? ""}:${anonymous}`;
}

/** 物ごとの見積もり（quote_listing の答え。total は代理配送料を含む） */
export type BoxLine = { sellerId: string | null; anonymous: boolean; anonymousFee: number; total: number };

/** 代理配送料を箱に1回にした、物ごとの額（DB の create_checkout と同じ付け方。並べた順で箱の最初の物にだけ付け、
    同じ箱のほかの物は ¥0）。返す並びは lines と同じ */
export function chargeByBox(lines: readonly BoxLine[]): { anonymousFee: number; total: number }[] {
  const charged = new Set<string>();
  return lines.map((l) => {
    if (!l.anonymous || l.anonymousFee <= 0) return { anonymousFee: l.anonymousFee, total: l.total };
    const key = shipBoxKey(l.sellerId, true);
    if (charged.has(key)) return { anonymousFee: 0, total: l.total - l.anonymousFee };
    charged.add(key);
    return { anonymousFee: l.anonymousFee, total: l.total };
  });
}

/** 選んだ物の合計（代理配送料は箱に1回。送料は含まない） */
export function boxedTotal(lines: readonly BoxLine[]): number {
  return chargeByBox(lines).reduce((sum, c) => sum + c.total, 0);
}

/** 同じ箱の注文（取り消しで料金が移るかを見るため）。shippingFeeOperator は送料のうち運営の分 */
export type BoxOrder = {
  id: string;
  orderNo: number;
  status: string;
  anonymous: boolean;
  anonymousFee: number;
  shippingFee: number;
  shippingFeeOperator: number;
};
export type BoxFeeMove = { to: BoxOrder; shipping: number; operator: number; anonymous: number };

/** DB の注文の行（列の名前のまま）を BoxOrder にする */
export function boxOrderOf(o: {
  id: string;
  order_no: number;
  status: string;
  anonymous: boolean;
  anonymous_fee: number;
  shipping_fee: number;
  shipping_fee_operator?: number | null;
}): BoxOrder {
  return {
    id: o.id,
    orderNo: o.order_no,
    status: o.status,
    anonymous: o.anonymous,
    anonymousFee: o.anonymous_fee,
    shippingFee: o.shipping_fee,
    shippingFeeOperator: o.shipping_fee_operator ?? 0,
  };
}

const ACTIVE = new Set(["paid", "preparing", "shipped"]);

/** 返金する取り消しで、同じ箱のほかの注文へ移る料金（DB の public.box_fee_target・box_fee_give と同じ決まり）。
    ・移す先は同じ箱の取引中（支払い済み〜発送済み）の注文のうち最初の1件。残りが無い・全部完了なら移さない（null）
    ・送料は全部移す（運営の分も一緒に）。代理配送料は、移す先が代理配送の注文でまだ料金が無いときだけ移す（0032 より前の箱で二重にしない）
    ・送料の無い注文は、代理配送料を受け取れる注文だけを移す先にする */
export function boxFeeMove(from: BoxOrder, others: readonly BoxOrder[]): BoxFeeMove | null {
  if (from.shippingFee <= 0 && from.anonymousFee <= 0) return null;
  const to = [...others]
    .filter((o) => o.id !== from.id && ACTIVE.has(o.status))
    .filter((o) => from.shippingFee > 0 || (from.anonymousFee > 0 && o.anonymous && o.anonymousFee === 0))
    .sort((a, b) => a.orderNo - b.orderNo)[0];
  if (!to) return null;
  const anonymous = to.anonymous && to.anonymousFee === 0 ? from.anonymousFee : 0;
  if (from.shippingFee <= 0 && anonymous <= 0) return null;
  const shipping = Math.max(from.shippingFee, 0);
  const operator = Math.min(Math.max(from.shippingFeeOperator, 0), shipping);
  return { to, shipping, operator, anonymous };
}

/** 取り消しの確認の一言（移る料金と、実際の返金の額）。refund は移したあとの返金の額 */
export function boxFeeMoveText(move: BoxFeeMove, refund: number): string {
  const what = [
    move.shipping > 0 ? `送料 ${yen(move.shipping)}` : "",
    move.anonymous > 0 ? `${PROXY_FEE_NAME} ${yen(move.anonymous)}` : "",
  ]
    .filter(Boolean)
    .join("・");
  return `${what} は同じ箱の注文 ${orderNo(move.to.orderNo)} へ移し、返金は ${yen(refund)} です`;
}
