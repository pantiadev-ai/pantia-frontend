/* 担当 A: 公開の画面（トップ・商品の検索・出品者・ランキング・つぶやき・静的ページ・お問い合わせ・robots・sitemap）。
   ほかの人の物が混ざるので、件数・並びは「自分で作った、乱数入りの名前の物」だけで確かめる */
import { admin, freshUser, lit, seedListing, sql, type Cast } from "./_db";
import { expect, test } from "./_fixtures";
import { RULES, anonClient, bulkListings, hidePosts, prefillHits, seedPost, setListingStatus, setProfile, tok, uniqueIp } from "./_a";
import { seedPendingOrder } from "./_b";
import { LIGHT_FEE, PROXY_BURDEN_RULE } from "../../lib/shipping";

/** 公開している（本人確認済みの）出品者を、乱数入りの名前で作る */
async function publicSeller(prefix: string): Promise<Cast> {
  return freshUser(prefix, { role: "seller", nickname: `E2E公開${tok()}` });
}

/** /items の検索欄に入れて「検索」を押す */
async function searchItems(page: import("@playwright/test").Page, q: string) {
  await page.getByRole("searchbox", { name: "キーワード" }).fill(q);
  await page.locator("button.search-btn").click();
}

const itemNames = (page: import("@playwright/test").Page) => page.locator("a.item-name");

/** 売り切れのカードの札と値段が、買える商品のカード（即日の札）と色で見分けがつく（改修リスト 行6） */
async function expectSoldStandsOut(sold: import("@playwright/test").Locator, available: import("@playwright/test").Locator) {
  const style = (l: import("@playwright/test").Locator, prop: "backgroundColor" | "color") =>
    l.evaluate((el, p) => getComputedStyle(el)[p], prop);
  await expect(available.locator(".item-badge")).toHaveText("即日");
  expect(await style(sold.locator(".item-badge"), "backgroundColor"), "SOLD の札の地の色").not.toBe(await style(available.locator(".item-badge"), "backgroundColor"));
  expect(await style(sold.locator(".item-price"), "color"), "売り切れの値段の色").not.toBe(await style(available.locator(".item-price"), "color"));
}

test.describe("トップページ", () => {
  test("新しく出品・つぶやきをすると、トップの新着と、みんなのつぶやきに出る", async ({ page }) => {
    const seller = await publicSeller("pub-top");
    const t = tok();
    const title = `E2Eトップ${t}`;
    const id = await seedListing(seller, { title, set: "published_at = now() + interval '2 minutes'" });
    const postId = await seedPost(seller, `E2Eトップのつぶやき ${t}`, { createdAt: "now() + interval '2 minutes'" });
    try {
      const res = await page.goto("/");
      expect(res?.status()).toBe(200);
      await expect(page.locator("a.item-title", { hasText: title })).toBeVisible();
      await expect(page.getByText(`E2Eトップのつぶやき ${t}`)).toBeVisible();
      // 数字の帯は DB の値（読めないと「-」になる）
      await expect(page.locator(".stat-item", { hasText: "公開中の商品" }).locator(".stat-num")).not.toHaveText("-");
      await expect(page.locator(".stat-item", { hasText: "登録出品者" }).locator(".stat-num")).not.toHaveText("-");
    } finally {
      await setListingStatus([id], "deleted");
      await hidePosts([postId]);
    }
  });

  test("トップの「公開中の商品」「即日発送の商品」の数と新着には、売り切れを入れない（改修リスト 行6）", async ({ page }) => {
    const seller = await publicSeller("pub-topsold");
    const t = tok();
    const statNum = (label: string) => page.locator(".stat-item", { hasText: label }).locator(".stat-num");
    await page.goto("/");
    await expect(statNum("公開中の商品")).not.toHaveText("-");
    const before = { all: await statNum("公開中の商品").innerText(), sameDay: await statNum("即日発送の商品").innerText() };
    // 一番新しい売り切れ（当日発送の既定は true）。新着のカードには SOLD の札が無いので、新着にも出さない
    const sold = await seedListing(seller, { title: `E2Eトップ売切${t}`, status: "sold", set: "published_at = now() + interval '3 minutes'" });
    try {
      await page.goto("/");
      await expect(statNum("公開中の商品")).toHaveText(before.all);
      await expect(statNum("即日発送の商品")).toHaveText(before.sameDay);
      await expect(page.locator("a.item-title", { hasText: `E2Eトップ売切${t}` })).toHaveCount(0);
    } finally {
      await setListingStatus([sold], "deleted");
    }
  });
});

