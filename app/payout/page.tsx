/* 振込（出品者だけ）。残高・最低振込額・振込手数料、申請、振込先の口座、申請の履歴。
   口座番号はここ（server）でだけ読み、画面には下4桁しか渡さない。
   店舗（店舗プラン・0040）: 申請できる額は、店の残高と店のキャストの残高の合計。申請すると、キャストの残高を店にまとめて、
   店の口座へ一括で振り込む（DB の shop_request_payout）。本人確認の代わりに、店の承認を見る。 */
import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { requireViewer } from "@/lib/auth";
import { dateJst, last4, num, yen } from "@/lib/format";
import { PAYOUT_STATUS } from "@/lib/labels";
import { pendingSales, pendingSalesNote } from "@/lib/pending-sales";
import { getSettings } from "@/lib/settings";
import { withSellerMoney } from "@/lib/seller-money";
import { createClient } from "@/lib/supabase/server";
import "@/components/shop/shop.css";
import MypageShell from "@/components/mypage/MypageShell";
import BankAccountForm, { type BankView } from "@/components/mypage/BankAccountForm";
import PayoutRequestForm from "@/components/mypage/PayoutRequestForm";
import { getMyBalance } from "@/components/mypage/data";
import { getActingIds, getMyShop, getShopSales } from "@/lib/shop";

export const metadata: Metadata = { title: "振込", robots: { index: false, follow: false } };

const HISTORY_LIMIT = 30;
const TYPE_LABEL: Record<string, string> = { ordinary: "普通", current: "当座" };

function statusClass(status: string): string {
  if (status === "paid") return "order-status status-done";
  if (status === "rejected") return "order-status mp-status-muted";
  return "order-status status-ship";
}

