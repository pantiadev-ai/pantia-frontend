/* 配送方法と受け取り方（郵便局留め）・代理配送。先方の依頼 2026-12-20、配送仕様書 2026-12-21 改訂。
   ・送料の値は DB の public.ship_method_fee・ship_box_fee・ship_operator_fee・ship_seller_charge と同じ（supabase/migrations/
     20261220000030・20261221000035・postcheck 37・43・tests/unit/shipping.test.ts）。注文の額は DB が配送方法から決める。画面の値は
     見せるためと、画面に出した額を DB に確かめさせるため（create_checkout の "ship_fee"）に使う。
   ・「代理配送」は DB の匿名配送（orders.anonymous・site_settings.anonymous_fee）のこと。画面と文の名前は「代理配送」にそろえる。
   ・新しい購入で選べる配送方法は、ゆうパック着払いとレターパックライトの2つ（社長 2026-12-21「レターパックプラスはなくしていい」
     「レターパックとゆうパックの郵便局サービスだけでまとめる」「クール便をやめる」）。ほかの値は古い注文の表示のためだけに残す。
   ・選べるかの決まりは shipAllowed の1か所（DB の public.ship_method_allowed と同じ）: 郵便局留めはレターパックライトだけ／
     代理配送は着払いも選べる（0035）。クール便の決まりは無い（listings.cool_shipping は読まない）。
   ・代理配送の負担（ProxyBy。DB の orders.anonymous_by。箱に1回）:
       "buyer"  出品者が代理配送を選んでいない商品で、購入者が選んだ。購入者が 代理配送料 ＋ 送料2枚分（ライトは 860）を払う。
                送料のうち1枚分は出品者の売上、もう1枚分（運営 → 購入者）は運営の受け取り
       "seller" 出品者が出品のときに「代理配送で送る」を選んだ商品（listings.anonymous_only）が箱に1つでもある。購入者は直接配送と
                同じ額（ライト 430・着払い 0）だけ。代理配送料と2枚目の送料は出品者の入金額から引く（sellerCharge）
     社長 2026-12-21「代理配送は、出品者が希望するときは出品するときにそれを選択して出品し、負担は出品者側、出品側がつけていない
     場合は購入者が負担する形とする」
   ・発送のまとまり（箱）= 1回の購入 × 出品者 × 代理配送か。送料と代理配送料は箱に1回（DB の create_checkout。
     代理配送料は 0032）。画面の合計は chargeByBox・boxedTotal・boxShipFee で同じ付け方にする。
   ・取り消しで箱の料金が同じ箱の残りへ移る決まりは boxFeeMove（DB の public.box_fee_target・box_fee_give と同じ）。
   ・郵便局留めの自動の取引完了は発送から14日（DB の public.post_office_auto_complete_days と同じ。postcheck 39）。
   ・送料の行き先（売上に入れるか）は lib/price-estimate.ts の SHIPPING_FEE_TO。
   ・サーバーの部品を読まない形にしてある（tests/unit から直に試すため）。 */
import { orderNo, yen } from "./format.ts";

export type ShipMethod = "yupack_cod" | "letterpack_plus" | "letterpack_light" | "yamato_cod" | "yamato_cool_cod";
export type Delivery = "home" | "post_office";
/** 代理配送の負担（DB の orders.anonymous_by） */
export type ProxyBy = "buyer" | "seller";

export type ShipMethodInfo = {
  value: ShipMethod;
  carrier: "japanpost" | "yamato";
  label: string;
  /** 1枚（1個口）の送料。商品の代金と一緒に払う。着払いは 0。代理配送の箱の額は boxShipFee */
  fee: number;
  /** 着払い（受け取りのときに購入者が配送会社へ払う） */
  cod: boolean;
  /** 新しい購入で選べるか（ほかは古い注文の表示のためだけに残す） */
  offered: boolean;
};

// 並びと名前は先方の文のとおり。選べない物は古い注文の表示のためだけに残す
export const SHIP_METHODS: readonly ShipMethodInfo[] = [
  { value: "yupack_cod", carrier: "japanpost", label: "日本郵便 送料着払いゆうパック", fee: 0, cod: true, offered: true },
  { value: "letterpack_plus", carrier: "japanpost", label: "日本郵便 レターパックプラス（4kg以内）", fee: 600, cod: false, offered: false },
  { value: "letterpack_light", carrier: "japanpost", label: "日本郵便 レターパックライト（厚さ3cm以内・4kg以内）", fee: 430, cod: false, offered: true },
  { value: "yamato_cod", carrier: "yamato", label: "ヤマト［送料着払い］ヤマト宅急便", fee: 0, cod: true, offered: false },
  { value: "yamato_cool_cod", carrier: "yamato", label: "ヤマト［送料着払い］クール ヤマト宅急便", fee: 0, cod: true, offered: false },
];

