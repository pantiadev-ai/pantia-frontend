/* 購入の手続き（lib/actions/checkout.ts の placeOrder）の入力を確かめる。
   ・郵便番号は、設定の画面のお届け先と同じ決まり（components/account/options.ts の normalizePostal）。全角の数字・ハイフンも半角にそろえてから確かめる。
   ・電話番号は、全角を半角にしてから数字だけを残す（前の決まりで通っていた「090.1234.5678」のような書き方も、そのまま通す）。
   ・誤りの文は、最初に違う欄を画面の欄の名前で名指しする（「お届け先を確かめてください」だけだと、どこを直すか分からない）。
   ・受け取り方は「自宅など（home）」と「郵便局留め（post_office）」。書かなければ home（今までの画面と同じ）。
     郵便局留めは、受取郵便局名・局の郵便番号と住所・受取人の氏名が必須、電話番号は任意。レターパックライトだけ選べる。
     DB の create_checkout も同じ決まりで確かめる（supabase/migrations/20261220000030・20261221000035）。
   ・配送方法（ships）は買う物ごとに必須。レターパックプラスは選べない（0035）。値段は DB が配送方法から決める。
   ・画面に出した箱の送料（shipFees）も買う物ごとに必須。DB は自分の額と違えば pantia:ship_fee_changed で止める
     （画面の額と決済の額をずらさない。代理配送＋ライトは2枚分。0035）。
   ・画面に出した箱の区分（proxies。"none" 直接配送・"buyer" 購入者の負担の代理配送・"seller" 出品者の負担の代理配送）も買う物ごとに
     必須、画面に出したお支払い合計（shownTotal）も必須。DB は自分で決め直した区分・合計と違えば pantia:ship_changed・
     pantia:total_changed で止める（出品者が「代理配送で送る」を替えたあとに、代理配送が外れて住所が出品者に見える・
     箱が分かれて画面より高くなる、を止める。0035）。
     クール便は箱にクール便の商品があるときだけ・クール便は代理配送にできない、は DB の create_checkout が確かめる
     （ここでは箱の中身を知らない。画面は lib/shipping.ts の shipMethodsFor で絞った物だけ出す）。
   ・画像・動画（区分 "media"。0042）は配送が無い。その物には配送方法と送料を付けない（付いていれば断る）。買う物が画像・動画だけなら
     お届け先も要らない（受けても使わない）。本当に画像・動画かは DB が確かめ、違えば pantia:ship_changed で止める。
   ・サーバーの部品を読まない形にしてある（tests/unit から直に試すため）。 */
import { z } from "zod";
import { normalizePostal, toHalfWidth } from "../components/account/options.ts";
import { isUuid } from "./search.ts";
import { normalizePostOffice, POST_OFFICE_SHIPS, SHIP_VALUES } from "./shipping.ts";

/** 電話番号を数字だけにする（DB はハイフン無しの 0 から始まる10〜11桁）。形が違えば null */
function checkoutPhone(s: string): string | null {
  const d = toHalfWidth(s).replace(/[^0-9]/g, "");
  return /^0\d{9,10}$/.test(d) ? d : null;
}

/** 郵便局留めの電話番号（任意）。空なら ""、入れたら checkoutPhone と同じ決まり */
function optionalPhone(s: string): string | null {
  return toHalfWidth(s).replace(/[\s\-]/g, "") === "" ? "" : checkoutPhone(s);
}

/** 形をそろえる関数を通して、通らなければその欄の誤りにする */
function normalized(fn: (s: string) => string | null, max: number) {
  return z
    .string()
    .max(max)
    .refine((s) => fn(s) !== null)
    .transform((s) => fn(s) ?? "");
}

// 並びは画面の欄の順（違う欄が2つ以上あれば、上の欄の文を出す）
const Home = z
  .object({
    delivery: z.literal("home").default("home"),
    name: z.string().trim().min(1).max(30),
    postal: normalized(normalizePostal, 20),
    prefecture: z.string().trim().min(2).max(4),
    address1: z.string().trim().min(1).max(100),
    address2: z.string().trim().max(100).default(""),
    phone: normalized(checkoutPhone, 30),
  })
  .strict()
  .transform((a) => ({ ...a, postOffice: "" }));

const PostOffice = z
  .object({
    delivery: z.literal("post_office"),
    postOffice: normalized(normalizePostOffice, 40),
    postal: normalized(normalizePostal, 20),
    prefecture: z.string().trim().min(2).max(4),
    address1: z.string().trim().min(1).max(100),
    address2: z.string().trim().max(100).default(""),
    name: z.string().trim().min(1).max(30),
    phone: normalized(optionalPhone, 30).default(""),
  })
  .strict();

// 受け取り方を書かないお届け先は home（前の画面・試験の下ごしらえと同じ形）
const Address = z.preprocess(
  (v) => (v && typeof v === "object" && !Array.isArray(v) && !("delivery" in v) ? { ...v, delivery: "home" } : v),
  z.discriminatedUnion("delivery", [Home, PostOffice]),
);

const SHIP_MESSAGE = "配送方法を選んでください。";
const RELOAD_MESSAGE = "画面を読み込み直して、配送の内容と金額を確かめてから注文してください。";
const POST_OFFICE_ONLY = "郵便局留めで選べるのは、レターパックライトだけです。";

