/* メッセージの一覧（見本 chat.html の左の欄）。広い画面では右に「会話を選んでください」、狭い画面では一覧だけ。
   会話の画面は /messages/<会話の id>。古いお知らせの住所 /messages?t=<id> はそちらへ送る。
   店舗の画面から来たとき（/messages?as=<キャストの id>）は、そのキャストあての会話に絞って開く（絞るのは画面の上だけ。読める範囲は RLS） */
import type { Metadata } from "next";
import { redirect } from "next/navigation";
import ChatHeaderBar from "@/components/chat/ChatHeaderBar";
import ThreadList from "@/components/chat/ThreadList";
import { listEmpty, toThreadRow } from "@/components/chat/view";
import { requireViewer } from "@/lib/auth";
import { getSettings } from "@/lib/settings";
import { isUuid } from "@/lib/search";
import { threadListCasts } from "@/lib/shop";
import { createClient } from "@/lib/supabase/server";
import "@/styles/chat.css";
import "@/components/chat/chat-extra.css";

export const metadata: Metadata = {
  title: "メッセージ",
  robots: { index: false, follow: false },
};

export default async function MessagesPage({ searchParams }: PageProps<"/messages">) {
  const sp = await searchParams;
  const t = Array.isArray(sp.t) ? sp.t[0] : sp.t;
  // ログインの前に送る（ログインの後に、その会話へ戻れるように）
  if (isUuid(t)) redirect(`/messages/${t.toLowerCase()}`);
  // ほかの店舗の画面と同じ ?cast= でも開ける
  const asRaw = sp.as ?? sp.cast;
  const asParam = Array.isArray(asRaw) ? asRaw[0] : asRaw;
  const initialAs = isUuid(asParam) ? asParam.toLowerCase() : null;

  const [viewer, settings] = await Promise.all([requireViewer("/messages"), getSettings()]);
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("my_threads");
  if (error) throw new Error(`会話の一覧を読めませんでした: ${error.code ?? ""}`);
  const rows = (data ?? []).map(toThreadRow);
  const empty = listEmpty(viewer.role);
  const shopCasts = await threadListCasts(viewer);
  // 店のキャストで絞って開いたときは、そのキャストの会話を DB の側で絞って読む（店全体の新しい200件で切られないように）
  const asCast = initialAs && shopCasts.some((c) => c.id === initialAs) ? initialAs : null;
  const unreadRes = shopCasts.length > 0 ? await supabase.rpc("my_unread_by_owner") : null;
  const asRes = asCast ? await supabase.rpc("my_threads", { p_as: asCast }) : null;
  if (asRes?.error) console.error("[messages] my_threads as", asRes.error.code);
  const initialAsRows = asRes && !asRes.error ? (asRes.data ?? []).map(toThreadRow) : null;

  return (
    <div className="pg-chat">
      <ChatHeaderBar viewer={viewer} />
      <div className="chat-layout no-side is-list">
        <ThreadList
          initial={rows}
          activeId={null}
          emptyText={empty.text}
          emptyLink={empty.link}
          showPresence={settings.showPresence}
          initialAs={initialAs}
          shopCasts={shopCasts}
          initialAsRows={initialAsRows}
          initialUnread={unreadRes?.data ?? null}
        />
        <main className="chat-main chat-placeholder">
          <div className="chat-placeholder-icon" aria-hidden="true">
            💬
          </div>
          <p>{rows.length > 0 ? "左の一覧から会話を選んでください" : "まだメッセージはありません"}</p>
        </main>
      </div>
    </div>
  );
}
