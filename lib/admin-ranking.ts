/* 管理画面の「ランキング」（順位の操作）と「おすすめ」で共通の、相手の名前・探す・今の並び（サーバーだけ）。
   service_role の client を受け取る。requireAdminPage() を通したあとだけで使う。 */
import "server-only";
import type { RankKind } from "@/components/admin/RankingPin";
import { yen } from "@/lib/format";
import { escapeLike, isUuid, safeSearch } from "@/lib/search";
import type { createServiceClient } from "@/lib/supabase/service";

export const RANK_KINDS = ["sellers", "listings"] as const;
const CANDIDATES = 20;

/** 表の1行に出す相手（女の子か商品） */
export type Target = { id: string; name: string; href: string; sub: string };

type Service = ReturnType<typeof createServiceClient>;

const str = (v: unknown): string => (typeof v === "string" ? v : "");

/** 相手の名前と行き先。女の子は公開の名前（無ければニックネーム）、商品は題名と値段 */
export async function targetsOf(service: Service, kind: RankKind, ids: string[]): Promise<Map<string, Target>> {
  const out = new Map<string, Target>();
  if (ids.length === 0) return out;
  if (kind === "sellers") {
    const { data, error } = await service.from("profiles").select("id, nickname, public_name, status, kyc_status").in("id", ids);
    if (error) console.error("[admin] ranking sellers", error.message);
    for (const p of data ?? []) {
      out.set(p.id, {
        id: p.id,
        name: p.public_name || p.nickname || "（名前なし）",
        href: `/admin/users/${p.id}`,
        sub: p.status === "active" && p.kyc_status === "approved" ? "" : "停止中か本人確認が済んでいません",
      });
    }
  } else {
    const { data, error } = await service.from("listings").select("id, title, price, status, followers_only").in("id", ids);
    if (error) console.error("[admin] ranking listings", error.message);
    for (const l of data ?? []) {
      const note = l.status === "sold" ? "売り切れ" : l.status !== "published" ? "非公開・削除など" : l.followers_only ? "フォロワー限定" : "";
      out.set(l.id, { id: l.id, name: l.title || "（題名なし）", href: `/items/${l.id}`, sub: [yen(l.price), note].filter(Boolean).join(" ・ ") });
    }
  }
  return out;
}

/** 名前・題名で探す（固定・おすすめにできる相手だけ）。ID をそのまま入れても探せる */
export async function searchTargets(service: Service, kind: RankKind, q: string): Promise<string[]> {
  if (!q) return [];
  if (kind === "sellers") {
    let query = service.from("profiles").select("id").eq("role", "seller").eq("status", "active").eq("kyc_status", "approved");
    if (isUuid(q)) query = query.eq("id", q);
    else {
      const s = safeSearch(q);
      if (!s) return [];
      query = query.or(`public_name.ilike.%${s}%,nickname.ilike.%${s}%`);
    }
    const { data, error } = await query.order("sales_count", { ascending: false }).limit(CANDIDATES);
    if (error) console.error("[admin] ranking search sellers", error.message);
    return (data ?? []).map((r) => r.id);
  }
  let query = service.from("listings").select("id").in("status", ["published", "sold"]).eq("followers_only", false);
  query = isUuid(q) ? query.eq("id", q) : query.ilike("title", `%${escapeLike(q)}%`);
  const { data, error } = await query.order("published_at", { ascending: false, nullsFirst: false }).limit(CANDIDATES);
  if (error) console.error("[admin] ranking search listings", error.message);
  return (data ?? []).map((r) => r.id);
}

/** 今の週間ランキングの並び（固定の印つき。公開の weekly_ranking は固定かどうかを返さないので、運営用の関数で読む。0044） */
export async function rankRows(service: Service, kind: RankKind, limit: number): Promise<{ ok: boolean; rows: { id: string; pinned: boolean }[] }> {
  const { data, error } = await service.rpc("weekly_ranking_rows", { p_kind: kind, p_limit: limit });
  if (error) {
    console.error("[admin] ranking now", error.message);
    return { ok: false, rows: [] };
  }
  const rows = (Array.isArray(data) ? data : [])
    .map((v) => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {}))
    .map((o) => ({ id: str(o.id), pinned: o.pinned === true }))
    .filter((r) => isUuid(r.id));
  return { ok: true, rows };
}
