/* 自分の出品の一覧（見本 panel-items）。状態のタブ・検索・並び順。出品者だけ。
   使える店舗は、キャスト全員の出品をまとめて出し、?cast= で絞る（lib/shop-scope.ts）。書き込みは行のキャストとして行う（actAs） */
import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { requireViewer } from "@/lib/auth";
import { num } from "@/lib/format";
import { escapeLike } from "@/lib/search";
import { SHOP_CAST_HOLD, SHOP_CAST_HOLD_TEXT } from "@/lib/shop-labels";
import { activeCasts, castFace, castSwitchItems, getShopScope } from "@/lib/shop-scope";
import { createClient } from "@/lib/supabase/server";
import MypageShell from "@/components/mypage/MypageShell";
import ItemsToolbar from "@/components/mypage/ItemsToolbar";
import CastPickButton from "@/components/shop/CastPickButton";
import CastSwitch from "@/components/shop/CastSwitch";
import MyItemRow, { MY_LISTING_COLUMNS, type MyListing } from "@/components/mypage/MyItemRow";

export const metadata: Metadata = { title: "出品管理", robots: { index: false, follow: false } };

const TABS = [
  { value: "all", label: "すべて" },
  { value: "draft", label: "下書き" },
  { value: "published", label: "公開中" },
  { value: "private", label: "非公開" },
  { value: "sold", label: "売り切れ" },
  { value: "hidden", label: "停止" },
] as const;
type Tab = (typeof TABS)[number]["value"];

const LIMIT = 100;

export default async function MyItemsPage({ searchParams }: PageProps<"/mypage/items">) {
  const viewer = await requireViewer("/mypage/items");
  if (viewer.role !== "seller") redirect("/mypage");

  const sp = await searchParams;
  const status: Tab = TABS.some((t) => t.value === sp.status) ? (sp.status as Tab) : "all";
  const q = typeof sp.q === "string" ? sp.q.trim().slice(0, 50) : "";
  const sort = sp.sort === "sales" || sp.sort === "views" ? sp.sort : "new";

  const scope = await getShopScope(viewer, sp.cast);
  const sellerIds = scope?.sellerIds ?? [viewer.id];
  const supabase = await createClient();

  // タブの数（状態ごとに件数だけ数える。行を読んで数えると PostgREST の行数の上限（1000）で欠ける）
  const states = TABS.map((t) => t.value).filter((v): v is Exclude<Tab, "all"> => v !== "all");
  const countRes = await Promise.all(
    states.map((s) => supabase.from("listings").select("id", { count: "exact", head: true }).in("seller_id", sellerIds).eq("status", s)),
  );
  const counts = new Map<string, number>();
  countRes.forEach((r, i) => {
    if (r.error) console.error("[mypage] item counts", r.error.message);
    counts.set(states[i], r.count ?? 0);
  });
  const total = [...counts.values()].reduce((a, b) => a + b, 0);

  let query = supabase.from("listings").select(MY_LISTING_COLUMNS).in("seller_id", sellerIds).neq("status", "deleted");
  if (status !== "all") query = query.eq("status", status);
  if (q) query = query.ilike("title", `%${escapeLike(q)}%`);
  query =
    sort === "sales"
      ? query.order("sales_count", { ascending: false }).order("created_at", { ascending: false })
      : sort === "views"
        ? query.order("view_count", { ascending: false }).order("created_at", { ascending: false })
        : query.order("created_at", { ascending: false });
  const { data, error } = await query.limit(LIMIT);
  if (error) console.error("[mypage] items", error.message);
  const items = (data ?? []) as MyListing[];
  const kycOk = viewer.kycStatus === "approved";
  // 店舗になる前に、店舗のアカウント自身で出した物があるか（あれば切り替えに「店舗」を出す）
  const ownRes = scope
    ? await supabase.from("listings").select("id", { count: "exact", head: true }).eq("seller_id", viewer.id).neq("status", "deleted")
    : null;
  const rowOf = (sellerId: string) => {
    if (!scope) return { kycOk };
    const face = scope.faceOf(sellerId);
    if (sellerId === viewer.id) return { kycOk, cast: { ...face, own: true } };
    const c = scope.casts.find((x) => x.id === sellerId);
    return { kycOk: c?.kycStatus === "approved", actAs: sellerId, cast: { ...face, locked: c?.status !== "active" } };
  };

  const tabHref = (t: Tab, cast = scope?.pick ?? "") => {
    const p = new URLSearchParams();
    if (cast) p.set("cast", cast);
    if (t !== "all") p.set("status", t);
    if (q) p.set("q", q);
    if (sort !== "new") p.set("sort", sort);
    const s = p.toString();
    return s ? `/mypage/items?${s}` : "/mypage/items";
  };

  return (
    <MypageShell active="items">
      {scope && <CastSwitch items={castSwitchItems(scope, (c) => tabHref(status, c), (ownRes?.count ?? 0) > 0)} active={scope.pick} />}
      <ItemsToolbar
        key={scope?.pick}
        q={q}
        status={status}
        sort={sort}
        cast={scope?.pick}
        newItem={
          scope ? (
            <CastPickButton
              className="btn-new-item"
              label={scope.cast ? "＋ このキャストで出品する" : "＋ キャストを選んで出品する"}
              title="どのキャストで出品しますか？"
              casts={activeCasts(scope)
                .filter((c) => !scope.cast || c.id === scope.cast.id)
                .map((c) => ({ ...castFace(c), href: `/shop/casts/${c.id}/listings/new` }))}
            />
          ) : undefined
        }
      />

      <nav className="mp-tabs" aria-label="出品の状態">
        {TABS.map((t) => (
          <Link
            key={t.value}
            href={tabHref(t.value)}
            className={`mp-tab${status === t.value ? " active" : ""}`}
            aria-current={status === t.value ? "page" : undefined}
          >
            {t.label}
            <small>{num(t.value === "all" ? total : (counts.get(t.value) ?? 0))}</small>
          </Link>
        ))}
      </nav>

      {scope && SHOP_CAST_HOLD && <div className="pt-closed-box">{SHOP_CAST_HOLD_TEXT}</div>}
      {!kycOk && !scope && (
        <p className="mp-hint">
          本人確認が済むまでは、下書きの保存だけができます。公開するには<Link href="/kyc">本人確認</Link>を済ませてください。
        </p>
      )}
      {status === "hidden" && items.length > 0 && (
        <p className="mp-hint">停止中の出品は、運営が公開を止めた物です。内容の変更はできません。お問い合わせから運営に連絡してください。</p>
      )}

      {items.length === 0 ? (
        <div className="mp-empty">
          {q || status !== "all" ? (
            "条件に合う出品はありません。"
          ) : scope ? (
            scope.cast ? `${castFace(scope.cast).name}の出品は、まだありません。` : "まだ出品がありません。上の「キャストを選んで出品する」から出品できます。"
          ) : (
            <>
              まだ出品がありません。
              <br />
              <Link href="/listings/new">最初の商品を出品する →</Link>
            </>
          )}
        </div>
      ) : (
        <div className="my-items-list">
          {items.map((it) => (
            <MyItemRow key={it.id} item={it} {...rowOf(it.seller_id)} />
          ))}
        </div>
      )}
      {items.length >= LIMIT && <p className="mp-hint">{LIMIT} 件まで出しています。検索やタブで絞り込んでください。</p>}
    </MypageShell>
  );
}
