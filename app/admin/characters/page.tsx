/* キャラ（運営で入れた売手）の一覧。キャラはここの「キャラを新しく作る」で作るか、ユーザーの詳細で印を付け外しする。
   キャラごとに出品・対応中の注文・未読メッセージの数を出し、キャラ1人の管理（/admin/characters/<id>）へ移る。
   出品の編集・取引（メッセージ・発送）も、キャラでログインし直さずにそこで行う（0043。2026-11-18 の決めから替えた）。
   強制退会したキャラは既定で隠し、「退会済みも表示」で見る（2026-11-27 に決めた。退会すると名前は「退会したユーザー」になる）。 */
import type { Metadata } from "next";
import Link from "next/link";
import "@/components/admin/character-manage.css";
import AdminShell from "@/components/admin/AdminShell";
import CharacterCreateForm from "@/components/admin/CharacterCreateForm";
import CharacterLinkIssuer from "@/components/admin/CharacterLinkIssuer";
import { characterBadge, kycBadge, userStatusBadge } from "@/components/admin/badges";
import { Badge, Card, Empty, FilterBar, Initial, Pager } from "@/components/admin/parts";
import { nicknamesOf, pageOf, param, pick, rangeOf, requireAdminPage } from "@/lib/admin";
import { dateJst, excerpt } from "@/lib/format";
import { characterHref } from "@/lib/operated-character";
import { escapeLike, isUuid } from "@/lib/search";
import { getSettings } from "@/lib/settings";
import { createServiceClient } from "@/lib/supabase/service";

export const metadata: Metadata = { title: "キャラ" };

const STATUSES = ["", "all"] as const;
const WITHDRAWN_HINT = "退会したキャラは「退会済みも表示」で見られます。";

