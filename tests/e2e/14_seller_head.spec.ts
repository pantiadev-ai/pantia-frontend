/* 出品者のページの頭の写真（PC）。カバー、無ければアイコンを大きく出し、押すと全画面で見られる。
   2026-12-20 先方「女の子のTOP画像を大きく見たい。以前変えてもらったが、小さくてこれでは購入しないかなと思った」。
   本番の出品者の多くはカバーが無く、頭は飾りの帯・女の子の写真は 88px の丸だけだった。スマホは 92_seller_head.mobile.spec.ts */
import type { Page } from "@playwright/test";
import { freshUser } from "./_db";
import { expect, test } from "./_fixtures";
import { headBox, pathRe, sellerWithPhotos, viewerImageFill } from "./_head";

test.describe("出品者のページの頭の写真（PC）", () => {
  test("カバーが無くアイコンだけの出品者でも、頭にアイコンの写真を幅 900px 以上・高さ 360px 以上で出す", async ({ page }) => {
    const { seller, avatar } = await sellerWithPhotos("head-av");
    await page.goto(`/sellers/${seller.id}`);
    const head = page.getByRole("button", { name: /の写真を大きく見る$/ });
    await expect(head).toBeVisible();
    await expect(head.locator("img.cover-photo-img")).toHaveAttribute("src", pathRe(avatar!));
    const b = await headBox(page);
    expect(b.width, "頭の写真の幅").toBeGreaterThanOrEqual(900);
    expect(b.height, "頭の写真の高さ").toBeGreaterThanOrEqual(360);
    // 写真は切らずに全体を出す
    await expect(head.locator("img.cover-photo-img")).toHaveCSS("object-fit", "contain");
  });

  test("カバーがあれば頭にカバーを出し、押すと全画面の窓で大きく開き、次の写真でアイコンも見られる", async ({ page }) => {
    const { seller, avatar, cover } = await sellerWithPhotos("head-cv", { cover: true });
    await page.goto(`/sellers/${seller.id}`);
    const head = page.getByRole("button", { name: /の写真を大きく見る$/ });
    await expect(head.locator("img.cover-photo-img")).toHaveAttribute("src", pathRe(cover!));
    await head.click();
    const viewer = page.getByRole("dialog", { name: /の写真$/ });
    await expect(viewer).toBeVisible();
    const img = viewer.locator(".pt-photo-viewer-body img");
    await expect(img).toHaveAttribute("src", pathRe(cover!));
    // 窓は画面いっぱい。写真（1600×1067 のカバー）は、幅か高さのどちらかで画面の 75% 以上に広がる（1280×720 では高さで決まる）
    const size = await viewer.evaluate((el) => {
      const r = el.getBoundingClientRect();
      const i = el.querySelector(".pt-photo-viewer-body img")!.getBoundingClientRect();
      return { w: r.width, h: r.height, iw: i.width, ih: i.height, vw: innerWidth, vh: innerHeight };
    });
    expect(size.w).toBeGreaterThanOrEqual(size.vw - 1);
    expect(size.h).toBeGreaterThanOrEqual(size.vh - 1);
    expect(Math.max(size.iw / size.vw, size.ih / size.vh), "窓の中の写真の大きさ").toBeGreaterThanOrEqual(0.75);
    await viewer.getByRole("button", { name: "次の写真" }).click();
    await expect(img).toHaveAttribute("src", pathRe(avatar!));
    await viewer.getByRole("button", { name: "閉じる" }).click();
    await expect(viewer).toBeHidden();
    // 閉じたら、押した頭の写真にフォーカスが戻る（キーボードで続けて使える）
    await expect(head).toBeFocused();
  });

  test("カバーだけでアイコンが無い出品者は、頭にカバーを切らずに出し、窓には次の写真も数の表示も出さない", async ({ page }) => {
    const { seller, cover } = await sellerWithPhotos("head-cvonly", { cover: true, avatar: false });
    await page.goto(`/sellers/${seller.id}`);
    const head = page.getByRole("button", { name: /の写真を大きく見る$/ });
    const headImg = head.locator("img.cover-photo-img");
    await expect(headImg).toHaveAttribute("src", pathRe(cover!));
    // 写真の箱が枠と同じ大きさで、contain で全体を出している（切れていない）
    const fit = await head.evaluate((el) => {
      const r = el.getBoundingClientRect();
      const img = el.querySelector("img.cover-photo-img") as HTMLImageElement;
      const i = img.getBoundingClientRect();
      return { dw: Math.abs(r.width - i.width), dh: Math.abs(r.height - i.height), fit: getComputedStyle(img).objectFit };
    });
    expect(fit.dw, "写真の箱の幅と枠の幅の差").toBeLessThanOrEqual(2);
    expect(fit.dh, "写真の箱の高さと枠の高さの差").toBeLessThanOrEqual(2);
    expect(fit.fit).toBe("contain");
    await head.click();
    const viewer = page.getByRole("dialog", { name: /の写真$/ });
    await expect(viewer.locator(".pt-photo-viewer-body img")).toHaveAttribute("src", pathRe(cover!));
    await expect(viewer.getByRole("button", { name: "次の写真" })).toHaveCount(0);
    await expect(viewer.locator(".pt-photo-viewer-count")).toHaveText("");
  });

  test("幅が 768px を超える横向きのスマホ（863×360）でも、頭の写真は画面の高さの 75% 以下に収まる", async ({ page }) => {
    const { seller } = await sellerWithPhotos("head-land");
    await page.setViewportSize({ width: 863, height: 360 });
    await page.goto(`/sellers/${seller.id}`);
    const b = await headBox(page);
    expect(b.height, "頭の写真の高さ").toBeLessThanOrEqual(360 * 0.75);
    expect(b.height, "小さくしすぎない").toBeGreaterThanOrEqual(200);
  });

  test("窓は Esc と、写真の外の暗い所を押しても閉じる（写真を押しても閉じない）", async ({ page }) => {
    const { seller } = await sellerWithPhotos("head-esc");
    await page.goto(`/sellers/${seller.id}`);
    const head = page.getByRole("button", { name: /の写真を大きく見る$/ });
    const viewer = page.getByRole("dialog", { name: /の写真$/ });

    await head.click();
    await expect(viewer).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(viewer).toBeHidden();
    await expect(head, "Esc で閉じたら頭の写真にフォーカスが戻る").toBeFocused();

    await head.click();
    await expect(viewer).toBeVisible();
    await viewer.locator(".pt-photo-viewer-body img").click();
    await expect(viewer, "写真を押しても閉じない").toBeVisible();
    // 写真の左の暗い所（600×600 の写真は真ん中に出るので、左の端の近くは写真の外）
    const vh = await page.evaluate(() => innerHeight);
    await page.mouse.click(40, Math.round(vh / 2));
    await expect(viewer).toBeHidden();
    await expect(head, "暗い所で閉じたら頭の写真にフォーカスが戻る").toBeFocused();
  });

  test("写真が1枚も無い出品者は、頭は飾りの帯のまま（押すボタンにしない）", async ({ page }) => {
    const seller = await freshUser("head-none", { role: "seller" });
    await page.goto(`/sellers/${seller.id}`);
    await expect(page.locator(".pg-seller-profile .cover-img")).toBeVisible();
    await expect(page.getByRole("button", { name: /の写真を大きく見る$/ })).toHaveCount(0);
    const b = await headBox(page);
    expect(b.height, "飾りの帯は大きくしない").toBeLessThanOrEqual(200);
  });
});

