/* 通知（フォロー・つぶやきのいいね・商品のお気に入り。0045）。お知らせ（/notifications）とは別の画面で、メールは送らない。
   出品者と店舗だけ（購入者はお知らせへ）。店舗には店のキャスト全員の分をまとめて出し、?cast=<id> で1人に絞る。
   開いたら、いま見ている範囲を既読にする。読み込みは利用者の権限で、DB の my_reactions が本人と自分の店のキャストだけを返す。 */
import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import MypageShell from "@/components/mypage/MypageShell";
import MarkReactionsSeen from "@/components/reactions/MarkReactionsSeen";
import ReactionList from "@/components/reactions/ReactionList";
import CastSwitch from "@/components/shop/CastSwitch";
import { requireViewer } from "@/lib/auth";
import { displayName } from "@/lib/format";
import { unreadTotal } from "@/lib/reactions";
import { getShopCasts } from "@/lib/shop";
import { avatarImage } from "@/lib/storage";
import { createClient } from "@/lib/supabase/server";
import { getReactionUnread } from "@/lib/unread";
import "@/components/account/account.css";

export const metadata: Metadata = { title: "通知", robots: { index: false, follow: false } };

const PER = 20;
const MAX_PAGE = 50;

function one(v: string | string[] | undefined): string {
  return (Array.isArray(v) ? v[0] : v) ?? "";
}

function pageOf(v: string): number {
  const n = Number.parseInt(v, 10);
  return Number.isFinite(n) ? Math.min(Math.max(n, 1), MAX_PAGE) : 1;
}

function now(): Date {
  return new Date();
}

function hrefOf(cast: string | null, page = 1): string {
  const q = new URLSearchParams();
  if (cast) q.set("cast", cast);
  if (page > 1) q.set("page", String(page));
  const s = q.toString();
  return s ? `/reactions?${s}` : "/reactions";
}

export default async function ReactionsPage({ searchParams }: PageProps<"/reactions">) {
  const viewer = await requireViewer("/reactions");
  if (viewer.role !== "seller") redirect("/notifications");
  const sp = await searchParams;
  const page = pageOf(one(sp.page));
  const casts = await getShopCasts();
  // 自分の店のキャストでない id は、絞り込みなしとして扱う（DB の関数でも0件になる）
  const asked = one(sp.cast).toLowerCase();
  const cast = casts.find((c) => c.id === asked)?.id ?? null;
  // 絞る相手を確かめられないとき（別の id・キャストの一覧を読めない）は、全員分を既読にしない
  const sure = asked === "" || cast !== null;
  // ページ送りでも元の指定を残す（落とすと、次のページで全員分が既読になる）
  const keep = sure ? cast : asked;
  const supabase = await createClient();

  const [listRes, unreadBy] = await Promise.all([
    supabase.rpc("my_reactions", { p_owner: cast ?? undefined, p_limit: PER + 1, p_offset: (page - 1) * PER }),
    getReactionUnread(),
  ]);
  if (listRes.error) console.error("[reactions] list", listRes.error.code);
  const rows = listRes.data ?? [];
  const list = rows.slice(0, PER);
  const hasNext = rows.length > PER && page < MAX_PAGE;
  const total = unreadTotal(unreadBy.values());
  const unread = cast ? (unreadBy.get(cast) ?? 0) : total;
  // ほかの店舗の画面と同じ切り替え。札の数は、そのキャストの未読
  const switchItems = [
    { key: "", name: "すべて", icon: null, href: hrefOf(null), badge: total },
    ...casts.map((c) => ({ key: c.id, name: displayName(c.nickname), icon: avatarImage(c.avatarPath), href: hrefOf(c.id), badge: unreadBy.get(c.id) ?? 0 })),
  ];

  return (
    <MypageShell active="reactions">
      <div className="acc-head">
        <div>
          <h1 className="acc-title">通知</h1>
          <p className="acc-lead">
            {unread > 0 ? `新しい通知が ${unread} 件あります。` : "新しい通知はありません。"}
            フォロー・いいね・お気に入りが届きます。
          </p>
        </div>
      </div>

      {casts.length > 0 ? <CastSwitch items={switchItems} active={cast ?? ""} /> : null}

      {listRes.error ? (
        <p className="pt-msg error" role="alert">
          通知を読み込めませんでした。時間をおいて開き直してください。
        </p>
      ) : list.length === 0 ? (
        <div className="acc-empty">
          <span className="acc-empty-icon">💗</span>
          {page > 1 ? (
            <>
              このページには通知がありません。<Link href={hrefOf(keep)}>最初のページへ</Link>
            </>
          ) : (
            "通知はまだありません。フォローやいいねをされると、ここに出ます。"
          )}
        </div>
      ) : (
        <>
          <ReactionList rows={list} now={now()} ownerLabel={(r) => (r.owner_id !== viewer.id ? displayName(r.owner_name) : null)} />
          {sure ? <MarkReactionsSeen owner={cast} before={list[0]!.latest_at} /> : null}
        </>
      )}

      {page > 1 || hasNext ? (
        <nav className="acc-pager" aria-label="ページ送り">
          {page > 1 ? <Link href={hrefOf(keep, page - 1)}>← 新しい通知</Link> : null}
          <span>{page} ページ目</span>
          {hasNext ? <Link href={hrefOf(keep, page + 1)}>古い通知 →</Link> : null}
        </nav>
      ) : null}
    </MypageShell>
  );
}
