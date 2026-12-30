/* 通知（フォロー・つぶやきのいいね・商品のお気に入り。0045）の画面の決まり。DB の my_reactions／admin_reactions の1行を、文とリンクに直す。
   お知らせ（/notifications。注文・メッセージ・審査など）とは別の画面（/reactions・/admin/reactions）に出す。
   node:test から読めるよう、import は相対パスだけ */
import { displayName, san } from "./format.ts";

/** DB の関数の1行（同じつぶやき・同じ商品の分は1行にまとまっている） */
export type ReactionRow = {
  kind: string;
  /** 受け取った出品者（本人・店のキャスト・運営のキャラ） */
  owner_id: string;
  owner_name: string | null;
  post_id: string | null;
  listing_id: string | null;
  /** つぶやきの文・商品名の頭 */
  subject: string;
  /** いちばん新しい人の公開名（購入者は K***さん。退会・停止は null） */
  actor_name: string | null;
  /** その人が公開中の出品者のときだけ id が入る */
  actor_seller: string | null;
  people: number;
  unread: number;
  /** 前のお知らせの写しで、相手が分からない物の文 */
  note: string;
  latest_at: string;
};

const ICON: Record<string, string> = { follow: "🙋", post_like: "❤️", favorite: "🛍️" };

export function reactionIcon(kind: string): string {
  return ICON[kind] ?? "💗";
}

/** 「K***さん」「K***さんほか3人」 */
function who(r: Pick<ReactionRow, "actor_name" | "people">): string {
  const name = r.actor_name ? san(r.actor_name) : displayName(null);
  return r.people > 1 ? `${name}ほか${r.people - 1}人` : name;
}

export function reactionText(r: Pick<ReactionRow, "kind" | "actor_name" | "people" | "note">): string {
  if (r.kind === "post_like") return `${who(r)}がつぶやきに「いいね」しました`;
  if (r.kind === "favorite") return `${who(r)}が商品をお気に入りに入れました`;
  return r.note || `${who(r)}がフォローしました`;
}

/** 押した先: つぶやき・商品・プロフィール（フォローした人が出品者ならその人、購入者にはプロフィールの画面が無いので、フォローされた側） */
export function reactionHref(r: Pick<ReactionRow, "kind" | "post_id" | "listing_id" | "actor_seller" | "owner_id">): string {
  if (r.kind === "post_like" && r.post_id) return `/tweets/${r.post_id}`;
  if (r.kind === "favorite" && r.listing_id) return `/items/${r.listing_id}`;
  return `/sellers/${r.actor_seller ?? r.owner_id}`;
}

/** 受け取った人ごとの未読を足す */
export function unreadTotal(counts: Iterable<number>): number {
  let sum = 0;
  for (const n of counts) sum += n;
  return sum;
}

/** お知らせ（notifications）の一覧・未読・「すべて既読」から除く種類。通知の側（reactions）に写してある */
export const NOT_IN_NOTICES = "(follow,like)";

/** 印に出す数（場所が狭いので 99 まで） */
export function badgeText(n: number): string {
  return n > 99 ? "99+" : String(n);
}
