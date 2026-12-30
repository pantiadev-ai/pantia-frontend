/* 運営のキャラの通知（フォロー・つぶやきのいいね・商品のお気に入り。0045）。キャラ全員の分をまとめて出し、キャラで絞れる。
   店のキャストの分は店舗の画面（/reactions）に出すので、ここには出さない（DB の admin_reactions が除く）。
   開いたら、いま見ている範囲を既読にする（既読は管理者みんなで共通）。 */
import type { Metadata } from "next";
import Link from "next/link";
import AdminShell from "@/components/admin/AdminShell";
import { Card, Empty, FilterBar, hrefOf } from "@/components/admin/parts";
import MarkReactionsSeen from "@/components/reactions/MarkReactionsSeen";
import ReactionList from "@/components/reactions/ReactionList";
import { characterReactionUnread, PAGE_SIZE, pageOf, param, requireAdminPage } from "@/lib/admin";
import { displayName } from "@/lib/format";
import { unreadTotal } from "@/lib/reactions";
import { createServiceClient } from "@/lib/supabase/service";

export const metadata: Metadata = { title: "キャラの通知" };

function now(): Date {
  return new Date();
}

/** 絞り込みに出すキャラ（退会した人と、店のキャストは除く） */
async function characters(service: ReturnType<typeof createServiceClient>): Promise<{ id: string; name: string }[]> {
  const [marked, casts] = await Promise.all([
    service
      .from("character_accounts")
      .select("user_id, profile:profiles!character_accounts_user_id_fkey!inner(nickname, status)")
      .neq("profile.status", "withdrawn")
      .order("marked_at", { ascending: false }),
    service.from("shop_casts").select("cast_id"),
  ]);
  if (marked.error) console.error("[admin] reactions characters", marked.error.message);
  if (casts.error) console.error("[admin] reactions casts", casts.error.message);
  const inShop = new Set((casts.data ?? []).map((c) => c.cast_id));
  return (marked.data ?? []).filter((r) => !inShop.has(r.user_id)).map((r) => ({ id: r.user_id, name: displayName(r.profile.nickname) }));
}

export default async function AdminReactionsPage({ searchParams }: PageProps<"/admin/reactions">) {
  const me = await requireAdminPage();
  const sp = await searchParams;
  const page = pageOf(sp);
  const service = createServiceClient();
  const [chars, unreadBy] = await Promise.all([characters(service), characterReactionUnread(me.id)]);
  const asked = param(sp, "owner", 36).toLowerCase();
  const owner = chars.find((c) => c.id === asked)?.id ?? "";
  // 絞る相手を確かめられないときは、全キャラの分を既読にしない
  const sure = asked === "" || owner !== "";
  // ページ送りでも元の指定を残す（落とすと、次のページで全キャラが既読になる）
  const keep = sure ? owner : asked;
  const { data, error } = await service.rpc("admin_reactions", {
    p_admin: me.id,
    p_owner: owner || undefined,
    p_limit: PAGE_SIZE + 1,
    p_offset: (page - 1) * PAGE_SIZE,
  });
  if (error) console.error("[admin] reactions", error.message);
  const list = (data ?? []).slice(0, PAGE_SIZE);
  const hasNext = (data ?? []).length > PAGE_SIZE;
  const unread = owner ? (unreadBy.get(owner) ?? 0) : unreadTotal(unreadBy.values());
  const label = (c: { id: string; name: string }) => {
    const n = unreadBy.get(c.id) ?? 0;
    return { value: c.id, label: n > 0 ? `${c.name}（未読 ${n}）` : c.name };
  };

  return (
    <AdminShell active="reactions" title="キャラの通知">
      <Card icon="💗" title="キャラの通知について">
        <p className="adm-hint" style={{ margin: 0, fontSize: 12, lineHeight: 1.9 }}>
          運営のキャラが、フォロー・つぶやきのいいね・商品のお気に入りをされると、ここに出ます。メールは送りません。開くと既読になります（管理者みんなで共通）。店舗のキャストの分は、店舗の画面に出ます。
        </p>
      </Card>

      <div className="table-card">
        <FilterBar
          action="/admin/reactions"
          title={<strong>{unread > 0 ? `未読 ${unread}件` : "未読はありません"}</strong>}
          selects={[{ name: "owner", label: "キャラ", value: owner, options: [{ value: "", label: "すべてのキャラ" }, ...chars.map(label)] }]}
        />
        {error ? (
          <Empty>通知を読めませんでした。時間をおいて読み込み直してください。</Empty>
        ) : list.length === 0 ? (
          <Empty>{page > 1 ? "このページには通知がありません。" : "通知はまだありません。"}</Empty>
        ) : (
          <>
            <ReactionList rows={list} now={now()} ownerLabel={(r) => displayName(r.owner_name)} />
            {sure ? <MarkReactionsSeen admin owner={owner || null} before={list[0]!.latest_at} /> : null}
          </>
        )}
        {page > 1 || hasNext ? (
          <div className="table-footer">
            <nav className="adm-actions" aria-label="ページ送り">
              {page > 1 ? (
                <Link className="action-btn" href={hrefOf("/admin/reactions", { owner: keep, page: page - 1 })}>
                  ← 新しい通知
                </Link>
              ) : null}
              {hasNext ? (
                <Link className="action-btn" href={hrefOf("/admin/reactions", { owner: keep, page: page + 1 })}>
                  古い通知 →
                </Link>
              ) : null}
            </nav>
          </div>
        ) : null}
      </div>
    </AdminShell>
  );
}
