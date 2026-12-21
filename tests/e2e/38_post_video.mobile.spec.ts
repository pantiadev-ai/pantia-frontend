/* つぶやきの動画（0038）のスマホの見た目。動画の欄を開いても、上げたあとも、横にはみ出さない。
   動きの試験は 38_post_video.spec.ts（pc）。 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { loginAs } from "./_db";
import { overflowOf } from "./_a";
import { freshSeller } from "./_c";
import { expect, test } from "./_fixtures";

const LOC_MOV = readFileSync(join(__dirname, "..", "fixtures", "video", "loc.mov"));

test("スマホでつぶやきに動画を付けても、投稿の画面が横にはみ出さない", async ({ page, context }) => {
  test.setTimeout(90_000);
  const seller = await freshSeller("pv-mob");
  await loginAs(context, seller);
  await page.goto("/mypage/tweets");
  await page.getByRole("textbox", { name: "つぶやきの本文" }).fill("スマホから動画を付ける");
  await page.getByRole("button", { name: "動画を追加" }).click();
  await expect(page.getByLabel("動画を選ぶ")).toBeAttached();
  let o = await overflowOf(page);
  expect(o.scrollWidth, `動画の欄を開くと横にはみ出す: ${o.culprits.join(" / ")}`).toBeLessThanOrEqual(o.innerWidth + 1);

  await page.getByLabel("動画を選ぶ").setInputFiles({ name: "IMG_0003.MOV", mimeType: "video/quicktime", buffer: LOC_MOV });
  const preview = page.locator(".pp-vpick video");
  await expect(preview).toBeVisible({ timeout: 45_000 });
  o = await overflowOf(page);
  expect(o.scrollWidth, `動画を上げたあと横にはみ出す: ${o.culprits.join(" / ")}`).toBeLessThanOrEqual(o.innerWidth + 1);
  // 見本の動画は画面の幅に収まり、「動画を外す」と「つぶやく」が押せる位置にある
  const box = await preview.boundingBox();
  expect(box, "見本の動画の位置").not.toBeNull();
  expect(box!.x + box!.width).toBeLessThanOrEqual(o.innerWidth + 1);
  for (const name of ["動画を外す", "つぶやく"]) {
    const b = page.getByRole("button", { name, exact: true });
    await b.scrollIntoViewIfNeeded();
    await expect(b, `「${name}」が画面に収まる`).toBeInViewport({ ratio: 1 });
  }
  await expect(page.getByRole("button", { name: "つぶやく" })).toBeEnabled();
});
