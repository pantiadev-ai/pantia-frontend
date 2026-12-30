/* 代理配送の到着と再発送（0036。表 proxy_reships・管理の関数 admin_proxy_arrived／admin_proxy_reship／admin_proxy_address）。
   ・出品者は運営の転送先へ送る → 運営が到着を登録（照合のメモ）→ 運営が購入者の指定先へ再発送（追跡番号）→ 購入者が受け取り。
   ・再発送の追跡番号と照合のメモは出品者に見せない（DB の RLS で出品者は表を読めない。照合のメモは購入者にも見せない）。
   ・代理配送の注文は、再発送の前は受け取りの連絡も自動の取引完了も無い。日数は再発送から数える。
     0036 より前に発送済みだった注文（legacy）は今までどおり（出品者の発送から数える）。
   ・ここは画面と server action の両方から使う、形だけの部品（node:test から直に読むので import は置かない）。 */

/** 照合のメモの上限（DB の proxy_reships_note_check と同じ） */
export const PROXY_NOTE_MAX = 500;

/** 購入者・管理者が読む記録の形（列の許可は DB の grant。照合のメモは管理画面だけ） */
export type ProxyReshipRow = {
  legacy: boolean;
  arrived_at: string | null;
  carrier: string | null;
  tracking_no: string | null;
  reshipped_at: string | null;
};

/** いまの段階: 出品者の発送待ち・運営に未着・到着済み（再発送の前）・再発送済み・移行前（記録なしで今までどおり） */
export type ProxyStage = "seller" | "waiting" | "arrived" | "reshipped" | "legacy";

export function proxyStage(status: string, row: ProxyReshipRow | null): ProxyStage {
  if (row?.reshipped_at) return "reshipped";
  if (row?.arrived_at) return "arrived";
  if (row?.legacy) return "legacy";
  if (status === "paid" || status === "preparing" || status === "pending") return "seller";
  return "waiting";
}

/** 管理画面の札（components/admin/badges の BadgeInfo と同じ形） */
export const PROXY_STAGE_BADGE: Record<ProxyStage, { cls: string; label: string }> = {
  seller: { cls: "badge-muted", label: "出品者の発送待ち" },
  waiting: { cls: "badge-pending", label: "運営に未着" },
  arrived: { cls: "badge-new", label: "到着済み・未発送" },
  reshipped: { cls: "badge-done", label: "再発送済み" },
  legacy: { cls: "badge-muted", label: "移行前（記録なし）" },
};

/** 購入者が受け取りを連絡できるか（DB の complete_order と同じ決まり） */
export function proxyCanReceive(status: string, row: ProxyReshipRow | null): boolean {
  if (status !== "shipped") return false;
  return !!row?.reshipped_at || !!row?.legacy;
}

/** 自動の取引完了を数え始める時刻（DB の auto_complete_orders と同じ）。数え始めていなければ null */
export function proxyClockStart(shippedAt: string | null, row: ProxyReshipRow | null): string | null {
  if (row?.legacy) return shippedAt;
  return row?.reshipped_at ?? null;
}

/** 同じ箱の注文があるときの、確認の窓の案内。DB の admin_proxy_arrived／admin_proxy_reship がまとめる範囲をそのまま書く */
export function proxyBoxNote(nos: readonly string[]): string {
  if (!nos.length) return "";
  return [
    `同じ箱の注文: ${nos.join("・")}`,
    "・到着の登録: 同じ荷物の注文がまとめて到着になります（追跡番号が同じ物。追跡番号の無い店舗の荷物は、一緒に発送を連絡した物）。",
    "・発送の完了: 到着を登録済みの注文が、荷物が別でも全部まとめて、同じ追跡番号で完了になります。1つにまとめて発送してから押してください。",
  ].join("\n");
}

/** 照合のメモをそろえる（改行は LF・前後の空白を除く）。DB の admin_proxy_arrived と同じ */
export function normalizeProxyNote(s: string): string {
  return s.replace(/\r\n?/g, "\n").replace(/^[\s　]+|[\s　]+$/g, "");
}

/** 照合のメモの誤り（無ければ null）。改行のほかの制御文字と長すぎる物を断る */
export function proxyNoteError(note: string): string | null {
  if (Array.from(note).length > PROXY_NOTE_MAX) return `照合のメモは${PROXY_NOTE_MAX}文字以内で入力してください。`;
  if (/[\u0001-\u0009\u000b-\u001f\u007f]/.test(note)) return "照合のメモに使えない文字が入っています。";
  return null;
}

/** 追跡番号をそろえる（前後の空白を除いて大文字に）。DB の admin_proxy_reship と同じ */
export function normalizeTracking(s: string): string {
  return s.trim().toUpperCase();
}

export const TRACKING_RE = /^[0-9A-Z-]{4,30}$/;
export const PROXY_CARRIERS = ["yamato", "sagawa", "japanpost", "other"] as const;
export type ProxyCarrier = (typeof PROXY_CARRIERS)[number];

