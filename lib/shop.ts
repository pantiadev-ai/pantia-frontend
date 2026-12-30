/* 店舗プラン（0037）のサーバーの部品。
   ・自分の店（my_shop）と、キャラの一覧（shop_casts_list）を読む
   ・actingSeller: 「本人として」か「店舗がキャラとして」かを決める。actAs（キャラの id）が来たら、
     ログイン中の人の権限で shop_cast_profile を呼び、承認済みの自分の店のキャラかを DB に確かめる（RLS・関数でも二重に止まる）。
     管理者なら、運営のキャラ（0043。lib/operated-character.ts）も同じ道で扱う
   なりすまし（キャラとしてログインし直す）はしない。書き込みはログイン中の店舗の権限で行い、DB の acting_ids が通す。 */
import "server-only";
import { cache } from "react";
import { ActionError, assertKyc, type Viewer } from "@/lib/auth";
import { displayName } from "@/lib/format";
import { getOperatedCharacter } from "@/lib/operated-character";
import { isUuid } from "@/lib/search";
import { avatarImage } from "@/lib/storage";
import { createClient } from "@/lib/supabase/server";
import type { ShopStatus } from "@/lib/shop-rules";

export type MyShop = {
  status: ShopStatus;
  name: string;
  repName: string;
  address: string;
  phone: string;
  email: string;
  payeeName: string;
  castLimit: number;
  castCount: number;
  reviewNote: string | null;
  createdVia: "apply" | "admin";
  /** 店が使える状態か（承認済み・is_shop・利用中。DB の shop_ok）。店舗の画面と操作はこれで分ける */
  ok: boolean;
  appliedAt: string;
  decidedAt: string | null;
  legal: {
    legal_price: string;
    legal_shipping: string;
    legal_payment: string;
    legal_delivery: string;
    legal_returns: string;
    legal_phone_public: boolean;
  };
};

/** ログイン中の人の店（申し込んでいなければ null）。1回の表示の中では1回だけ読む */
export const getMyShop = cache(async (): Promise<MyShop | null> => {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("my_shop");
  if (error) {
    console.error("[shop] my_shop", error.code);
    return null;
  }
  const r = (Array.isArray(data) ? data[0] : data) as Record<string, unknown> | undefined;
  if (!r) return null;
  return {
    status: r.status as ShopStatus,
    name: String(r.name ?? ""),
    repName: String(r.rep_name ?? ""),
    address: String(r.address ?? ""),
    phone: String(r.phone ?? ""),
    email: String(r.email ?? ""),
    payeeName: String(r.payee_name ?? ""),
    castLimit: Number(r.cast_limit ?? 0),
    castCount: Number(r.cast_count ?? 0),
    reviewNote: (r.review_note as string | null) ?? null,
    createdVia: r.created_via === "admin" ? "admin" : "apply",
    ok: r.shop_ok === true,
    appliedAt: String(r.applied_at ?? ""),
    decidedAt: (r.decided_at as string | null) ?? null,
    legal: {
      legal_price: String(r.legal_price ?? ""),
      legal_shipping: String(r.legal_shipping ?? ""),
      legal_payment: String(r.legal_payment ?? ""),
      legal_delivery: String(r.legal_delivery ?? ""),
      legal_returns: String(r.legal_returns ?? ""),
      legal_phone_public: r.legal_phone_public === true,
    },
  };
});

export type ShopCast = {
  id: string;
  nickname: string;
  avatarPath: string | null;
  status: string;
  kycStatus: string;
  checkedOn: string;
  checkMethod: string;
  createdAt: string;
  listingCount: number;
  publishedCount: number;
};

/** 自分の店のキャスト（承認済みの店だけ。ほかは空）。読めなかったら空にする（名前や絞る欄に使う所） */
export const getShopCasts = cache(async (): Promise<ShopCast[]> => (await readShopCasts()) ?? []);

