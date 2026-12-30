/* 店舗プランの店舗の一覧（管理画面・0037）。申込みの審査と、運営が直接作る店舗。
   既定は「審査中」。行から店舗の詳細（承認・お断り・取り消し・キャストの上限・メール・情報）へ移る。 */
import type { Metadata } from "next";
import Link from "next/link";
import AdminShell from "@/components/admin/AdminShell";
import ShopCreateForm from "@/components/admin/ShopCreateForm";
import { shopBadge } from "@/components/admin/shop-badge";
import { Badge, Card, Empty, FilterBar, Initial, Pager, Tabs } from "@/components/admin/parts";
import { pageOf, param, pick, rangeOf, requireAdminPage } from "@/lib/admin";
import { dateJst } from "@/lib/format";
import { escapeLike, isUuid } from "@/lib/search";
import { getSettings } from "@/lib/settings";
import { CAST_LIMIT_RANGE } from "@/lib/shop-rules";
import { createServiceClient } from "@/lib/supabase/service";

export const metadata: Metadata = { title: "店舗" };

const STATUSES = ["pending", "approved", "rejected", "revoked", "all"] as const;
const TAB_LABEL: Record<(typeof STATUSES)[number], string> = {
  pending: "審査中",
  approved: "承認済み",
  rejected: "お断り",
  revoked: "取り消し",
  all: "すべて",
};

export default async function AdminShopsPage({ searchParams }: PageProps<"/admin/shops">) {
  await requireAdminPage();
  const sp = await searchParams;
  const q = param(sp, "q", 60);
  const status = pick(param(sp, "status", 10), STATUSES, "pending");
  const page = pageOf(sp);
  const [from, to] = rangeOf(page);

  const service = createServiceClient();
  let query = service
    .from("shops")
    .select("user_id, name, status, cast_limit, created_via, applied_at, decided_at", { count: "exact" });
  if (status !== "all") query = query.eq("status", status);
  if (q) query = isUuid(q) ? query.eq("user_id", q) : query.ilike("name", `%${escapeLike(q)}%`);
  const [list, settings] = await Promise.all([query.order("applied_at", { ascending: false }).range(from, to), getSettings()]);
  if (list.error) console.error("[admin] shops", list.error.message);
  const rows = list.data ?? [];
  const counts = await castCounts(service, rows.map((r) => r.user_id));

  return (
    <AdminShell active="shops" title="店舗">
      <Card icon="🏪" tone="blue" title="店舗プランの決まり">
        <ul className="adm-hint" style={{ margin: 0, paddingLeft: 18, lineHeight: 1.9, fontSize: 12 }}>
          <li>店舗は、1つのアカウントで複数のキャストを持ち、スタッフが代わりに出品・つぶやきをします。キャストはログインしません。</li>
          <li>登録は運営の承認制です。申込みは「審査中」に並びます。運営が下の「店舗を作る」で直接、承認済みの店舗を作ることもできます。</li>
          <li>キャストの年齢と本人の確認は、登録の前に店舗が行い、確かめた日と方法が記録に残ります（パンティアは個別に確かめません）。</li>
          <li>キャストの上限は店舗ごとに{CAST_LIMIT_RANGE}。既定は5人です（運営のテスト用の店舗は10人まで上げられます）。</li>
          <li>ログインのメールアドレスを替えられるのは、運営が直接作った店舗だけです（申し込んだ店舗のアドレスは、本人が設定から替えます）。</li>
          <li>承認・お断り・取り消し・上限・情報の修正・メールの変更は、アクティビティログに残ります。</li>
          <li>月額の料金はサイトの外で請求します（ここでは扱いません）。</li>
        </ul>
      </Card>

      <div className="table-card">
        <Tabs
          active={status}
          items={STATUSES.map((s) => ({ key: s, label: TAB_LABEL[s], href: s === "pending" ? "/admin/shops" : `/admin/shops?status=${s}` }))}
        />
        <FilterBar action="/admin/shops" keep={{ status: status === "pending" ? "" : status }} search={{ value: q, placeholder: "店舗名・ユーザーIDで検索" }} />
        {list.error ? (
          <Empty>一覧を読めませんでした。時間をおいて読み込み直してください。</Empty>
        ) : rows.length === 0 ? (
          <Empty>{q ? "条件に合う店舗はありません。" : `${TAB_LABEL[status]}の店舗はありません。`}</Empty>
        ) : (
          <div className="adm-scroll">
            <table>
              <thead>
                <tr>
                  <th>店舗</th>
                  <th>状態</th>
                  <th>キャスト</th>
                  <th>作り方</th>
                  <th>申込み</th>
                  <th>決めた日</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.user_id}>
                    <td>
                      <Initial name={r.name} />
                      <Link href={`/admin/shops/${r.user_id}`} className="td-name adm-link">
                        {r.name}
                      </Link>
                    </td>
                    <td>
                      <Badge b={shopBadge(r.status)} />
                    </td>
                    <td>
                      {counts.get(r.user_id) ?? "—"} / {r.cast_limit}人
                    </td>
                    <td className="adm-muted">{r.created_via === "admin" ? "運営が作成" : "申込み"}</td>
                    <td className="adm-muted">{dateJst(r.applied_at)}</td>
                    <td className="adm-muted">{r.decided_at ? dateJst(r.decided_at) : "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <Pager base="/admin/shops" q={{ q, status: status === "pending" ? "" : status }} page={page} total={list.count ?? 0} />
      </div>

      <Card icon="✨" title="店舗を作る（承認済み）">
        <ShopCreateForm closed={!settings.registrationOpen} />
      </Card>
    </AdminShell>
  );
}

/** 店ごとのキャストの数（退会した人は数えない。上限の数え方と同じ） */
async function castCounts(service: ReturnType<typeof createServiceClient>, ids: string[]): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  if (ids.length === 0) return out;
  const { data, error } = await service.from("shop_casts").select("shop_id, profile:profiles!shop_casts_cast_id_fkey!inner(status)").in("shop_id", ids);
  if (error) {
    console.error("[admin] shop casts count", error.message);
    return out;
  }
  for (const id of ids) out.set(id, 0);
  for (const r of data ?? []) {
    if (r.profile.status !== "withdrawn") out.set(r.shop_id, (out.get(r.shop_id) ?? 0) + 1);
  }
  return out;
}
