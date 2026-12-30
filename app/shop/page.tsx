/* 店舗の管理（店舗プラン・0037）。ログイン中の人の店の状態で中身を替える。
   ・まだ申し込んでいない／お受けできなかった／取り消し → 申込みのフォーム
   ・審査中 → 申し込んだ内容と「お待ちください」
   ・承認済み → 店の概要・キャラの一覧・キャラの登録・注文と売上へのリンク（0040）
   キャラはログインしない。店舗がこの画面でキャラを選び、代わりに出品・投稿・プロフィールの編集をする（なりすましはしない）。 */
import type { Metadata } from "next";
import Link from "next/link";
import MypageShell from "@/components/mypage/MypageShell";
import CastCreateForm from "@/components/shop/CastCreateForm";
import ShopApplyForm from "@/components/shop/ShopApplyForm";
import { requireViewer } from "@/lib/auth";
import { dateJst } from "@/lib/format";
import { getMyShop, getShopCasts } from "@/lib/shop";
import { canAddCast, castLimitText, checkMethodLabel, shopStatusLabel, todayJst } from "@/lib/shop-rules";
import { SHOP_CAST_HOLD, SHOP_CAST_HOLD_TEXT } from "@/lib/shop-labels";
import { avatarImage } from "@/lib/storage";

export const metadata: Metadata = { title: "店舗の管理", robots: { index: false, follow: false } };

const CARD = {
  background: "var(--glass-bg)",
  backdropFilter: "blur(20px)",
  border: "1px solid var(--glass-border)",
  borderRadius: "var(--r)",
  padding: 20,
  boxShadow: "var(--glass-shadow)",
} as const;