test.describe("商品の検索（/items）", () => {
  test("題名や説明の言葉で検索すると、その商品だけが出る", async ({ page }) => {
    const seller = await publicSeller("pub-q");
    const t = tok();
    const a = await seedListing(seller, { title: `E2E題名${t}` });
    const b = await seedListing(seller, { title: `E2E説明だけ ${tok()}`, description: `説明の中にだけ ${t}x を書きました。` });
    try {
      await page.goto("/items");
      await searchItems(page, t);
      await expect(page).toHaveURL(new RegExp(`[?&]q=${t}`));
      await expect(page.locator(".result-count")).toContainText("2 件の商品");
      await expect(itemNames(page).filter({ hasText: `E2E題名${t}` })).toHaveCount(1);
      await expect(itemNames(page).filter({ hasText: "E2E説明だけ" })).toHaveCount(1);

      await searchItems(page, `${t}x`);
      await expect(page.locator(".result-count")).toContainText("1 件の商品");
      await expect(itemNames(page)).toHaveText([/E2E説明だけ/]);

      await searchItems(page, `${t}zz`);
      await expect(page.getByText("検索結果が見つかりませんでした")).toBeVisible();
    } finally {
      await setListingStatus([a, b], "deleted");
    }
  });

  test("カテゴリの札を押すと、そのカテゴリの商品だけになる", async ({ page }) => {
    const seller = await publicSeller("pub-cat");
    const t = tok();
    const ids = await bulkListings(seller, (i) => `E2E分類${t} ${["panty", "bra", "set"][i]}`, 3, {
      category: (i) => ["panty", "bra", "set"][i]!,
    });
    try {
      await page.goto(`/items?q=${t}`);
      await expect(page.locator(".result-count")).toContainText("3 件の商品");
      await page.locator("label.fchip", { hasText: "ブラジャー" }).click();
      await expect(page).toHaveURL(/categories=bra/);
      await expect(page).toHaveURL(new RegExp(`q=${t}`));
      await expect(page.locator(".result-count")).toContainText("1 件の商品");
      await expect(itemNames(page)).toHaveText([`E2E分類${t} bra`]);
    } finally {
      await setListingStatus(ids, "deleted");
    }
  });

  test("価格の下限と上限を入れて絞り込むと、その間の商品だけになる", async ({ page }) => {
    const seller = await publicSeller("pub-price");
    const t = tok();
    const prices = [1000, 5000, 9000];
    const ids = await bulkListings(seller, (i) => `E2E価格${t} ${prices[i]}`, 3, { price: (i) => prices[i]! });
    try {
      await page.goto(`/items?q=${t}`);
      await expect(page.locator(".result-count")).toContainText("3 件の商品");
      await page.getByLabel("価格の下限（円）").fill("2000");
      await page.getByLabel("価格の上限（円）").fill("8000");
      await page.locator("button.cat-apply").click();
      await expect(page).toHaveURL(/price_min=2000/);
      await expect(page.locator(".result-count")).toContainText("1 件の商品");
      await expect(itemNames(page)).toHaveText([`E2E価格${t} 5000`]);
    } finally {
      await setListingStatus(ids, "deleted");
    }
  });

  test("PC では、絞り込みは最初から左に開いていて、畳むための「絞り込み」ボタンは出ない", async ({ page }) => {
    await page.goto("/items");
    await expect(page.getByLabel("価格の下限（円）")).toBeVisible();
    await expect(page.getByRole("button", { name: /^絞り込み/ })).toBeHidden();
  });

  test("PC では、ヘッダーに文字のメニューが並び、スマホ用の「☰ メニュー」は出ない", async ({ page }) => {
    await page.goto("/help");
    const nav = page.getByRole("navigation", { name: "メインメニュー" });
    for (const name of ["女の子", "商品", "つぶやき", "ランキング", "ログイン"]) await expect(nav.getByRole("link", { name, exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "メニュー", exact: true })).toBeHidden();
  });

  test("並び替えで安い順・高い順を選ぶと、価格の順に並ぶ", async ({ page }) => {
    const seller = await publicSeller("pub-sort");
    const t = tok();
    const prices = [5000, 1000, 9000];
    const ids = await bulkListings(seller, (i) => `E2E並び${t} ${prices[i]}`, 3, { price: (i) => prices[i]! });
    try {
      await page.goto(`/items?q=${t}`);
      await page.getByLabel("並び替え").selectOption("price_asc");
      await expect(page).toHaveURL(/sort=price_asc/);
      await expect(itemNames(page)).toHaveText([`E2E並び${t} 1000`, `E2E並び${t} 5000`, `E2E並び${t} 9000`]);
      await page.getByLabel("並び替え").selectOption("price_desc");
      await expect(page).toHaveURL(/sort=price_desc/);
      await expect(itemNames(page)).toHaveText([`E2E並び${t} 9000`, `E2E並び${t} 5000`, `E2E並び${t} 1000`]);
      // 新着順（既定）は、あとから公開した物が先
      await page.getByLabel("並び替え").selectOption("new");
      // 既定の並びは URL から sort が外れる
      await expect(page).not.toHaveURL(/sort=/);
      await expect(itemNames(page)).toHaveText([`E2E並び${t} 9000`, `E2E並び${t} 1000`, `E2E並び${t} 5000`]);
    } finally {
      await setListingStatus(ids, "deleted");
    }
  });

  test("30件を検索すると、1ページ目は24件で、次のページに残りの6件が出る", async ({ page }) => {
    const seller = await publicSeller("pub-page");
    const t = tok();
    const ids = await bulkListings(seller, (i) => `E2E頁${t} ${String(i).padStart(2, "0")}`, 30, {
      publishedAt: "now() - interval '1 day'",
    });
    try {
      await page.goto(`/items?q=${t}`);
      await expect(page.locator(".result-count")).toContainText("30 件の商品");
      await expect(itemNames(page)).toHaveCount(24);
      const first = await itemNames(page).allTextContents();
      await page.getByRole("link", { name: "次のページ" }).click();
      await expect(page).toHaveURL(/page=2/);
      await expect(itemNames(page)).toHaveCount(6);
      const second = await itemNames(page).allTextContents();
      // 1ページ目と2ページ目に同じ物が出ない・合わせて30件
      expect(new Set([...first, ...second]).size).toBe(30);
      await page.getByRole("link", { name: "前のページ" }).click();
      await expect(itemNames(page)).toHaveCount(24);
    } finally {
      await setListingStatus(ids, "deleted");
    }
  });

  test("記号（% _ , ( ) \" ' \\）で検索しても、画面が壊れずに結果が出る", async ({ page }) => {
    await page.goto("/items");
    for (const q of ["%", "_", ",", "(", ")", '"', "'", "\\", `%_,()"'\\ 検索`, "a,b.c:d(e)"]) {
      await searchItems(page, q);
      // 件数か「見つかりませんでした」のどちらかが出れば、画面は壊れていない
      await expect(page.locator(".result-count").or(page.getByText("検索結果が見つかりませんでした")), q).toBeVisible();
      await expect(page.getByText("商品を読み込めませんでした")).toHaveCount(0);
    }
  });

  test("記号を含む題名を、その記号のまま検索すると見つかる", async ({ page }) => {
    const seller = await publicSeller("pub-sym");
    const t = tok();
    const title = `E2E記号${t} 50%_OFF(黒)`;
    const id = await seedListing(seller, { title });
    try {
      await page.goto("/items");
      await searchItems(page, `${t} 50%_OFF(黒)`);
      await expect(itemNames(page).filter({ hasText: title })).toHaveCount(1);
    } finally {
      await setListingStatus([id], "deleted");
    }
  });
});

