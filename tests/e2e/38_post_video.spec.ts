/* つぶやきの動画（0038）と、管理画面からキャラとしてつぶやく。
   ・出品者が動画つきでつぶやく → 置き場の動画に位置情報が無い・一覧と個別のページに再生の部品が出る・消すと置き場からも消える
   ・ブラウザの処理を飛ばして位置情報つきの動画を上げても、サーバーが断って incoming から消す
   ・管理画面でキャラを選び、動画つきでつぶやく → 投稿者はキャラ・監査ログに管理者・一覧から消せる
   試験の動画は tests/fixtures/video/（作り方は tests/unit/video-meta.test.ts の頭）。
   スマホの幅で崩れないかは 38_post_video.mobile.spec.ts。 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Page } from "@playwright/test";
import { admin, lit, loginAs, sql } from "./_db";
import { e2eEnv } from "./_env";
import { acceptDialogs, freshSeller, rnd } from "./_c";
import { act, asAdmin, auditOf } from "./_d";
import { expect, test } from "./_fixtures";

const VIDEO_DIR = join(__dirname, "..", "fixtures", "video");
const LOC_MOV = readFileSync(join(VIDEO_DIR, "loc.mov"));
const LOC_WEBM = readFileSync(join(VIDEO_DIR, "loc.webm"));
const LAT = Buffer.from("139.6917");
const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";

async function postOf(authorId: string, body: string) {
  const rows = await sql<{ id: string; video_path: string | null; video_poster_path: string | null; image_paths: string[] }>(
    `select id, video_path, video_poster_path, image_paths from public.posts where author_id = ${lit(authorId)} and body = ${lit(body)}`,
  );
  expect(rows, "つぶやきが1件だけ入っている").toHaveLength(1);
  return rows[0]!;
}

const publicVideo = (path: string) => `${e2eEnv().url}/storage/v1/object/public/post-videos/${path}`;

/** 置き場の箱の、その人のフォルダの中身の数 */
async function stored(bucket: "post-videos" | "post-videos-incoming", ownerId: string): Promise<number> {
  const { data, error } = await admin().storage.from(bucket).list(ownerId);
  if (error) throw new Error(error.message);
  return (data ?? []).filter((x) => x.name && !x.name.startsWith(".")).length;
}

/** 投稿欄で動画を選び、上げ終わる（見本の再生の部品が出る）まで待つ */
async function pickVideo(page: Page, file: { name: string; mimeType: string; buffer: Buffer }) {
  await page.getByRole("button", { name: "動画を追加" }).click();
  await page.getByLabel("動画を選ぶ").setInputFiles(file);
  await expect(page.locator(".pp-vpick video")).toBeVisible({ timeout: 45_000 });
  await expect(page.getByRole("button", { name: "動画を外す" })).toBeVisible();
}

test.describe("つぶやきの動画", () => {
  test("出品者が動画つきでつぶやくと、位置情報を消した動画が置かれ、一覧で再生の部品が出る。消すと置き場からも消える", async ({ page, context, request }) => {
    test.setTimeout(120_000);
    const seller = await freshSeller("pv-new");
    await loginAs(context, seller);
    await page.goto("/mypage/tweets");
    const body = `動画つき ${rnd()}`;
    await page.getByRole("textbox", { name: "つぶやきの本文" }).fill(body);
    await pickVideo(page, { name: "IMG_0001.MOV", mimeType: "video/quicktime", buffer: LOC_MOV });
    // 動画を付けたら、写真は付けられない
    await expect(page.getByRole("button", { name: "画像を追加" })).toBeDisabled();
    await page.getByRole("button", { name: "つぶやく" }).click();
    await expect(page.locator(".pt-msg.ok")).toContainText("つぶやきました。");

    const post = await postOf(seller.id, body);
    expect(post.video_path).toMatch(new RegExp(`^${seller.id}/${UUID}\\.mov$`));
    expect(post.video_poster_path, "最初のコマの画像も置かれる").toMatch(new RegExp(`^${seller.id}/${UUID}\\.webp$`));
    expect(post.image_paths).toEqual([]);
    // 公開の箱の動画には、撮った場所の文字も iPhone の位置の名前も残っていない
    const res = await request.get(publicVideo(post.video_path!));
    expect(res.status()).toBe(200);
    expect(res.headers()["content-type"]).toContain("video/quicktime");
    const bytes = await res.body();
    expect(bytes.includes(LAT), "緯度経度が残っていない").toBe(false);
    expect(bytes.includes(Buffer.from("com.apple.quicktime.location")), "iPhone の位置の名前が残っていない").toBe(false);
    expect(bytes.length).toBeLessThan(LOC_MOV.length);
    expect(await stored("post-videos-incoming", seller.id), "確かめの前の箱には残らない").toBe(0);

    // 個別のページ: 操作の部品あり・勝手に再生しない・音は消えている
    await page.goto(`/tweets/${post.id}`);
    const video = page.locator(".tweet-card video");
    await expect(video).toBeVisible();
    await expect(video).toHaveAttribute("controls", "");
    await expect(video).toHaveAttribute("playsinline", "");
    await expect(video).toHaveAttribute("preload", "metadata");
    await expect(video).toHaveAttribute("poster", /post-images/);
    expect(await video.getAttribute("autoplay")).toBeNull();
    expect(await video.evaluate((v: HTMLVideoElement) => v.muted && v.paused)).toBe(true);
    // 一覧と出品者のページにも出る
    await page.goto(`/tweets?q=${encodeURIComponent(body)}`);
    await expect(page.locator(".tweet-card", { hasText: body }).locator("video")).toHaveCount(1);
    await page.goto(`/sellers/${seller.id}?tab=tweets`);
    await expect(page.locator(".tweet-item", { hasText: body }).locator("video")).toHaveCount(1);

    // 消すと、動画も置き場から消える
    acceptDialogs(page);
    await page.goto("/mypage/tweets");
    await page.locator(".tweet-log-item", { hasText: body }).getByRole("button", { name: "削除" }).click();
    await expect(page.locator(".tweet-log-item", { hasText: body })).toHaveCount(0);
    await expect.poll(() => stored("post-videos", seller.id)).toBe(0);
  });

  test("ブラウザの処理を飛ばして位置情報つきの動画を上げても、サーバーが断って消す", async ({ page, context }) => {
    test.setTimeout(90_000);
    const seller = await freshSeller("pv-raw");
    await loginAs(context, seller);
    // 署名つきの URL への上げを横取りし、消す前の元の動画（位置情報つき）をそのまま置く
    await page.route("**/storage/v1/object/upload/sign/post-videos-incoming/**", async (route) => {
      if (route.request().method() !== "PUT") return route.continue();
      const response = await route.fetch({ headers: { ...route.request().headers(), "content-type": "video/quicktime" }, postData: LOC_MOV });
      await route.fulfill({ response });
    });
    await page.goto("/mypage/tweets");
    await page.getByRole("button", { name: "動画を追加" }).click();
    await page.getByLabel("動画を選ぶ").setInputFiles({ name: "IMG_0002.MOV", mimeType: "video/quicktime", buffer: LOC_MOV });
    await expect(page.locator(".pp-vpick-error")).toContainText("撮った場所の情報が残っています", { timeout: 45_000 });
    await expect(page.locator(".pp-vpick video")).toHaveCount(0);
    expect(await stored("post-videos-incoming", seller.id), "断った動画は incoming から消える").toBe(0);
    expect(await stored("post-videos", seller.id), "公開の箱には移らない").toBe(0);
  });
});

