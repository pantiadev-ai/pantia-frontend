"use client";
/* 会話の一覧（左の欄）。検索とタブは手元で絞るだけ。
   会話が動いたら（threads の Realtime）、少し待ってから自分の権限で my_threads を読み直す。
   店舗プラン（0040）: 店舗がキャストとして持つ会話には、キャストの呼び名の印を付ける。キャストが居れば、キャストで絞る欄を出す。
   絞る先は店のキャストの一覧（shopCasts）でも確かめる（会話の無いキャストで絞ると空。ほかのキャストの会話は出さない）。
   キャストで絞っている間の一覧は、DB の側で絞って読んだ物（my_threads(p_as)）だけ。全体の一覧と混ぜず、写しも使わない
   （店全体の新しい200件で、そのキャストの会話が切れないように）。読むのは、絞る先（いま選んでいるキャスト）が替わったとき
   （選び直しも毎回。店のキャストの一覧が読めず、Realtime であとから分かったキャストも）・Realtime の知らせ・定期の読み直し。
   結果は、最後に出した読み込みの物だけを使う（連番で比べる）。状態は「読み込み中／読めた／失敗（もう一度読む）」の3つで、
   空の表示は「読めた」かつ0件のときだけ */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { presenceView } from "@/lib/format";
import { createClient, realtimeReady } from "@/lib/supabase/browser";
import { useNegotiating } from "./NegotiatingToggle";
import CastSwitch, { type CastSwitchItem } from "@/components/shop/CastSwitch";
import type { ThreadRow } from "./types";
import {
  AS_OWN,
  castListOnTarget,
  castListResult,
  castListView,
  castTargetOf,
  createLatestGate,
  initialOf,
  listTime,
  threadsByAs,
  toThreadRow,
  type CastList,
} from "./view";

type Props = {
  initial: ThreadRow[];
  /** 今開いている会話（/messages では null） */
  activeId: string | null;
  /** 0件のときの案内（役割で文が変わる） */
  emptyText: string;
  emptyLink?: { href: string; label: string };
  /** 出品者の緑の点を出すか（運営の設定。改修リスト 行9） */
  showPresence: boolean;
  /** はじめに絞るキャスト（/messages?as=<キャストの id>。店舗の画面から来たとき） */
  initialAs?: string | null;
  /** 店のキャスト（店舗のときだけ。会話の無いキャストも絞る欄に出す） */
  shopCasts?: readonly { id: string; name: string; icon: string | null }[];
  /** initialAs のキャストの会話（サーバーが my_threads(p_as) で読んだ物。無ければ画面で読む） */
  initialAsRows?: ThreadRow[] | null;
  /** 店のキャスト別の未読（my_unread_by_owner。一覧の200件で切らずに数えた物。無ければ一覧から数える） */
  initialUnread?: UnreadBy | null;
  /** initialAs に固定する（管理者が運営のキャラとして開いたとき）。切り替えを出さず、管理者自身の会話も読まない */
  locked?: boolean;
};

export type UnreadBy = readonly { as_id: string; unread: number }[];

/** 開いている会話は、その画面で既読にするので未読0として出す（交渉中は見出しと同じ値） */
function openAdjusted(list: readonly ThreadRow[], activeId: string | null, negoOn: boolean | null): ThreadRow[] {
  return list.map((r) => (r.threadId === activeId ? { ...r, unread: 0, negotiating: negoOn ?? r.negotiating } : r));
}

