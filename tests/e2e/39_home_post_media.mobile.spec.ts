/* 入口（/）の「みんなのつぶやき」に、写真と動画がそのまま出る（/tweets と同じ）。
   スマホの幅（Pixel 7 と iPhone 12 mini）で見る。動きは PC と同じ部品なので、ここだけで試す。 */
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import sharp from "sharp";
import { admin, lit, sql } from "./_db";
import { overflowOf } from "./_a";
import { freshSeller, rnd, seedPost } from "./_c";
import { expect, test } from "./_fixtures";

const MP4 = readFileSync(join(__dirname, "..", "fixtures", "video", "sei.mp4"));

const webp = (background: string) => sharp({ create: { width: 300, height: 500, channels: 3, background } }).webp().toBuffer();

async function put(bucket: "post-images" | "post-videos", path: string, body: Buffer, contentType: string) {
  const { error } = await admin().storage.from(bucket).upload(path, body, { contentType });
  if (error) throw new Error(`置き場に入れられませんでした: ${error.message}`);
  return path;
}

test("入口のつぶやきに写真と動画が直接出る。動画はその場で操作でき、ほかの所を押すとつぶやきが開く", async ({ page }) => {
  test.setTimeout(90_000);
  const seller = await freshSeller("home-media");
  const tag = rnd();
  const text = `文だけ ${tag}`;
  const photos = `写真3枚 ${tag}`;
  const movie = `動画 ${tag}`;
  await seedPost(seller, text);
  const photoId = await seedPost(seller, photos);
  const movieId = await seedPost(seller, movie);

  const paths: string[] = [];
  for (const color of ["#f9c", "#9cf", "#cf9"]) {
    paths.push(await put("post-images", `${seller.id}/${randomUUID()}.webp`, await webp(color), "image/webp"));
  }
  await sql(`update public.posts set image_paths = array[${paths.map(lit).join(",")}] where id = ${lit(photoId)}`);
  const video = await put("post-videos", `${seller.id}/${randomUUID()}.mp4`, MP4, "video/mp4");
  await sql(`update public.posts set video_path = ${lit(video)} where id = ${lit(movieId)}`);

  await page.goto("/");
  const card = (body: string) => page.locator(".tweet-card", { hasText: body });

  // 写真: 3枚とも読み込まれ、カードの中に収まる
  const imgs = card(photos).locator(".home-post-media img");
  await card(photos).scrollIntoViewIfNeeded();
  await expect(imgs).toHaveCount(3);
  for (let i = 0; i < 3; i++) {
    await expect.poll(() => imgs.nth(i).evaluate((el: HTMLImageElement) => el.naturalWidth), { message: `写真${i + 1}が読み込まれる` }).toBe(300);
  }
  const cardBox = (await card(photos).boundingBox())!;
  const media = (await card(photos).locator(".home-post-media").boundingBox())!;
  expect(media.x).toBeGreaterThanOrEqual(cardBox.x);
  expect(media.x + media.width).toBeLessThanOrEqual(cardBox.x + cardBox.width);
  expect(media.width, "小さすぎない").toBeGreaterThan(200);

  // 動画: 操作の部品つき・音は消えていて・勝手に再生しない
  const v = card(movie).locator("video");
  await expect(v).toHaveAttribute("controls", "");
  await expect(v).toHaveAttribute("playsinline", "");
  expect(await v.evaluate((el: HTMLVideoElement) => el.muted && el.paused)).toBe(true);
  // 正方形の枠にぴったり収まる（はみ出すと、下の再生バーが切れて押せない）
  const frame = (await card(movie).locator(".home-post-media").boundingBox())!;
  const vb = (await v.boundingBox())!;
  expect(Math.abs(frame.width - frame.height), "枠が正方形").toBeLessThanOrEqual(1);
  expect(Math.abs(vb.height - frame.height), "動画の高さが枠と同じ").toBeLessThanOrEqual(1);
  expect(Math.abs(vb.width - frame.width), "動画の幅が枠と同じ").toBeLessThanOrEqual(1);
  // 動画の上はカード全体のリンクに隠れない（押すと再生できる）
  await v.scrollIntoViewIfNeeded();
  const onTop = await v.evaluate((el) => {
    const r = el.getBoundingClientRect();
    return document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2) === el;
  });
  expect(onTop, "動画がいちばん上にあって押せる").toBe(true);

  // 文だけのつぶやきには、空の枠を出さない
  await expect(card(text).locator(".home-post-media")).toHaveCount(0);

  const o = await overflowOf(page);
  expect(o.scrollWidth, `横にはみ出す: ${o.culprits.join(" / ")}`).toBeLessThanOrEqual(o.innerWidth + 1);

  // 写真を押すと、そのつぶやきが開く
  // （写真の上にカード全体のリンクが重なっているので、その位置をそのまま押す）
  await card(photos).locator(".home-post-media").click({ force: true });
  await expect(page).toHaveURL(new RegExp(`/tweets/${photoId}$`));
});
