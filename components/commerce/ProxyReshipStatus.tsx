/* 購入者の取引画面の「運営からの再発送」（代理配送の注文だけ。0036。サーバーの部品）。
   ・代理配送では、出品者は運営へ送り、運営が中身を確かめてから購入者の指定先へ運営の名義で送る。
     その到着・再発送の時刻と、再発送の配送会社・追跡番号を出す（表 proxy_reships。RLS で購入者本人だけが読める）。
   ・出品者の画面には出さない（呼ぶ画面が購入者のときだけ置く。DB でも出品者は読めない）。照合のメモは運営の控えなので読まない。
   ・受け取りの連絡（BuyerReceive）も、代理配送の注文はここから出す。再発送の前は出さない（DB の complete_order も断る）。
     自動の取引完了の目安は再発送から数える。0036 より前に発送済みの注文（legacy）は今までどおり出品者の発送から。 */
import "server-only";
import { BuyerReceive } from "@/components/commerce/OrderActions";
import { dateTimeJst } from "@/lib/format";
import { CARRIERS, labelOf } from "@/lib/labels";
import { proxyCanReceive, proxyClockStart, proxyStage } from "@/lib/proxy-reship";
import { autoCompleteDaysFor } from "@/lib/shipping";
import { createClient } from "@/lib/supabase/server";

const DAY = 86_400_000;

export default async function ProxyReshipStatus({
  order,
  autoCompleteDays,
}: {
  order: { id: string; status: string; delivery: string; shipped_at: string | null };
  /** 運営の設定の日数（郵便局留めは lib/shipping の autoCompleteDaysFor で14日にのばす） */
  autoCompleteDays: number;
}) {
  if (!["paid", "preparing", "shipped", "completed"].includes(order.status)) return null;
  const { data: row, error } = await (await createClient())
    .from("proxy_reships")
    .select("legacy, arrived_at, carrier, tracking_no, reshipped_at")
    .eq("order_id", order.id)
    .maybeSingle();
  if (error) console.error("[orders] proxy reship", error.message);
  const stage = proxyStage(order.status, row);
  const days = autoCompleteDaysFor(order.delivery, autoCompleteDays);
  const start = proxyClockStart(order.shipped_at, row);
  const due = start ? new Date(new Date(start).getTime() + days * DAY) : null;
  const autoNote = due
    ? `受け取りの連絡がないときは、${dateTimeJst(due)}ごろに自動で取引を完了します。`
    : `運営からの発送から${days}日たつと、自動で取引を完了します。`;
  // 移行前の注文で記録が無いときは、今までどおり受け取りの手続きだけを出す
  const showCard = stage !== "legacy";

  return (
    <>
      {showCard && (
        <section className="card" data-testid="proxy-reship">
          <h2 className="section-title">運営からの再発送</h2>
          <p className="sub">
            代理配送の注文です。出品者は運営に送り、運営が中身を確かめてから、お届け先へ運営の名義で発送します。出品者にお届け先と運営からの追跡番号は伝わりません。
          </p>
          <dl className="kv">
            <dt>出品者から運営へ</dt>
            <dd>{order.shipped_at ? `${dateTimeJst(order.shipped_at)} 発送` : "出品者の発送を待っています"}</dd>
            <dt>運営に到着</dt>
            <dd>{row?.arrived_at ? dateTimeJst(row.arrived_at) : order.shipped_at ? "運営に届くのを待っています" : "—"}</dd>
            <dt>運営から発送</dt>
            <dd data-testid="proxy-reship-sent">
              {row?.reshipped_at ? (
                <>
                  {dateTimeJst(row.reshipped_at)}
                  {row.carrier && `　${labelOf(CARRIERS, row.carrier) || row.carrier}`}
                  {row.tracking_no && `　追跡番号 ${row.tracking_no}`}
                </>
              ) : row?.arrived_at ? (
                "中身を確かめて、お届け先へ発送します"
              ) : (
                "—"
              )}
            </dd>
          </dl>
          {order.status === "shipped" && !proxyCanReceive(order.status, row) && (
            <p className="hint">運営から発送したあとに、受け取りの連絡ができます。受け取りの連絡がないときは、運営からの発送から{days}日で自動で取引を完了します。</p>
          )}
        </section>
      )}
      {proxyCanReceive(order.status, row) && <BuyerReceive orderId={order.id} autoCompleteNote={autoNote} />}
    </>
  );
}