export default function ThreadList({
  initial,
  activeId,
  emptyText,
  emptyLink,
  showPresence,
  initialAs = null,
  shopCasts = [],
  initialAsRows = null,
  initialUnread = null,
  locked = false,
}: Props) {
  const pv = presenceView(showPresence);
  const [rows, setRows] = useState(initial);
  const [unreadBy, setUnreadBy] = useState(initialUnread);
  const hasCasts = shopCasts.length > 0;
  const [query, setQuery] = useState("");
  const [tab, setTab] = useState<"all" | "unread">("all");
  const [as, setAs] = useState<string>(initialAs ?? "");
  // はじめに絞るキャスト（店のキャストか、一覧に出ているキャストのときだけ）
  const [initialCast] = useState(() =>
    initialAs && (shopCasts.some((c) => c.id === initialAs) || initial.some((r) => !!r.asName && r.asId === initialAs)) ? initialAs : null,
  );
  // キャストで絞っている間の一覧（my_threads(p_as) で読んだ物だけ。どのキャストの物か付き）
  const [castList, setCastList] = useState<CastList<ThreadRow> | null>(() =>
    initialCast && initialAsRows ? { as: initialCast, status: "ok", rows: initialAsRows } : castListOnTarget<ThreadRow>(initialCast),
  );
  // 今絞っているキャスト（Realtime・定期の読み直しで、そのキャストの一覧も読み直す。絞っていなければ null）。下の effect が絞る先に合わせる
  const castAsRef = useRef<string | null>(initialCast);
  // サーバーが my_threads(p_as) で読んで渡したキャスト（はじめの1回だけ、画面では読まない）
  const serverReadRef = useRef<string | null>(initialAsRows ? initialCast : null);
  // 読み込みの連番（最後に出した読み込みの結果だけを使う）
  const [gate] = useState(createLatestGate);
  // キャストの一覧を DB で絞って読む。background は Realtime・定期の読み直し（失敗しても読めた一覧を残す）
  const fetchCast = useCallback(
    async (target: string, background: boolean) => {
      const id = gate.begin();
      const { data, error } = await createClient().rpc("my_threads", { p_as: target });
      if (!gate.isLatest(id)) return; // あとから出した読み込みがある（選び直した・絞りを外した）
      const got = !error && Array.isArray(data) ? data.map(toThreadRow) : null;
      setCastList((prev) => castListResult(prev, target, got, background));
    },
    [gate],
  );
  // 会話の画面では、開いている会話の「交渉中」は見出しと同じ値（押した直後・相手が変えた直後も合う）
  const nego = useNegotiating();
  const negoOn = nego ? nego.on : null;

  useEffect(() => {
    const supabase = createClient();
    let disposed = false;
    let joined = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const refetch = () => {
      if (timer) clearTimeout(timer);
      // 送信は threads を2回更新する（既読・最後の一言）。まとめて1回だけ読む
      timer = setTimeout(async () => {
        timer = null;
        if (!locked) {
          const [list, counts] = await Promise.all([supabase.rpc("my_threads"), hasCasts ? supabase.rpc("my_unread_by_owner") : null]);
          if (disposed) return;
          if (Array.isArray(list.data)) setRows(list.data.map(toThreadRow));
          // 数え直せなかったら古い数を残さず、一覧から数える
          if (hasCasts) setUnreadBy(Array.isArray(counts?.data) ? counts.data : null);
        }
        // キャストで絞っていれば、同じ道で p_as を付けて読み直す
        const castAs = castAsRef.current;
        if (!disposed && castAs) await fetchCast(castAs, true);
      }, 1000);
    };
    let channel: ReturnType<typeof supabase.channel> | null = null;
    // 鍵を渡してから購読する（lib/supabase/browser.ts の realtimeReady）
    void realtimeReady(supabase)
      .catch(() => undefined)
      .then(() => {
        if (disposed) return;
        channel = supabase
          .channel(`chat-list:${crypto.randomUUID()}`)
          .on("postgres_changes", { event: "*", schema: "public", table: "threads" }, refetch)
          .subscribe((status) => {
            joined = status === "SUBSCRIBED";
          });
      });
    // Realtime がつながらないときは、見えている間だけ30秒ごとに読み直す
    const poll = setInterval(() => {
      if (!joined && document.visibilityState === "visible") refetch();
    }, 30000);
    return () => {
      disposed = true;
      if (timer) clearTimeout(timer);
      clearInterval(poll);
      if (channel) void supabase.removeChannel(channel);
    };
  }, [fetchCast, locked, hasCasts]);

  // 開いている会話は、その画面で既読にするので未読0として出す
  const view = useMemo(() => openAdjusted(rows, activeId, negoOn), [rows, activeId, negoOn]);
  // 店のキャスト（店の一覧と、キャストとして持つ会話のキャスト。呼び名の順）。1人も居なければ絞る欄は出さない
  const casts = useMemo(() => {
    const m = new Map<string, { name: string; icon: string | null }>();
    for (const c of shopCasts) m.set(c.id, c);
    for (const r of rows) if (r.asId && r.asName) m.set(r.asId, { name: r.asName, icon: m.get(r.asId)?.icon ?? null });
    return [...m].sort((a, b) => a[1].name.localeCompare(b[1].name, "ja"));
  }, [rows, shopCasts]);
  const castIds = useMemo(() => new Set(casts.map(([id]) => id)), [casts]);
  // 切り替えの札（ほかの店舗の画面と同じ部品）。未読はメッセージの数を足す
  const switchItems = useMemo((): CastSwitchItem[] => {
    const open = rows.find((r) => r.threadId === activeId);
    const n = (id: string | null) => {
      if (!unreadBy) return view.reduce((sum, r) => ((r.asName ? r.asId : null) === id ? sum + r.unread : sum), 0);
      const all = unreadBy.reduce((sum, r) => ((castIds.has(r.as_id) ? r.as_id : null) === id ? sum + r.unread : sum), 0);
      // 開いている会話の分は、もう読んだ物として引く
      return Math.max(0, all - (open && (open.asName ? open.asId : null) === id ? open.unread : 0));
    };
    return [
      { key: "", name: "すべて", icon: null },
      { key: AS_OWN, name: "店舗", icon: null, badge: n(null) },
      ...casts.map(([id, c]) => ({ key: id, name: c.name, icon: c.icon, badge: n(id) })),
    ];
  }, [casts, castIds, view, rows, activeId, unreadBy]);
  const picked = threadsByAs(view, as, castIds);
  // 絞る先（いま選んでいるキャスト。すべて・店舗あては null）。はじめの値で決め打ちにしない
  const castTarget = castTargetOf(picked.as);
  // 絞る先が替わったら、その一覧は「読み込み中」から（選んだとき・選び直したとき・Realtime であとから分かったとき）
  const [listTarget, setListTarget] = useState(castTarget);
  if (listTarget !== castTarget) {
    setListTarget(castTarget);
    setCastList(castListOnTarget<ThreadRow>(castTarget));
  }
  // 絞る先が替わるたびに読む（Realtime・定期の読み直しも、この先を読む）。絞りを外したら、読んでいる最中の物を捨てる
  useEffect(() => {
    castAsRef.current = castTarget;
    if (!castTarget) {
      gate.cancel();
      return;
    }
    const served = serverReadRef.current === castTarget;
    serverReadRef.current = null; // サーバーが読んで渡したのは、はじめの1回だけ
    if (!served) void fetchCast(castTarget, false);
  }, [castTarget, fetchCast, gate]);
  // キャストで絞っている間は、DB で絞って読んだ一覧だけを出す（全体の一覧は使わない）
  const cast = castTarget ? castListView(castList, castTarget) : null;
  const listed = cast ? openAdjusted(cast.rows, activeId, negoOn) : picked.rows;
  const unreadThreads = listed.filter((r) => r.unread > 0).length;
  const retryCast = () => {
    if (!castTarget) return;
    setCastList(castListOnTarget<ThreadRow>(castTarget));
    void fetchCast(castTarget, false);
  };
  const q = query.trim().toLowerCase();
  const shown = listed.filter(
    (r) => (tab === "all" || r.unread > 0) && (!q || r.name.toLowerCase().includes(q) || r.preview.toLowerCase().includes(q)),
  );

  return (
    <aside className="thread-list" aria-label="会話の一覧">
      <div className="tl-header">
        <h1 className="tl-title">メッセージ</h1>
        <div className="tl-search">
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="var(--text-muted)" strokeWidth="2.5" aria-hidden="true">
            <circle cx="11" cy="11" r="8" />
            <path d="m21 21-4.35-4.35" />
          </svg>
          <input type="search" placeholder="会話を検索..." aria-label="会話を検索" value={query} maxLength={50} onChange={(e) => setQuery(e.target.value)} />
        </div>
      </div>
      {!locked && casts.length > 0 && <CastSwitch items={switchItems} active={picked.as} onPick={setAs} many={3} />}
      <div className="thread-tabs" role="tablist">
        <button type="button" role="tab" aria-selected={tab === "all"} className={`tt${tab === "all" ? " active" : ""}`} onClick={() => setTab("all")}>
          すべて
        </button>
        <button type="button" role="tab" aria-selected={tab === "unread"} className={`tt${tab === "unread" ? " active" : ""}`} onClick={() => setTab("unread")}>
          未読{unreadThreads > 0 && <span className="tt-unread-badge">{unreadThreads}</span>}
        </button>
      </div>
      <div className="threads-scroll">
        {cast && cast.status !== "ok" ? (
          <div className="chat-empty">
            {cast.status === "loading" ? (
              <p>読み込んでいます…</p>
            ) : (
              <>
                <p>読み込めませんでした。</p>
                <button type="button" className="chat-empty-btn" onClick={retryCast}>
                  もう一度読む
                </button>
              </>
            )}
          </div>
        ) : cast && cast.rows.length === 0 ? (
          <div className="chat-empty">
            <p>まだメッセージはありません。</p>
          </div>
        ) : !cast && rows.length === 0 ? (
          <div className="chat-empty">
            <div className="chat-empty-icon" aria-hidden="true">
              💬
            </div>
            <p>まだメッセージはありません。</p>
            <p>{emptyText}</p>
            {emptyLink && (
              <Link href={emptyLink.href} className="chat-empty-btn">
                {emptyLink.label}
              </Link>
            )}
          </div>
        ) : shown.length === 0 ? (
          <div className="chat-empty">
            <p>{tab === "unread" && !q ? "未読の会話はありません。" : "当てはまる会話はありません。"}</p>
          </div>
        ) : (
          shown.map((r) => {
            const online = r.role === "seller" && pv.isOnline(r.lastSeenAt);
            const active = r.threadId === activeId;
            return (
              <Link
                key={r.threadId}
                href={`/messages/${r.threadId}`}
                className={`thread-item${active ? " active" : ""}${r.unread > 0 ? " unread" : ""}`}
                aria-current={active ? "page" : undefined}
              >
                <div className="ti-avatar">
                  {r.avatarUrl ? <img src={r.avatarUrl} alt="" className="chat-avatar-img" /> : initialOf(r.name)}
                  {online && <div className="ti-online" />}
                </div>
                <div className="ti-info">
                  <div className="ti-name">
                    <span className="chat-ellipsis">{r.name}</span>
                    {r.asName && (
                      <span className="chat-as-tag" title={`キャスト「${r.asName}」あての会話`}>
                        🎀 {r.asName}
                      </span>
                    )}
                    {online && <span className="online-tag">オンライン</span>}
                    {r.muted && (
                      <span className="chat-muted-mark" title="お知らせを止めています" aria-label="お知らせを止めています">
                        🔕
                      </span>
                    )}
                    {r.negotiating && <span className="chat-nego-badge">交渉中</span>}
                  </div>
                  <div className={`ti-preview${r.unread > 0 ? " unread-text" : ""}`}>{r.preview || "（まだメッセージはありません）"}</div>
                </div>
                <div className="ti-right">
                  <div className="ti-time" suppressHydrationWarning>
                    {listTime(r.lastMessageAt)}
                  </div>
                  {r.unread > 0 && (
                    <div className="ti-badge" aria-label={`未読 ${r.unread}件`}>
                      {r.unread > 99 ? "99+" : r.unread}
                    </div>
                  )}
                </div>
              </Link>
            );
          })
        )}
      </div>
    </aside>
  );
}
