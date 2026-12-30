/* ヘッダーの印（未読のお知らせ・メッセージ・通知）。1回の表示の中では1回だけ数える。
   お知らせ（/notifications）からはフォロー・いいねを除き、通知（/reactions。0045）の側で数える */
import "server-only";
import { cache } from "react";
import { getViewer } from "@/lib/auth";
import { NOT_IN_NOTICES, unreadTotal } from "@/lib/reactions";
import { createClient } from "@/lib/supabase/server";

export type Unread = { notifications: number; messages: number; reactions: number };

export const NO_UNREAD: Unread = { notifications: 0, messages: 0, reactions: 0 };

/** 通知の未読を、受け取った人ごとに（本人と、自分の店のキャスト）。購入者には通知が無いので読まない */
export const getReactionUnread = cache(async (): Promise<Map<string, number>> => {
  const viewer = await getViewer();
  if (viewer?.role !== "seller") return new Map();
  const { data, error } = await (await createClient()).rpc("my_reactions_unread");
  if (error) console.error("[reactions] unread", error.code);
  return new Map((data ?? []).map((r) => [r.owner_id, r.unread]));
});

export const getUnread = cache(async (): Promise<Unread> => {
  const supabase = await createClient();
  const [n, m, r] = await Promise.all([
    supabase.from("notifications").select("id", { count: "exact", head: true }).is("read_at", null).not("kind", "in", NOT_IN_NOTICES),
    supabase.rpc("my_unread_messages"),
    getReactionUnread(),
  ]);
  return { notifications: n.count ?? 0, messages: typeof m.data === "number" ? m.data : 0, reactions: unreadTotal([...r.values()]) };
});