test.describe("出してはいけない商品", () => {
  test.use({ consoleAllow: [/status of 404/] });

  test("入金待ちの注文がある商品は、一覧のカードにも「取引中」と出て NEW の札は隠れ、注文が取り消されると消える（一覧の取引中）", async ({ page }) => {
    const seller = await publicSeller("pub-resv");
    const buyer = await freshUser("pub-resv-b", { role: "buyer" });
    const t = tok();
    const reservedId = await seedListing(seller, { title: `E2E取引${t} 押さえ` });
    await seedListing(seller, { title: `E2E取引${t} 空き` });
    try {
      const order = await seedPendingOrder(buyer, [reservedId]);
      await page.goto(`/items?q=${t}`);
      const card = (name: string) => page.locator(".cat-card", { has: page.locator("a.item-name", { hasText: `E2E取引${t} ${name}` }) });
      await expect(card("押さえ").locator(".cat-reserved")).toHaveText("⏳ 取引中");
      await expect(card("押さえ").locator(".item-new")).toHaveCount(0);
      await expect(card("空き").locator(".cat-reserved")).toHaveCount(0);
      await expect(card("空き").locator(".item-new")).toHaveText("NEW");
      // 詳細も同じ判定
      await page.goto(`/items/${reservedId}`);
      await expect(page.getByText("⏳ 取引中")).toBeVisible();

      // 注文が取り消されると、一覧の「取引中」も消える
      await sql(`update public.orders set status = 'cancelled', cancelled_at = now(), cancel_reason = 'buyer_cancelled' where group_id = ${lit(order.groupId)}`);
      await page.goto(`/items?q=${t}`);
      await expect(card("押さえ").locator("a.item-name")).toBeVisible();
      await expect(card("押さえ").locator(".cat-reserved")).toHaveCount(0);
    } finally {
      await sql(`update public.listings set status = 'deleted' where seller_id = ${lit(seller.id)}`);
    }
  });

  test("下書き・非公開・運営の非表示は一覧に出ず詳細は404、売り切れは一覧の後ろに SOLD の札つきで出て詳細は売り切れと出る", async ({ page }) => {
    const seller = await publicSeller("pub-hide");
    const t = tok();
    const ids: Record<string, string> = {};
    for (const status of ["published", "draft", "private", "hidden", "sold"] as const) {
      // 売り切れの方を新しくしておく（新着順でも後ろに回るかを見る）
      const set = status === "sold" ? "published_at = now() + interval '1 minute'" : undefined;
      ids[status] = await seedListing(seller, { title: `E2E状態${t} ${status}`, status, set });
    }
    try {
      await page.goto(`/items?q=${t}`);
      // 売り切れも一覧に残し、買える商品の後ろに並べる（改修リスト 行6）
      await expect(page.locator(".result-count")).toContainText("2 件の商品");
      await expect(itemNames(page)).toHaveText([`E2E状態${t} published`, `E2E状態${t} sold`]);
      const soldCard = page.locator(".cat-card", { has: page.locator("a.item-name", { hasText: `E2E状態${t} sold` }) });
      await expect(soldCard).toHaveClass(/cat-soldout/);
      await expect(soldCard.locator(".item-badge")).toHaveText("SOLD");
      await expectSoldStandsOut(soldCard, page.locator(".cat-card", { has: page.locator("a.item-name", { hasText: `E2E状態${t} published` }) }));
      // 売り切れの写真には暗い膜と「SOLD OUT／売り切れ」が重なり、買える商品には重ならない（先方の声 ㉙）
      await expect(soldCard.getByTestId("sold-mask")).toHaveText(/SOLD OUT\s*売り切れ/);
      await expect(
        page.locator(".cat-card", { has: page.locator("a.item-name", { hasText: `E2E状態${t} published` }) }).getByTestId("sold-mask"),
      ).toHaveCount(0);
      // 膜があっても、写真の真ん中を押せば商品ページへ行ける（膜は押すのを妨げない。押すのを受けるのはカード全体に広げた商品名のリンク）
      const thumb = await soldCard.locator(".item-thumb").boundingBox();
      if (!thumb) throw new Error("売り切れのカードの写真の位置が取れない");
      await page.mouse.click(thumb.x + thumb.width / 2, thumb.y + thumb.height / 2);
      await expect(page).toHaveURL(new RegExp(`/items/${ids.sold}$`));
      await expect(page.locator(".main-img").getByTestId("sold-mask")).toBeVisible();

      for (const status of ["draft", "private", "hidden"]) {
        const res = await page.goto(`/items/${ids[status]}`);
        expect(res?.status(), status).toBe(404);
        await expect(page.getByRole("heading", { name: "ページが見つかりません" })).toBeVisible();
      }
      const sold = await page.goto(`/items/${ids.sold}`);
      expect(sold?.status()).toBe(200);
      await expect(page.getByText("この商品は売り切れました。")).toBeVisible();

      // ログインしていない人の Supabase でも、下書き・非公開・非表示は読めない（RLS）
      const { data, error } = await anonClient()
        .from("listings")
        .select("id")
        .in("id", [ids.draft!, ids.private!, ids.hidden!]);
      expect(error).toBeNull();
      expect(data ?? []).toEqual([]);
    } finally {
      await setListingStatus(Object.values(ids), "deleted");
    }
  });

  test("フォロワー限定の商品は、ログインしていない人の一覧と sitemap に出ない", async ({ page, request }) => {
    const seller = await publicSeller("pub-fol");
    const t = tok();
    const id = await seedListing(seller, { title: `E2E限定${t}`, set: "followers_only = true" });
    try {
      await page.goto(`/items?q=${t}`);
      await expect(page.getByText("検索結果が見つかりませんでした")).toBeVisible();
      const xml = await (await request.get("/sitemap.xml")).text();
      expect(xml).not.toContain(`/items/${id}`);
    } finally {
      await setListingStatus([id], "deleted");
    }
  });
});

