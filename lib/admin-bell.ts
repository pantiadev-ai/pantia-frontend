/* 管理画面の右上のベルの中身（先方の声 ㉞ 2026-12-01「ベルを押しても移動しない。お知らせの確認と移動ができるように」）。
   件数は左のメニューの印と同じ navCounts（lib/admin.ts）。ここは並べ方だけで、サーバーの部品を読まない（tests/unit から直に試す） */

export type BellCounts = {
  kyc: number;
  reports: number;
  held: number;
  roles: number;
  refunds: number;
  payouts: number;
  newOrders: number;
  /** 代理配送: 出品者の発送待ち／運営に未着／到着済みで購入者へ未発送（0047） */
  proxyRequests: number;
  proxyWaiting: number;
  proxyArrived: number;
};

export type BellItem = { key: keyof BellCounts; icon: string; label: string; count: number; href: string };

/** 急ぐ順。行き先はダッシュボードの知らせと同じ画面 */
const ROWS: readonly Omit<BellItem, "count">[] = [
  { key: "refunds", icon: "💸", label: "返金待ちの注文", href: "/admin/orders" },
  { key: "newOrders", icon: "🛍", label: "新しい注文", href: "/admin/orders" },
  { key: "proxyArrived", icon: "📦", label: "代理配送：購入者への発送待ち", href: "/admin/orders/reship?tab=arrived" },
  { key: "proxyWaiting", icon: "📥", label: "代理配送：運営への到着待ち", href: "/admin/orders/reship" },
  { key: "proxyRequests", icon: "📮", label: "代理配送の依頼（出品者の発送待ち）", href: "/admin/orders/reship?tab=requested" },
  { key: "kyc", icon: "🪪", label: "本人確認（KYC）の審査待ち", href: "/admin/kyc" },
  { key: "reports", icon: "🚩", label: "未対応の通報", href: "/admin/reports" },
  { key: "held", icon: "🛡", label: "保留中の投稿・メッセージ", href: "/admin/moderation" },
  { key: "payouts", icon: "💰", label: "振込申請", href: "/admin/sales" },
  { key: "roles", icon: "🔄", label: "ロールの変更申請", href: "/admin/users" },
];

const count = (v: number): number => (Number.isFinite(v) && v > 0 ? Math.floor(v) : 0);

/** 件数のある物だけを、急ぐ順に */
export function bellItems(c: BellCounts): BellItem[] {
  return ROWS.map((r) => ({ ...r, count: count(c[r.key]) })).filter((r) => r.count > 0);
}

/** 未処理の合計（ベルの印と読み上げに使う） */
export function bellTotal(c: BellCounts): number {
  return ROWS.reduce((sum, r) => sum + count(c[r.key]), 0);
}