/** 新しい購入で選べる配送方法 */
export const OFFERED_SHIP_METHODS: readonly ShipMethodInfo[] = SHIP_METHODS.filter((m) => m.offered);
export const SHIP_VALUES = OFFERED_SHIP_METHODS.map((m) => m.value) as [ShipMethod, ...ShipMethod[]];

/** 配送方法の中身（古い注文の選べない方法も返す。表示のため） */
export function shipMethodOf(v: unknown): ShipMethodInfo | null {
  return SHIP_METHODS.find((m) => m.value === v) ?? null;
}

/** レターパックライト1枚の送料（販売者が使うライト1枚分を入金額に足す。出品の画面の見込み・規約の文） */
export const LIGHT_FEE = 430;

/** 名前（画面と文） */
export const PROXY_NAME = "代理配送";
/** 代理配送料の名前 */
export const PROXY_FEE_NAME = "代理配送料";
/** 代理配送料の額の言い方。運営の設定を読めないとき（null）は額を出さない（前の既定の額を出さない。6回目の再点検 P2） */
export function proxyFeeYen(fee: number | null | undefined): string {
  return typeof fee === "number" ? yen(fee) : "所定の額";
}
/** 取り消しで、出品者の負担（「代理配送で送る」の費用）を移す決まりの文（規約・ヘルプの1か所）。作りは DB の box_fee_give:
    同じ箱の取引中の注文へ移せる分を移し、移しきれない分は完了した注文の売上から引き、売上を超える分は運営が持つ（7回目の再点検 P2） */
export const PROXY_CANCEL_RULE =
  `「${PROXY_NAME}で送る」の箱の一部を取り消したときは、費用を同じ箱の取引中の注文へ移します。` +
  "移しきれない分は、完了した注文の売上から引き、次の振込から差し引きます（売上を超える分は運営が負担します）。";
/** 代理配送料を読めないときに、「代理配送で送る」の出品の保存を止める文（出品の画面と action） */
export const PROXY_FEE_UNREAD =
  "代理配送料を読み込めませんでした。時間をおいて画面を開き直してから、「代理配送で送る」の出品を保存してください。";
/** 着払いの一言（購入の画面・カート・商品の詳細） */
export const COD_NOTE = "受取時に別途送料がかかります";
/** 出品の画面の選択肢の名前（listings.anonymous_only） */
export const PROXY_CHOICE_BUYER = "購入者の希望に合わせる";
export const PROXY_CHOICE_SELLER = "代理配送で送る（費用は出品者の負担）";
/** 代理配送の負担の決まりの一言（規約・ヘルプ・購入の流れ・商品の詳細・出品の画面で同じ文。額は書かない） */
export const PROXY_BURDEN_RULE =
  "出品者が出品のときに「代理配送で送る」を選んだ商品は、代理配送の費用（代理配送料と、レターパックライトのときは運営からお届け先への送料）を出品者が負担します。" +
  "そうでない商品で購入者が代理配送を選んだときは、購入者の負担です";

function by(p: ProxyBy | null | undefined): ProxyBy {
  return p === "seller" ? "seller" : "buyer";
}

/** 箱の送料（購入者が払う額。DB の public.ship_box_fee と同じ）。購入者の負担の代理配送で送料のかかる方法は2枚分、
    出品者の負担は1枚分。着払い・配送方法なしは 0 */
export function boxShipFee(value: unknown, anonymous: boolean, proxyBy: ProxyBy | null = "buyer"): number {
  const m = shipMethodOf(value);
  if (!m) return 0;
  return m.fee * (anonymous && by(proxyBy) === "buyer" ? 2 : 1);
}

/** 箱の送料のうち運営の分（DB の public.ship_operator_fee と同じ。購入者の負担の代理配送の、運営 → 購入者の1枚分） */
export function operatorShipFee(value: unknown, anonymous: boolean, proxyBy: ProxyBy | null = "buyer"): number {
  const m = shipMethodOf(value);
  return m && anonymous && by(proxyBy) === "buyer" ? m.fee : 0;
}

/** 箱の送料のうち出品者の分（売上に足す額） */
export function sellerShipFee(value: unknown, anonymous: boolean, proxyBy: ProxyBy | null = "buyer"): number {
  return boxShipFee(value, anonymous, proxyBy) - operatorShipFee(value, anonymous, proxyBy);
}

/** 出品者の負担（DB の public.ship_seller_charge と同じ。出品者の負担の代理配送の、代理配送料 ＋ 運営が再発送に使う1枚分。
    出品者の入金額から引く） */
export function sellerCharge(value: unknown, anonymous: boolean, proxyBy: ProxyBy | null, proxyFee: number): number {
  if (!anonymous || proxyBy !== "seller") return 0;
  return Math.max(proxyFee, 0) + (shipMethodOf(value)?.fee ?? 0);
}