export default async function AdminCharactersPage({ searchParams }: PageProps<"/admin/characters">) {
  const me = await requireAdminPage();
  const sp = await searchParams;
  const q = param(sp, "q", 50);
  const status = pick(param(sp, "status", 5), STATUSES, "");
  const page = pageOf(sp);
  const [from, to] = rangeOf(page);

  const service = createServiceClient();
  let query = service
    .from("character_accounts")
    .select("user_id, note, marked_by, marked_at, created_via, password_set_at, profile:profiles!character_accounts_user_id_fkey!inner(id, nickname, status, kyc_status)", {
      count: "exact",
    });
  if (status !== "all") query = query.neq("profile.status", "withdrawn");
  if (q) query = isUuid(q) ? query.eq("user_id", q) : query.ilike("profile.nickname", `%${escapeLike(q)}%`);

  const [list, settings] = await Promise.all([query.order("marked_at", { ascending: false }).range(from, to), getSettings()]);
  if (list.error) console.error("[admin] characters", list.error.message);
  const rows = list.data ?? [];
  const ids = rows.map((r) => r.user_id);
  const [names, stats] = await Promise.all([
    nicknamesOf(service, rows.map((r) => r.marked_by)),
    ids.length > 0 ? service.rpc("admin_character_stats", { p_admin: me.id, p_ids: ids }) : null,
  ]);
  // 読めなかったときは数を出さない（0 と見分ける）
  if (stats?.error) console.error("[admin] characters stats", stats.error.code);
  const statOf = new Map((stats?.data ?? []).map((s) => [s.user_id, s]));

  return (
    <AdminShell active="characters" title="キャラ">
      <Card icon="✨" title="キャラを新しく作る">
        <CharacterCreateForm closed={!settings.registrationOpen} />
      </Card>

      <Card icon="🎭" tone="blue" title="キャラの決まり">
        <ul className="adm-hint" style={{ margin: 0, paddingLeft: 18, lineHeight: 1.9, fontSize: 12 }}>
          <li>キャラは、運営が用意した売手のアカウントです。メールアドレスなしで、何人でも作れます。</li>
          <li>「管理する」から、出品・つぶやき・注文・メッセージ・プロフィールをまとめて扱えます。キャラでログインし直す必要はありません。</li>
          <li>キャラは「キャラを新しく作る」で作るか、ふつうに登録した売手をユーザーの詳細の「キャラにする」で印を付けます。</li>
          <li>代理登録で作ったアカウントも、ユーザーの詳細の「キャラにする」でキャラにできます（理由のメモが必須）。本人から頼まれて代理で登録した人には使いません。</li>
          <li>印を付けると、本人確認は省いて「確認済み」になります（アクティビティログに残ります）。</li>
          <li>ここから、キャラの名前で出品できます。管理者の名前は商品ページに出ません。</li>
          <li>キャラとしてした操作は、どの管理者がしたかがアクティビティログに残ります。</li>
          <li>メールアドレスなしのキャラあてのお知らせ（注文など）は、サイト設定の「知らせの宛先」に届きます。</li>
          <li>売上の振込の申請は、管理の画面からはできません。</li>
          <li>印を外しても、本人確認と出品はそのまま残ります（メールアドレスなしのキャラは外せません）。</li>
        </ul>
      </Card>

      <div className="table-card">
        <FilterBar
          action="/admin/characters"
          search={{ value: q, placeholder: "名前・ユーザーIDで検索" }}
          selects={[
            {
              name: "status",
              label: "退会済みの表示",
              value: status,
              options: [
                { value: "", label: "退会済みを除く" },
                { value: "all", label: "退会済みも表示" },
              ],
            },
          ]}
        />
        {list.error ? (
          <Empty>一覧を読めませんでした。時間をおいて読み込み直してください。</Empty>
        ) : rows.length === 0 ? (
          <Empty>
            {q ? "条件に合うキャラはいません。" : "まだキャラはいません。上の「キャラを新しく作る」で作るか、ユーザーの詳細の「キャラにする」で印を付けます。"}
            {status !== "all" && WITHDRAWN_HINT}
          </Empty>
        ) : (
          <div className="adm-scroll">
            <table>
              <thead>
                <tr>
                  <th>キャラ</th>
                  <th>KYC</th>
                  <th>ステータス</th>
                  <th>出品</th>
                  <th>対応中の注文</th>
                  <th>未読メッセージ</th>
                  <th>印を付けた日</th>
                  <th>付けた運営</th>
                  <th>メモ</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => {
                  const p = r.profile;
                  const s = statOf.get(r.user_id);
                  const usable = p.status === "active";
                  return (
                    <tr key={r.user_id}>
                      <td>
                        <Initial name={p.nickname} />
                        <Link href={`/admin/characters/${r.user_id}`} className="td-name adm-link">
                          {p.nickname || "（名前なし）"}
                        </Link>{" "}
                        <Badge b={characterBadge} />
                      </td>
                      <td>
                        <Badge b={kycBadge(p.kyc_status)} />
                      </td>
                      <td>
                        <Badge b={userStatusBadge(p.status)} />
                      </td>
                      <td>{s ? `${s.listings}件` : <Dash />}</td>
                      <td>{s ? <Todo n={s.open_orders} href={characterHref(r.user_id, "orders")} /> : <Dash />}</td>
                      <td>{s ? <Todo n={s.unread_messages} href={characterHref(r.user_id, "messages")} /> : <Dash />}</td>
                      <td className="adm-muted">{dateJst(r.marked_at)}</td>
                      <td>{names.get(r.marked_by) ?? "管理者"}</td>
                      <td className="adm-muted">{r.note ? excerpt(r.note, 30) : ""}</td>
                      <td>
                        <div className="adm-actions">
                          {usable && (
                            <>
                              <Link href={characterHref(r.user_id)} className="action-btn approve">
                                管理する
                              </Link>
                              <Link href={`/admin/characters/${r.user_id}/new`} className="action-btn">
                                出品する
                              </Link>
                            </>
                          )}
                          <Link href={`/admin/users/${r.user_id}`} className="action-btn" title="ユーザーの詳細">
                            詳細
                          </Link>
                          {r.created_via === "create" && !r.password_set_at && p.status === "active" && (
                            <CharacterLinkIssuer userId={r.user_id} userName={p.nickname} />
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        <Pager base="/admin/characters" q={{ q, status }} page={page} total={list.count ?? 0} />
      </div>
    </AdminShell>
  );
}

/** 数を読めなかったとき（0 と見分ける） */
function Dash() {
  return <span className="adm-muted">—</span>;
}

/** 手を付ける物の数。あれば、そのタブへ移る赤い数にする */
function Todo({ n, href }: { n: number; href: string }) {
  return n > 0 ? (
    <Link href={href} className="adm-link">
      <span className="adm-chara-count" style={{ marginLeft: 0 }}>
        {n}
      </span>
      件
    </Link>
  ) : (
    <span className="adm-muted">0件</span>
  );
}