test.describe("止まった出品者は出さない", () => {
  test.use({ consoleAllow: [/status of 404/] });

  const STATES: { name: string; set: Record<string, string> }[] = [
    { name: "停止", set: { status: "suspended" } },
    { name: "退会", set: { status: "withdrawn" } },
    { name: "本人確認の審査中", set: { kyc_status: "pending" } },
  ];
  for (const s of STATES) {
    test(`出品者が${s.name}になると、出品者のページ・商品・つぶやき・検索・sitemap から消える`, async ({ page, request }) => {
      const seller = await publicSeller("pub-st");
      const t = tok();
      const id = await seedListing(seller, { title: `E2E止め${t}` });
      const postId = await seedPost(seller, `E2E止めのつぶやき ${t}`);
      // sitemap はフォロワーの多い順に、一度に読める件数まで。検証用の DB には試験の出品者が大勢いるので、先頭に入れる
      await sql(`update public.profiles set follower_count = 1000000 where id = '${seller.id}'`);
      try {
        // 前: 出ている
        expect((await page.goto(`/sellers/${seller.id}?tab=items`))?.status()).toBe(200);
        await expect(page.getByText(seller.nickname).first()).toBeVisible();
        await expect(page.getByRole("tabpanel").getByText(`E2E止め${t}`)).toBeVisible();
        expect(await (await request.get("/sitemap.xml")).text()).toContain(`/sellers/${seller.id}`);

        await setProfile(seller, s.set);

        expect((await page.goto(`/sellers/${seller.id}`))?.status()).toBe(404);
        expect((await page.goto(`/items/${id}`))?.status()).toBe(404);
        await page.goto(`/items?q=${t}`);
        await expect(page.getByText("検索結果が見つかりませんでした")).toBeVisible();
        await page.goto(`/sellers?q=${encodeURIComponent(seller.nickname)}`);
        await expect(page.getByText("その名前の女の子は見つかりませんでした")).toBeVisible();
        await page.goto(`/tweets?q=${t}`);
        await expect(page.locator("article.tweet-card")).toHaveCount(0);
        const xml = await (await request.get("/sitemap.xml")).text();
        expect(xml).not.toContain(`/sellers/${seller.id}`);
        expect(xml).not.toContain(`/items/${id}`);
      } finally {
        await setListingStatus([id], "deleted");
        await hidePosts([postId]);
      }
    });
  }
});

