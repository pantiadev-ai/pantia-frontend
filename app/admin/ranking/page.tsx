/* 週間ランキングの固定（先方の声 ㉝ 2026-12-01「週間ランキングを手動で変更できるように」。社長の決め: 上に固定＋残りは自動）。
   ・1〜10位のどこかに女の子・商品を固定する。空いた順位は今までの自動の集計（この1週間の注文・お気に入り）で埋まる。
   ・固定した相手がいま出せない（停止・本人確認が切れた・非公開にした商品など）ときは飛ばし、その順位も自動で埋まる（DB の weekly_ranking）。
   ・公開のランキングには「運営のおすすめ」と出る（集計だけに見せない）。
   固定の表（ranking_pins）は service_role だけが読め、書けるのは admin_pin_ranking / admin_unpin_ranking だけ（0027）。 */
import type { Metadata } from "next";
import Link from "next/link";
import AdminShell from "@/components/admin/AdminShell";
import { RankingPinForm, RankingUnpinButton, type RankKind } from "@/components/admin/RankingPin";
import { Card, Empty, FilterBar, Tabs } from "@/components/admin/parts";
import { param, pick, requireAdminPage } from "@/lib/admin";
import { dateJst, yen } from "@/lib/format";
import { escapeLike, isUuid, safeSearch } from "@/lib/search";
import { createServiceClient } from "@/lib/supabase/service";

export const metadata: Metadata = { title: "ランキング" };

const KINDS = ["sellers", "listings"] as const;
const SLOTS = Array.from({ length: 10 }, (_, i) => i + 1);
const CANDIDATES = 20;

/** 表の1行に出す相手（女の子か商品） */
type Target = { id: string; name: string; href: string; sub: string };

type Service = ReturnType<typeof createServiceClient>;

const str = (v: unknown): string => (typeof v === "string" ? v : "");

