/* /mypage/tweets 自分のつぶやきの管理（見本 mypage.html の panel-tweet）。出品者だけ。
   上に投稿欄（本人確認済みのとき。使える店舗は components/shop/ShopTweets.tsx）、下に自分の投稿の一覧（固定・編集・削除）。
   自分の投稿は状態（確認中・非表示）に関係なく RLS で読める。閲覧数は作らない（CONVENTIONS §5）。 */
import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import "@/components/posts/posts.css";
import MypageShell from "@/components/mypage/MypageShell";
import MyPostItem, { type MyPost } from "@/components/posts/MyPostItem";
import PostComposer from "@/components/posts/PostComposer";
import PostKycGuide from "@/components/posts/PostKycGuide";
import CastSwitch from "@/components/shop/CastSwitch";
import ShopTweets, { tweetsHref } from "@/components/shop/ShopTweets";
import { PAGE_SIZE, pageOf } from "@/components/posts/data";
import { requireViewer } from "@/lib/auth";
import { dateTimeJst } from "@/lib/format";
import { postImage, postVideo } from "@/lib/storage";
import { castSwitchItems, getShopScope } from "@/lib/shop-scope";
import { CAST_OWN } from "@/lib/shop-labels";
import { createClient } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "つぶやきの管理" };

const CARD_STYLE = {
  background: "var(--glass-bg)",
  backdropFilter: "blur(20px)",
  border: "1px solid var(--glass-border)",
  borderRadius: "var(--r)",
  padding: 20,
  boxShadow: "var(--glass-shadow)",
} as const;

const TITLE_STYLE = {
  fontSize: 14,
  fontWeight: 800,
  color: "var(--text-main)",
  marginBottom: 12,
  display: "flex",
  alignItems: "center",
  gap: 8,
} as const;

type Sp = Record<string, string | string[] | undefined>;
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

function toStatus(s: string): MyPost["status"] {
  return s === "held" || s === "hidden" ? s : "visible";
}

export default async function MypageTweetsPage({ searchParams }: PageProps<"/mypage/tweets">) {
  const viewer = await requireViewer("/mypage/tweets");
  if (viewer.role !== "seller") redirect("/mypage");
  const sp = (await searchParams) as Sp;
  const page = pageOf(one(sp.page));
  const canPost = viewer.kycStatus === "approved";
  const supabase = await createClient();
  // 使える店舗: キャストの分をまとめて出す。店舗のアカウント自身のつぶやき（店舗になる前の物）は、あるときだけ「店舗」で見る
  const scope = await getShopScope(viewer, sp.cast);
  if (scope && scope.pick !== CAST_OWN) {
    const own = await supabase.from("posts").select("id", { count: "exact", head: true }).eq("author_id", viewer.id);
    return (
      <MypageShell active="tweets">
        <ShopTweets scope={scope} hasOwn={(own.count ?? 0) > 0} all={one(sp.all) === "1"} page={page} />
      </MypageShell>
    );
  }
  const pageHref = (n: number) => tweetsHref(scope ? CAST_OWN : "", false, n);

  const from = (page - 1) * PAGE_SIZE;
  const [{ data: rows, count, error }, { data: published }] = await Promise.all([
    supabase
      .from("posts")
      .select("id, body, image_paths, video_path, video_poster_path, listing_id, pinned, like_count, comment_count, status, created_at, edited_at", {
        count: "exact",
      })
      .eq("author_id", viewer.id)
      .order("pinned", { ascending: false })
      .order("created_at", { ascending: false })
      .range(from, from + PAGE_SIZE - 1),
    supabase
      .from("listings")
      .select("id, title")
      .eq("seller_id", viewer.id)
      .eq("status", "published")
      .order("created_at", { ascending: false })
      .limit(50),
  ]);
  const list = rows ?? [];
  const total = count ?? list.length;
  const hasNext = from + list.length < total;

  // 紐づいた商品の題名はまとめて読む（売り切れ・非公開の自分の出品も読める）
  const linkedIds = Array.from(new Set(list.map((r) => r.listing_id).filter((x): x is string => !!x)));
  const { data: linked } = linkedIds.length
    ? await supabase.from("listings").select("id, title").in("id", linkedIds)
    : { data: [] as { id: string; title: string }[] };
  const titleOf = new Map((linked ?? []).map((l) => [l.id, l.title]));

  const posts: MyPost[] = list.map((r) => ({
    id: r.id,
    body: r.body,
    images: r.image_paths.flatMap((path) => {
      const url = postImage(path);
      return url ? [{ path, url }] : [];
    }),
    video: (() => {
      const url = postVideo(r.video_path);
      return url && r.video_path
        ? { path: r.video_path, url, posterPath: r.video_poster_path, posterUrl: postImage(r.video_poster_path) }
        : null;
    })(),
    listingId: r.listing_id,
    listingTitle: r.listing_id ? (titleOf.get(r.listing_id) ?? null) : null,
    pinned: r.pinned,
    status: toStatus(r.status),
    likeCount: r.like_count,
    commentCount: r.comment_count,
    when: dateTimeJst(r.created_at),
    edited: !!r.edited_at,
  }));
  const listings = published ?? [];

  return (
    <MypageShell active="tweets">
      {scope && <CastSwitch items={castSwitchItems(scope, (c) => tweetsHref(c), true)} active={CAST_OWN} />}
      {/* 投稿フォーム（店舗のアカウント自身では書かない） */}
      {!scope && <div style={CARD_STYLE}>
        <div style={{ ...TITLE_STYLE, marginBottom: 14 }}>
          <span className="icon-pill">✏️</span> 新しいつぶやき
        </div>
        {canPost ? <PostComposer listings={listings} className="pp-in-card" /> : <PostKycGuide status={viewer.kycStatus} />}
      </div>}

      {/* 過去のつぶやき一覧 */}
      <div>
        <div style={TITLE_STYLE}>
          <span className="icon-pill">📋</span> 過去のつぶやき
          {total > 0 && <span className="pp-total">{total}件</span>}
        </div>
        {error ? (
          <div className="pp-empty">つぶやきを読み込めませんでした。時間をおいて、もう一度お試しください。</div>
        ) : posts.length === 0 ? (
          <div className="pp-empty">{page > 1 ? "このページにつぶやきはありません。" : "まだつぶやきはありません。最初のひとことを投稿してみましょう。"}</div>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            {posts.map((p) => (
              <MyPostItem key={p.id} post={p} listings={listings} canEdit={canPost} />
            ))}
          </div>
        )}
        {(page > 1 || hasNext) && (
          <div className="load-more pp-pager">
            {page > 1 && (
              <Link className="btn-load" href={pageHref(page - 1)}>
                ← 前のページ
              </Link>
            )}
            {hasNext && (
              <Link className="btn-load" href={pageHref(page + 1)}>
                もっと見る
              </Link>
            )}
          </div>
        )}
      </div>
    </MypageShell>
  );
}
