/* 代理配送の到着・再発送（0036。先方の配送仕様書 2026-12-21「05」の運営・代理配送）。
   出品者が運営の転送先へ送った注文を「運営に未着」「到着済み・未発送」「再発送済み」で絞って並べる。
   到着・再発送の登録と宛先の表示は、注文の詳細（/admin/orders/[id]）のカードで行う。宛先・照合のメモはここでは読まない。 */
import type { Metadata } from "next";
import Link from "next/link";
import AdminShell from "@/components/admin/AdminShell";
import ProxyReshipPanel from "@/components/admin/ProxyReshipPanel";
import { Badge, Empty, Pager, Tabs, TableTitle } from "@/components/admin/parts";
import { nicknamesOf, pageOf, param, pick, requireAdminPage } from "@/lib/admin";
import { dateTimeJst, excerpt, num, orderNo } from "@/lib/format";
import { CARRIERS, labelOf } from "@/lib/labels";
import { parseProxyList, PROXY_STAGE_BADGE, PROXY_TABS, proxyStage, type ProxyTab } from "@/lib/proxy-reship";
import { createServiceClient } from "@/lib/supabase/service";

export const metadata: Metadata = { title: "代理配送の到着・再発送" };

const TAB_KEYS = PROXY_TABS.map((t) => t.key);

const HINT: Record<ProxyTab, string> = {
  requested: "代理配送つきで支払いが済み、出品者が運営の送り先へ発送するのを待っている注文です（支払いの古い順）。まだ作業はありません。",
  waiting: "出品者が運営の転送先へ発送した注文です。届いたら中身を注文と照らし合わせて「到着を登録」を押してください（発送の古い順）。",
  arrived: "運営に届いた注文です。購入者の指定先へ運営の名義で送り、「発送を完了」を押してください（到着の古い順）。再発送の前は取引が完了しません。",
  reshipped: "購入者へ再発送した注文です（再発送の新しい順）。購入者の受け取りの連絡か、再発送から決まった日数で取引が完了します。",
};

export default async function AdminProxyReshipPage({ searchParams }: PageProps<"/admin/orders/reship">) {
  const v = await requireAdminPage();
  const sp = await searchParams;
  const tab = pick(param(sp, "tab", 12), TAB_KEYS, "waiting");
  const page = pageOf(sp);

  const service = createServiceClient();
  const { data, error } = await service.rpc("admin_proxy_orders", { p_admin: v.id, p_state: tab, p_page: page });
  if (error) console.error("[admin] proxy orders", error.message);
  const { counts, rows } = parseProxyList(data);
  const names = await nicknamesOf(service, rows.flatMap((r) => [r.buyer_id, r.seller_id]));
  const who = (id: string) => (id ? (names.get(id) ?? "退会したユーザー") : "—");

  return (
    <AdminShell active="reship" title="代理配送の到着・再発送">
      <Link href="/admin/orders" className="adm-back">
        ← 注文一覧へ
      </Link>
      <div className="table-card">
        <div className="table-toolbar">
          <TableTitle icon="📦" tone="blue">
            代理配送の注文
          </TableTitle>
          <Tabs
            active={tab}
            items={PROXY_TABS.map((t) => ({
              key: t.key,
              label: `${t.label}（${num(counts[t.key])}）`,
              href: t.key === "waiting" ? "/admin/orders/reship" : `/admin/orders/reship?tab=${t.key}`,
            }))}
          />
        </div>
        <p className="adm-hint" style={{ margin: "0 16px 12px" }}>
          {HINT[tab]}
          再発送の追跡番号と購入者の宛先は、出品者には伝えません。
        </p>
        {error ? (
          <Empty>一覧を読めませんでした。時間をおいて読み込み直してください。</Empty>
        ) : rows.length === 0 ? (
          <Empty>この絞り込みの注文はありません。</Empty>
        ) : (
          <div className="adm-scroll">
            <table>
              <thead>
                <tr>
                  <th>注文ID</th>
                  <th>出品者（発送元）</th>
                  <th>商品</th>
                  <th>購入者（お届け先）</th>
                  <th>受け取り方</th>
                  <th>{tab === "requested" ? "支払い" : "出品者の発送"}</th>
                  <th>{tab === "reshipped" ? "再発送" : "運営に到着"}</th>
                  <th>状態</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.id}>
                    <td className="adm-mono adm-price">
                      {orderNo(r.order_no)}
                      {r.box_nos.length > 0 && (
                        <div className="adm-muted" style={{ fontSize: 12, fontWeight: 400 }}>
                          同じ箱 {r.box_nos.map((n) => orderNo(n)).join("・")}
                        </div>
                      )}
                    </td>
                    <td>{who(r.seller_id)}</td>
                    <td>{excerpt(r.title, 24)}</td>
                    <td>{who(r.buyer_id)}</td>
                    <td>{r.delivery === "post_office" ? "郵便局留め" : "自宅など"}</td>
                    <td className="adm-muted">
                      {tab === "requested" ? (
                        r.paid_at ? dateTimeJst(r.paid_at) : "—"
                      ) : r.shipped_at ? (
                        <>
                          {dateTimeJst(r.shipped_at)}
                          <div>
                            {labelOf(CARRIERS, r.seller_carrier ?? "") || r.seller_carrier}{" "}
                            {r.seller_tracking ? <span className="adm-mono">{r.seller_tracking}</span> : "追跡番号は店舗で管理"}
                          </div>
                        </>
                      ) : (
                        "—"
                      )}
                    </td>
                    <td className="adm-muted">
                      {tab === "reshipped" ? (
                        <>
                          {r.reshipped_at ? dateTimeJst(r.reshipped_at) : "—"}
                          <div>
                            {labelOf(CARRIERS, r.carrier ?? "") || r.carrier} <span className="adm-mono">{r.tracking_no}</span>
                          </div>
                        </>
                      ) : r.arrived_at ? (
                        dateTimeJst(r.arrived_at)
                      ) : (
                        "—"
                      )}
                    </td>
                    <td>
                      <Badge b={PROXY_STAGE_BADGE[proxyStage(r.status, r)]} />
                      {r.status === "completed" && <div className="adm-muted">取引完了</div>}
                      {r.legacy && !r.arrived_at && <div className="adm-muted">今までどおり自動で完了</div>}
                    </td>
                    <td>
                      <div className="adm-actions">
                        <Link href={`/admin/orders/${r.id}`} className="action-btn">
                          {r.status === "shipped" && !r.reshipped_at ? "詳細・お届け先" : "詳細"}
                        </Link>
                        {r.status === "shipped" && !r.reshipped_at && (
                          <ProxyReshipPanel
                            compact
                            orderId={r.id}
                            stage={proxyStage(r.status, r)}
                            canOperate
                            boxNote={r.box_nos.length ? `同じ箱の注文（${r.box_nos.map((n) => orderNo(n)).join("・")}）のうち、同じ荷物の物はまとめて登録されます。` : ""}
                          />
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <Pager base="/admin/orders/reship" q={{ tab: tab === "waiting" ? "" : tab }} page={page} total={counts[tab]} />
      </div>
    </AdminShell>
  );
}
