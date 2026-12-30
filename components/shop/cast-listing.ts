/* 店舗がキャストとして出品するときの、出品のフォームのはじめの値（/shop/casts/<id>/listings/…）。
   作りは app/listings/new と app/listings/[id]/edit と同じ（フォームの形が替わったら、ここも合わせる。型で気づける）。 */
import "server-only";
import type { ListingFormValues } from "@/components/listings/ListingForm";
import { CATEGORIES, COLORS, MATERIALS, SHIP_ESTIMATES, SIZES } from "@/lib/labels";
import { toPaidOptions } from "@/lib/paid-options";
import { listingImage } from "@/lib/storage";

export const CAST_LISTING_COLUMNS =
  "id, status, title, description, category, worn_days, material, color, size, price, stock_mode, opt_photo, opt_letter, opt_ziplock, opt_card, opt_video, opt_extend, max_worn_days, request_only, same_day, anonymous_ok, anonymous_only, pre_message_ok, followers_only, ship_estimate, ng_note, paid_options, image_paths";

function pick<T extends string>(list: readonly { value: T }[], v: string | null): T | null {
  return list.find((x) => x.value === v)?.value ?? null;
}

/** 新しく出品するときの値。発送目安は、キャストのプロフィールの設定に合わせる。代理配送は「購入者の希望に合わせる」から（app/listings/new と同じ） */
export function newCastListing(cast: { ship_estimate: string | null; supported_options: string[] | null }): ListingFormValues {
  const ship = pick(SHIP_ESTIMATES, cast.ship_estimate) ?? "same_next";
  return {
    title: "",
    description: "",
    category: null,
    worn_days: null,
    material: null,
    color: null,
    size: null,
    price: null,
    stock_mode: "single",
    opt_photo: true,
    opt_letter: true,
    opt_ziplock: false,
    opt_card: false,
    opt_video: false,
    opt_extend: false,
    max_worn_days: null,
    request_only: false,
    same_day: ship === "same_next",
    anonymous_ok: (cast.supported_options ?? []).includes("anonymous"),
    anonymous_only: false,
    pre_message_ok: true,
    followers_only: false,
    ship_estimate: ship,
    ng_note: "",
    paid_options: [],
  };
}

type Row = Record<string, unknown> & { image_paths: string[] | null };

/** 今の出品の値（CAST_LISTING_COLUMNS で読んだ行） */
export function castListingValues(l: Row): { values: ListingFormValues; images: { path: string; url: string }[] } {
  const s = (k: string) => (l[k] as string | null) ?? null;
  const b = (k: string) => l[k] === true;
  const n = (k: string) => (typeof l[k] === "number" ? (l[k] as number) : null);
  const values: ListingFormValues = {
    title: s("title") ?? "",
    description: s("description") ?? "",
    category: pick(CATEGORIES, s("category")),
    worn_days: n("worn_days"),
    material: pick(MATERIALS, s("material")),
    color: pick(COLORS, s("color")),
    size: pick(SIZES, s("size")),
    price: n("price"),
    stock_mode: l.stock_mode === "multiple" ? "multiple" : "single",
    opt_photo: b("opt_photo"),
    opt_letter: b("opt_letter"),
    opt_ziplock: b("opt_ziplock"),
    opt_card: b("opt_card"),
    opt_video: b("opt_video"),
    opt_extend: b("opt_extend"),
    max_worn_days: n("max_worn_days"),
    request_only: b("request_only"),
    same_day: b("same_day"),
    // 前の印（読まない）。DB の値をそのまま書き戻す
    anonymous_ok: b("anonymous_ok"),
    anonymous_only: b("anonymous_only"),
    pre_message_ok: b("pre_message_ok"),
    followers_only: b("followers_only"),
    ship_estimate: pick(SHIP_ESTIMATES, s("ship_estimate")) ?? "same_next",
    ng_note: s("ng_note") ?? "",
    paid_options: toPaidOptions(l.paid_options as Parameters<typeof toPaidOptions>[0]),
  };
  const images = (l.image_paths ?? []).flatMap((path) => {
    const url = listingImage(path);
    return url ? [{ path, url }] : [];
  });
  return { values, images };
}