/* 2026-12-21 社長「キャラごとのページの画像表示に関して、アイコンの画像をタッチしたら大きく表示されるようにしてほしい」。
   頭の写真の下のアイコンの丸も、押すと同じ窓（PhotoViewer）で開く。並びはカバー・アイコン・プロフィール写真で、アイコンの位置から開く */
test.describe("出品者のページのアイコンの丸（PC）", () => {
  const iconButton = (page: Page) => page.getByRole("button", { name: /のアイコンを大きく見る$/ });

  test("アイコンの丸を押すと、窓がアイコンの写真で開き（カバー・アイコン・プロフィール写真の並びの2枚目）、送れて、閉じるとアイコンにフォーカスが戻る", async ({ page }) => {
    const { seller, avatar, cover, photos } = await sellerWithPhotos("av-tap", { cover: true, photos: 2 });
    await page.goto(`/sellers/${seller.id}`);
    const icon = iconButton(page);
    await expect(icon).toBeVisible();
    await expect(icon.locator("img")).toHaveAttribute("src", pathRe(avatar!));
    // 押せる印はさりげなく出すが、カーソルは矢印のまま（改修リスト 行17）
    await expect(icon.locator(".avatar-photo-hint")).toBeVisible();
    await expect(icon).toHaveCSS("cursor", "default");

    await icon.click();
    const viewer = page.getByRole("dialog", { name: /の写真$/ });
    await expect(viewer).toBeVisible();
    const img = viewer.locator(".pt-photo-viewer-body img");
    await expect(img).toHaveAttribute("src", pathRe(avatar!));
    await expect(viewer.locator(".pt-photo-viewer-count")).toHaveText("2 / 4");
    await viewer.getByRole("button", { name: "次の写真" }).click();
    await expect(img).toHaveAttribute("src", pathRe(photos[0]!));
    await viewer.getByRole("button", { name: "前の写真" }).click();
    await viewer.getByRole("button", { name: "前の写真" }).click();
    await expect(img).toHaveAttribute("src", pathRe(cover!));
    await viewer.getByRole("button", { name: "閉じる" }).click();
    await expect(viewer).toBeHidden();
    await expect(icon, "閉じたら押したアイコンにフォーカスが戻る").toBeFocused();
  });

  test("カバーもプロフィール写真も無い人は、アイコンの1枚だけで開き、Esc で閉じてもアイコンにフォーカスが戻る", async ({ page }) => {
    const { seller, avatar } = await sellerWithPhotos("av-only");
    await page.goto(`/sellers/${seller.id}`);
    const icon = iconButton(page);
    await icon.click();
    const viewer = page.getByRole("dialog", { name: /の写真$/ });
    await expect(viewer.locator(".pt-photo-viewer-body img")).toHaveAttribute("src", pathRe(avatar!));
    await expect(viewer.getByRole("button", { name: "次の写真" })).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(viewer).toBeHidden();
    await expect(icon).toBeFocused();
  });

  // 窓の写真は元の大きさより大きく出なかった（64×64 のアイコンは、元の 88px の丸より小さく出ていた。#42 の点検 P2）
  test("小さいアイコン（64×64）でも、窓の中では縦横の比を保って、写真を出せる所の幅か高さいっぱいまで広げる", async ({ page }) => {
    const { seller } = await sellerWithPhotos("av-small", { avatarSize: 64 });
    await page.goto(`/sellers/${seller.id}`);
    await iconButton(page).click();
    const viewer = page.getByRole("dialog", { name: /の写真$/ });
    await expect(viewer).toBeVisible();
    await expect.poll(async () => (await viewerImageFill(viewer)).fill, { message: "窓の中の写真の広がり" }).toBeGreaterThanOrEqual(0.95);
    const f = await viewerImageFill(viewer);
    expect(Math.abs(f.iw - f.ih), "縦横の比を保つ（正方形のまま）").toBeLessThanOrEqual(1);
  });

  // 開く位置を画像の URL で探していたので、カバーと同じ画像の人はカバーの位置（1 / n）から開いていた（#42 の点検 P3）
  test("カバーとアイコンが同じ画像の人でも、アイコンを押すと並びの2枚目（アイコン）から開く", async ({ page }) => {
    const { seller } = await sellerWithPhotos("av-same", { cover: true, coverIsAvatar: true });
    await page.goto(`/sellers/${seller.id}`);
    await iconButton(page).click();
    const viewer = page.getByRole("dialog", { name: /の写真$/ });
    await expect(viewer.locator(".pt-photo-viewer-count")).toHaveText("2 / 2");
    await expect(viewer.locator(".pt-photo-viewer-body img")).toHaveAttribute("alt", /のアイコン$/);
  });

  test("アイコンが無い人（頭文字の代わりの絵）は、丸を押せるボタンにしない", async ({ page }) => {
    const { seller } = await sellerWithPhotos("av-none", { cover: true, avatar: false });
    await page.goto(`/sellers/${seller.id}`);
    const circle = page.locator(".pg-seller-profile .profile-avatar");
    await expect(circle).toBeVisible();
    await expect(circle).toHaveJSProperty("tagName", "DIV");
    await expect(iconButton(page)).toHaveCount(0);
    await expect(circle.locator(".avatar-photo-hint")).toHaveCount(0);
  });
});
