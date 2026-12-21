/* 注文管理の上の「代理配送の到着・再発送」への入口（0036。サーバーの部品）。未着と未発送の件数を出す。 */
import "server-only";
import Link from "next/link";
import { requireAdminPage } from "@/lib/admin";
import { num } from "@/lib/format";
import { parseProxyList } from "@/lib/proxy-reship";
import { createServiceClient } from "@/lib/supabase/service";

export default async function ProxyReshipLink() {
  const v = await requireAdminPage();
  const { data, error } = await createServiceClient().rpc("admin_proxy_orders", { p_admin: v.id, p_state: "waiting", p_page: 1 });
  if (error) console.error("[admin] proxy reship counts", error.message);
  const { counts } = parseProxyList(data);
  return (
    <div className="alert-banner" data-testid="proxy-reship-link">
      <span>
        📦 代理配送：運営に未着 <strong>{error ? "—" : num(counts.waiting)}</strong>件・到着済み・未発送 <strong>{error ? "—" : num(counts.arrived)}</strong>件
      </span>
      <Link href="/admin/orders/reship" className="adm-link" style={{ marginLeft: "auto" }}>
        到着・再発送の画面へ
      </Link>
    </div>
  );
}