/** 購入者が払う代理配送料（購入者の負担のときだけ） */
export function buyerProxyFee(anonymous: boolean, proxyBy: ProxyBy | null, proxyFee: number): number {
  return anonymous && by(proxyBy) === "buyer" ? proxyFee : 0;
}

/** 箱の負担（箱の物のうち、出品者が「代理配送で送る」を選んだ物が1つでもあれば出品者の負担） */
export function boxProxyBy(anonymousOnly: readonly boolean[]): ProxyBy {
  return anonymousOnly.some(Boolean) ? "seller" : "buyer";
}

/** 郵便局留めで選べる配送方法（着払いは、受け取られずに戻ったときの運賃の負担が決まらないので出さない） */
export const POST_OFFICE_SHIPS: readonly ShipMethod[] = ["letterpack_light"];

/** その箱で選べる配送方法か（決まりはここの1か所。DB の public.ship_method_allowed と同じ。代理配送かどうかでは変わらない） */
export function shipAllowed(value: unknown, delivery: Delivery): boolean {
  const m = shipMethodOf(value);
  if (!m || !m.offered) return false;
  if (delivery === "post_office" && !POST_OFFICE_SHIPS.includes(m.value)) return false;
  return true;
}

/** 選べる配送方法（購入の画面の選択肢） */
export function shipMethodsFor(delivery: Delivery): ShipMethodInfo[] {
  return OFFERED_SHIP_METHODS.filter((m) => shipAllowed(m.value, delivery));
}

/** 購入の画面の選択肢の名前（代理配送の箱は「代理配送＋」を頭に付ける） */
export function shipChoiceLabel(m: ShipMethodInfo, anonymous: boolean): string {
  return anonymous ? `${PROXY_NAME}＋${m.label}` : m.label;
}

/** 送料の書き方（購入の画面の選択肢・注文の詳細）。購入者の負担の代理配送のライトは2枚分と書く */
export function shipFeeText(m: ShipMethodInfo, anonymous = false, proxyBy: ProxyBy | null = "buyer"): string {
  if (m.cod) return `送料 ${yen(0)}（着払い。${COD_NOTE}）`;
  if (anonymous && by(proxyBy) === "buyer") {
    return `送料 ${yen(boxShipFee(m.value, true, "buyer"))}（${yen(m.fee)} × 2枚。出品者 → 運営・運営 → お届け先）`;
  }
  if (anonymous) return `送料 ${yen(m.fee)}（${PROXY_NAME}の費用は出品者の負担）`;
  return `送料 ${yen(m.fee)}`;
}

/** 自動の取引完了までの日数（郵便局留めは14日。設定の日数のほうが長ければ設定の日数） */
export const POST_OFFICE_AUTO_COMPLETE_DAYS = 14;
export function autoCompleteDaysFor(delivery: string | null | undefined, days: number): number {
  return delivery === "post_office" ? Math.max(days, POST_OFFICE_AUTO_COMPLETE_DAYS) : days;
}

/** 郵便局留めの注意書き（購入の画面のフォームの下・購入者の注文の詳細） */
export const POST_OFFICE_NOTES: readonly string[] = [
  "配送方法は、日本郵便のレターパックライトだけ選べます（代理配送でも選べます）。",
  "受け取りのときに、本人確認書類（運転免許証・マイナンバーカードなど）が要ります。受取人の氏名は、書類と同じフルネームにしてください。",
  "郵便局での保管期限は、原則10日間です。期限を過ぎると、出品者へ戻ります（代理配送は運営へ戻ります）。",
];

/** 郵便局留めの氏名・電話の欄の一言。proxy は箱の代理配送（"all" = 全部が代理配送・"some" = 一部・"none" = 無し）。
    代理配送の箱は、運営が転送するので出品者には見えない（6回目の再点検 P2） */
export function postOfficeFieldHints(proxy: "all" | "some" | "none"): { name: string; phone: string } {
  const same = "受け取りのときに見せる本人確認書類と同じ氏名にしてください。";
  const hidden = "出品者には見えません（運営が転送します）";
  if (proxy === "all") {
    return { name: `${same}${hidden}。`, phone: `入れると、郵便局からの連絡用に伝票に載ります。${hidden}。` };
  }
  if (proxy === "some") {
    const where = `直接配送の物は出品者の伝票に載ります。${PROXY_NAME}の物は${hidden}。`;
    return { name: `${same}${where}`, phone: `入れると、郵便局からの連絡用に伝票に載ります。${where}` };
  }
  return { name: `${same}出品者の伝票に載ります。`, phone: "入れると、郵便局からの連絡用に出品者の伝票に載ります。" };
}

