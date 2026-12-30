/* 売上の画面の「取引・振込履歴」（本人の台帳 my_ledger）。出品者（/mypage/sales）と店舗で共用 */
import Link from "next/link";
import { dateJst, yen } from "@/lib/format";
import { LEDGER_KINDS } from "@/lib/labels";
import { createClient } from "@/lib/supabase/server";

const LEDGER_LIMIT = 50;

/** DB が書いた一括の振込の行（0040）は「キャラの売上をまとめた」なので、画面では今の呼び名にそろえる */
function noteText(note: string | null, kind: string): string {
  return (note ?? "").replace(/^キャラの売上/, "キャストの売上") || LEDGER_KINDS[kind] || kind;
}

export default async function LedgerCard({ hint }: { hint?: string }) {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("my_ledger", { p_limit: LEDGER_LIMIT });
  if (error) console.error("[mypage] ledger", error.message);
  const ledger = data ?? [];

  return (
    <div className="payout-card">
      <div className="payout-header">
        <div className="payout-title">
          <span className="icon-pill">📋</span> 取引・振込履歴
        </div>
      </div>
      {hint && <p className="mp-hint">{hint}</p>}
      {ledger.length === 0 ? (
        <div className="mp-empty">取引が完了すると、ここに売上が記録されます。</div>
      ) : (
        <div className="mp-table-wrap">
          <table className="payout-table">
            <thead>
              <tr>
                <th>日付</th>
                <th>内容</th>
                <th>金額</th>
                <th>残高</th>
              </tr>
            </thead>
            <tbody>
              {ledger.map((e) => (
                <tr key={e.id}>
                  <td className="mp-muted">{dateJst(e.created_at)}</td>
                  <td>{e.order_id ? <Link href={`/orders/${e.order_id}`}>{noteText(e.note, e.kind)}</Link> : noteText(e.note, e.kind)}</td>
                  <td className={e.amount >= 0 ? "tx-plus" : "tx-minus"}>
                    {e.amount >= 0 ? "+ " : "- "}
                    {yen(Math.abs(e.amount))}
                  </td>
                  <td>{yen(Number(e.balance))}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