test.describe("出品者・ランキング・つぶやき", () => {
  test("出品者の名前で探すと一覧に出て、押すとその人のページに商品とつぶやきが出る", async ({ page }) => {
    const seller = await publicSeller("pub-sel");
    const t = tok();
    const id = await seedListing(seller, { title: `E2E出品者の商品${t}` });
    const postId = await seedPost(seller, `E2E出品者のつぶやき ${t}`);
    try {
      await page.goto("/sellers");
      await page.getByRole("searchbox", { name: "女の子の名前で検索" }).fill(seller.nickname);
      await page.getByRole("searchbox", { name: "女の子の名前で検索" }).press("Enter");
      await expect(page).toHaveURL(/\/sellers\?q=/);
      await expect(page.getByText("1 人の女の子")).toBeVisible();
      await page.locator("a.cat-seller-name", { hasText: seller.nickname }).click();
      await expect(page).toHaveURL(`/sellers/${seller.id}`);
      // 出品とつぶやきは、それぞれのタブを押すと出る
      await page.getByRole("tab", { name: /^出品中/ }).click();
      await expect(page.getByRole("tabpanel").getByText(`E2E出品者の商品${t}`)).toBeVisible();
      await page.getByRole("tab", { name: /つぶやき/ }).click();
      await expect(page.getByRole("tabpanel").getByText(`E2E出品者のつぶやき ${t}`)).toBeVisible();
    } finally {
      await setListingStatus([id], "deleted");
      await hidePosts([postId]);
    }
  });

  test("出品者のページでは、売り切れも SOLD の札つきで後ろに出て、「出品中」の数には売り切れを数えない", async ({ page }) => {
    const seller = await publicSeller("pub-soldtab");
    const t = tok();
    const pub = await seedListing(seller, { title: `E2E出品中${t}` });
    const sold = await seedListing(seller, { title: `E2E売切済${t}`, status: "sold", set: "published_at = now() + interval '1 minute'" });
    try {
      await page.goto(`/sellers/${seller.id}`);
      await page.getByRole("tab", { name: /^出品中/ }).click();
      await expect(page.getByRole("tab", { name: /^出品中/ })).toHaveText("出品中 (1)");
      const panel = page.getByRole("tabpanel");
      await expect(panel.locator("a.item-name")).toHaveText([`E2E出品中${t}`, `E2E売切済${t}`]);
      await expect(panel.locator(".cat-card", { hasText: `E2E売切済${t}` }).locator(".item-badge")).toHaveText("SOLD");
      await expectSoldStandsOut(panel.locator(".cat-card", { hasText: `E2E売切済${t}` }), panel.locator(".cat-card", { hasText: `E2E出品中${t}` }));
      // 商品の詳細の「他の商品」は、買える物だけ（売り切れは出さない）
      await page.goto(`/items/${pub}`);
      await expect(page.locator(".rel-card")).toHaveCount(0);
      await expect(page.getByText("他に公開中の商品はありません")).toBeVisible();
    } finally {
      await setListingStatus([pub, sold], "deleted");
    }
  });

  // 一度もログインしていない出品者（運営の代理登録など）は最終ログインの時刻が無い（2026-11-09 に写真で見つけた）
  test("一度もログインしていない出品者のページは、名前の下に空の札が出ず、最終ログインは「—」", async ({ page }) => {
    const seller = await publicSeller("pub-nev");
    await page.goto(`/sellers/${seller.id}`);
    const tags = page.locator(".profile-tags .ptag");
    for (const text of await tags.allInnerTexts()) expect(text.trim(), "空の札").not.toBe("");
    // ログイン中の表示を隠す設定（既定）では、最終ログインの行ごと出さない（改修リスト 行9）
    await expect(page.locator(".info-row", { hasText: "最終ログイン" })).toHaveCount(0);
    // 出す設定のときは「—」。この試験の中だけ出し、終わったら戻す
    await sql(`update public.site_settings set show_presence = true where id`);
    try {
      await page.reload();
      for (const text of await tags.allInnerTexts()) expect(text.trim(), "空の札").not.toBe("");
      await expect(page.locator(".info-row", { hasText: "最終ログイン" }).locator(".info-val")).toHaveText("—");
    } finally {
      await sql(`update public.site_settings set show_presence = false where id`);
    }
  });

  test("% や _ を入れて出品者を探しても、全員が出たりエラーになったりしない", async ({ page }) => {
    for (const q of ["%", "_", "%_%", '",()']) {
      const res = await page.goto(`/sellers?q=${encodeURIComponent(q)}`);
      expect(res?.status(), q).toBe(200);
      await expect(page.getByText("その名前の女の子は見つかりませんでした")).toBeVisible();
    }
  });

  test("トップの検索欄（商品・出品者を検索）に出品者の名前を入れると、その出品者の商品が出る", async ({ page }) => {
    const seller = await publicSeller("pub-hdr");
    const id = await seedListing(seller, { title: `E2Eヘッダー${tok()}` });
    try {
      await page.goto("/");
      const box = page.getByRole("searchbox", { name: "商品・出品者を検索" });
      await box.fill(seller.nickname);
      await box.press("Enter");
      await expect(page).toHaveURL(/\/items\?/);
      await expect(itemNames(page).filter({ hasText: "E2Eヘッダー" })).toHaveCount(1);
    } finally {
      await setListingStatus([id], "deleted");
    }
  });

  test("今週お気に入りが付いた商品は、商品のランキングに出る", async ({ page }) => {
    const seller = await publicSeller("pub-rank");
    const title = `E2Eランク${tok()}`;
    const id = await seedListing(seller, { title });
    const buyers: Cast[] = [];
    try {
      // 50位の点を見て、それを抜く数だけお気に入りを付ける（同点はこれまでのお気に入りの数で並ぶので、それを大きくする）
      // 点数は公開の返り値に無いので、運営用の並びで読む（0044）
      const { data } = await admin().rpc("weekly_ranking_rows", { p_kind: "listings", p_limit: 50 });
      const rows = (data ?? []) as { score: number }[];
      const need = rows.length >= 50 ? Number(rows[rows.length - 1]!.score) : 0;
      test.skip(need > 6, `50位の点が高すぎて、試験で抜けない（${need}点）`);
      for (let i = 0; i < need; i++) buyers.push(await freshUser("pub-rank-b", { role: "buyer" }));
      if (buyers.length) await sql(`insert into public.favorites (user_id, listing_id) values ${buyers.map((b) => `(${lit(b.id)}, ${lit(id)})`).join(",")}`);
      await sql(`update public.listings set like_count = 1000000 where id = ${lit(id)}`);

      await page.goto("/ranking");
      await page.locator("a.cat-tab", { hasText: "商品" }).click();
      await expect(page).toHaveURL(/tab=listings/);
      const row = page.locator("a.cat-rank-title", { hasText: title });
      await expect(row).toHaveAttribute("href", `/items/${id}`);
    } finally {
      if (buyers.length) await sql(`delete from public.favorites where listing_id = ${lit(id)}`);
      await setListingStatus([id], "deleted");
    }
  });

  test("出品者のランキングには、公開している出品者だけが DB と同じ数だけ並ぶ", async ({ page }) => {
    await page.goto("/ranking");
    const links = page.locator("a.cat-rank-title");
    const { data } = await anonClient().rpc("weekly_ranking", { p_kind: "sellers", p_limit: 50 });
    const expected = ((data ?? []) as unknown[]).length;
    await expect(links).toHaveCount(expected);
    const ids = (await links.evaluateAll((els) => els.map((e) => (e as HTMLAnchorElement).getAttribute("href") ?? ""))).map((h) =>
      h.replace("/sellers/", ""),
    );
    if (ids.length > 0) {
      const ok = await sql<{ n: number }>(`
        select count(*)::int as n from public.profiles
        where id in (${ids.map(lit).join(",")}) and role = 'seller' and status = 'active' and kyc_status = 'approved'`);
      expect(ok[0]!.n).toBe(ids.length);
    }
  });

  test("つぶやきを本文の言葉やタグで絞ると、そのつぶやきだけが出る", async ({ page }) => {
    const seller = await publicSeller("pub-tw");
    const t = tok();
    const p1 = await seedPost(seller, `E2Eつぶやき本文 ${t} #e2e${t}`);
    const p2 = await seedPost(seller, `E2Eつぶやき別 ${t}`);
    try {
      await page.goto("/tweets");
      await page.getByRole("searchbox", { name: "つぶやきを検索" }).fill(t);
      await page.getByRole("searchbox", { name: "つぶやきを検索" }).press("Enter");
      await expect(page.getByText(`「${t}」を含むつぶやき`)).toBeVisible();
      await expect(page.locator("article.tweet-card")).toHaveCount(2);
      await page.goto(`/tweets?tag=e2e${t}`);
      await expect(page.getByText(`#e2e${t} のつぶやき`)).toBeVisible();
      await expect(page.locator("article.tweet-card")).toHaveCount(1);
      await expect(page.locator("article.tweet-card")).toContainText(`E2Eつぶやき本文 ${t}`);
    } finally {
      await hidePosts([p1, p2]);
    }
  });
});