/** 配送方法の短い名前（出品者への一言。「日本郵便 」と末尾の（…）を落とす） */
function shortShipName(m: ShipMethodInfo): string {
  return m.label.replace(/^日本郵便 /, "").replace(/（[^（）]*）$/, "");
}

/** 出品者への一言（郵便局留めの注文）。保存してある配送方法で書く（前に選べたレターパックプラスの注文もある） */
export function sellerPostOfficeNote(value: unknown): string {
  const m = shipMethodOf(value);
  return m ? `日本郵便（購入者が選んだ${shortShipName(m)}）で発送してください。` : "購入者が選んだ配送方法で発送してください。";
}

/** 出品者への一言（代理配送＋着払いの注文。どちらの負担でも同じ）。替えるときはここだけ */
export const SELLER_PROXY_COD_NOTE = "運営の送り先へ、着払いで送ってください（送料は運営が払います）。";
/** 出品者への一言（購入者の負担の代理配送＋ライトの注文） */
export const SELLER_PROXY_LIGHT_NOTE = "レターパックライトで、運営の送り先へ送ってください（ライト1枚分の送料は売上に入っています）。";
/** 出品者への一言（出品者の負担の代理配送＋ライトの注文） */
export const SELLER_PROXY_LIGHT_SELF_NOTE =
  "レターパックライトで、運営の送り先へ送ってください（ライト1枚分の送料は売上に入り、代理配送料と運営からお届け先への1枚分は売上から引きます）。";

/** 代理配送の注文の、出品者への一言（保存してある配送方法と負担から選ぶ）。代理配送でない・配送方法なしは null。
    ライトの文はライトの注文だけ。前に選べたレターパックプラスなど、ほかの方法の注文はその名前で書く（送料は1枚分が売上に入っている） */
export function sellerProxyNote(value: unknown, anonymous: boolean, proxyBy: ProxyBy | null): string | null {
  if (!anonymous) return null;
  const m = shipMethodOf(value);
  if (!m) return null;
  if (m.cod) return SELLER_PROXY_COD_NOTE;
  if (m.value === "letterpack_light") return by(proxyBy) === "seller" ? SELLER_PROXY_LIGHT_SELF_NOTE : SELLER_PROXY_LIGHT_NOTE;
  return `${shortShipName(m)}で、運営の送り先へ送ってください（送料は売上に入っています）。`;
}

/** 購入の画面の、出品者の負担の代理配送の箱の一言（選んだ配送方法で替える）。運営からお届け先への送料を出品者が負担するのは
    ライトのときだけ。着払いは、その送料を購入者が受け取りのときに払う */
export function sellerBurdenText(value: unknown): string {
  const m = shipMethodOf(value);
  if (m?.cod) return `${PROXY_FEE_NAME}は出品者の負担です。着払いの送料（運営からお届け先へ）は、受け取りのときにお支払いください。`;
  if (m) return `${PROXY_NAME}の費用（${PROXY_FEE_NAME}と、運営からお届け先への送料）は出品者の負担です。`;
  return `${PROXY_FEE_NAME}は出品者の負担です（レターパックライトのときは、運営からお届け先への送料も出品者の負担）。`;
}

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

/** 出品者のページの「配送方法」の一言（どの出品者の商品も同じ。前の「匿名配送対応／通常配送」はプロフィールの印で分けていた） */
export const SHIP_SUMMARY = `ゆうパック（送料着払い）・レターパックライト。どの商品でも${PROXY_NAME}を選べます`;

/** 規約・表記・購入の流れの、送料の文（配送方法から作る。代理配送料の額は設定から渡す） */
export function shippingChargeText(proxyFee?: number | null): string {
  const proxy = typeof proxyFee === "number" ? `${PROXY_FEE_NAME}（${yen(proxyFee)}）` : PROXY_FEE_NAME;
  return (
    `送料は、購入の手続きで選ぶ配送方法で決まります。配送方法は、日本郵便のゆうパック（送料着払い）とレターパックライトの2つです。` +
    `レターパックライトは ${yen(LIGHT_FEE)} で、商品の代金と一緒にお支払いいただきます。ゆうパックの着払いは、受け取りのときに配送会社へお支払いいただきます。` +
    `${PROXY_NAME}（運営の送り先を経由して、出品者に住所を知らせずに届ける）は、${PROXY_BURDEN_RULE}。` +
    `購入者の負担のときは${proxy}がかかり、${PROXY_NAME}＋レターパックライトの送料は2枚分の ${yen(LIGHT_FEE * 2)}（出品者 → 運営・運営 → お届け先）です。` +
    `同じ出品者の商品は、まとめて1回です（1つの箱で届きます。${PROXY_NAME}の商品は別の箱）。` +
    `郵便局留めはレターパックライトだけ選べます`
  );
}

