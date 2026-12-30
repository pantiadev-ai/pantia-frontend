/* 店舗の詳細（管理画面・店舗プラン・0037）。申込みの内容・キャストの一覧（確認の記録つき）と、承認・お断り・取り消し・
   キャストの上限・ログインのメール・パスワードのリンク・情報の修正。ログインのメールはこの1店ぶんだけ Auth から読む（一覧には出さない）。 */
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import AdminShell from "@/components/admin/AdminShell";
import { kycBadge, userStatusBadge } from "@/components/admin/badges";
import { Badge, Card, Dl, Empty } from "@/components/admin/parts";
import { shopBadge } from "@/components/admin/shop-badge";
import { ShopInfoEditor, ShopOpButton } from "@/components/admin/ShopOps";
import { nicknamesOf, requireAdminPage } from "@/lib/admin";
import { dateJst, dateTimeJst } from "@/lib/format";
import { isUuid } from "@/lib/search";
import { castLimitText, checkMethodLabel } from "@/lib/shop-rules";
import { createServiceClient } from "@/lib/supabase/service";

export const metadata: Metadata = { title: "店舗の詳細" };

/** 代表者名は登録で聞かない（0046）。表記に載せるときだけ、下の「店舗の情報を直す」で入れる */
const NO_REP = "代表者名が未登録です（特商法の表記に載せるときは、下の「店舗の情報を直す」で入れられます）";

export default async function AdminShopDetailPage({ params }: PageProps<"/admin/shops/[id]">) {
  await requireAdminPage();
  const { id } = await params;
  if (!isUuid(id)) notFound();

  const service = createServiceClient();
  const [shopRes, profileRes, castRes, authRes] = await Promise.all([
    service.from("shops").select("*").eq("user_id", id).maybeSingle(),
    service.from("profiles").select("id, nickname, status, role, is_shop").eq("id", id).maybeSingle(),
    service
      .from("shop_casts")
      .select("cast_id, checked_on, check_method, check_note, checked_by, created_at, profile:profiles!shop_casts_cast_id_fkey!inner(nickname, status, kyc_status)")
      .eq("shop_id", id)
      .order("created_at", { ascending: true }),
    service.auth.admin.getUserById(id),
  ]);
  if (shopRes.error) console.error("[admin] shop", shopRes.error.message);
  if (castRes.error) console.error("[admin] shop casts", castRes.error.message);
  const s = shopRes.data;
  const p = profileRes.data;
  if (!s || !p) notFound();
  const casts = castRes.data ?? [];
  const active = casts.filter((c) => c.profile.status !== "withdrawn").length;
  const names = await nicknamesOf(service, [s.decided_by, ...casts.map((c) => c.checked_by)]);
  const user = authRes.data?.user ?? null;
  const loginEmail = user?.email ?? null;
  const neverSignedIn = !user?.last_sign_in_at;

  return (
    <AdminShell active="shops" title="店舗の詳細">
      <p style={{ marginBottom: 12 }}>
        <Link href="/admin/shops" className="adm-link">
          ‹ 店舗の一覧
        </Link>
      </p>

      <Card icon="🏪" title={s.name} right={<Badge b={shopBadge(s.status)} />}>
        <Dl
          rows={[
            ["状態", shopBadgeText(s.status, s.decided_at, names.get(s.decided_by ?? "") ?? null)],
            ["作り方", s.created_via === "admin" ? "運営が作成" : "申込み"],
            ["申込み", dateTimeJst(s.applied_at)],
            ["アカウント", <Link key="u" href={`/admin/users/${id}`} className="adm-link">{p.nickname || "（名前なし）"}</Link>],
            ["ログインのメール", loginEmail ?? "読めませんでした"],
            ["ログイン", neverSignedIn ? "まだ一度もしていません" : dateTimeJst(user?.last_sign_in_at ?? null)],
            ["キャスト", castLimitText(active, s.cast_limit)],
            ["代表者", s.rep_name || NO_REP],
            ["所在地", s.address],
            ["電話番号", `${s.phone}（表記に${s.legal_phone_public ? "出す" : "出さない"}）`],
            ["連絡先のメール", s.email],
            ["振込先の名義", s.payee_name || "未登録（店舗が登録した口座の名義で振り込みます）"],
            ["運営のメモ", s.review_note ?? "—"],
          ]}
        />
        <div className="adm-actions" style={{ marginTop: 14, flexWrap: "wrap" }}>
          {(s.status === "pending" || s.status === "revoked") && <ShopOpButton op="approve" id={id} />}
          {s.status === "pending" && <ShopOpButton op="reject" id={id} />}
          {s.status === "approved" && <ShopOpButton op="revoke" id={id} />}
          <ShopOpButton op="limit" id={id} initial={String(s.cast_limit)} />
          {/* 運営が直接作った店だけ（申し込んだ利用者のアドレスを替えると運営が入れてしまう。DB の admin_shop_event でも断る） */}
          {s.created_via === "admin" && <ShopOpButton op="email" id={id} />}
          {s.created_via === "admin" && neverSignedIn && p.status === "active" && <ShopOpButton op="link" id={id} />}
          {s.status === "approved" && (
            <Link href={`/shops/${id}/legal`} className="action-btn">
              特商法の表記を見る
            </Link>
          )}
        </div>
      </Card>

      <div className="table-card">
        <div className="table-toolbar">
          <b>キャスト（{casts.length}人・退会を含む）</b>
        </div>
        {casts.length === 0 ? (
          <Empty>まだキャストはいません。店舗が管理画面から登録します。</Empty>
        ) : (
          <div className="adm-scroll">
            <table>
              <thead>
                <tr>
                  <th>キャスト</th>
                  <th>確認の記録</th>
                  <th>KYC</th>
                  <th>ステータス</th>
                  <th>登録</th>
                </tr>
              </thead>
              <tbody>
                {casts.map((c) => (
                  <tr key={c.cast_id}>
                    <td>
                      <Link href={`/admin/users/${c.cast_id}`} className="td-name adm-link">
                        {c.profile.nickname || "（名前なし）"}
                      </Link>
                    </td>
                    <td className="adm-muted">
                      {dateJst(c.checked_on)}・{checkMethodLabel(c.check_method)}
                      {c.check_note ? `（${c.check_note}）` : ""}・確かめた人: {names.get(c.checked_by) ?? "店舗"}
                    </td>
                    <td>
                      <Badge b={kycBadge(c.profile.kyc_status)} />
                    </td>
                    <td>
                      <Badge b={userStatusBadge(c.profile.status)} />
                    </td>
                    <td className="adm-muted">{dateJst(c.created_at)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <Card icon="✏️" title="店舗の情報を直す">
        <ShopInfoEditor
          id={id}
          initial={{ name: s.name, repName: s.rep_name, address: s.address, phone: s.phone, email: s.email, payeeName: s.payee_name }}
        />
        <p className="adm-hint" style={{ marginTop: 10 }}>
          ここで直すのは、特商法の表記とお知らせの宛先です。ログインのメールアドレスは上の「ログインのメールを替える」で替えます。
        </p>
      </Card>
    </AdminShell>
  );
}

function shopBadgeText(status: string, decidedAt: string | null, by: string | null): string {
  const label = shopBadge(status).label;
  if (!decidedAt) return label;
  return `${label}（${dateTimeJst(decidedAt)}${by ? `・${by}` : ""}）`;
}
