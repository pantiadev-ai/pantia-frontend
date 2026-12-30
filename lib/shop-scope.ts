/* 店舗の画面（/mypage/items・/mypage/tweets・/mypage/sales・/orders など）で、全キャストの分をまとめて読むときの範囲。
   ?cast= は、自分の店のキャスト（shop_casts_list）か own（店舗のアカウント自身の分）だけを受け、ほかは「すべて」にする。
   読める範囲そのものは RLS（acting_ids）が決める。ここは「だれの行を出すか」だけ。 */
import "server-only";
import type { CastSwitchItem } from "@/components/shop/CastSwitch";
import type { Viewer } from "@/lib/auth";
import { displayName } from "@/lib/format";
import { getMyShop, readShopCasts, type MyShop, type ShopCast } from "@/lib/shop";
import { CAST_OWN, pickCast } from "@/lib/shop-labels";
import { avatarImage } from "@/lib/storage";

export type CastFace = { id: string; name: string; icon: string | null };

export function castFace(c: Pick<ShopCast, "id" | "nickname" | "avatarPath">): CastFace {
  return { id: c.id, name: displayName(c.nickname), icon: avatarImage(c.avatarPath) };
}

export type ShopScope = {
  shop: MyShop;
  /** 店のキャスト（停止中・退会も含む） */
  casts: ShopCast[];
  /** 今の絞り: ""（すべて）・CAST_OWN（店舗）・キャストの id */
  pick: string;
  /** 絞っているキャスト（すべて・店舗なら null） */
  cast: ShopCast | null;
  /** 行を読む出品者の id（すべて＝店舗とキャスト全員） */
  sellerIds: string[];
  /** 行の出品者の印（店舗自身の行は id が viewer.id で、名前は「店舗」） */
  faceOf: (sellerId: string | null | undefined) => CastFace;
};

/** 使える店舗なら範囲を返す。店舗でない人・申込み中などは null（今までどおり本人の分だけ） */
export async function getShopScope(viewer: Pick<Viewer, "id" | "role">, param: unknown): Promise<ShopScope | null> {
  if (viewer.role !== "seller") return null;
  const shop = await getMyShop();
  if (!shop?.ok) return null;
  const casts = await readShopCasts();
  // 0人と取り違えて店舗自身の分だけを出さない（エラーの画面で読み直してもらう）
  if (!casts) throw new Error("店舗のキャストを読めませんでした");
  const pick = pickCast(param, casts.map((c) => c.id));
  const byId = new Map(casts.map((c) => [c.id, castFace(c)]));
  return {
    shop,
    casts,
    pick,
    cast: casts.find((c) => c.id === pick) ?? null,
    sellerIds: pick === "" ? [viewer.id, ...casts.map((c) => c.id)] : [pick === CAST_OWN ? viewer.id : pick],
    faceOf: (id) =>
      id === viewer.id ? { id: viewer.id, name: "店舗", icon: null } : (byId.get(id ?? "") ?? { id: id ?? "", name: "キャスト", icon: null }),
  };
}

/** 切り替えの札。「店舗」は、店舗のアカウント自身の行があるとき（店舗になる前の出品など）だけ出す */
export function castSwitchItems(scope: Pick<ShopScope, "casts" | "pick">, hrefOf: (pick: string) => string, hasOwn: boolean): CastSwitchItem[] {
  const own = hasOwn || scope.pick === CAST_OWN ? [{ key: CAST_OWN, name: "店舗", icon: null, href: hrefOf(CAST_OWN) }] : [];
  return [
    { key: "", name: "すべて", icon: null, href: hrefOf("") },
    ...own,
    ...scope.casts.map((c) => ({ key: c.id, name: castFace(c).name, icon: castFace(c).icon, href: hrefOf(c.id) })),
  ];
}

/** 操作できる（利用中の）キャスト。出品・つぶやきの選ぶ欄に出す */
export function activeCasts(scope: Pick<ShopScope, "casts">): ShopCast[] {
  return scope.casts.filter((c) => c.status === "active");
}