/** 同じ一覧。読めなかったときは null（「0人」と取り違えると、キャストの注文や売上が黙って消える所で使う） */
export const readShopCasts = cache(async (): Promise<ShopCast[] | null> => {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("shop_casts_list");
  if (error) {
    console.error("[shop] shop_casts_list", error.code);
    return null;
  }
  return ((data ?? []) as Record<string, unknown>[]).map((r) => ({
    id: String(r.id),
    nickname: String(r.nickname ?? ""),
    avatarPath: (r.avatar_path as string | null) ?? null,
    status: String(r.status ?? ""),
    kycStatus: String(r.kyc_status ?? ""),
    checkedOn: String(r.checked_on ?? ""),
    checkMethod: String(r.check_method ?? ""),
    createdAt: String(r.created_at ?? ""),
    listingCount: Number(r.listing_count ?? 0),
    publishedCount: Number(r.published_count ?? 0),
  }));
});

export type CastProfile = {
  id: string;
  nickname: string;
  bio: string;
  avatar_path: string | null;
  cover_path: string | null;
  photo_paths: string[];
  age: number | null;
  occupation: string | null;
  height_cm: number | null;
  body_type: string | null;
  ship_estimate: string | null;
  supported_options: string[];
  ng_note: string;
  accept_messages: boolean;
  status: string;
  kyc_status: string;
};

/** 自分の店のキャラのプロフィール（自分の店のキャラでなければ null） */
export const getCastProfile = cache(async (castId: string): Promise<CastProfile | null> => {
  if (!isUuid(castId)) return null;
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("shop_cast_profile", { p_cast: castId });
  if (error) {
    console.error("[shop] shop_cast_profile", error.code);
    return null;
  }
  const r = (Array.isArray(data) ? data[0] : data) as CastProfile | undefined;
  return r ?? null;
});

export type Acting = {
  /** 書き込む行の出品者（本人か、店のキャラ） */
  sellerId: string;
  /** 店舗がキャラとして操作しているか */
  viaShop: boolean;
  /** 管理者が運営のキャラとして操作しているか（店のキャストは入らない） */
  viaAdmin: boolean;
  /** 管理者のキャラのときの、手数料の率の種類（profiles.is_shop）。ほかは false */
  characterIsShop: boolean;
  /** その出品者の本人確認（キャラは店舗の確認の記録）が済んでいるか */
  kycOk: boolean;
};

/** 「本人として」か「店舗がキャラとして」か。actAs が空なら本人。キャラの id なら、承認済みの自分の店のキャラかを DB に確かめる */
export async function actingSeller(v: Viewer, actAs: unknown): Promise<Acting> {
  if (actAs === undefined || actAs === null || actAs === "") {
    return { sellerId: v.id, viaShop: false, viaAdmin: false, characterIsShop: false, kycOk: v.kycStatus === "approved" };
  }
  if (typeof actAs !== "string" || !isUuid(actAs) || actAs === v.id) {
    throw new ActionError("キャストが見つかりません。画面を読み込み直してください。");
  }
  // 管理者は運営のキャラだけを見る（管理者は店舗になれない。DB の admin_approve_shop）
  if (v.isAdmin) {
    const ch = await getOperatedCharacter(actAs);
    if (!ch) throw new ActionError("このキャラは操作できません。二段階認証が切れたか、キャラが停止中です。画面を読み込み直してください。");
    return { sellerId: ch.id, viaShop: false, viaAdmin: true, characterIsShop: ch.is_shop, kycOk: ch.kyc_status === "approved" };
  }
  const cast = await getCastProfile(actAs);
  if (!cast || cast.status !== "active") {
    throw new ActionError("このキャストは操作できません。店舗の承認の状態を確かめ、画面を読み込み直してください。");
  }
  return { sellerId: cast.id, viaShop: true, viaAdmin: false, characterIsShop: false, kycOk: cast.kyc_status === "approved" };
}

