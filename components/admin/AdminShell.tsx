/* 管理画面の外枠（左のメニュー・上の帯・中身の枠）。見本 admin.html の形のまま。
   中で requireAdminPage() を通す（ページの側でも先に通している。React の cache で問い合わせは1回だけ）。
   左のメニューの数（未処理の件数）は、確認が済んだ後に service で数える。 */
import "server-only";
import Form from "next/form";
import Link from "next/link";
import type { ReactNode } from "react";
import Heartbeat from "@/components/Heartbeat";
import { characterReactionUnread, navCounts, requireAdminPage } from "@/lib/admin";
import { bellItems, bellTotal } from "@/lib/admin-bell";
import { unreadTotal } from "@/lib/reactions";
import { SITE_NAME } from "@/lib/site";
import { createServiceClient } from "@/lib/supabase/service";
import AdminBell from "./AdminBell";
import { FlashToasts } from "./Flash";

export type AdminPanel =
  | "dashboard"
  | "users"
  | "proxy"
  | "characters"
  | "reactions"
  | "tweets"
  | "items"
  | "orders"
  | "reship"
  | "sales"
  | "kyc"
  | "reports"
  | "moderation"
  | "ranking"
  | "recommendations"
  | "settings"
  | "logs"
  | "search"
  // 店舗プラン（0037）
  | "shops";

/** 名前の右の数の印。label は読み上げ用（「未処理 3件」のように読む） */
type NavBadge = { count: number; tone: "yellow" | "blue" | ""; label: string };
/** sub は名前の下に出す小さな説明（何を見る所か） */
type NavItem = { key: AdminPanel; href: string; icon: string; label: string; sub?: string; badges?: NavBadge[] };

const todo = (count: number, tone: NavBadge["tone"]): NavBadge[] => [{ count, tone, label: "未処理" }];

function NavLink({ item, active }: { item: NavItem; active: AdminPanel }) {
  const on = item.key === active;
  return (
    <Link href={item.href} className={`nav-item${on ? " active" : ""}`} aria-current={on ? "page" : undefined}>
      <span className="nav-icon" aria-hidden="true">
        {item.icon}
      </span>{" "}
      {item.sub ? (
        <span className="nav-label">
          {item.label} <small className="nav-sub">{item.sub}</small>
        </span>
      ) : (
        item.label
      )}
      {item.badges
        ?.filter((b) => b.count > 0)
        .map((b) => (
          <span key={b.label} className={`nav-badge${b.tone ? ` ${b.tone}` : ""}`} aria-label={`${b.label} ${b.count}件`}>
            {b.count > 99 ? "99+" : b.count}
          </span>
        ))}
    </Link>
  );
}

