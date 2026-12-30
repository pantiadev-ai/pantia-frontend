/* 「おすすめ」を選ぶ（先方の依頼 2026-12-30「おススメは運営が管理画面から選ぶ物で、順位で決まる物ではない」）。
   ・選んだ女の子・商品が公開の週間ランキング（/ranking とトップ）に出ているとき、順位に関係なく「おすすめ」の札が付く。順位は動かない。
   ・順位の手動の操作は別の画面（/admin/ranking）。
   表（recommendations）は service_role だけが読め、書けるのは admin_recommend / admin_unrecommend だけ（0044）。 */
import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import AdminShell from "@/components/admin/AdminShell";
import { Card, Empty, FilterBar, hrefOf, Pager, Tabs } from "@/components/admin/parts";
import type { RankKind } from "@/components/admin/RankingPin";
import { RecommendButton } from "@/components/admin/Recommend";
import { pageOf, param, pick, rangeOf, requireAdminPage } from "@/lib/admin";
import { RANK_KINDS, rankRows, searchTargets, targetsOf } from "@/lib/admin-ranking";
import { dateJst } from "@/lib/format";
import { createServiceClient } from "@/lib/supabase/service";

export const metadata: Metadata = { title: "おすすめ" };

/** 公開のランキングに出る件数（app/ranking/page.tsx と同じ） */
const RANK_LIMIT = 50;
/** 1ページに出す件数（新しい順） */
const LIST_SIZE = 50;

export default async function AdminRecommendationsPage({ searchParams }: PageProps<"/admin/recommendations">) {
  await requireAdminPage();
  const sp = await searchParams;
  const kind: RankKind = pick(param(sp, "tab", 12), RANK_KINDS, "sellers");
  const q = param(sp, "q", 50);
  const page = pageOf(sp);
  const service = createServiceClient();

  const [listRes, rank, found] = await Promise.all([
    service
      .from("recommendations")
      .select("target_id, created_at", { count: "exact" })
      .eq("kind", kind)
      .order("created_at", { ascending: false })
      .order("target_id")
      .range(...rangeOf(page, LIST_SIZE)),
    rankRows(service, kind, RANK_LIMIT),
    searchTargets(service, kind, q),
  ]);
  if (listRes.error) console.error("[admin] recommendations", listRes.error.message);
  const list = listRes.data ?? [];
  const total = listRes.count ?? list.length;
  // 最後のページの最後の1件を外したときは、残っている最後のページへ
  if (page > 1 && list.length === 0 && (!listRes.error || listRes.error.code === "PGRST103"))
    redirect(hrefOf("/admin/recommendations", { tab: kind === "listings" ? kind : "", q, page: Math.max(1, Math.ceil(total / LIST_SIZE)) }));
  // 探した相手がもう選んであるか（一覧の上限より古い物も見落とさないよう、別に読む）
  const chosenRes = found.length ? await service.from("recommendations").select("target_id").eq("kind", kind).in("target_id", found) : null;
  if (chosenRes?.error) console.error("[admin] recommendations chosen", chosenRes.error.message);
  const chosen = new Set((chosenRes?.data ?? []).map((r) => r.target_id));

  const targets = await targetsOf(service, kind, [...new Set([...list.map((r) => r.target_id), ...found])]);
  const rankAt = new Map(rank.rows.map((r, i) => [r.id, i + 1]));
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
  const nameOf = (id: string) => targets.get(id)?.name ?? "";

  return (
    <AdminShell active="recommendations" title="おすすめ">
      <Tabs
        active={kind}
        items={[
          { key: "sellers", label: "💗 女の子", href: "/admin/recommendations" },
          { key: "listings", label: "🛍 商品", href: "/admin/recommendations?tab=listings" },
        ]}
      />

      <Card icon="⭐" tone="blue" title="おすすめの決まり">
        <ul className="adm-hint" style={{ margin: 0, paddingLeft: 18, lineHeight: 1.9, fontSize: 12 }}>
          <li>選んだ{what}が週間ランキング（{RANK_LIMIT}位まで）に出ているとき、名前の下に「おすすめ」の札が付きます。</li>
          <li>
            順位は変わりません。順位を動かすのは<Link href={kind === "listings" ? "/admin/ranking?tab=listings" : "/admin/ranking"} className="adm-link">ランキングの画面</Link>です。
          </li>
          <li>
            {kind === "sellers" ? "停止・本人確認が切れたなどの女の子" : "非公開・削除・フォロワー限定などの商品"}
            はランキングに出ないので、札も出ません。
          </li>
          <li>選ぶ・外すの操作は、アクティビティログに残ります。</li>
        </ul>
      </Card>

      <div className="table-card">
        <div className="table-toolbar">
          <h2 className="card-title">おすすめに選んでいる{what}</h2>
        </div>
        {listRes.error ? (
          <Empty>おすすめの一覧を読めませんでした。時間をおいて読み込み直してください。</Empty>
        ) : list.length === 0 ? (
          <Empty>おすすめはまだありません。下の「探しておすすめにする」から選べます。</Empty>
        ) : (
          <>
            <div className="adm-scroll">
              <table>
                <thead>
                  <tr>
                    <th>{what}</th>
                    <th>公開のランキング</th>
                    <th>選んだ日</th>
                    <th>操作</th>
                  </tr>
                </thead>
                <tbody>
                  {list.map((r) => {
                    const at = rankAt.get(r.target_id);
                    return (
                      <tr key={r.target_id}>
                        <td>{targetCell(r.target_id)}</td>
                        <td>
                          {!rank.ok ? (
                            <span className="adm-muted">読めませんでした</span>
                          ) : at ? (
                            <span className="badge badge-active">{at}位に札が出ています</span>
                          ) : (
                            <span className="badge badge-muted">いまランキングに出ていません</span>
                          )}
                        </td>
                        <td className="adm-muted">{dateJst(r.created_at)}</td>
                        <td>
                          <RecommendButton kind={kind} targetId={r.target_id} name={nameOf(r.target_id)} on />
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </>
        )}
        {page > 1 || total > LIST_SIZE ? (
          <Pager base="/admin/recommendations" q={{ tab: kind === "listings" ? kind : "", q }} page={page} total={total} size={LIST_SIZE} />
        ) : null}
      </div>

      <div className="table-card">
        <FilterBar
          action="/admin/recommendations"
          title={<h2 className="card-title">探しておすすめにする</h2>}
          keep={kind === "listings" ? { tab: "listings" } : {}}
          search={{ value: q, placeholder: kind === "sellers" ? "女の子の名前・IDで検索" : "商品名・商品IDで検索" }}
        />
        {!q ? (
          <Empty>{kind === "sellers" ? "名前で探すと、おすすめにできる女の子（利用中・本人確認済み）が出ます。" : "商品名で探すと、おすすめにできる商品（公開中か売り切れ）が出ます。"}</Empty>
        ) : found.length === 0 ? (
          <Empty>条件に合う{what}はありません。</Empty>
        ) : (
          <div className="adm-scroll">
            <table>
              <thead>
                <tr>
                  <th>{what}</th>
                  <th>いまの状態</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                {found.map((id) => (
                  <tr key={id}>
                    <td>{targetCell(id)}</td>
                    <td className="adm-muted">{chosen.has(id) ? "おすすめ" : "なし"}</td>
                    <td>
                      <RecommendButton kind={kind} targetId={id} name={nameOf(id)} on={chosen.has(id)} />
                    </td>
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
