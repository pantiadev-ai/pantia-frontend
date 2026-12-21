/* 出品者のページの頭の写真（スマホ。Pixel 7 の 412px と iPhone 12 mini の 375px）。
   2026-12-20 先方「女の子のTOP画像を大きく見たい。以前変えてもらったが、小さくてこれでは購入しないかなと思った」。
   頭の写真は画面の幅いっぱいに出し、押すと全画面で見られる。PC は 14_seller_head.spec.ts */
import { expect, test } from "./_fixtures";
import { overflowOf } from "./_a";
import { headBox, pathRe, sellerWithPhotos, viewerImageFill } from "./_head";

test("スマホでは、頭の写真が画面の左右の端まで幅いっぱいに出て、高さも幅と同じくらいある（アイコンだけでも）", async ({ page }) => {
  const { seller, avatar } = await sellerWithPhotos("mob-head");
  await page.goto(`/sellers/${seller.id}`);
  const head = page.getByRole("button", { name: /の写真を大きく見る$/ });
  await expect(head.locator("img.cover-photo-img")).toHaveAttribute("src", pathRe(avatar!));
  const b = await headBox(page);
  expect(Math.abs(b.left), "左の端から").toBeLessThanOrEqual(1);
  expect(b.width, "画面の幅いっぱい").toBeGreaterThanOrEqual(b.innerWidth - 1);
  expect(b.height, "高さ").toBeGreaterThanOrEqual(b.width * 0.9);
  const o = await overflowOf(page);
  expect(o.scrollWidth, `横にはみ出している: ${o.culprits.join(" / ")}`).toBeLessThanOrEqual(o.innerWidth + 1);
});

test("スマホで頭の写真を押すと全画面で開き、写真が画面の幅いっぱいに大きく出て、閉じるボタンで閉じる", async ({ page }) => {
  const { seller } = await sellerWithPhotos("mob-head-v");
  await page.goto(`/sellers/${seller.id}`);
  await page.getByRole("button", { name: /の写真を大きく見る$/ }).click();
  const viewer = page.getByRole("dialog", { name: /の写真$/ });
  await expect(viewer).toBeVisible();
  const r = await viewer.evaluate((el) => {
    const i = el.querySelector(".pt-photo-viewer-body img")!.getBoundingClientRect();
    return { iw: i.width, vw: document.documentElement.clientWidth };
  });
  expect(r.iw / r.vw, "窓の中の写真の幅").toBeGreaterThanOrEqual(0.9);
  const close = viewer.getByRole("button", { name: "閉じる" });
  const cb = await close.boundingBox();
  expect(cb!.height, "閉じるボタンは押しやすい高さ").toBeGreaterThanOrEqual(44);
  await close.click();
  await expect(viewer).toBeHidden();
});

// Safari（WebKit）はボタンを押してもフォーカスを移さないので、窓に任せると閉じたあと押した所へ戻らなかった（2026-12-21）
test("スマホ（Safari も）で頭の写真の窓を指で開いて閉じると、頭の写真にフォーカスが戻る", async ({ page }) => {
  const { seller } = await sellerWithPhotos("mob-focus-head", { cover: true });
  await page.goto(`/sellers/${seller.id}`);
  const head = page.getByRole("button", { name: /の写真を大きく見る$/ });
  await head.tap();
  const headViewer = page.getByRole("dialog", { name: /の写真$/ });
  await expect(headViewer).toBeVisible();
  await headViewer.getByRole("button", { name: "閉じる" }).tap();
  await expect(headViewer).toBeHidden();
  await expect(head, "頭の写真の窓を閉じたら頭の写真に戻る").toBeFocused();
});

test("スマホ（Safari も）でプロフィール写真の窓を指で開いて閉じると、押した写真にフォーカスが戻る", async ({ page }) => {
  const { seller } = await sellerWithPhotos("mob-focus-pp", { photos: 2 });
  await page.goto(`/sellers/${seller.id}`);
  const second = page.getByRole("button", { name: "写真 2 を大きく見る" });
  await second.scrollIntoViewIfNeeded();
  await second.tap();
  const photoViewer = page.getByRole("dialog", { name: "プロフィール写真" });
  await expect(photoViewer).toBeVisible();
  await photoViewer.getByRole("button", { name: "閉じる" }).tap();
  await expect(photoViewer).toBeHidden();
  await expect(second, "プロフィール写真の窓を閉じたら押した写真に戻る").toBeFocused();
});

// 2026-12-21 社長「キャラごとのページの画像表示に関して、アイコンの画像をタッチしたら大きく表示されるようにしてほしい」
test("スマホでも頭の写真の下のアイコンの丸を指で押すと、窓がアイコンの写真で大きく開き、閉じるとアイコンにフォーカスが戻る（押せる所は 44px 以上）", async ({
  page,
}) => {
  const { seller, avatar } = await sellerWithPhotos("mob-av", { cover: true });
  await page.goto(`/sellers/${seller.id}`);
  const icon = page.getByRole("button", { name: /のアイコンを大きく見る$/ });
  await icon.scrollIntoViewIfNeeded();
  await expect(icon.locator(".avatar-photo-hint")).toBeVisible();
  const ib = await icon.boundingBox();
  expect(ib!.width, "アイコンの押せる幅").toBeGreaterThanOrEqual(44);
  expect(ib!.height, "アイコンの押せる高さ").toBeGreaterThanOrEqual(44);
  await icon.tap();
  const viewer = page.getByRole("dialog", { name: /の写真$/ });
  await expect(viewer).toBeVisible();
  await expect(viewer.locator(".pt-photo-viewer-body img")).toHaveAttribute("src", pathRe(avatar!));
  await expect(viewer.locator(".pt-photo-viewer-count")).toHaveText("2 / 2");
  const r = await viewer.evaluate((el) => {
    const i = el.querySelector(".pt-photo-viewer-body img")!.getBoundingClientRect();
    return { iw: i.width, vw: document.documentElement.clientWidth };
  });
  expect(r.iw / r.vw, "窓の中のアイコンの写真の幅").toBeGreaterThanOrEqual(0.9);
  await viewer.getByRole("button", { name: "閉じる" }).tap();
  await expect(viewer).toBeHidden();
  await expect(icon, "閉じたら押したアイコンにフォーカスが戻る").toBeFocused();
  const o = await overflowOf(page);
  expect(o.scrollWidth, `横にはみ出している: ${o.culprits.join(" / ")}`).toBeLessThanOrEqual(o.innerWidth + 1);
});

// 窓の写真は元の大きさより大きく出なかった（64×64 のアイコンは、元の 88px の丸より小さく出ていた。#42 の点検 P2）
test("スマホでも小さいアイコン（64×64）は、窓の中で縦横の比を保って画面の幅いっぱいまで広げる", async ({ page }) => {
  const { seller } = await sellerWithPhotos("mob-av-small", { avatarSize: 64 });
  await page.goto(`/sellers/${seller.id}`);
  const icon = page.getByRole("button", { name: /のアイコンを大きく見る$/ });
  await icon.scrollIntoViewIfNeeded();
  await icon.tap();
  const viewer = page.getByRole("dialog", { name: /の写真$/ });
  await expect(viewer).toBeVisible();
  await expect.poll(async () => (await viewerImageFill(viewer)).fill, { message: "窓の中の写真の広がり" }).toBeGreaterThanOrEqual(0.95);
  const f = await viewerImageFill(viewer);
  expect(Math.abs(f.iw - f.ih), "縦横の比を保つ（正方形のまま）").toBeLessThanOrEqual(1);
});