/** 相手の名前と行き先。女の子は公開の名前（無ければニックネーム）、商品は題名と値段 */
async function targetsOf(service: Service, kind: RankKind, ids: string[]): Promise<Map<string, Target>> {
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

/** 名前・題名で探す（固定できる相手だけ）。ID をそのまま入れても探せる */
async function searchTargets(service: Service, kind: RankKind, q: string): Promise<string[]> {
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

export default async function AdminRankingPage({ searchParams }: PageProps<"/admin/ranking">) {
  await requireAdminPage();
  const sp = await searchParams;
  const kind: RankKind = pick(param(sp, "tab", 12), KINDS, "sellers");
  const q = param(sp, "q", 50);
  const service = createServiceClient();

  const [pinsRes, rankRes, found] = await Promise.all([
    service.from("ranking_pins").select("position, target_id, pinned_at").eq("kind", kind).order("position"),
    service.rpc("weekly_ranking", { p_kind: kind, p_limit: 10 }),
    searchTargets(service, kind, q),
  ]);
  if (pinsRes.error) console.error("[admin] ranking pins", pinsRes.error.message);
  if (rankRes.error) console.error("[admin] ranking now", rankRes.error.message);
  const pins = pinsRes.data ?? [];
  const ranked = (Array.isArray(rankRes.data) ? rankRes.data : [])
    .map((v) => (v && typeof v === "object" && !Array.isArray(v) ? v : {}))
    .map((o) => ({ id: str((o as Record<string, unknown>).id), pinned: (o as Record<string, unknown>).pinned === true }))
    .filter((r) => isUuid(r.id));

  const targets = await targetsOf(service, kind, [...new Set([...pins.map((p) => p.target_id), ...ranked.map((r) => r.id), ...found])]);
  const pinnedAt = new Map(pins.map((p) => [p.target_id, p.position]));
  // いま公開のランキングに固定どおり出ている相手（出せない相手の固定は飛ばされる）
  const shownPinned = new Set(ranked.filter((r) => r.pinned).map((r) => r.id));
  const taken = new Set(pins.map((p) => p.position));
  const firstFree = SLOTS.find((n) => !taken.has(n)) ?? 1;
  const what = kind === "sellers" ? "女の子" : "商品";

  const targetCell = (id: string) => {
    const t = targets.get(id);
    if (!t) return <span className="adm-muted">（見つかりません）</span>;
    return (
      <>
        <Link href={t.href} className="adm-link">
          {t.name}
        </Link>
        {t.sub ? <div className="adm-muted">{t.sub}</div> : null}
      </>
    );
  };
  const pinCell = (id: string) => {
    const at = pinnedAt.get(id);
    const name = targets.get(id)?.name ?? "";
    if (at) return <RankingUnpinButton kind={kind} position={at} name={name} />;
    return <RankingPinForm kind={kind} targetId={id} name={name} initial={firstFree} />;
  };

  return (
    <AdminShell active="ranking" title="ランキング">
      <Tabs
        active={kind}
        items={[
          { key: "sellers", label: "💗 女の子", href: "/admin/ranking" },
          { key: "listings", label: "🛍 商品", href: "/admin/ranking?tab=listings" },
        ]}
      />

      <Card icon="👑" tone="blue" title="順位の固定の決まり">
        <ul className="adm-hint" style={{ margin: 0, paddingLeft: 18, lineHeight: 1.9, fontSize: 12 }}>
          <li>週間ランキングの1〜10位に、{what}を固定できます。空いた順位は、今までどおり自動の集計（この1週間の注文・お気に入り）で埋まります。</li>
          <li>固定した{what}は、公開のランキングに「運営のおすすめ」と出ます。</li>
          <li>
            固定した{what}がいま出せないとき（{kind === "sellers" ? "停止・本人確認が切れたなど" : "非公開にした・削除した・フォロワー限定にしたなど"}
            ）は飛ばし、その順位も自動で埋めます。
          </li>
          <li>固定を外すと、その順位は自動に戻ります。操作はアクティビティログに残ります。</li>
        </ul>
      </Card>

      <div className="table-card">
        <div className="table-toolbar">
          <h2 className="card-title">固定している順位</h2>
        </div>
        {pinsRes.error ? (
          <Empty>固定の一覧を読めませんでした。時間をおいて読み込み直してください。</Empty>
        ) : pins.length === 0 ? (
          <Empty>固定はありません（すべて自動の集計です）。</Empty>
        ) : (
          <div className="adm-scroll">
            <table>
              <thead>
                <tr>
                  <th>順位</th>
                  <th>{what}</th>
                  <th>公開のランキング</th>
                  <th>固定した日</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                {pins.map((p) => (
                  <tr key={p.position}>
                    <td className="adm-rank-pos">{p.position}位</td>
                    <td>{targetCell(p.target_id)}</td>
                    <td>
                      {shownPinned.has(p.target_id) ? (
                        <span className="badge badge-active">出ています</span>
                      ) : (
                        <span className="badge badge-warn">いま出せないため自動で埋めています</span>
                      )}
                    </td>
                    <td className="adm-muted">{dateJst(p.pinned_at)}</td>
                    <td>
                      <RankingUnpinButton kind={kind} position={p.position} name={targets.get(p.target_id)?.name ?? ""} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <div className="table-card">
        <div className="table-toolbar">
          <h2 className="card-title">今の週間ランキング（上位10位）</h2>
        </div>
        {rankRes.error ? (
          <Empty>ランキングを読めませんでした。時間をおいて読み込み直してください。</Empty>
        ) : ranked.length === 0 ? (
          <Empty>今週のランキングはまだありません。下の「探して固定する」から固定できます。</Empty>
        ) : (
          <div className="adm-scroll">
            <table>
              <thead>
                <tr>
                  <th>順位</th>
                  <th>{what}</th>
                  <th>決め方</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                {ranked.map((r, i) => (
                  <tr key={r.id}>
                    <td className="adm-rank-pos">{i + 1}位</td>
                    <td>{targetCell(r.id)}</td>
                    <td>{r.pinned ? <span className="badge badge-proxy">固定</span> : <span className="badge badge-muted">自動</span>}</td>
                    <td>{pinCell(r.id)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <div className="table-card">
        <FilterBar
          action="/admin/ranking"
          title={<h2 className="card-title">探して固定する</h2>}
          keep={kind === "listings" ? { tab: "listings" } : {}}
          search={{ value: q, placeholder: kind === "sellers" ? "女の子の名前・IDで検索" : "商品名・商品IDで検索" }}
        />
        {!q ? (
          <Empty>{kind === "sellers" ? "名前で探すと、固定できる女の子（利用中・本人確認済み）が出ます。" : "商品名で探すと、固定できる商品（公開中か売り切れ）が出ます。"}</Empty>
        ) : found.length === 0 ? (
          <Empty>条件に合う{what}はありません。</Empty>
        ) : (
          <div className="adm-scroll">
            <table>
              <thead>
                <tr>
                  <th>{what}</th>
                  <th>いまの固定</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                {found.map((id) => (
                  <tr key={id}>
                    <td>{targetCell(id)}</td>
                    <td className="adm-muted">{pinnedAt.get(id) ? `${pinnedAt.get(id)}位に固定中` : "なし"}</td>
                    <td>{pinCell(id)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </AdminShell>
  );
}
