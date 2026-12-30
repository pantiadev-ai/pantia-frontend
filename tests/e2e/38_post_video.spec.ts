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
import { pngImage } from "./_b";
import { acceptDialogs, freshSeller, rnd, seedPost } from "./_c";
import { act, asAdmin, auditOf } from "./_d";
import { expect, test } from "./_fixtures";

const VIDEO_DIR = join(__dirname, "..", "fixtures", "video");
const LOC_MOV = readFileSync(join(VIDEO_DIR, "loc.mov"));
const LOC_WEBM = readFileSync(join(VIDEO_DIR, "loc.webm"));
const SEI_MP4 = readFileSync(join(VIDEO_DIR, "sei.mp4"));
const SPATIAL_MP4 = readFileSync(join(VIDEO_DIR, "spatial.mp4"));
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
async function stored(bucket: "post-videos" | "post-videos-incoming" | "post-images", ownerId: string): Promise<number> {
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

  test("同じ動画を2つのつぶやきが使っているとき、片方を消しても、もう片方の動画と絵は置き場に残る", async ({ page, context, request }) => {
    test.setTimeout(120_000);
    const seller = await freshSeller("pv-dup");
    await loginAs(context, seller);
    await page.goto("/mypage/tweets");
    const body = `送り直しの1つ目 ${rnd()}`;
    await page.getByRole("textbox", { name: "つぶやきの本文" }).fill(body);
    await pickVideo(page, { name: "IMG_0004.MOV", mimeType: "video/quicktime", buffer: LOC_MOV });
    await page.getByRole("button", { name: "つぶやく" }).click();
    await expect(page.locator(".pt-msg.ok")).toContainText("つぶやきました。");
    const first = await postOf(seller.id, body);
    // 送り直しで、同じ動画と絵のつぶやきがもう1つできた形
    const body2 = `送り直しの2つ目 ${rnd()}`;
    await sql(
      `insert into public.posts (author_id, body, video_path, video_poster_path) values (${lit(seller.id)}, ${lit(body2)}, ${lit(first.video_path!)}, ${lit(first.video_poster_path!)})`,
    );
    acceptDialogs(page);
    await page.goto("/mypage/tweets");
    await page.locator(".tweet-log-item", { hasText: body }).getByRole("button", { name: "削除" }).click();
    await expect(page.locator(".tweet-log-item", { hasText: body })).toHaveCount(0);
    expect((await request.get(publicVideo(first.video_path!))).status(), "2つ目の動画はまだ見られる").toBe(200);
    expect((await request.get(`${e2eEnv().url}/storage/v1/object/public/post-images/${first.video_poster_path}`)).status(), "2つ目の絵も残る").toBe(200);
    // 最後の1つを消すと、置き場からも消える
    await page.locator(".tweet-log-item", { hasText: body2 }).getByRole("button", { name: "削除" }).click();
    await expect(page.locator(".tweet-log-item", { hasText: body2 })).toHaveCount(0);
    await expect.poll(() => stored("post-videos", seller.id)).toBe(0);
  });

  test("編集で動画を上げている最中に「やめる」を押すと、その動画は付かず、公開の箱にも置かれない（incoming からも消える）", async ({ page, context }) => {
    test.setTimeout(120_000);
    const seller = await freshSeller("pv-cancel");
    const body = `編集をやめる ${rnd()}`;
    const id = await seedPost(seller, body);
    await loginAs(context, seller);
    // 動画の上げを3秒遅らせて、上げを受けたのを確かめてから「やめる」を押す（前の処理の最中に押すと、上げが始まらない）
    let putStarted = false;
    let uploaded = false;
    await page.route("**/storage/v1/object/upload/sign/post-videos-incoming/**", async (route) => {
      putStarted = true;
      await new Promise((r) => setTimeout(r, 3_000));
      await route.continue();
      uploaded = true;
    });
    await page.goto("/mypage/tweets");
    const item = page.locator(".tweet-log-item", { hasText: body });
    await item.getByRole("button", { name: "編集" }).click();
    await item.getByLabel("動画を選ぶ").setInputFiles({ name: "IMG_0005.MOV", mimeType: "video/quicktime", buffer: LOC_MOV });
    await expect(item.locator(".pp-vpick-busy")).toBeVisible();
    await expect(item.locator(".pt-uploader-add"), "動画を上げている間は写真を足せない").toBeDisabled();
    await expect.poll(() => putStarted, { timeout: 45_000 }).toBe(true);
    await item.getByRole("button", { name: "やめる" }).click();
    // 裏の上げが終わるまで待つ。やめたあとは、確かめ（公開の箱へ移す）も絵の上げもせず、上げた物は incoming から消す
    await expect.poll(() => uploaded, { timeout: 45_000 }).toBe(true);
    await page.waitForTimeout(8_000);
    expect(await stored("post-videos-incoming", seller.id), "やめた動画は incoming にも残らない").toBe(0);
    expect(await stored("post-videos", seller.id), "公開の箱には移らない").toBe(0);
    expect(await stored("post-images", seller.id), "最初のコマの絵も上げない").toBe(0);
    await item.getByRole("button", { name: "編集" }).click();
    await expect(item.locator(".pp-vpick video"), "やめた動画は編集の欄に戻ってこない").toHaveCount(0);
    await item.getByRole("button", { name: "保存する" }).click();
    await expect(item.getByRole("button", { name: "編集" })).toBeVisible();
    const [row] = await sql<{ video_path: string | null }>(`select video_path from public.posts where id = ${lit(id)}`);
    expect(row?.video_path ?? null, "保存しても動画は付かない").toBeNull();
  });
  test("SEI に撮った場所の入った H.264 の動画: 公開の動画に残らず、ブラウザ（Chromium）で最後まで再生できる", async ({ page, context, request }) => {
    test.setTimeout(120_000);
    expect(SEI_MP4.includes(Buffer.from("GPS +35.6895")), "試験の形: SEI に GPS の文字がある").toBe(true);
    const seller = await freshSeller("pv-sei");
    await loginAs(context, seller);
    await page.goto("/mypage/tweets");
    const body = `SEI の動画 ${rnd()}`;
    await page.getByRole("textbox", { name: "つぶやきの本文" }).fill(body);
    await pickVideo(page, { name: "VID_0001.mp4", mimeType: "video/mp4", buffer: SEI_MP4 });
    await page.getByRole("button", { name: "つぶやく" }).click();
    await expect(page.locator(".pt-msg.ok")).toContainText("つぶやきました。");

    const post = await postOf(seller.id, body);
    const res = await request.get(publicVideo(post.video_path!));
    expect(res.status()).toBe(200);
    const bytes = await res.body();
    expect(bytes.includes(Buffer.from("GPS +35.6895")), "SEI の GPS の文字が残っていない").toBe(false);
    expect(bytes.includes(Buffer.from("x264")), "作った道具の名前と設定も残っていない").toBe(false);
    expect(bytes.length, "長さを変えずに中身を 0 にする（箱が減った分だけ小さい）").toBeLessThan(SEI_MP4.length);

    // 個別のページで、音を消して最後まで再生する（絵にならない NAL を書き換えても、絵は壊れない）
    await page.goto(`/tweets/${post.id}`);
    const video = page.locator(".tweet-card video");
    await expect(video).toBeVisible();
    const played = await video.evaluate(async (v: HTMLVideoElement) => {
      v.muted = true;
      const done = new Promise<string>((resolve) => {
        const t = setTimeout(() => resolve(`終わらない（${v.currentTime}秒）`), 20_000);
        v.addEventListener("ended", () => (clearTimeout(t), resolve("ended")));
        v.addEventListener("error", () => (clearTimeout(t), resolve(`error ${v.error?.code}: ${v.error?.message}`)));
      });
      await v.play();
      const how = await done;
      const q = v.getVideoPlaybackQuality();
      return { how, width: v.videoWidth, time: v.currentTime, frames: q.totalVideoFrames, corrupted: q.corruptedVideoFrames };
    });
    expect(played.how, "最後まで再生できる").toBe("ended");
    expect(played.width).toBe(64);
    expect(played.time).toBeGreaterThan(2.5);
    expect(played.frames, "絵が出た").toBeGreaterThan(0);
    expect(played.corrupted, "壊れた絵が無い").toBe(0);
  });

  test("iPhone の空間オーディオ（AAC と apac）の動画: apac を外して上がり、ブラウザ（Chromium）で音つきで最後まで再生できる", async ({ page, context, request }) => {
    test.setTimeout(120_000);
    const seller = await freshSeller("pv-spatial");
    await loginAs(context, seller);
    await page.goto("/mypage/tweets");
    const body = `空間オーディオ ${rnd()}`;
    await page.getByRole("textbox", { name: "つぶやきの本文" }).fill(body);
    await pickVideo(page, { name: "IMG_0016.MP4", mimeType: "video/mp4", buffer: SPATIAL_MP4 });
    await page.getByRole("button", { name: "つぶやく" }).click();
    await expect(page.locator(".pt-msg.ok")).toContainText("つぶやきました。");

    const post = await postOf(seller.id, body);
    const res = await request.get(publicVideo(post.video_path!));
    expect(res.status()).toBe(200);
    const bytes = await res.body();
    expect(bytes.includes(Buffer.from("apac")), "apac のトラックは残らない").toBe(false);
    expect(bytes.includes(Buffer.from("APAC-TRACK")), "その題名も残らない").toBe(false);

    await page.goto(`/tweets/${post.id}`);
    const video = page.locator(".tweet-card video");
    await expect(video).toBeVisible();
    const played = await video.evaluate(async (v: HTMLVideoElement) => {
      v.muted = true;
      const done = new Promise<string>((resolve) => {
        const t = setTimeout(() => resolve(`終わらない（${v.currentTime}秒）`), 20_000);
        v.addEventListener("ended", () => (clearTimeout(t), resolve("ended")));
        v.addEventListener("error", () => (clearTimeout(t), resolve(`error ${v.error?.code}: ${v.error?.message}`)));
      });
      await v.play();
      const how = await done;
      // Chromium だけの数（音を読み解いたバイト数）
      const audio = (v as HTMLVideoElement & { webkitAudioDecodedByteCount?: number }).webkitAudioDecodedByteCount ?? -1;
      return { how, audio, frames: v.getVideoPlaybackQuality().totalVideoFrames };
    });
    expect(played.how, "最後まで再生できる").toBe("ended");
    expect(played.frames, "絵が出た").toBeGreaterThan(0);
    expect(played.audio, "音（AAC）を読み解いた").toBeGreaterThan(0);
  });

  test("動画の大きさの目安（iPhone は約50秒・Android は約20〜30秒）が、投稿欄・ヘルプ・規約に出る", async ({ page, context }) => {
    const seller = await freshSeller("pv-hint");
    await loginAs(context, seller);
    await page.goto("/mypage/tweets");
    await page.getByRole("button", { name: "動画を追加" }).click();
    await expect(page.locator(".pp-vpick")).toContainText("iPhone は約50秒");
    await expect(page.locator(".pp-vpick")).toContainText("Android は約20〜30秒");
    await page.goto("/help");
    await page.getByText("つぶやきに動画を付けられますか？").click();
    await expect(page.getByText(/iPhone は約50秒/).first()).toBeVisible();
    await page.goto("/terms");
    await expect(page.getByText(/iPhone は約50秒/).first()).toBeVisible();
  });

  test("WebM の動画を選ぶと「MP4 か MOV」と出て、上がらない", async ({ page, context }) => {
    const seller = await freshSeller("pv-webm");
    await loginAs(context, seller);
    await page.goto("/mypage/tweets");
    await page.getByRole("button", { name: "動画を追加" }).click();
    expect(await page.getByLabel("動画を選ぶ").getAttribute("accept"), "選ぶ欄に WebM を出さない").not.toContain("webm");
    await page.getByLabel("動画を選ぶ").setInputFiles({ name: "clip.webm", mimeType: "video/webm", buffer: LOC_WEBM });
    await expect(page.locator(".pp-vpick-error")).toContainText("MP4 か MOV の動画を選んでください。");
    expect(await stored("post-videos-incoming", seller.id)).toBe(0);
    expect(await stored("post-videos", seller.id)).toBe(0);
  });

  test("動画つきのつぶやきの編集で動画を外し、写真を上げている最中に「やめる」を押すと、上げ終わった写真は足されない", async ({ page, context }) => {
    test.setTimeout(120_000);
    const seller = await freshSeller("pv-imgcancel");
    const video = `${seller.id}/${crypto.randomUUID()}.mov`;
    const up = await admin().storage.from("post-videos").upload(video, LOC_MOV, { contentType: "video/quicktime" });
    expect(up.error).toBeNull();
    const body = `動画のつぶやき ${rnd()}`;
    await sql(`insert into public.posts (author_id, body, video_path) values (${lit(seller.id)}, ${lit(body)}, ${lit(video)})`);
    await loginAs(context, seller);
    await page.goto("/mypage/tweets");
    const item = page.locator(".tweet-log-item", { hasText: body });
    await item.getByRole("button", { name: "編集" }).click();
    await item.getByRole("button", { name: "動画を外す" }).click();
    // 写真の上げ（server action の POST）を3秒遅らせ、送り始めてから「やめる」を押す
    let requested = false;
    let sent = false;
    await page.route("**/mypage/tweets", async (route) => {
      const req = route.request();
      if (req.method() !== "POST" || !req.headers()["next-action"]) return route.continue();
      requested = true;
      await new Promise((r) => setTimeout(r, 3_000));
      await route.continue();
      sent = true;
    });
    await item.locator('input[type="file"][accept^="image"]').setInputFiles({ name: "photo.png", mimeType: "image/png", buffer: await pngImage("#9cf", 600, 800) });
    await expect.poll(() => requested, { timeout: 30_000 }).toBe(true);
    await item.getByRole("button", { name: "やめる" }).click();
    await expect.poll(() => sent, { timeout: 30_000 }).toBe(true);
    await page.waitForTimeout(3_000);
    await page.unroute("**/mypage/tweets");
    await item.getByRole("button", { name: "編集" }).click();
    await expect(item.locator(".pp-vpick video"), "動画は元のまま").toHaveCount(1);
    await expect(item.locator(".pt-uploader-item"), "やめたあとに上がった写真は足されない").toHaveCount(0);
    await item.getByRole("button", { name: "保存する" }).click();
    await expect(item.getByRole("button", { name: "編集" })).toBeVisible();
    const [row] = await sql<{ video_path: string | null; image_paths: string[] }>(
      `select video_path, image_paths from public.posts where author_id = ${lit(seller.id)} and body = ${lit(body)}`,
    );
    expect(row).toEqual({ video_path: video, image_paths: [] });
  });

  test("上げ終わった動画を「動画を外す」と、投稿していない動画と最初のコマの絵は、置き場からすぐに消える", async ({ page, context }) => {
    test.setTimeout(120_000);
    const seller = await freshSeller("pv-remove");
    await loginAs(context, seller);
    await page.goto("/mypage/tweets");
    await pickVideo(page, { name: "IMG_0006.MOV", mimeType: "video/quicktime", buffer: LOC_MOV });
    expect(await stored("post-videos", seller.id), "試験の形: 公開の箱に置かれた").toBe(1);
    expect(await stored("post-images", seller.id), "試験の形: 最初のコマの絵も置かれた").toBe(1);
    await page.getByRole("button", { name: "動画を外す" }).click();
    await expect(page.locator(".pp-vpick video")).toHaveCount(0);
    await expect.poll(() => stored("post-videos", seller.id), { timeout: 15_000, message: "外した動画は消える" }).toBe(0);
    await expect.poll(() => stored("post-images", seller.id), { timeout: 15_000, message: "外した動画の絵も消える" }).toBe(0);
  });

  test("編集で動画を上げ終わってから「やめる」を押すと、投稿していない動画と絵は置き場から消え、元の動画は残る", async ({ page, context }) => {
    test.setTimeout(120_000);
    const seller = await freshSeller("pv-editcancel");
    const original = `${seller.id}/${crypto.randomUUID()}.mov`;
    const up = await admin().storage.from("post-videos").upload(original, LOC_MOV, { contentType: "video/quicktime" });
    expect(up.error).toBeNull();
    const body = `元の動画 ${rnd()}`;
    await sql(`insert into public.posts (author_id, body, video_path) values (${lit(seller.id)}, ${lit(body)}, ${lit(original)})`);
    await loginAs(context, seller);
    await page.goto("/mypage/tweets");
    const item = page.locator(".tweet-log-item", { hasText: body });
    await item.getByRole("button", { name: "編集" }).click();
    // 元の動画を外して、新しい動画を上げ終わる
    await item.getByRole("button", { name: "動画を外す" }).click();
    await item.getByLabel("動画を選ぶ").setInputFiles({ name: "IMG_0007.MOV", mimeType: "video/quicktime", buffer: LOC_MOV });
    await expect(item.getByRole("button", { name: "動画を外す" })).toBeVisible({ timeout: 45_000 });
    expect(await stored("post-videos", seller.id), "試験の形: 元の動画と新しい動画").toBe(2);
    await item.getByRole("button", { name: "やめる" }).click();
    await expect.poll(() => stored("post-videos", seller.id), { timeout: 15_000, message: "新しい動画は消え、元の動画だけ残る" }).toBe(1);
    await expect.poll(() => stored("post-images", seller.id), { timeout: 15_000, message: "新しい動画の絵も消える" }).toBe(0);
    const { data } = await admin().storage.from("post-videos").list(seller.id);
    expect((data ?? []).map((x) => `${seller.id}/${x.name}`)).toEqual([original]);
    expect((await postOf(seller.id, body)).video_path, "つぶやきの動画は元のまま").toBe(original);
  });

  test("写真を上げている最中に「やめる」→すぐに編集し直して写真を上げると、前の上げが終わっても、保存は上げ終わるまで押せない", async ({ page, context }) => {
    test.setTimeout(120_000);
    const seller = await freshSeller("pv-imgbusy");
    const body = `写真の上げ中 ${rnd()}`;
    await seedPost(seller, body);
    await loginAs(context, seller);
    await page.goto("/mypage/tweets");
    const item = page.locator(".tweet-log-item", { hasText: body });
    // 1枚目の上げは4秒、2枚目の上げは12秒遅らせる
    const delays = [4_000, 12_000];
    let started = 0;
    const done: boolean[] = [];
    await page.route("**/mypage/tweets", async (route) => {
      const req = route.request();
      if (req.method() !== "POST" || !req.headers()["next-action"] || !(req.headers()["content-type"] ?? "").includes("multipart")) return route.continue();
      const i = started++;
      await new Promise((r) => setTimeout(r, delays[i] ?? 0));
      await route.continue();
      done[i] = true;
    });
    const photo = { name: "photo.png", mimeType: "image/png", buffer: await pngImage("#fc9", 600, 800) };
    await item.getByRole("button", { name: "編集" }).click();
    await item.locator('input[type="file"][accept^="image"]').setInputFiles(photo);
    await expect.poll(() => started, { timeout: 30_000 }).toBe(1);
    await item.getByRole("button", { name: "やめる" }).click();
    await item.getByRole("button", { name: "編集" }).click();
    await item.locator('input[type="file"][accept^="image"]').setInputFiles(photo);
    await expect.poll(() => started, { timeout: 30_000 }).toBe(2);
    // 1枚目（やめた方）の上げが終わったあとも、2枚目を上げている間は保存できない
    await expect.poll(() => done[0] === true, { timeout: 30_000 }).toBe(true);
    await page.waitForTimeout(1_000);
    expect(done[1], "試験の形: 2枚目はまだ上げている").not.toBe(true);
    await expect(item.getByRole("button", { name: "保存する" }), "上げ中は保存できない").toBeDisabled();
    await expect.poll(() => done[1] === true, { timeout: 30_000 }).toBe(true);
    await expect(item.locator(".pt-uploader-item")).toHaveCount(1);
    await expect(item.getByRole("button", { name: "保存する" })).toBeEnabled();
    await page.unroute("**/mypage/tweets");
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

    // キャラの一覧の「管理する」の先のつぶやきから、つぶやきの画面を、そのキャラを選んだ状態で開く
    await page.goto(`/admin/characters?q=${encodeURIComponent(chara.nickname)}`);
    await page.getByRole("row").filter({ hasText: chara.nickname }).getByRole("link", { name: "管理する" }).click();
    await expect(page).toHaveURL(new RegExp(`/admin/characters/${chara.id}`));
    await page.goto(`/admin/tweets?as=${chara.id}`);
    await expect(page).toHaveURL(new RegExp(`/admin/tweets\\?as=${chara.id}$`));
    const picker = page.getByLabel("つぶやくキャラ");
    await expect(picker).toHaveValue(chara.id);
    // 本物の売手は選べない（キャラだけが並ぶ）
    await expect(picker.locator("option", { hasText: real.nickname })).toHaveCount(0);

    const body = `キャラの動画 ${rnd()}`;
    await page.getByRole("textbox", { name: "つぶやきの本文" }).fill(body);
    await pickVideo(page, { name: "clip.MOV", mimeType: "video/quicktime", buffer: LOC_MOV });
    await page.getByRole("button", { name: "つぶやく" }).click();
    await expect(page.locator(".pt-msg.ok")).toContainText("キャラとしてつぶやきました。");

    const post = await postOf(chara.id, body);
    expect(post.video_path).toMatch(new RegExp(`^${chara.id}/${UUID}\\.mov$`));
    const res = await request.get(publicVideo(post.video_path!));
    expect(res.status()).toBe(200);
    expect((await res.body()).includes(LAT), "緯度経度が残っていない").toBe(false);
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

test.describe("管理画面でキャラを替えたとき", () => {
  test("上げて投稿していない動画と最初のコマの絵は、前のキャラの置き場からすぐに消える", async ({ page, context }) => {
    test.setTimeout(120_000);
    const adm = await asAdmin(context);
    const a = await freshSeller("pv-switch-a");
    const b = await freshSeller("pv-switch-b");
    for (const c of [a, b]) {
      const r = await admin().rpc("admin_mark_character", { p_admin: adm.id, p_user: c.id, p_note: "E2E のキャラ" });
      if (r.error) throw new Error(`キャラの印を付けられませんでした: ${r.error.message}`);
    }
    await page.goto(`/admin/tweets?as=${a.id}`);
    await pickVideo(page, { name: "clip.MOV", mimeType: "video/quicktime", buffer: LOC_MOV });
    expect(await stored("post-videos", a.id), "試験の形: A のフォルダに動画が置かれた").toBe(1);
    expect(await stored("post-images", a.id), "試験の形: A のフォルダに最初のコマの絵も置かれた").toBe(1);
    // 投稿せずに B に替える
    await page.getByLabel("つぶやくキャラ").selectOption(b.id);
    await expect(page).toHaveURL(new RegExp(`/admin/tweets\\?as=${b.id}$`));
    await expect(page.getByText(`「${b.nickname}」としてつぶやきます。`)).toBeVisible();
    await expect(page.locator(".pp-vpick video"), "B の欄に A の動画を持ち越さない").toHaveCount(0);
    await expect.poll(() => stored("post-videos", a.id), { timeout: 15_000, message: "A の投稿していない動画は消える" }).toBe(0);
    await expect.poll(() => stored("post-images", a.id), { timeout: 15_000, message: "その絵も消える" }).toBe(0);
  });
});

test.describe("管理画面のつぶやきの一覧", () => {
  test("一覧でほかのキャラの名前を押すと、つぶやくキャラもそのキャラに替わる。一覧はキャラのつぶやきだけ", async ({ page, context }) => {
    const adm = await asAdmin(context);
    const a = await freshSeller("pv-chara-a");
    const b = await freshSeller("pv-chara-b");
    const real = await freshSeller("pv-real2");
    for (const c of [a, b]) {
      const r = await admin().rpc("admin_mark_character", { p_admin: adm.id, p_user: c.id, p_note: "E2E のキャラ" });
      if (r.error) throw new Error(`キャラの印を付けられませんでした: ${r.error.message}`);
    }
    const tag = rnd();
    await seedPost(a, `Aのつぶやき ${tag}`);
    await seedPost(b, `Bのつぶやき ${tag}`);
    await seedPost(real, `本物の売手のつぶやき ${tag}`);

    await page.goto(`/admin/tweets?as=${a.id}`);
    const picker = page.getByLabel("つぶやくキャラ");
    await expect(picker).toHaveValue(a.id);
    await page.getByRole("link", { name: "すべてのキャラ" }).click();
    await expect(page).toHaveURL(/\/admin\/tweets$/);
    // すべてのキャラの一覧: キャラのつぶやきは出て、本物の売手のつぶやきは出ない
    await expect(page.getByRole("row").filter({ hasText: `Aのつぶやき ${tag}` })).toHaveCount(1);
    await expect(page.getByRole("row").filter({ hasText: `Bのつぶやき ${tag}` })).toHaveCount(1);
    await expect(page.getByRole("row").filter({ hasText: `本物の売手のつぶやき ${tag}` })).toHaveCount(0);
    // B の名前を押すと、B だけの一覧になり、つぶやくキャラも B になる（前に選んだ A のままにならない）
    await page.getByRole("row").filter({ hasText: `Bのつぶやき ${tag}` }).getByRole("link", { name: b.nickname }).click();
    await expect(page).toHaveURL(new RegExp(`/admin/tweets\\?as=${b.id}$`));
    await expect(picker).toHaveValue(b.id);
    await expect(page.getByText(`「${b.nickname}」としてつぶやきます。`)).toBeVisible();
    // 選ぶ欄で A に替えると、URL も A になる
    await picker.selectOption(a.id);
    await expect(page).toHaveURL(new RegExp(`/admin/tweets\\?as=${a.id}$`));
    await expect(page.getByRole("row").filter({ hasText: `Aのつぶやき ${tag}` })).toHaveCount(1);
    await expect(page.getByRole("row").filter({ hasText: `Bのつぶやき ${tag}` })).toHaveCount(0);
  });
});

test.describe("退会したときの動画", () => {
  // 退会した人の公開ページは 404
  test.use({ consoleAllow: [/status of 404/] });

  test("運営が強制退会にすると、その人のつぶやきの動画と最初のコマの絵も、置き場からすぐに消える", async ({ page, context }) => {
    test.setTimeout(90_000);
    const seller = await freshSeller("pv-wd");
    // 確かめを通った動画と絵が置いてある形（中身はこの試験では見ない）
    const video = `${seller.id}/${crypto.randomUUID()}.mov`;
    const poster = `${seller.id}/${crypto.randomUUID()}.webp`;
    const up1 = await admin().storage.from("post-videos").upload(video, LOC_MOV, { contentType: "video/quicktime" });
    expect(up1.error).toBeNull();
    const up2 = await admin().storage.from("post-images").upload(poster, Buffer.from("RIFF\0\0\0\0WEBPVP8 "), { contentType: "image/webp" });
    expect(up2.error).toBeNull();
    await sql(
      `insert into public.posts (author_id, body, video_path, video_poster_path) values (${lit(seller.id)}, ${lit(`退会の前 ${rnd()}`)}, ${lit(video)}, ${lit(poster)})`,
    );
    expect(await stored("post-videos", seller.id)).toBe(1);
    expect(await stored("post-images", seller.id)).toBe(1);

    const adm = await asAdmin(context);
    const pre = await admin().rpc("admin_set_user_status", { p_admin: adm.id, p_user: seller.id, p_status: "suspended", p_reason: "E2E 下ごしらえ" });
    expect(pre.error).toBeNull();
    await page.goto(`/admin/users/${seller.id}`);
    await act(page, page, { button: "強制退会", reason: `E2E 動画の退会 ${rnd()}`, confirm: "退会させる", done: /^退会にしました。$/ });

    expect(await stored("post-videos", seller.id), "動画が置き場から消える").toBe(0);
    expect(await stored("post-images", seller.id), "最初のコマの絵も消える").toBe(0);
  });
});

test.describe("管理画面のつぶやきの一覧の「開く」", () => {
  test("確かめ中（held）のつぶやきには「開く」を出さない（公開のページは本人しか読めない）。公開中には出す", async ({ page, context }) => {
    const adm = await asAdmin(context);
    const chara = await freshSeller("pv-held");
    const r = await admin().rpc("admin_mark_character", { p_admin: adm.id, p_user: chara.id, p_note: "E2E のキャラ" });
    if (r.error) throw new Error(`キャラの印を付けられませんでした: ${r.error.message}`);
    const tag = rnd();
    await seedPost(chara, `公開中 ${tag}`);
    const held = await seedPost(chara, `確かめ中 ${tag}`);
    await sql(`update public.posts set status = 'held' where id = ${lit(held)}`);
    await page.goto(`/admin/tweets?as=${chara.id}`);
    await expect(page.getByRole("row").filter({ hasText: `公開中 ${tag}` }).getByRole("link", { name: "開く" })).toHaveCount(1);
    const heldRow = page.getByRole("row").filter({ hasText: `確かめ中 ${tag}` });
    await expect(heldRow).toHaveCount(1);
    await expect(heldRow.getByRole("link", { name: "開く" }), "開いても 404 になる所へは案内しない").toHaveCount(0);
  });
});