/* 代理配送料は箱に1回（0032） ------------------------------------------------------------------ */

/** 商品ページで「代理配送で届きます（出品者の負担）」と見せたあと、カートに入れる前に出品者が指定を外したときの文。
    カートの action（lib/actions/cart.ts）が返し、商品ページはこの文を見て選び直しを出す */
export const PROXY_UNSET_TEXT = "出品者が代理配送の指定を外しました。配送を選び直してください。";

/** 「代理配送で送る」（出品者の負担）の出品が、販売手数料の率か代理配送料が変わったあと、出品者の入金額が 0 円を下回るため
    今は買えないときの文（商品ページ・カート。DB の listing_quote の proxy_ok が false。6回目の再点検 P2） */
export const PROXY_NET_TEXT = `この商品は今は購入できません（出品者が負担する${PROXY_NAME}の費用が、商品の代金を上回っています）。`;

/** 出品者への文（出品の編集の画面・自分の商品のページ）。同じ時に購入者には PROXY_NET_TEXT が出る */
export const PROXY_NET_OWN_TEXT =
  `今の販売手数料の率と${PROXY_FEE_NAME}では、受け取り額が 0 円を下回るため、購入者はこの商品を買えません。価格を上げるか、「${PROXY_CHOICE_BUYER}」にしてください。`;

/** 購入の手続きで DB が pantia:proxy_net で止めたときの文。どの商品かが分かるように名前を入れる（長い名前は 40 字で切る） */
export function proxyNetText(title: string | null | undefined): string {
  const t = (title ?? "").trim();
  const name = t ? `「${t.length > 40 ? `${t.slice(0, 40)}…` : t}」` : "この商品";
  return `${name}は、今は購入できません（出品者が負担する${PROXY_NAME}の費用が、商品の代金を上回っています）。カートから外してください。`;
}

/** カートの行に残した、商品ページで見せた配送の区分（cart_items.shown_proxy。0035） */
export type ShownProxy = "buyer" | "seller" | "none";

/** カートに入れたときに見せた区分と、今の見積もりの負担を比べ、購入者に選び直してもらうか（3回目の再点検 P1）。
    出品者の負担と見せて入れた物が、出品者の負担でなくなっていたら選び直し（黙って直接配送にして住所を見せない・黙って購入者の
    負担にしない）。購入者が選んだ代理配送・直接配送は、出品者が「代理配送で送る」にしても選び直さない（額は減り、住所も見えない）。
    区分の無い行（前のアプリが入れた行）は見ない */
export function cartProxyChanged(shown: string | null | undefined, quoteBy: ProxyBy | null | undefined): boolean {
  return shown === "seller" && quoteBy !== "seller";
}

/** 代理配送料の決まりの一言（規約・ヘルプ・購入の流れ・特商法・商品ページ・購入の画面で同じ文。額は書かない） */
export const ANONYMOUS_FEE_PER_BOX = "同じ出品者の商品をまとめて買うときは、1つの箱につき1回です";
/** かっこの中に書く短い形 */
export const ANONYMOUS_FEE_PER_BOX_SHORT = "同じ出品者の商品は1つの箱につき1回";

/** 発送のまとまり（箱）の鍵。DB の create_checkout と同じ（出品者:代理配送か） */
export function shipBoxKey(sellerId: string | null, anonymous: boolean): string {
  return `${sellerId ?? ""}:${anonymous}`;
}

/** 物ごとの見積もり（quote_listing の答え。total は購入者の負担の代理配送料を含む）。
    anonymousBy は物の負担（"seller" = 出品者が「代理配送で送る」を選んだ物。DB の listing_quote の anonymous_by） */
export type BoxLine = {
  sellerId: string | null;
  anonymous: boolean;
  anonymousFee: number;
  total: number;
  anonymousBy?: ProxyBy | null;
};

/** 代理配送料を箱に1回にした、物ごとの額（DB の create_checkout と同じ付け方。並べた順で箱の最初の物にだけ付け、
    同じ箱のほかの物は ¥0。出品者の負担の箱は、どの物も ¥0）。返す並びは lines と同じ */