test.describe("静的なページ", () => {
  const PAGES = [
    { path: "/help", h1: "ヘルプ" },
    { path: "/terms", h1: "利用規約" },
    { path: "/privacy", h1: "プライバシーポリシー" },
    { path: "/legal", h1: "特定商取引法に基づく表記" },
    { path: "/contact", h1: "お問い合わせ" },
    { path: "/how-to-buy", h1: "購入の流れ" },
  ];
  for (const p of PAGES) {
    test(`${p.path} を開くと、見出しと題名が出る`, async ({ page }) => {
      const res = await page.goto(p.path);
      expect(res?.status()).toBe(200);
      await expect(page.getByRole("heading", { level: 1, name: new RegExp(p.h1) })).toBeVisible();
      await expect(page).toHaveTitle(`${p.h1} - パンティア`);
    });
  }

  // PC の左の目次は縦に1項目ずつ並ぶ（先方の声 ㊲ 2026-12-04。見出しのメニュー用の nav の指定が目次にも効き、横一列で字が縦に積まれていた）
  for (const path of ["/privacy", "/terms", "/help", "/contact", "/how-to-buy"]) {
    test(`${path} の PC の目次は、項目が縦に並び、箱からはみ出さない`, async ({ page }) => {
      await page.setViewportSize({ width: 1280, height: 900 });
      await page.goto(path);
      const toc = page.locator("aside.toc");
      await expect(toc).toBeVisible();
      const box = await toc.boundingBox();
      const items = await toc.locator(".toc-item").evaluateAll((els) =>
        els.map((e) => {
          const r = e.getBoundingClientRect();
          return { x: r.x, y: r.y, w: r.width, right: r.right };
        }),
      );
      expect(items.length, "目次の項目").toBeGreaterThan(1);
      for (let i = 1; i < items.length; i++) {
        expect(items[i].y, `${i + 1}番目は前の項目より下`).toBeGreaterThan(items[i - 1].y);
        expect(Math.abs(items[i].x - items[0].x), `${i + 1}番目は左がそろう`).toBeLessThan(2);
      }
      for (const it of items) {
        expect(it.w, "項目の幅（字が縦に積まれない）").toBeGreaterThan(120);
        expect(it.right, "目次の箱からはみ出さない").toBeLessThanOrEqual(box!.x + box!.width);
      }
    });
  }

  test("特商法のページを開くと、手数料・支払い方法が DB の設定から出る", async ({ page }) => {
    await page.goto("/legal");
    await expect(page.getByText(/サービス手数料 \d+(\.\d)?%/)).toBeVisible();
    await expect(page.locator("tr", { hasText: "支払い方法" })).toBeVisible();
  });

  test("特商法のページに運営事業者の情報が出て、仮の表示（赤字の（ ））と対応時間の欄が無い", async ({ page }) => {
    await page.goto("/legal");
    const row = (label: string) => page.locator("tr", { has: page.locator("td, th", { hasText: new RegExp(`^${label}$`) }) });
    // 会社名と責任者名は画像だけで出す（先方の依頼 2026-12-29）。文字としては、ページのどこにも載せない
    for (const [label, alt, file] of [
      ["運営事業者（販売業者）", "運営事業者の会社名", "legal-operator"],
      ["運営統括責任者", "運営統括責任者の氏名", "legal-officer"],
    ]) {
      const img = row(label).getByRole("img", { name: alt });
      await expect(img).toBeVisible();
      await expect(img, `${label}の画像の取り違え`).toHaveAttribute("src", new RegExp(`/${file}\\.`));
      await expect.poll(() => img.evaluate((el: HTMLImageElement) => el.naturalWidth), `${label}の画像が読める`).toBeGreaterThan(0);
    }
    expect(await page.content()).not.toMatch(/スタイルオブクリエイト|近藤|長谷山/);
    await expect(row("所在地")).toContainText("〒980-0013");
    await expect(row("所在地")).toContainText("宮城県仙台市青葉区花京院2-1-61 オークツリー仙台2階");
    await expect(row("電話番号")).toContainText("070-8556-1794");
    await expect(row("電話番号")).toContainText("お電話でのお問い合わせは受け付けておりません");
    await expect(row("メールアドレス").getByRole("link", { name: "info@pan-tia.com" })).toHaveAttribute("href", "mailto:info@pan-tia.com");
    await expect(row("お問い合わせ").getByRole("link", { name: "お問い合わせフォーム" })).toHaveAttribute("href", "/contact");
    await expect(page.locator(".pt-fill")).toHaveCount(0);
    await expect(page.getByText("対応時間")).toHaveCount(0);
  });

  // 購入の流れ（先方の依頼 2026-12-07）。支払い方法・期限・振込先・料金は、文に書き込まず設定から出す
  test("購入の流れのページは、支払い方法・期限・振込先・オプションの料金・自動の取引完了の日数を DB の設定から出す", async ({ page }) => {
    type Row = {
      transfer_enabled: boolean;
      transfer_bank: string;
      transfer_branch: string;
      transfer_type: string;
      transfer_number: string;
      transfer_holder: string;
      extend_fee_per_day: number;
      video_fee: number;
      anonymous_fee: number;
      auto_complete_days: number;
    };
    const COLS =
      "transfer_enabled, transfer_bank, transfer_branch, transfer_type, transfer_number, transfer_holder, extend_fee_per_day, video_fee, anonymous_fee, auto_complete_days";
    const [before] = await sql<Row>(`select ${COLS} from public.site_settings`);
    const yen = (n: number) => `¥${n.toLocaleString("ja-JP")}`;
    const t = tok();
    // 試験用の、実在しない口座
    const acct = { bank: `E2E流れ銀行${t}`, branch: `流れ${t}支店`, number: String(Date.now()).slice(-7), holder: `E2E ナガレ${t}` };
    try {
      // 振込を受け付けていない間は、振込先を出さない
      await sql(`update public.site_settings set transfer_enabled = false where id`);
      await page.goto("/how-to-buy");
      await expect(page.getByRole("heading", { level: 1, name: /購入の流れ/ })).toBeVisible();
      await expect(page.getByTestId("howto-transfer-account")).toHaveCount(0);

      await sql(`update public.site_settings set transfer_bank = ${lit(acct.bank)}, transfer_branch = ${lit(acct.branch)}, transfer_type = 'checking',
                   transfer_number = ${lit(acct.number)}, transfer_holder = ${lit(acct.holder)}, transfer_enabled = true where id`);
      await page.goto("/how-to-buy");
      const pay = page.locator("#step4");
      await expect(pay.getByTestId("howto-pay-methods")).toContainText("銀行振込");
      await expect(pay).toContainText("銀行振込は72時間");
      const account = pay.getByTestId("howto-transfer-account");
      await expect(account).toContainText(`${acct.bank} ${acct.branch}`);
      await expect(account).toContainText(`当座 ${acct.number}`);
      await expect(account).toContainText(acct.holder);
      await expect(pay).toContainText(`1日${yen(before.extend_fee_per_day)}`);
      await expect(pay).toContainText(yen(before.video_fee));
      await expect(pay).toContainText(yen(before.anonymous_fee));
      await expect(page.locator("#step6")).toContainText(`${before.auto_complete_days}日`);
    } finally {
      await sql(`update public.site_settings set transfer_enabled = ${lit(before.transfer_enabled)}, transfer_bank = ${lit(before.transfer_bank)},
                   transfer_branch = ${lit(before.transfer_branch)}, transfer_type = ${lit(before.transfer_type)},
                   transfer_number = ${lit(before.transfer_number)}, transfer_holder = ${lit(before.transfer_holder)} where id`);
    }
  });

  test("フッターとヘルプの「購入の流れ」から、購入の流れのページへ行ける", async ({ page }) => {
    await page.goto("/");
    await page.locator("footer").getByRole("link", { name: "購入の流れ" }).click();
    await expect(page).toHaveURL(/\/how-to-buy$/);
    await expect(page.getByRole("heading", { level: 1, name: /購入の流れ/ })).toBeVisible();

    await page.goto("/help");
    await page.locator("#h4").getByRole("link", { name: "購入の流れ" }).click();
    await expect(page).toHaveURL(/\/how-to-buy$/);
  });

  // 郵便局留め（先方の依頼 2026-12-20）。規約の 8・9・10・13 とヘルプに決まりを書く
  test("利用規約の 8・9・10・13 に、郵便局留めの決まり（日本郵便限定・氏名の開示・本人確認書類・保管期限・期限切れの扱い）がある", async ({ page }) => {
    await page.goto("/terms");
    await expect(page.locator(".updated-badge")).toContainText("最終更新：2026年12月22日");

    const s8 = page.locator("#s8");
    await expect(s8.getByRole("heading", { level: 3, name: "郵便局留めで受け取る場合" })).toBeVisible();
    await expect(s8).toContainText("日本郵便のレターパックライトだけ");
    await expect(s8).toContainText("受取人の氏名（フルネーム）");
    await expect(s8).toContainText("本人確認書類");
    await expect(s8).toContainText("原則10日間");
    await expect(s8).toContainText("購入者の責任");

    const row = page.locator("#s9 tr", { hasText: "郵便局留めの保管期限" });
    await expect(row).toContainText("原則キャンセル・返金はできません");
    await expect(row).toContainText("再送にかかる送料は購入者のご負担");

    const s10 = page.locator("#s10");
    await expect(s10).toContainText("郵便局留め");
    await expect(s10).toContainText("ご自宅の住所は出品者に見えません");
    await expect(s10).toContainText("受取人の氏名は出品者に見えます");

    const s13 = page.locator("#s13");
    await expect(s13).toContainText("郵便局留めで、保管期限が過ぎた");
    await expect(s13).toContainText("本人確認書類");
  });

  test("ヘルプの「発送・受け取り」に郵便局留めの質問があり、開くと答えと規約への道が出る", async ({ page }) => {
    await page.goto("/help");
    const h6 = page.locator("#h6");
    for (const q of ["郵便局留めとは？", "郵便局留めで受け取るときの注意は？", "郵便局留めの保管期限が過ぎてしまいました", "郵便局留めの注文はどう送ればいい？（出品者）"]) {
      await expect(h6.locator("summary", { hasText: q }), q).toBeVisible();
    }
    const expired = h6.locator("details", { has: page.locator("summary", { hasText: "郵便局留めの保管期限が過ぎてしまいました" }) });
    await expired.locator("summary").click();
    await expect(expired).toContainText("再送にかかる送料は購入者のご負担");
    await expect(expired.getByRole("link", { name: "利用規約 9" })).toHaveAttribute("href", "/terms#s9");

    const what = h6.locator("details", { has: page.locator("summary", { hasText: "郵便局留めとは？" }) });
    await what.locator("summary").click();
    await expect(what).toContainText("ご自宅の住所は出品者に伝わりません");

    // プライバシーポリシーの「相手に見える情報」にも1行
    await page.goto("/privacy");
    await expect(page.locator("#p4")).toContainText("郵便局留めの注文では");
  });

  // 出品者の取り消しで返すのは、その注文の代金（0033。同じ箱のほかの注文が届くときは、送料・代理配送料はそちらへ移る）
  test("利用規約 9・ヘルプ・購入の流れは、出品者の取り消しを「全額返金」と書かず、送料・代理配送料が同じ箱のほかの注文へ移ることを書く", async ({ page }) => {
    const moved = "同じ箱のほかの注文が届くときは、送料・代理配送料はそちらに移ります";

    await page.goto("/terms");
    const row = page.locator("#s9 tr", { hasText: "出品者都合でのキャンセル（発送前）" });
    await expect(row).toContainText("取り消した注文の代金を返金します");
    await expect(row).toContainText(moved);
    await expect(page.locator("main")).not.toContainText("全額");

    await page.goto("/help");
    const cancel = page.locator("#h4 details", { has: page.locator("summary", { hasText: "支払ったあとにキャンセルできますか？" }) });
    await cancel.locator("summary").click();
    await expect(cancel).toContainText("その注文の代金を返金します");
    await expect(cancel).toContainText(moved);
    await expect(page.locator("main")).not.toContainText("全額");

    await page.goto("/how-to-buy");
    await expect(page.locator("#faq")).toContainText("その注文の代金を返金します");
    await expect(page.locator("#faq")).toContainText(moved);
    await expect(page.locator("main")).not.toContainText("全額");
  });

  // 配送仕様書 2026-12-21: 配送は日本郵便の2つ（ゆうパック着払い・レターパックライト）。名前は「代理配送」。クール便はやめた。
  // 代理配送の負担の決まり（lib/shipping.ts の PROXY_BURDEN_RULE）は、規約・ヘルプ・購入の流れ・特商法で同じ文
  test("規約・ヘルプ・購入の流れ・特商法は、代理配送の負担の決まりを書き、クール便・ヤマト宅急便・レターパックプラス・匿名配送・「代理配送のみ」を書かない", async ({ page }) => {
    for (const path of ["/terms", "/help", "/how-to-buy", "/legal"]) {
      await page.goto(path);
      const main = page.locator("main");
      await expect(main, path).toContainText(PROXY_BURDEN_RULE);
      for (const word of ["クール", "ヤマト宅急便", "レターパックプラス", "匿名配送", "代理配送のみ"]) {
        await expect(main, `${path} に「${word}」`).not.toContainText(word);
      }
    }

    // 自動の取引完了は、代理配送では運営からの発送から数える
    const counted = "代理配送は、運営からお届け先へ発送した日から数えます";
    await page.goto("/terms");
    await expect(page.locator("#s8")).toContainText(counted);
    await page.goto("/help");
    await expect(page.locator("#h6")).toContainText(counted);

    // 購入の流れの 4,000円の例は、購入者の負担と出品者の負担の両方の行がある（代理配送料は設定の額）
    const [st] = await sql<{ anonymous_fee: number }>(`select anonymous_fee from public.site_settings`);
    const yen = (n: number) => `¥${n.toLocaleString("ja-JP")}`;
    await page.goto("/how-to-buy");
    await expect(page.locator("#step6")).toContainText(counted);
    const row = (name: string) => page.locator("#step4 tr", { hasText: name });
    await expect(row("代理配送＋着払い（購入者の負担）")).toContainText(yen(4000 + st.anonymous_fee));
    await expect(row("代理配送＋レターパックライト（購入者の負担）")).toContainText(yen(4000 + st.anonymous_fee + LIGHT_FEE * 2));
    await expect(row("代理配送＋着払い（出品者の負担）")).toContainText(yen(4000));
    await expect(row("代理配送＋レターパックライト（出品者の負担）")).toContainText(yen(4000 + LIGHT_FEE));
  });
});

