/* 出品者のページの頭の写真（カバー、無ければアイコン）の試験の部品。
   2026-12-20 先方「女の子のTOP画像を大きく見たい。以前変えてもらったが、小さくてこれでは購入しないかなと思った」 */
import type { Locator, Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { admin, freshUser, lit, sql, type Cast } from "./_db";
import { webpBuffer } from "./_a";

/** 大きさのある写真をアイコンの箱に置いて、そのパスを返す（seedImage は 1×1 なので、窓の中の大きさを測れない） */
export async function seedPhoto(ownerId: string, w: number, h: number): Promise<string> {
  const path = `${ownerId}/${randomUUID()}.webp`;
  const { error } = await admin().storage.from("avatars").upload(path, await webpBuffer(w, h), { contentType: "image/webp", upsert: false });
  if (error) throw new Error(`写真を置けませんでした: ${error.message}`);
  return path;
}

/** アイコン（avatar: false で無し。avatarSize で一辺の大きさ）と、cover: true ならカバーもある出品者
    （coverIsAvatar: true ならカバーにアイコンと同じ画像のパス）。photos: n なら自己紹介の下のプロフィール写真も n 枚 */
export async function sellerWithPhotos(
  prefix: string,
  opts: { cover?: boolean; avatar?: boolean; avatarSize?: number; coverIsAvatar?: boolean; photos?: number } = {},
): Promise<{ seller: Cast; avatar: string | null; cover: string | null; photos: string[] }> {
  const seller = await freshUser(prefix, { role: "seller" });
  const size = opts.avatarSize ?? 600;
  const avatar = opts.avatar === false ? null : await seedPhoto(seller.id, size, size);
  const cover = !opts.cover ? null : opts.coverIsAvatar ? avatar : await seedPhoto(seller.id, 1600, 1067);
  const photos: string[] = [];
  for (let i = 0; i < (opts.photos ?? 0); i++) photos.push(await seedPhoto(seller.id, 400, 600));
  const photoSql = photos.length ? `array[${photos.map(lit).join(", ")}]` : "'{}'::text[]";
  await sql(
    `update public.profiles set avatar_path = ${lit(avatar)}, cover_path = ${lit(cover)}, photo_paths = ${photoSql} where id = ${lit(seller.id)}`,
  );
  return { seller, avatar, cover, photos };
}

/** 頭の写真の枠の位置と大きさ、画面の幅 */
export async function headBox(page: Page): Promise<{ left: number; width: number; height: number; innerWidth: number }> {
  return page.locator(".pg-seller-profile .cover-img").evaluate((el) => {
    const r = el.getBoundingClientRect();
    return { left: r.left, width: r.width, height: r.height, innerWidth: document.documentElement.clientWidth };
  });
}

/** 開いた窓の中の写真の大きさと、写真を出せる所（.pt-photo-viewer-body）への広がり（幅か高さの大きい方の割合） */
export async function viewerImageFill(viewer: Locator): Promise<{ fill: number; iw: number; ih: number }> {
  return viewer.evaluate((el) => {
    const b = el.querySelector(".pt-photo-viewer-body")!.getBoundingClientRect();
    const i = el.querySelector(".pt-photo-viewer-body img")!.getBoundingClientRect();
    return { fill: Math.max(i.width / b.width, i.height / b.height), iw: i.width, ih: i.height };
  });
}

/** 正規表現に入れるため、パスの「.」を逃がす */
export const pathRe = (p: string) => new RegExp(`${p.replace(/\./g, "\\.")}$`);
