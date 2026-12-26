/* カテゴリ「画像・動画」（media）の決まり（先方の声 ㊴〜㊷。DB は 0042）。
   送る物が無いので、着用日数・素材などの欄・代理配送・送料が無く、取引のメッセージで渡す。
   画面・保存・購入手続きは、必ずここの isMedia で見分ける。node:test から読めるよう、import を持たない。 */

export const MEDIA_CATEGORY = "media";

export function isMedia(category: string | null | undefined): boolean {
  return category === MEDIA_CATEGORY;
}

/** 商品ページ・購入手続き・注文で出す、渡し方 */
export const MEDIA_DELIVERY = "取引のメッセージでお渡し";
export const MEDIA_DELIVERY_NOTE = "お支払いの確認後に、出品者が取引のメッセージでお渡しします。配送はないため、送料と代理配送はありません。";

/** 取引のメッセージは画像（1通4枚）だけで、動画のファイルは送れない。出品者が売ってから困らないように、出品の画面で知らせる */
export const MEDIA_VIDEO_NOTE = "取引のメッセージで送れるのは画像です（1通に4枚まで）。動画のファイルはまだ送れないため、今は画像の商品を出品してください。";

/** 商品写真の注意（㊶。文は先方の説明画像 2026-12-27 のまま）。写真はカテゴリより先に選ぶので、どのカテゴリでも出す */
export const PHOTO_MASK_TITLE = "商品写真への無修正画像のアップロードは禁止です。";
export const PHOTO_MASK_TEXT = "性器等には、アイコン・モザイク・ぼかし等で必ず修正を入れてください。";
/** カテゴリ「画像・動画」のときだけ、注意に足す文 */
export const MEDIA_MASK_NOTES = [
  "出品画像に乳首や女性器の露出があるときは、アイコン（スタンプ）やモザイクで完全に隠してから載せてください。",
  "薄いぼかしや、小さすぎるアイコンで一部が見えている画像も載せられません。",
] as const;

/** 物の発送にだけ関わる出品の欄（DB の trigger listings_media と同じ列） */
type GoodsFields = {
  category: string | null;
  worn_days: number | null;
  max_worn_days: number | null;
  material: string | null;
  color: string | null;
  size: string | null;
  opt_photo: boolean;
  opt_letter: boolean;
  opt_ziplock: boolean;
  opt_card: boolean;
  opt_video: boolean;
  opt_extend: boolean;
  same_day: boolean;
  anonymous_only: boolean;
};

/** 画像・動画の出品から、物の発送にだけ関わる欄を落とす。ほかのカテゴリはそのまま返す */
export function withoutGoods<T extends GoodsFields>(d: T): T {
  if (!isMedia(d.category)) return d;
  return {
    ...d,
    worn_days: null,
    max_worn_days: null,
    material: null,
    color: null,
    size: null,
    opt_photo: false,
    opt_letter: false,
    opt_ziplock: false,
    opt_card: false,
    opt_video: false,
    opt_extend: false,
    same_day: false,
    anonymous_only: false,
  };
}