export default async function ShopPage() {
  await requireViewer("/shop");
  const shop = await getMyShop();

  if (!shop || shop.status === "rejected" || shop.status === "revoked") {
    return (
      <MypageShell active="shop">
        <div className="mp-section-head">
          <h1 className="mp-section-title">
            <span className="icon-pill">🏪</span> 店舗プランの申込み
          </h1>
        </div>
        {shop && (
          <div className="mp-empty" role="status">
            {shop.status === "rejected" ? "前回の申込みは、お受けできませんでした。" : "店舗プランは取り消されています。"}
            {shop.reviewNote ? `（運営より: ${shop.reviewNote}）` : ""}
            内容を直して、もう一度申し込めます。
          </div>
        )}
        <div style={CARD}>
          <ul className="mp-hint" style={{ margin: "0 0 14px", paddingLeft: 18, lineHeight: 1.9 }}>
            <li>店舗プランは、1つのアカウントで複数のキャストを持ち、スタッフが代わりに出品・つぶやきをする仕組みです。</li>
            <li>売上は店舗でまとめ、店舗が指定した口座へ一括で振り込みます。</li>
            <li>キャストの年齢と本人の確認は、登録の前に店舗が行います（パンティアは個別に確認しません）。</li>
            <li>申込みのあと、運営が審査します。承認されると、この画面からキャストを登録できます。</li>
          </ul>
          <ShopApplyForm
            again={!!shop}
            initial={{
              name: shop?.name ?? "",
              address: shop?.address ?? "",
              phone: shop?.phone ?? "",
              email: shop?.email ?? "",
            }}
          />
        </div>
      </MypageShell>
    );
  }

  if (shop.status === "pending") {
    return (
      <MypageShell active="shop">
        <div className="mp-section-head">
          <h1 className="mp-section-title">
            <span className="icon-pill">⏳</span> 店舗プランの審査中です
          </h1>
        </div>
        <div style={CARD}>
          <p className="mp-hint" style={{ marginTop: 0 }}>
            {dateJst(shop.appliedAt)} に申し込みました。運営の審査が済むと、お知らせでお伝えします。
          </p>
          <dl className="mp-hint" style={{ display: "grid", gridTemplateColumns: "auto 1fr", gap: "6px 14px", margin: 0 }}>
            <dt>店舗名</dt>
            <dd style={{ margin: 0 }}>{shop.name}</dd>
            <dt>所在地</dt>
            <dd style={{ margin: 0 }}>{shop.address}</dd>
            <dt>電話番号</dt>
            <dd style={{ margin: 0 }}>{shop.phone}</dd>
            <dt>メール</dt>
            <dd style={{ margin: 0, overflowWrap: "anywhere" }}>{shop.email}</dd>
          </dl>
        </div>
      </MypageShell>
    );
  }

  if (!shop.ok) {
    return (
      <MypageShell active="shop">
        <div className="mp-section-head">
          <h1 className="mp-section-title">
            <span className="icon-pill">🏪</span> 店舗の管理
          </h1>
        </div>
        <div className="mp-empty" role="status">
          今は店舗の管理を使えません（店舗の状態: {shopStatusLabel(shop.status)}）。運営にお問い合わせください。
        </div>
      </MypageShell>
    );
  }

  const casts = await getShopCasts();
  const room = canAddCast(shop.castCount, shop.castLimit);

  return (
    <MypageShell active="shop">
      <div className="mp-section-head">
        <h1 className="mp-section-title">
          <span className="icon-pill">🏪</span> {shop.name}
        </h1>
        <Link href="/shop/legal" className="mp-more">
          特定商取引法の表記 →
        </Link>
      </div>

      {SHOP_CAST_HOLD && <div className="pt-closed-box">{SHOP_CAST_HOLD_TEXT}</div>}

      <div className="mp-hint" style={{ display: "flex", gap: 16, flexWrap: "wrap", margin: "0 0 12px" }} data-testid="shop-links">
        <Link href="/orders" className="mp-more">
          キャラの注文（発送の手続き） →
        </Link>
        <Link href="/shop/sales" className="mp-more">
          キャラ別の売上と振込 →
        </Link>
      </div>

      <div className="sales-summary">
        <div className="ss-card">
          <div className="ss-label">キャラ</div>
          <div className="ss-num">{castLimitText(shop.castCount, shop.castLimit)}</div>
          <div className="ss-sub">上限を増やすときは運営にご相談ください</div>
        </div>
        <div className="ss-card">
          <div className="ss-label">状態</div>
          <div className="ss-num" style={{ fontSize: 18 }}>
            {shopStatusLabel(shop.status)}
          </div>
          <div className="ss-sub">{shop.decidedAt ? `${dateJst(shop.decidedAt)} から` : ""}</div>
        </div>
      </div>

      <div style={CARD}>
        <div className="settings-title" style={{ marginBottom: 12 }}>
          <span className="icon-pill">👥</span> キャラの一覧
        </div>
        {casts.length === 0 ? (
          <div className="mp-empty">まだキャラはいません。下の「キャラを登録する」から登録します。</div>
        ) : (
          <div className="mp-table-wrap">
            <table className="payout-table">
              <thead>
                <tr>
                  <th>キャラ</th>
                  <th>出品</th>
                  <th>確認</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                {casts.map((c) => {
                  const icon = avatarImage(c.avatarPath);
                  return (
                    <tr key={c.id}>
                      <td>
                        <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
                          {icon ? (
                            <img src={icon} alt="" width={28} height={28} style={{ borderRadius: "50%", objectFit: "cover" }} />
                          ) : null}
                          <span style={{ fontWeight: 700 }}>{c.nickname || "（名前なし）"}</span>
                          {c.status !== "active" && <span className="mp-muted">（{c.status === "withdrawn" ? "退会" : "停止中"}）</span>}
                        </span>
                      </td>
                      <td>
                        {c.publishedCount} 件公開 / {c.listingCount} 件
                      </td>
                      <td className="mp-muted">
                        {dateJst(c.checkedOn)}・{checkMethodLabel(c.checkMethod)}
                      </td>
                      <td>
                        {c.status === "active" ? (
                          <Link href={`/shop/casts/${c.id}`} className="mp-more">
                            管理する →
                          </Link>
                        ) : (
                          <span className="mp-muted">—</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <div style={CARD}>
        <div className="settings-title" style={{ marginBottom: 12 }}>
          <span className="icon-pill">✨</span> キャラを登録する
        </div>
        {!room && (
          <p className="pt-msg error" role="alert">
            キャラの登録の上限（{shop.castLimit}人）に達しています。上限を増やすときは運営にご相談ください。
          </p>
        )}
        <CastCreateForm today={todayJst()} full={!room} />
      </div>
    </MypageShell>
  );
}