export default async function AdminShell({ active, title, children }: { active: AdminPanel; title: string; children: ReactNode }) {
  const me = await requireAdminPage();
  const [c, reactions] = await Promise.all([navCounts(createServiceClient(), me.id), characterReactionUnread(me.id)]);
  const pending = bellTotal(c);

  const sections: { label: string; items: NavItem[] }[] = [
    {
      label: "メイン",
      items: [
        { key: "dashboard", href: "/admin", icon: "📊", label: "ダッシュボード" },
        { key: "users", href: "/admin/users", icon: "👥", label: "ユーザー管理", badges: todo(c.roles, "blue") },
        // 店舗プラン（0037）。申込みの審査・直接の作成・キャラの上限
        { key: "shops", href: "/admin/shops", icon: "🏪", label: "店舗", sub: "店舗プラン" },
        { key: "proxy", href: "/admin/proxy", icon: "🤝", label: "代理登録" },
        { key: "characters", href: "/admin/characters", icon: "🎭", label: "キャラ" },
        // キャラあてのフォロー・いいね・お気に入り（0045）
        { key: "reactions", href: "/admin/reactions", icon: "💗", label: "キャラの通知", badges: [{ count: unreadTotal(reactions.values()), tone: "blue", label: "未読" }] },
        { key: "tweets", href: "/admin/tweets", icon: "💭", label: "つぶやき", sub: "キャラとして" },
        { key: "items", href: "/admin/items", icon: "📦", label: "商品管理" },
        // 先方の声 ㉝ 2026-12-01「週間ランキングを手動で変更できるように」
        { key: "ranking", href: "/admin/ranking", icon: "👑", label: "ランキング", sub: "順位の操作" },
        // 先方の依頼 2026-12-30「おススメは順位の操作と別の機能に」
        { key: "recommendations", href: "/admin/recommendations", icon: "⭐", label: "おすすめ", sub: "ランキングの札" },
        {
          key: "orders",
          href: "/admin/orders",
          icon: "🛍",
          label: "注文管理",
          // 新しい注文（青）と返金待ち（赤）を並べる。読み上げはそれぞれの名前で
          badges: [
            { count: c.newOrders, tone: "blue", label: "新しい注文" },
            { count: c.refunds, tone: "", label: "返金待ち" },
          ],
        },
        // 先方の依頼 2026-12-30「代理発送の作業が発生したら通知が欲しい」（0047）
        {
          key: "reship",
          href: "/admin/orders/reship",
          icon: "📮",
          label: "代理配送",
          sub: "到着・発送",
          badges: [
            { count: c.proxyWaiting + c.proxyArrived, tone: "yellow", label: "作業待ち" },
            { count: c.proxyRequests, tone: "blue", label: "依頼（出品者の発送待ち）" },
          ],
        },
        { key: "sales", href: "/admin/sales", icon: "💰", label: "売上・振込管理", badges: todo(c.payouts, "yellow") },
      ],
    },
    {
      label: "審査・安全",
      items: [
        { key: "kyc", href: "/admin/kyc", icon: "🪪", label: "KYC審査", badges: todo(c.kyc, "yellow") },
        { key: "reports", href: "/admin/reports", icon: "🚩", label: "通報対応", badges: todo(c.reports, "") },
        // 「メッセージを確認する所が見つからない」と言われた（2026-11-10）。何を見る所かを名前の下に書く
        { key: "moderation", href: "/admin/moderation", icon: "🛡", label: "モデレーション", sub: "投稿・メッセージ", badges: todo(c.held, "") },
      ],
    },
    {
      label: "システム",
      items: [
        { key: "settings", href: "/admin/settings", icon: "⚙️", label: "サイト設定" },
        { key: "logs", href: "/admin/logs", icon: "📋", label: "アクティビティログ" },
      ],
    },
  ];

  return (
    <div className="pg-admin">
      <aside className="admin-sidebar">
        <div className="admin-logo">
          <div className="admin-logo-text">♡ {SITE_NAME}</div>
          <div className="admin-logo-sub">Admin Dashboard</div>
        </div>

        <nav className="adm-nav" aria-label="管理メニュー">
          {sections.map((s) => (
            <div className="nav-section" key={s.label}>
              <div className="nav-section-label">{s.label}</div>
              {s.items.map((it) => (
                <NavLink key={it.key} item={it} active={active} />
              ))}
            </div>
          ))}
        </nav>

        <div className="admin-user">
          <div className="au-avatar" aria-hidden="true">
            {Array.from(me.nickname.trim())[0] ?? "A"}
          </div>
          <div>
            <div className="au-name">{me.nickname}</div>
            <div className="au-role">管理者</div>
          </div>
          {/* ログアウトは POST だけ（app/auth/signout）。終わるとサイトの入口へ戻る */}
          <form action="/auth/signout" method="post" className="au-signout">
            <button type="submit">ログアウト</button>
          </form>
        </div>
      </aside>

      <main className="admin-main">
        <header className="topbar">
          <h1 className="topbar-title">{title}</h1>
          <div className="topbar-right">
            <div className="topbar-search">
              <Form action="/admin/search" role="search">
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" aria-hidden="true">
                  <circle cx="11" cy="11" r="8" />
                  <path d="m21 21-4.35-4.35" />
                </svg>
                <input type="search" name="q" placeholder="ユーザー・商品・注文を検索" maxLength={50} aria-label="ユーザー・商品・注文を検索" />
              </Form>
            </div>
            <AdminBell items={bellItems(c)} total={pending} />
            <Link href="/" className="topbar-icon" aria-label="サイトを開く">
              🌐
            </Link>
            {/* 左下の名前の欄はスマホの幅で隠れるので、上の帯にも置く */}
            <form action="/auth/signout" method="post" className="topbar-signout">
              <button type="submit">ログアウト</button>
            </form>
          </div>
        </header>
        <Heartbeat />

        <div className="content">
          <section className="panel show fade-in">{children}</section>
        </div>
      </main>
      <FlashToasts />
    </div>
  );
}