test.describe("お問い合わせ（/contact）", () => {
  test("何も入れずに送ると、3つの欄に入力の誤りが出る", async ({ page }) => {
    await page.goto("/contact");
    await page.locator("#cEmail").fill("");
    await page.getByRole("button", { name: "📩 送信する" }).click();
    await expect(page.getByText("種類を選んでください")).toBeVisible();
    await expect(page.getByText("メールアドレスを入力してください")).toBeVisible();
    await expect(page.getByText("内容を入力してください")).toBeVisible();
  });

  test("正しく送ると受け付けられてメールの記録が残り、上限を超えると止まる", async ({ page }) => {
    const ip = uniqueIp();
    await page.setExtraHTTPHeaders({ "x-vercel-forwarded-for": ip });
    // 上限は1時間に5回。先に4回分を入れておき、5回目が通り6回目で止まるのを見る
    await prefillHits(RULES.contactIp, "ip", ip, 4);
    const t = tok();
    await page.goto("/contact");
    await page.locator("#cType").selectOption("bug");
    await page.locator("#cEmail").fill(`e2e-contact-${t}@example.test`);
    await page.locator("#cBody").fill(`E2E のお問い合わせです ${t}`);
    await expect(page.locator("#cBodyCount")).toContainText(`${`E2E のお問い合わせです ${t}`.length} / 2000`);
    await page.getByRole("button", { name: "📩 送信する" }).click();
    await expect(page.getByText("お問い合わせを受け付けました。")).toBeVisible();

    const mails = await sql<{ kind: string; subject: string; sent: boolean | null }>(`
      select kind, subject, sent from public.mail_outbox where body like ${lit(`%${t}%`)}`);
    expect(mails).toHaveLength(1);
    expect(mails[0]!.kind).toBe("contact");
    expect(mails[0]!.subject).toContain("お問い合わせ");

    await page.locator("#cType").selectOption("other");
    await page.locator("#cBody").fill(`E2E の2回目 ${t}`);
    await page.getByRole("button", { name: "📩 送信する" }).click();
    await expect(page.getByText(/短い時間に操作が続いています/)).toBeVisible();
    const after = await sql<{ n: number }>(`select count(*)::int as n from public.mail_outbox where body like ${lit(`%${t}%`)}`);
    expect(after[0]!.n).toBe(1);
  });

  test("見えない欄（ウェブサイト）に入れて送ると、受け付けたように見せてメールは出さない", async ({ page }) => {
    await page.setExtraHTTPHeaders({ "x-vercel-forwarded-for": uniqueIp() });
    const t = tok();
    await page.goto("/contact");
    await page.locator("#cType").selectOption("other");
    await page.locator("#cEmail").fill(`e2e-bot-${t}@example.test`);
    await page.locator("#cBody").fill(`E2E のロボット ${t}`);
    await page.locator("#cWebsite").fill("https://spam.example", { force: true });
    await page.getByRole("button", { name: "📩 送信する" }).click();
    await expect(page.getByText("お問い合わせを受け付けました。")).toBeVisible();
    const n = await sql<{ n: number }>(`select count(*)::int as n from public.mail_outbox where body like ${lit(`%${t}%`)}`);
    expect(n[0]!.n).toBe(0);
  });
});

