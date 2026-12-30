/* キャラ1人の管理（0043）。出品・つぶやき・注文・メッセージ・プロフィールをタブで分ける（?tab=）。
   運営は、キャラでログインし直さずに、自分の管理者のアカウントのまま扱う。
   操作できるのは、キャラの印があり、利用中で、店のキャストでない人だけ（DB の operated_character_ids）。
   印の無い人は 404。印はあるが今は操作できない（停止中・退会・店舗のアカウント）ときは、理由の案内だけを出す。 */
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import "@/styles/mypage.css";
import "@/components/mypage/mypage-extra.css";
import "@/components/posts/posts.css";
import "@/components/admin/admin-posts.css";
import "@/components/admin/character-manage.css";
import AdminShell from "@/components/admin/AdminShell";
import { characterBadge, kycBadge, userStatusBadge } from "@/components/admin/badges";
import { CharacterItems, CharacterMessages, CharacterOrders, CharacterProfile, CharacterTweets } from "@/components/admin/CharacterPanels";
import { Badge, Empty, Initial, Tabs } from "@/components/admin/parts";
import CharacterReactions from "@/components/reactions/CharacterReactions";
import { pageOf, param, pick, requireAdminPage } from "@/lib/admin";
import { characterHref, getOperatedCharacter } from "@/lib/operated-character";
import { isUuid } from "@/lib/search";
import { avatarImage } from "@/lib/storage";
import { createServiceClient } from "@/lib/supabase/service";

export const metadata: Metadata = { title: "キャラの管理" };

const TABS = ["items", "tweets", "orders", "messages", "profile"] as const;

function CountTab({ label, n, what }: { label: string; n: number; what: string }) {
  return (
    <>
      {label}
      {n > 0 && (
        <span className="adm-chara-count" aria-label={`${what}${n}件`}>
          {n}
        </span>
      )}
    </>
  );
}

export default async function AdminCharacterPage({ params, searchParams }: PageProps<"/admin/characters/[id]">) {
  const me = await requireAdminPage();
  const { id } = await params;
  if (!isUuid(id)) notFound();
  const sp = await searchParams;
  const tab = pick(param(sp, "tab", 10), TABS, "items");

  const service = createServiceClient();
  const [mark, stats, c] = await Promise.all([
    service
      .from("character_accounts")
      .select("user_id, created_via, profile:profiles!character_accounts_user_id_fkey!inner(nickname, status, kyc_status)")
      .eq("user_id", id)
      .maybeSingle(),
    service.rpc("admin_character_stats", { p_admin: me.id, p_ids: [id] }),
    getOperatedCharacter(id),
  ]);
  if (mark.error) throw new Error(`キャラを読めませんでした: ${mark.error.code ?? ""}`);
  if (stats.error) console.error("[admin] character stats", stats.error.code);
  if (!mark.data) notFound();
  const p = mark.data.profile;
  const name = p.nickname || "（名前なし）";
  const s = stats.data?.[0];

  return (
    <AdminShell active="characters" title="キャラの管理">
      <div className="adm-chara-top">
        <div className="adm-chara-who">
          <Initial name={name} src={avatarImage(c?.avatar_path)} />
          <strong>{name}</strong>
          <Badge b={characterBadge} />
          <Badge b={userStatusBadge(p.status)} />
          {p.kyc_status !== "approved" && <Badge b={kycBadge(p.kyc_status)} />}
        </div>
        <div className="adm-actions">
          <Link href="/admin/characters" className="action-btn">
            ‹ キャラの一覧
          </Link>
          {c && (
            <Link href={`/sellers/${id}`} className="action-btn" target="_blank">
              公開中のページ
            </Link>
          )}
          <Link href={`/admin/users/${id}`} className="action-btn">
            ユーザーの詳細
          </Link>
        </div>
      </div>

      {!c ? (
        <div className="table-card">
          <Empty>
            このキャラは今は操作できません（利用停止中・退会済みか、店舗のアカウントです）。状態は
            <Link href={`/admin/users/${id}`}>ユーザーの詳細</Link>で確かめてください。
          </Empty>
        </div>
      ) : (
        <>
          {/* キャラの「通知」（フォロー・いいね。0045）。新しい3件だけ。ここでは既読にしない */}
          <section data-slot="character-notices">
            <CharacterReactions adminId={me.id} characterId={id} />
          </section>

          <div className="adm-chara-tabs">
            <Tabs
              active={tab}
              items={[
                { key: "items", label: "出品", href: characterHref(id, "items") },
                { key: "tweets", label: "つぶやき", href: characterHref(id, "tweets") },
                { key: "orders", label: <CountTab label="注文" n={s?.open_orders ?? 0} what="対応中" />, href: characterHref(id, "orders") },
                { key: "messages", label: <CountTab label="メッセージ" n={s?.unread_messages ?? 0} what="未読" />, href: characterHref(id, "messages") },
                { key: "profile", label: "プロフィール", href: characterHref(id, "profile") },
              ]}
            />
          </div>
          {tab === "items" && <CharacterItems c={c} />}
          {tab === "tweets" && <CharacterTweets c={c} />}
          {tab === "orders" && <CharacterOrders c={c} list={pick(param(sp, "list", 5), ["open", "done"] as const, "open")} page={pageOf(sp)} />}
          {tab === "messages" && <CharacterMessages c={c} />}
          {tab === "profile" && <CharacterProfile c={c} />}
        </>
      )}
    </AdminShell>
  );
}