export function isProxyCarrier(v: string): v is ProxyCarrier {
  return (PROXY_CARRIERS as readonly string[]).includes(v);
}

const ERRORS: Record<string, string> = {
  not_proxy: "代理配送の注文ではありません。",
  not_arrived: "先に「到着を登録」をしてください（運営に届いて中身を確かめたあとに購入者へ送ります）。",
  bad_note: `照合のメモを確かめてください（${PROXY_NOTE_MAX}文字まで・使えない文字は入れない）。`,
  bad_tracking: "配送会社と追跡番号を確かめてください（追跡番号は英数字とハイフン4〜30字）。",
  bad_state:
    "今の状態ではこの操作はできません（出品者の発送の前か、もう登録済みです。ほかの管理者が先に処理した可能性もあります）。画面を読み込み直してください。",
};

/** DB が断った理由（pantia:〇〇）を管理画面の文に。知らないコードは null（管理画面の共通の文に任せる） */
export function proxyReshipError(code: string | null): string | null {
  return code && Object.hasOwn(ERRORS, code) ? ERRORS[code]! : null;
}

/** 関数の戻り値 {count, order_nos} から「注文 #1001・#1002」を作る */
export function proxyOrderNos(data: unknown): string {
  const d = data && typeof data === "object" && !Array.isArray(data) ? (data as Record<string, unknown>) : {};
  const nos = Array.isArray(d.order_nos) ? d.order_nos.filter((n): n is number => typeof n === "number") : [];
  return nos.length ? `注文 ${nos.map((n) => `#${n}`).join("・")}` : "注文";
}

/** 再発送の宛先（admin_proxy_address の戻り値） */
export type ProxyAddress = {
  delivery: "home" | "post_office";
  postOffice: string;
  name: string;
  postal: string;
  prefecture: string;
  address1: string;
  address2: string;
  phone: string;
};

export function parseProxyAddress(data: unknown): ProxyAddress | null {
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  const d = data as Record<string, unknown>;
  const s = (k: string) => (typeof d[k] === "string" ? (d[k] as string) : "");
  if (!s("name")) return null;
  return {
    delivery: s("delivery") === "post_office" ? "post_office" : "home",
    postOffice: s("post_office"),
    name: s("name"),
    postal: s("postal"),
    prefecture: s("prefecture"),
    address1: s("address1"),
    address2: s("address2"),
    phone: s("phone"),
  };
}

/** 管理画面の代理配送の一覧の絞り込み */
export const PROXY_TABS = [
  { key: "requested", label: "依頼（出品者の発送待ち）" },
  { key: "waiting", label: "運営に未着" },
  { key: "arrived", label: "到着済み・未発送" },
  { key: "reshipped", label: "再発送済み" },
] as const;
export type ProxyTab = (typeof PROXY_TABS)[number]["key"];

/** admin_proxy_orders の1行 */
export type ProxyListRow = {
  id: string;
  order_no: number;
  title: string;
  buyer_id: string;
  seller_id: string;
  status: string;
  delivery: string;
  shipped_at: string | null;
  legacy: boolean;
  arrived_at: string | null;
  reshipped_at: string | null;
  carrier: string | null;
  tracking_no: string | null;
  /** 支払いの時刻と、出品者から運営への荷物（0047） */
  paid_at: string | null;
  seller_carrier: string | null;
  seller_tracking: string | null;
  box_nos: number[];
};

export function parseProxyList(data: unknown): { counts: Record<ProxyTab, number>; rows: ProxyListRow[] } {
  const d = data && typeof data === "object" && !Array.isArray(data) ? (data as Record<string, unknown>) : {};
  const c = d.counts && typeof d.counts === "object" ? (d.counts as Record<string, unknown>) : {};
  const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
  const counts = { requested: n(c.requested), waiting: n(c.waiting), arrived: n(c.arrived), reshipped: n(c.reshipped) };
  const str = (v: unknown) => (typeof v === "string" ? v : null);
  const rows: ProxyListRow[] = [];
  for (const x of Array.isArray(d.rows) ? d.rows : []) {
    if (!x || typeof x !== "object") continue;
    const r = x as Record<string, unknown>;
    if (typeof r.id !== "string" || typeof r.order_no !== "number") continue;
    rows.push({
      id: r.id,
      order_no: r.order_no,
      title: str(r.title) ?? "",
      buyer_id: str(r.buyer_id) ?? "",
      seller_id: str(r.seller_id) ?? "",
      status: str(r.status) ?? "",
      delivery: str(r.delivery) ?? "home",
      shipped_at: str(r.shipped_at),
      legacy: r.legacy === true,
      arrived_at: str(r.arrived_at),
      reshipped_at: str(r.reshipped_at),
      carrier: str(r.carrier),
      tracking_no: str(r.tracking_no),
      paid_at: str(r.paid_at),
      seller_carrier: str(r.seller_carrier),
      seller_tracking: str(r.seller_tracking),
      box_nos: Array.isArray(r.box_nos) ? r.box_nos.filter((v): v is number => typeof v === "number") : [],
    });
  }
  return { counts, rows };
}