test.describe("robots.txt と sitemap.xml", () => {
  test("robots.txt は、ログインが要る場所を全部、検索に出さない", async ({ request }) => {
    const txt = await (await request.get("/robots.txt")).text();
    const disallow = txt
      .split(/\r?\n/)
      .filter((l) => /^disallow:/i.test(l))
      .map((l) => l.replace(/^disallow:\s*/i, "").trim());
    for (const p of ["/admin", "/mypage", "/messages", "/settings", "/kyc", "/checkout", "/cart", "/orders", "/api/", "/listings/", "/payout", "/notifications", "/timeline"]) {
      expect(disallow, p).toContain(p);
    }
    expect(txt).toMatch(/Sitemap: .*\/sitemap\.xml/);
  });

  test("sitemap.xml には、公開中の商品と公開している出品者だけが入る", async ({ request }) => {
    const seller = await publicSeller("pub-map");
    // 検証用の DB は公開の出品者が1000人を超え、1回で読める件数からこぼれるので先頭に置く
    await sql(`update public.profiles set follower_count = 1000000 where id = ${lit(seller.id)}`);
    const hidden = await freshUser("pub-map-k", { role: "seller", kyc: "pending" });
    const buyer = await freshUser("pub-map-b", { role: "buyer" });
    const t = tok();
    const pub = await seedListing(seller, { title: `E2E地図${t} 公開` });
    const draft = await seedListing(seller, { title: `E2E地図${t} 下書き`, status: "draft" });
    const priv = await seedListing(seller, { title: `E2E地図${t} 非公開`, status: "private" });
    try {
      const res = await request.get("/sitemap.xml");
      expect(res.status()).toBe(200);
      const xml = await res.text();
      expect(xml).toContain(`/items/${pub}`);
      expect(xml).toContain(`/sellers/${seller.id}`);
      expect(xml).toContain("/how-to-buy</loc>");
      expect(xml).not.toContain(`/items/${draft}`);
      expect(xml).not.toContain(`/items/${priv}`);
      expect(xml).not.toContain(`/sellers/${hidden.id}`);
      expect(xml).not.toContain(`/sellers/${buyer.id}`);
      // ログインが要る場所の URL は入らない
      expect(xml).not.toMatch(/\/(mypage|settings|admin|messages|orders|cart|checkout|kyc)\b/);
    } finally {
      await setListingStatus([pub, draft, priv], "deleted");
    }
  });
});