/** 公開・投稿の前の本人確認。本人は今までどおり assertKyc、キャラは店舗の確認の記録（KYC が approved） */
export function assertActingKyc(v: Viewer, who: Acting): void {
  if (!who.viaShop && !who.viaAdmin) {
    assertKyc(v);
    return;
  }
  if (!who.kycOk && who.viaAdmin) throw new ActionError("このキャラは、本人確認が済みになっていません。ユーザーの詳細で確かめてください。");
  if (!who.kycOk) throw new ActionError("このキャストは、店舗の確認（18歳以上・本人）の記録が済んでいません。");
}

/** ログイン中の人が「その人として」扱える出品者の id（本人＋承認済みの自分の店のキャラ。DB の own_ids。0043）。
    管理者の運営のキャラは入れない（自分の注文・お知らせの一覧に混ぜない）。注文・会話を1件開くときは getOperableIds。
    読めなければ本人だけ（店のキャラの注文は出さない＝見せすぎない側に倒す） */
export const getActingIds = cache(async (viewerId: string): Promise<ReadonlySet<string>> => {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("own_ids");
  if (error) console.error("[shop] own_ids", error.code);
  return idSet(viewerId, data);
});

/** 注文・会話を1件開くときに「その人として」扱える出品者の id（getActingIds ＋ 管理者なら運営のキャラ。DB の acting_ids） */
export const getOperableIds = cache(async (viewerId: string): Promise<ReadonlySet<string>> => {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("acting_ids");
  if (error) console.error("[shop] acting_ids", error.code);
  return idSet(viewerId, data);
});

function idSet(viewerId: string, data: unknown): ReadonlySet<string> {
  const ids = new Set<string>([viewerId]);
  for (const id of Array.isArray(data) ? data : []) if (typeof id === "string" && isUuid(id)) ids.add(id);
  return ids;
}

/** お知らせの持ち主として扱う id（本人と、店舗なら店のキャラ。DB の notifications の RLS と同じ範囲）。
    店舗は出品者なので、購入者は問い合わせずに本人だけ */
export async function noticeOwnerIds(v: Pick<Viewer, "id" | "role">): Promise<string[]> {
  return v.role === "seller" ? [...(await getActingIds(v.id))] : [v.id];
}

/** 会話の一覧の「キャラで絞る」に出す店のキャラ（店舗のときだけ。会話の無いキャラも出す。出品者でなければ問い合わせない） */
export async function threadListCasts(v: Pick<Viewer, "role">): Promise<{ id: string; name: string; icon: string | null }[]> {
  if (v.role !== "seller") return [];
  return (await getShopCasts()).map((c) => ({ id: c.id, name: displayName(c.nickname), icon: avatarImage(c.avatarPath) }));
}

export type ShopSale = {
  castId: string;
  nickname: string;
  avatarPath: string | null;
  /** 台帳の残高（取引が完了した売上の残り。まだ店へまとめていない分） */
  balance: number;
  salesMonth: number;
  netMonth: number;
  countMonth: number;
  salesTotal: number;
  netTotal: number;
  countTotal: number;
  /** 対応中（支払い済み・準備中）の注文 */
  openOrders: number;
};

/** キャラ別の売上と残高（承認済みの店だけ。ほかは null。DB の shop_sales。0040） */
export const getShopSales = cache(async (): Promise<ShopSale[] | null> => {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("shop_sales");
  if (error) {
    console.error("[shop] shop_sales", error.code);
    return null;
  }
  return (data ?? []).map((r) => ({
    castId: r.cast_id,
    nickname: r.nickname ?? "",
    avatarPath: r.avatar_path ?? null,
    balance: Number(r.balance ?? 0),
    salesMonth: Number(r.sales_month ?? 0),
    netMonth: Number(r.net_month ?? 0),
    countMonth: Number(r.count_month ?? 0),
    salesTotal: Number(r.sales_total ?? 0),
    netTotal: Number(r.net_total ?? 0),
    countTotal: Number(r.count_total ?? 0),
    openOrders: Number(r.open_orders ?? 0),
  }));
});
