/* 運営のキャラ1人の通知のまとめ（管理画面のキャラの詳細に差し込む）。未読の数と新しい物を少しだけ出し、続きは /admin/reactions で見る。
   ここでは既読にしない（既読にするのは /admin/reactions を開いたとき）。呼ぶ側で requireAdminPage を通しておく。 */
import "server-only";
import Link from "next/link";
import { Card, Empty } from "@/components/admin/parts";
import { characterReactionUnread } from "@/lib/admin";
import { createServiceClient } from "@/lib/supabase/service";
import ReactionList from "./ReactionList";

function now(): Date {
  return new Date();
}

export default async function CharacterReactions({ adminId, characterId, limit = 3 }: { adminId: string; characterId: string; limit?: number }) {
  const [{ data, error }, unreadBy] = await Promise.all([
    createServiceClient().rpc("admin_reactions", { p_admin: adminId, p_owner: characterId, p_limit: limit }),
    characterReactionUnread(adminId),
  ]);
  if (error) console.error("[admin] character reactions", error.message);
  const unread = unreadBy.get(characterId) ?? 0;
  return (
    <Card
      icon="💗"
      title={unread > 0 ? `通知（未読 ${unread}件）` : "通知"}
      right={
        <Link className="action-btn" href={`/admin/reactions?owner=${characterId}`}>
          すべて見る
        </Link>
      }
    >
      {error ? <Empty>通知を読めませんでした。時間をおいて読み込み直してください。</Empty> : data.length === 0 ? <Empty>通知はまだありません。</Empty> : <ReactionList rows={data} now={now()} ownerLabel={() => null} />}
    </Card>
  );
}