const PlaceInput = z
  .object({
    listingIds: z.array(z.string().refine(isUuid)).min(1).max(10),
    method: z.enum(["card", "bank", "paypay", "transfer", "mock"]),
    // お届け先が先（画面の上の欄の誤りを先に出す）。配送方法は買う物ごと（出品 id → 配送方法）。
    // 画面は箱（同じ出品者・匿名配送か）ごとに1つ選ばせ、箱の物に同じ値を入れて送る。未選択なら "" が来る
    // 画像・動画だけの購入では付けない（下の superRefine が、物があるときだけ必須にする）
    address: Address.optional(),
    ships: z.record(z.string().refine(isUuid), z.string().pipe(z.enum(SHIP_VALUES))),
    // 画面に出した箱の送料（出品 id → 額。同じ箱の物は同じ額）
    shipFees: z.record(z.string().refine(isUuid), z.number().int().min(0).max(100000)),
    // 画面に出した箱の区分（出品 id → 区分。同じ箱の物は同じ値）と、お支払い合計
    proxies: z.record(z.string().refine(isUuid), z.enum(["none", "buyer", "seller", "media"])),
    shownTotal: z.number().int().min(0).max(10_000_000),
    saveAddress: z.boolean().optional(),
  })
  .strict()
  .superRefine((v, ctx) => {
    const goods = v.listingIds.filter((id) => v.proxies[id] !== "media");
    // 送る物があればお届け先が要る
    if (goods.length > 0 && !v.address) {
      ctx.addIssue({ code: "custom", path: ["address"], message: "" });
    }
    // 送る物の全部に配送方法がある。画像・動画には付けない
    if (
      goods.some((id) => !v.ships[id] || v.shipFees[id] === undefined) ||
      v.listingIds.some((id) => v.proxies[id] === "media" && (v.ships[id] !== undefined || v.shipFees[id] !== undefined))
    ) {
      ctx.addIssue({ code: "custom", path: ["ships"], message: SHIP_MESSAGE });
    }
    // 買う物の全部に、画面に出した箱の区分がある
    if (v.listingIds.some((id) => !v.proxies[id])) {
      ctx.addIssue({ code: "custom", path: ["proxies"], message: RELOAD_MESSAGE });
    }
    // 買わない物の配送方法は混ぜない
    if ([...Object.keys(v.ships), ...Object.keys(v.shipFees), ...Object.keys(v.proxies)].some((id) => !v.listingIds.includes(id))) {
      ctx.addIssue({ code: "custom", path: ["listingIds"], message: "" });
    }
  });

export type PlaceOrderInput = z.input<typeof PlaceInput>;
export type PlaceOrderData = z.output<typeof PlaceInput>;

const FIELD_MESSAGES: Record<string, string> = {
  name: "お名前を入れてください（30字まで）。",
  postal: "郵便番号は7桁の数字で入れてください。",
  prefecture: "都道府県を選んでください。",
  address1: "市区町村・番地を入れてください（100字まで）。",
  address2: "建物名・部屋番号は100字までで入れてください。",
  phone: "電話番号は 0 から始まる10〜11桁で入れてください。",
};

// 郵便局留めの欄（画面の欄の名前）
const POST_OFFICE_MESSAGES: Record<string, string> = {
  postOffice: "受取郵便局名は「〇〇郵便局」の形で入れてください（30字まで）。",
  postal: "郵便局の郵便番号は7桁の数字で入れてください。",
  prefecture: "郵便局の都道府県を選んでください。",
  address1: "郵便局の住所（市区町村・番地）を入れてください（100字まで）。",
  address2: "郵便局の住所（建物名）は100字までで入れてください。",
  name: "受取人の氏名（フルネーム）を入れてください（30字まで）。",
  phone: "電話番号は 0 から始まる10〜11桁で入れてください（任意）。",
};

function messageOf(path: readonly PropertyKey[] | undefined, postOffice: boolean): string {
  const [top, field] = path ?? [];
  if (top === "ships" || top === "shipFees") return SHIP_MESSAGE;
  if (top === "proxies" || top === "shownTotal") return RELOAD_MESSAGE;
  if (top !== "address") return "カートの中身と支払い方法を確かめてください。";
  const messages = postOffice ? POST_OFFICE_MESSAGES : FIELD_MESSAGES;
  return (typeof field === "string" && messages[field]) || "お届け先を確かめてください。";
}

/** 郵便局留めのお届け先か（誤りの文を、郵便局留めの欄の名前にするため） */
function isPostOffice(input: unknown): boolean {
  if (!input || typeof input !== "object") return false;
  const address = (input as Record<string, unknown>).address;
  return !!address && typeof address === "object" && (address as Record<string, unknown>).delivery === "post_office";
}

/** 通れば形をそろえた値、通らなければ画面に出す一言 */
export function parsePlaceInput(input: unknown): { ok: true; data: PlaceOrderData } | { ok: false; message: string } {
  const parsed = PlaceInput.safeParse(input);
  if (!parsed.success) return { ok: false, message: messageOf(parsed.error.issues[0]?.path, isPostOffice(input)) };
  // 郵便局留めはレターパックだけ（DB も pantia:bad_ship で止める）
  if (
    parsed.data.address?.delivery === "post_office" &&
    Object.values(parsed.data.ships).some((ship) => !POST_OFFICE_SHIPS.includes(ship))
  ) {
    return { ok: false, message: POST_OFFICE_ONLY };
  }
  return { ok: true, data: parsed.data };
}

/** カートの配送の選び直し（rechooseCartProxy）の値。真偽の値だけを受け、ほかは null（4回目の再点検 P2。
    文字の "false" を代理配送に、null や無しを直接配送にして、選び直しの求めを黙って外さない） */
export function cartProxyChoice(v: unknown): boolean | null {
  const r = z.boolean().safeParse(v);
  return r.success ? r.data : null;
}