export default async function PayoutPage() {
  const viewer = await requireViewer("/payout");
  if (viewer.role !== "seller") redirect("/mypage");
  const shop = await getMyShop();
  const asShop = shop?.status === "approved";
  const kycOk = asShop || viewer.kycStatus === "approved";
  const sellers = asShop ? [...(await getActingIds(viewer.id))] : [viewer.id];

  const supabase = await createClient();
  const [ownBalance, sales, settings, bankRes, payoutsRes, shippedRes] = await Promise.all([
    getMyBalance(),
    asShop ? getShopSales() : Promise.resolve(null),
    getSettings(),
    supabase
      .from("bank_accounts")
      .select("bank_name, branch_name, account_type, account_number, holder_kana")
      .eq("user_id", viewer.id)
      .maybeSingle(),
    supabase
      .from("payouts")
      .select(
        "id, payout_no, amount, fee, net, bank_name, branch_name, account_type, account_last4, status, reject_reason, requested_at, decided_at",
      )
      .eq("user_id", viewer.id)
      .order("requested_at", { ascending: false })
      .limit(HISTORY_LIMIT),
    // 受け取り待ち：発送済みで、まだ取引が完了していない（売上は完了したときに申請できる額に入る）
    supabase.from("orders").select("id, shipped_at, delivery, anonymous").in("seller_id", sellers).eq("status", "shipped"),
  ]);
  // 店舗は、店のキャストの残高も足す（申請のときに店へまとめる）。キャストの売上を読めなければ、店の残高だけ
  const castBalance = (sales ?? []).reduce((sum, s) => sum + s.balance, 0);
  const balance = ownBalance + castBalance;
  if (bankRes.error) console.error("[payout] bank", bankRes.error.message);
  if (payoutsRes.error) console.error("[payout] history", payoutsRes.error.message);
  if (shippedRes.error) console.error("[payout] shipped orders", shippedRes.error.message);
  // 入金額は表から読まず、出品者の分だけ足す（lib/seller-money.ts。0035 の 13）。読めなければ行ごと出さない
  const shipped = shippedRes.error ? null : await withSellerMoney(supabase, shippedRes.data ?? []);
  const pending = shipped ? pendingSales(shipped, settings.autoCompleteDays, new Date()) : null;

  const b = bankRes.data;
  const bank: BankView | null = b
    ? {
        bankName: b.bank_name,
        branchName: b.branch_name,
        accountType: b.account_type === "current" ? "current" : "ordinary",
        last4: last4(b.account_number),
        holderKana: b.holder_kana,
      }
    : null;
  const bankLabel = bank
    ? `${bank.bankName} ${bank.branchName} ${TYPE_LABEL[bank.accountType]} ${bank.last4}（${bank.holderKana}）`
    : null;
  const payouts = payoutsRes.data ?? [];
  const hasOpen = payouts.some((p) => p.status === "requested");

  return (
    <MypageShell active="payout">
      <div className="mp-section-head">
        <h1 className="mp-section-title">
          <span className="icon-pill">🏦</span> 振込
        </h1>
        <Link href="/mypage/sales" className="mp-more">
          売上を見る →
        </Link>
      </div>

      <div className="sales-summary">
        <div className="ss-card">
          <div className="ss-label">振込申請可能額</div>
          <div className="ss-num">{yen(balance)}</div>
          <div className="ss-sub">{asShop ? "店舗とキャストの、取引が完了した売上の残り" : "取引が完了した売上の残り"}</div>
        </div>
        <div className="ss-card">
          <div className="ss-label">最低振込額</div>
          <div className="ss-num">{yen(settings.minPayout)}</div>
          <div className="ss-sub">この額から申請できます</div>
        </div>
        <div className="ss-card">
          <div className="ss-label">振込手数料</div>
          <div className="ss-num">{yen(settings.payoutFee)}</div>
          <div className="ss-sub">{settings.payoutFee > 0 ? "申請額から引かれます" : "無料です"}</div>
        </div>
      </div>

      {/* 振込申請 */}
      <div className="payout-card">
        <div className="payout-header">
          <div className="payout-title">
            <span className="icon-pill">🏦</span> 振込申請
          </div>
        </div>
        <div style={{ fontSize: 12, color: "var(--text-muted)", fontWeight: 600 }}>現在の振込可能残高</div>
        <div className="balance-big">{yen(balance)}</div>
        {pending && pending.amount > 0 && (
          <div style={{ fontSize: 12, color: "var(--text-muted)", margin: "4px 0 12px", lineHeight: 1.6 }}>
            <strong>
              受け取り待ち（発送・送付済み）{yen(pending.amount)}（{num(pending.count)}件）
            </strong>
            ：{pendingSalesNote(settings.autoCompleteDays, pending.earliest, (shippedRes.data ?? []).some((o) => o.delivery === "post_office"), (shippedRes.data ?? []).some((o) => o.anonymous))}
          </div>
        )}
        {asShop && (
          <p className="mp-hint shop-text-link" data-testid="shop-payout-note">
            店舗のキャストの売上（{yen(castBalance)}）を含めた額です。申請すると、キャストの売上を店舗にまとめて、店舗の口座へ一括で振り込みます。
            {shop?.payeeName ? `振込先は、申込みの振込先の名義（${shop.payeeName}）の口座を登録してください。` : "振込先は、店舗の名義か代表者の名義の口座を登録してください。"}
            キャストごとの売上は<Link href="/mypage/sales">売上</Link>で確かめられます。
          </p>
        )}
        <PayoutRequestForm
          balance={balance}
          minPayout={settings.minPayout}
          payoutFee={settings.payoutFee}
          bankLabel={bankLabel}
          kycOk={kycOk}
          hasOpen={hasOpen}
        />
      </div>

      {/* 振込口座 */}
      <div className="settings-section">
        <div className="settings-title">
          <span className="icon-pill">🏦</span> 振込口座
        </div>
        {!bank && <p className="mp-hint">振込を受け取る口座を登録してください。登録した口座番号は、下4桁だけを表示します。</p>}
        <BankAccountForm current={bank} />
      </div>

      {/* 申請の履歴 */}
      <div className="payout-card">
        <div className="payout-header">
          <div className="payout-title">
            <span className="icon-pill">📋</span> 振込申請の履歴
          </div>
        </div>
        {payouts.length === 0 ? (
          <div className="mp-empty">まだ振込の申請はありません。</div>
        ) : (
          <div className="mp-table-wrap">
            <table className="payout-table">
              <thead>
                <tr>
                  <th>申請日</th>
                  <th>振込先</th>
                  <th>申請額</th>
                  <th>振込額</th>
                  <th>状態</th>
                </tr>
              </thead>
              <tbody>
                {payouts.map((p) => (
                  <tr key={p.id}>
                    <td className="mp-muted">
                      {dateJst(p.requested_at)}
                      <br />
                      <small>No.{num(p.payout_no)}</small>
                    </td>
                    <td>
                      {p.bank_name} {p.branch_name}
                      <br />
                      <small className="mp-muted">
                        {TYPE_LABEL[p.account_type] ?? p.account_type} ****{p.account_last4}
                      </small>
                    </td>
                    <td className="tx-minus">- {yen(p.amount)}</td>
                    <td>
                      {yen(p.net)}
                      {p.fee > 0 && <small className="mp-muted">（手数料 {yen(p.fee)}）</small>}
                    </td>
                    <td>
                      <span className={statusClass(p.status)}>{PAYOUT_STATUS[p.status] ?? p.status}</span>
                      {p.status === "paid" && p.decided_at && (
                        <small className="mp-muted"> {dateJst(p.decided_at)}</small>
                      )}
                      {p.status === "rejected" && p.reject_reason && (
                        <div className="mp-hint">理由：{p.reject_reason}</div>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {payouts.length >= HISTORY_LIMIT && <p className="mp-hint">新しい順に {HISTORY_LIMIT} 件まで出しています。</p>}
        <p className="mp-hint">差し戻しになった申請の金額は、残高に戻ります。</p>
      </div>
    </MypageShell>
  );
}
