/* 注文の詳細（管理画面）の「代理配送の到着・再発送」のカード（0036。サーバーの部品）。
   代理配送の注文だけに出す。記録（表 proxy_reships）は service_role で読む（呼ぶ画面が requireAdminPage を済ませている）。
   照合のメモと再発送の追跡番号は運営だけが見る（出品者の画面には出さない。DB の RLS でも出品者は読めない）。
   操作（到着・再発送・宛先を表示）は ProxyReshipPanel。 */
import "server-only";
import Link from "next/link";
import { nicknamesOf } from "@/lib/admin";
import { dateTimeJst, orderNo } from "@/lib/format";
import { CARRIERS, labelOf } from "@/lib/labels";
import { PROXY_STAGE_BADGE, proxyStage } from "@/lib/proxy-reship";
import { createServiceClient } from "@/lib/supabase/service";
import ProxyReshipPanel from "./ProxyReshipPanel";
import { Badge, Card, Dl } from "./parts";

export default async function ProxyReshipCard({
  order,
}: {
  order: {
    id: string;
    status: string;
    delivery: string;
    shipped_at: string | null;
    shipment_id: string;
    title: string;
    seller_id: string;
    buyer_id: string;
    carrier: string | null;
    tracking_no: string | null;
  };
}) {
  const service = createServiceClient();
  const [rowRes, boxRes] = await Promise.all([
    service
      .from("proxy_reships")
      .select("legacy, arrived_at, arrived_by, check_note, carrier, tracking_no, reshipped_at, reshipped_by")
      .eq("order_id", order.id)
      .maybeSingle(),
    service.from("orders").select("id, order_no, status").eq("shipment_id", order.shipment_id).neq("id", order.id).neq("status", "cancelled").order("order_no").limit(20),
  ]);
  if (rowRes.error) console.error("[admin] proxy reship", rowRes.error.message);
  if (boxRes.error) console.error("[admin] proxy reship box", boxRes.error.message);
  const row = rowRes.data;
  const box = boxRes.data ?? [];
  const stage = proxyStage(order.status, row);
  const names = await nicknamesOf(service, [order.seller_id, order.buyer_id, row?.arrived_by, row?.reshipped_by]);
  const who = (id: string | null | undefined) => (id ? ` ${names.get(id) ?? "退会したユーザー"}` : "");
  const canOperate = order.status === "shipped" && !rowRes.error;
  const boxNote = box.length
    ? `同じ箱の注文（${box.map((b) => orderNo(b.order_no)).join("・")}）のうち、到着は同じ荷物（追跡番号が同じ物。追跡番号の無い店舗の荷物は、一緒に発送を連絡した物）、再発送は到着済みの物もまとめて登録します。`
    : "";

  return (
    <Card icon="📦" tone="blue" title="代理配送の到着・再発送" right={<Badge b={PROXY_STAGE_BADGE[stage]} />}>
      <p className="adm-hint" style={{ marginBottom: 10 }}>
        出品者は運営の転送先へ送ります。運営に届いたら「到着を登録」で中身を照らし合わせ、購入者の指定先へ運営の名義で送ってから「発送を完了」を押してください。
        完了すると、購入者と出品者の両方に知らせが届きます（追跡番号は購入者だけ）。再発送の前は、購入者の受け取りの連絡も自動の取引完了もありません（日数は再発送から数えます）。
      </p>
      {stage === "legacy" && (
        <div className="alert-banner warn">
          この注文は、到着・再発送の記録を始める前に出品者が発送した物です。今までどおり、出品者の発送から日数で自動で取引が完了し、購入者も受け取りを連絡できます。
        </div>
      )}
      <Dl
        rows={[
          ["商品", order.title],
          ["出品者（発送元）", names.get(order.seller_id) ?? "退会したユーザー"],
          [
            "出品者の荷物",
            order.shipped_at
              ? `${labelOf(CARRIERS, order.carrier ?? "") || order.carrier || "配送会社の記録なし"}　${order.tracking_no ? `追跡番号 ${order.tracking_no}` : "追跡番号は店舗で管理"}`
              : "",
          ],
          ["購入者（お届け先）", `${names.get(order.buyer_id) ?? "退会したユーザー"} さん`],
          ["受け取り方", order.delivery === "post_office" ? "郵便局留め" : "自宅など"],
          ["出品者の発送", order.shipped_at ? dateTimeJst(order.shipped_at) : "まだです"],
          ["運営に到着", row?.arrived_at ? `${dateTimeJst(row.arrived_at)}${who(row.arrived_by)}` : "まだです"],
          ["照合のメモ", row?.check_note ? <span className="adm-pre" key="note">{row.check_note}</span> : ""],
          [
            "再発送",
            row?.reshipped_at ? (
              <span key="rs" data-testid="proxy-reship-tracking">
                {dateTimeJst(row.reshipped_at)}
                {who(row.reshipped_by)}　{labelOf(CARRIERS, row.carrier ?? "") || row.carrier}　追跡番号{" "}
                <span className="adm-mono">{row.tracking_no}</span>
              </span>
            ) : (
              "まだです"
            ),
          ],
          [
            "同じ箱の注文",
            box.length ? (
              <span key="box">
                {box.map((b, i) => (
                  <span key={b.id}>
                    {i > 0 && "・"}
                    <Link href={`/admin/orders/${b.id}`} className="adm-link">
                      {orderNo(b.order_no)}
                    </Link>
                  </span>
                ))}
              </span>
            ) : (
              ""
            ),
          ],
        ]}
      />
      <div style={{ marginTop: 12 }}>
        <ProxyReshipPanel orderId={order.id} stage={stage} canOperate={canOperate} boxNote={boxNote} />
      </div>
    </Card>
  );
}