test.describe("管理画面からキャラとしてつぶやく", () => {
  test("キャラを選んで動画つきでつぶやける。投稿者はキャラで、監査ログに管理者が残り、一覧から消せる", async ({ page, context, request }) => {
    test.setTimeout(120_000);
    const adm = await asAdmin(context);
    const chara = await freshSeller("pv-chara");
    const real = await freshSeller("pv-real");
    const marked = await admin().rpc("admin_mark_character", { p_admin: adm.id, p_user: chara.id, p_note: "E2E のキャラ" });
    if (marked.error) throw new Error(`キャラの印を付けられませんでした: ${marked.error.message}`);

    // キャラの一覧の「つぶやく」から、そのキャラを選んだ状態で開く
    await page.goto("/admin/characters");
    await page.getByRole("row").filter({ hasText: chara.nickname }).getByRole("link", { name: "つぶやく" }).click();
    await expect(page).toHaveURL(new RegExp(`/admin/tweets\\?as=${chara.id}$`));
    const picker = page.getByLabel("つぶやくキャラ");
    await expect(picker).toHaveValue(chara.id);
    // 本物の売手は選べない（キャラだけが並ぶ）
    await expect(picker.locator("option", { hasText: real.nickname })).toHaveCount(0);

    const body = `キャラの動画 ${rnd()}`;
    await page.getByRole("textbox", { name: "つぶやきの本文" }).fill(body);
    await pickVideo(page, { name: "clip.webm", mimeType: "video/webm", buffer: LOC_WEBM });
    await page.getByRole("button", { name: "つぶやく" }).click();
    await expect(page.locator(".pt-msg.ok")).toContainText("キャラとしてつぶやきました。");

    const post = await postOf(chara.id, body);
    expect(post.video_path).toMatch(new RegExp(`^${chara.id}/${UUID}\\.webm$`));
    const res = await request.get(publicVideo(post.video_path!));
    expect(res.status()).toBe(200);
    expect((await res.body()).includes(LAT), "WebM の LOCATION も残らない").toBe(false);
    expect(await auditOf(post.id)).toContainEqual({ action: "post.character_create", actor_id: adm.id });

    // 公開の画面ではキャラの名前で出る
    await page.goto(`/tweets/${post.id}`);
    await expect(page.locator(".tweet-card .tw-name")).toContainText(chara.nickname);
    await expect(page.locator(".tweet-card video")).toBeVisible();

    // 管理画面の一覧から消す（動画も置き場から消える）
    await page.goto(`/admin/tweets?as=${chara.id}`);
    const row = page.getByRole("row").filter({ hasText: body });
    await expect(row.locator("video")).toHaveCount(1);
    await act(page, row, { button: "削除", reason: "E2E の片づけ", confirm: "削除する", done: "つぶやきを消しました。" });
    expect(await sql(`select 1 from public.posts where id = ${lit(post.id)}`)).toHaveLength(0);
    await expect.poll(() => stored("post-videos", chara.id)).toBe(0);
    expect(await auditOf(post.id)).toContainEqual({ action: "post.character_delete", actor_id: adm.id });
  });
});