export function chargeByBox(lines: readonly BoxLine[]): { anonymousFee: number; total: number }[] {
  const sellerBoxes = new Set(
    lines.filter((l) => l.anonymous && l.anonymousBy === "seller").map((l) => shipBoxKey(l.sellerId, true)),
  );
  const charged = new Set<string>();
  return lines.map((l) => {
    if (!l.anonymous || l.anonymousFee <= 0) return { anonymousFee: l.anonymousFee, total: l.total };
    const key = shipBoxKey(l.sellerId, true);
    if (sellerBoxes.has(key) || charged.has(key)) return { anonymousFee: 0, total: l.total - l.anonymousFee };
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
  /** 出品者の負担（orders.seller_charge）と入金額（orders.seller_net）。読まない画面では 0 */
  sellerCharge?: number;
  sellerNet?: number;
  /** 送料の行き先（orders.shipping_fee_to）。'operator'（前の設定）なら、移した送料は入金額に入らない */
  shippingFeeTo?: string;
};
/** 出品者の負担の行き先（移す額と、移したあとのその注文の入金額） */
export type ChargeMove = { to: BoxOrder; amount: number; netAfter: number };
export type BoxFeeMove = {
  /** 送料・代理配送料の移す先（出品者の負担だけを台帳から引くときは null） */
  to: BoxOrder | null;
  shipping: number;
  operator: number;
  anonymous: number;
  /** 出品者の負担を受ける注文（入金額の大きい順） */
  charges: ChargeMove[];
  /** 出品者の台帳から差し引く見込み（同じ箱の完了した注文の売上まで）。claws は注文ごと（入金額の大きい順） */
  clawed: number;
  claws: ChargeMove[];
  /** 運営がかぶる見込み */
  waived: number;
};

/** DB の注文の行（列の名前のまま）を BoxOrder にする */
export function boxOrderOf(o: {
  id: string;
  order_no: number;
  status: string;
  anonymous: boolean;
  anonymous_fee: number;
  shipping_fee: number;
  shipping_fee_operator?: number | null;
  seller_charge?: number | null;
  seller_net?: number | null;
  shipping_fee_to?: string | null;
}): BoxOrder {
  return {
    id: o.id,
    orderNo: o.order_no,
    status: o.status,
    anonymous: o.anonymous,
    anonymousFee: o.anonymous_fee,
    shippingFee: o.shipping_fee,
    shippingFeeOperator: o.shipping_fee_operator ?? 0,
    sellerCharge: o.seller_charge ?? 0,
    sellerNet: o.seller_net ?? 0,
    shippingFeeTo: o.shipping_fee_to ?? "seller",
  };
}

const ACTIVE = new Set(["paid", "preparing", "shipped"]);
const net = (o: BoxOrder) => o.sellerNet ?? 0;

/** 返金する取り消しで、同じ箱のほかの注文へ移る料金（DB の public.box_fee_target・box_fee_give と同じ決まり）。
    ・移す先は同じ箱の取引中（支払い済み〜発送済み）の注文のうち最初の1件。出品者の負担の付いた注文からは、入金額の大きい1件
    ・送料は全部移す（運営の分も一緒に）。代理配送料は、移す先が代理配送の注文でまだ料金が無いときだけ移す（0032 より前の箱で二重にしない）
    ・送料の無い注文は、代理配送料を受け取れる注文だけを移す先にする
    ・出品者の負担（orders.seller_charge）は、移す先 → 同じ箱のほかの取引中の注文（入金額の大きい順）の順に、入金額が 0 を下回らない
      所まで移す。残りは同じ箱の完了した注文へ移して台帳から引く（その注文の入金額まで。DB は引いた分をその注文の入金額から
      引くので、続けて取り消しても入金額の合計が残りになる）。それでも残る分は運営がかぶる。返金の額は変わらない
    ・残りが無い・全部完了・料金が無いなら null（出品者の負担があって完了した注文があれば、台帳から引く見込みを返す） */
export function boxFeeMove(from: BoxOrder, others: readonly BoxOrder[]): BoxFeeMove | null {
  const want = Math.max(from.sellerCharge ?? 0, 0);
  if (from.shippingFee <= 0 && from.anonymousFee <= 0 && want <= 0) return null;
  const active = others.filter((o) => o.id !== from.id && ACTIVE.has(o.status));
  const to =
    [...active]
      .filter((o) => from.shippingFee > 0 || want > 0 || (from.anonymousFee > 0 && o.anonymous && o.anonymousFee === 0))
      .sort((a, b) => (want > 0 ? net(b) - net(a) : 0) || a.orderNo - b.orderNo)[0] ?? null;
  const anonymous = to && to.anonymous && to.anonymousFee === 0 ? from.anonymousFee : 0;
  const shipping = to ? Math.max(from.shippingFee, 0) : 0;
  const operator = to ? Math.min(Math.max(from.shippingFeeOperator, 0), shipping) : 0;
  if (shipping <= 0 && anonymous <= 0 && want <= 0) return null;

  const charges: ChargeMove[] = [];
  let left = want;
  if (to && left > 0) {
    // 移した送料のうち出品者の分は、移す先の入金額に入る（送料が運営の受け取りの注文では入らない。DB の order_money と同じ）
    const added = to.shippingFeeTo === "operator" ? 0 : shipping - operator;
    const room = Math.max(net(to) + added, 0);
    const amount = Math.min(left, room);
    if (amount > 0) charges.push({ to, amount, netAfter: net(to) + added - amount });
    left -= amount;
  }
  for (const o of active.filter((x) => x.id !== to?.id && net(x) > 0).sort((a, b) => net(b) - net(a) || a.orderNo - b.orderNo)) {
    if (left <= 0) break;
    const amount = Math.min(left, net(o));
    charges.push({ to: o, amount, netAfter: net(o) - amount });
    left -= amount;
  }
  // 残りは同じ箱の完了した注文の売上から、入金額の大きい順に引く（DB の box_fee_give の 3 段と同じ順。注文ごとに入金額まで）
  const claws: ChargeMove[] = [];
  const done = others.filter((o) => o.id !== from.id && o.status === "completed" && net(o) > 0);
  for (const o of done.sort((a, b) => net(b) - net(a) || a.orderNo - b.orderNo)) {
    if (left <= 0) break;
    const amount = Math.min(left, net(o));
    claws.push({ to: o, amount, netAfter: net(o) - amount });
    left -= amount;
  }
  const clawed = claws.reduce((sum, c) => sum + c.amount, 0);
  // 移す先も完了した注文も無くても、出品者の負担は運営がかぶる（DB の box_fee_give。確認の文と照らす額に出す）
  if (!to && claws.length === 0 && charges.length === 0 && left <= 0) return null;
  return { to, shipping, operator, anonymous, charges, clawed, claws, waived: left };
}

/** 同じ箱の注文の入金額を読めなかったときの一言（取り消しを止める） */
export const CANCEL_MONEY_UNREAD = "同じ箱の注文の金額を読めませんでした。ページを読み直してから取り消してください。";

/** 出品者の取り消しの確認（取引の画面）。others は同じ箱のほかの注文（入金額つき）。読めなかったとき（null）は、入金額 0 として
    「運営が負担します」と誤って出さないよう、確認の文を出さずに取り消しを止める（3回目の再点検 P2）。total は取り消す注文の合計 */
export function sellerCancelPlan(
  from: BoxOrder,
  others: readonly BoxOrder[] | null,
  total: number,
): { note: string | null; blocked: string | null; shown: CancelShown | null } {
  if (others === null) return { note: null, blocked: CANCEL_MONEY_UNREAD, shown: null };
  const move = boxFeeMove(from, others);
  return { note: move ? boxFeeMoveText(move, total - move.shipping - move.anonymous) : null, blocked: null, shown: cancelShownOf(move, total) };
}

/** 取り消しの確認で見せた額（4回目の再点検 P1）。取り消しの関数（seller_cancel_order_shown）に渡し、DB は実際に動く額と照らして、
    違えば pantia:cancel_changed で止め、今の額を detail で返す。別のタブで同じ箱の注文を取り消したあとの古い確認のまま、
    見せていない額を完了した注文の売上から引かないため。
    shipping・anonymous は同じ箱の注文へ移す送料・代理配送料、seller_charge は取引中の注文へ移す出品者の負担、clawed は完了した
    注文の売上から引く額、waived は運営がかぶる額、refund は返金の額（DB の box_fee_give の戻り値と、取り消したあとの total） */
export type ShownOrder = { id: string; order_no: number };
export type ShownMove = ShownOrder & { amount: number };
export type CancelShown = {
  shipping: number;
  anonymous: number;
  seller_charge: number;
  clawed: number;
  waived: number;
  refund: number;
  /** 送料・代理配送料の移す先（移さないときは null） */
  to: ShownOrder | null;
  /** 出品者の負担を受ける取引中の注文と、売上から引く完了した注文（注文ごと。合計だけでは移す先が変わっても気づけない。5回目の再点検 P2） */
  charges: ShownMove[];
  claws: ShownMove[];
};
const CANCEL_SHOWN_KEYS = ["shipping", "anonymous", "seller_charge", "clawed", "waived", "refund"] as const;
const shownMove = (c: ChargeMove): ShownMove => ({ id: c.to.id, order_no: c.to.orderNo, amount: c.amount });

export function cancelShownOf(move: BoxFeeMove | null, total: number): CancelShown {
  if (!move) return { shipping: 0, anonymous: 0, seller_charge: 0, clawed: 0, waived: 0, refund: total, to: null, charges: [], claws: [] };
  return {
    shipping: move.shipping,
    anonymous: move.anonymous,
    seller_charge: move.charges.reduce((sum, c) => sum + c.amount, 0),
    clawed: move.clawed,
    waived: move.waived,
    refund: total - move.shipping - move.anonymous,
    to: move.to && (move.shipping > 0 || move.anonymous > 0) ? { id: move.to.id, order_no: move.to.orderNo } : null,
    charges: move.charges.map(shownMove),
    claws: move.claws.map(shownMove),
  };
}

const isCount = (n: unknown): n is number => typeof n === "number" && Number.isInteger(n) && n >= 0 && n <= 100_000_000;
const isId = (v: unknown): v is string => typeof v === "string" && v.length > 0 && v.length <= 64;
function shownOrderOf(v: unknown): ShownOrder | null {
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const o = v as Record<string, unknown>;
  return isId(o.id) && isCount(o.order_no) ? { id: o.id, order_no: o.order_no } : null;
}
function shownMovesOf(v: unknown): ShownMove[] | null {
  if (!Array.isArray(v) || v.length > 100) return null;
  const out: ShownMove[] = [];
  for (const x of v) {
    const o = shownOrderOf(x);
    const amount = (x as Record<string, unknown>).amount;
    if (!o || !isCount(amount) || amount <= 0) return null;
    out.push({ ...o, amount });
  }
  return out;
}

/** 画面から来た物・DB の detail を CancelShown として読む（0 以上の整数が6つ・移す先・注文ごとの額。違えば null） */
export function parseCancelShown(v: unknown): CancelShown | null {
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const o = v as Record<string, unknown>;
  const out: CancelShown = { shipping: 0, anonymous: 0, seller_charge: 0, clawed: 0, waived: 0, refund: 0, to: null, charges: [], claws: [] };
  for (const k of CANCEL_SHOWN_KEYS) {
    const n = o[k];
    if (!isCount(n)) return null;
    out[k] = n;
  }
  if (o.to !== null && o.to !== undefined) {
    const to = shownOrderOf(o.to);
    if (!to) return null;
    out.to = to;
  }
  const charges = shownMovesOf(o.charges ?? []);
  const claws = shownMovesOf(o.claws ?? []);
  if (!charges || !claws) return null;
  out.charges = charges;
  out.claws = claws;
  return out;
}

/** 取り消しで動く額が変わったときの一言（DB が返した今の額から。確認の一言 boxFeeMoveText と同じ言い方。入金額の見込みは出さない） */
export function cancelShownText(s: CancelShown): string {
  const what = [s.shipping > 0 ? `送料 ${yen(s.shipping)}` : "", s.anonymous > 0 ? `${PROXY_FEE_NAME} ${yen(s.anonymous)}` : ""]
    .filter(Boolean)
    .join("・");
  return [
    what && s.to ? `${what} は同じ箱の注文 ${orderNo(s.to.order_no)} へ移し、返金は ${yen(s.refund)} です` : `返金は ${yen(s.refund)} です`,
    ...s.charges.map((c) => `出品者の負担（${PROXY_NAME}の費用）${yen(c.amount)} は注文 ${orderNo(c.order_no)} に移ります`),
    ...s.claws.map((c) => `出品者の負担 ${yen(c.amount)} は、同じ箱の完了した注文 ${orderNo(c.order_no)} の売上から差し引きます`),
    s.waived > 0 ? `出品者の負担のうち ${yen(s.waived)} は運営が負担します` : "",
  ]
    .filter(Boolean)
    .join("。");
}

/** 管理の取り消しの確認の文（支払い済みの注文）。note は boxFeeMoveText か cancelShownText の一言。無ければ全額を返金する */
export function adminCancelBody(note: string | null, total: number): string {
  return note
    ? `元に戻せません。購入者に返金し、出品者の売上から取り消します。${note}。出品者・購入者に通知が届きます。`
    : `元に戻せません。支払い済みの ${yen(total)} を購入者に返金し、出品者の売上から取り消します。出品者・購入者に通知が届きます。`;
}

/** 取り消しの確認の一言（移る料金と、実際の返金の額。出品者の負担の移り先・台帳から引く額も）。refund は移したあとの返金の額 */
export function boxFeeMoveText(move: BoxFeeMove, refund: number): string {
  const what = [
    move.shipping > 0 ? `送料 ${yen(move.shipping)}` : "",
    move.anonymous > 0 ? `${PROXY_FEE_NAME} ${yen(move.anonymous)}` : "",
  ]
    .filter(Boolean)
    .join("・");
  const parts = [
    what && move.to ? `${what} は同じ箱の注文 ${orderNo(move.to.orderNo)} へ移し、返金は ${yen(refund)} です` : `返金は ${yen(refund)} です`,
    ...move.charges.map(
      (c) => `出品者の負担（${PROXY_NAME}の費用）${yen(c.amount)} は注文 ${orderNo(c.to.orderNo)} に移り、その注文の入金額は ${yen(c.netAfter)} になります`,
    ),
    ...move.claws.map((c) => `出品者の負担 ${yen(c.amount)} は、同じ箱の完了した注文 ${orderNo(c.to.orderNo)} の売上から差し引きます`),
    move.waived > 0 ? `出品者の負担のうち ${yen(move.waived)} は運営が負担します` : "",
  ];
  return parts.filter(Boolean).join("。");
}
