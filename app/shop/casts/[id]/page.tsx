/* 店舗がキャラを選んで操作する画面（店舗プラン・0037）。プロフィールの編集・出品の一覧と状態の操作・つぶやきの投稿と削除・
   キャラの注文（0040。開くと /orders/<id> で発送・取り消しができる）。
   どの操作も action に actAs（このキャラの id）を渡す。承認済みの自分の店のキャラかは、action（actingSeller）・RLS（acting_ids）・
   関数で確かめる。よその店のキャラ・店でない人は、ここで 404 になる（shop_cast_profile が空を返す）。 */
import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import "@/components/posts/posts.css";
import type { UploadedImage } from "@/components/ImageUploader";
import MyItemRow, { MY_LISTING_COLUMNS, type MyListing } from "@/components/mypage/MyItemRow";
import MypageShell from "@/components/mypage/MypageShell";
import ProfileForm, { type ProfileInitial } from "@/components/mypage/ProfileForm";
import ShopPostComposer from "@/components/shop/ShopPostComposer";
import CastPostRow from "@/components/shop/CastPostRow";
import { requireViewer } from "@/lib/auth";
import { dateTimeJst, orderNo, yen } from "@/lib/format";
import { orderStatusLabel } from "@/lib/labels";
import { getCastProfile, getMyShop } from "@/lib/shop";
import { SHOP_CAST_HOLD, SHOP_CAST_HOLD_TEXT, SHOP_CAST_POST_HOLD_TEXT } from "@/lib/shop-labels";
import { avatarImage } from "@/lib/storage";
import { createClient } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "キャラの管理", robots: { index: false, follow: false } };

const CARD = {
  background: "var(--glass-bg)",
  backdropFilter: "blur(20px)",
  border: "1px solid var(--glass-border)",
  borderRadius: "var(--r)",
  padding: 20,
  boxShadow: "var(--glass-shadow)",
} as const;

function image(path: string | null): UploadedImage | null {
  const url = avatarImage(path);
  return path && url ? { path, url } : null;
}

const LIST_LIMIT = 100;
const POST_LIMIT = 30;
const ORDER_LIMIT = 20;

export default async function ShopCastPage({ params }: PageProps<"/shop/casts/[id]">) {
  const { id } = await params;
  await requireViewer(`/shop/casts/${encodeURIComponent(id)}`);
  // 自分の店のキャラでなければ（店でない人・よその店・承認の前も）404。キャラがあることも見せない
  const cast = await getCastProfile(id);
  if (!cast || cast.status !== "active") notFound();
  const shop = await getMyShop();
  if (!shop?.ok) redirect("/shop");

  const supabase = await createClient();
  const [listings, published, posts, orders] = await Promise.all([
    supabase.from("listings").select(MY_LISTING_COLUMNS).eq("seller_id", cast.id).neq("status", "deleted").order("created_at", { ascending: false }).limit(LIST_LIMIT),
    supabase.from("listings").select("id, title").eq("seller_id", cast.id).eq("status", "published").order("created_at", { ascending: false }).limit(50),
    supabase.from("posts").select("id, body, status, created_at").eq("author_id", cast.id).order("created_at", { ascending: false }).limit(POST_LIMIT),
    // キャラの売れた注文（支払い待ちは出さない。RLS は orders_party_read の acting_ids）
    supabase
      .from("orders")
      .select("id, order_no, title, category, total, status, created_at")
      .eq("seller_id", cast.id)
      .neq("status", "pending")
      .order("created_at", { ascending: false })
      .limit(ORDER_LIMIT),
  ]);
  if (orders.error) console.error("[shop] cast orders", orders.error.code);
  if (listings.error) console.error("[shop] cast listings", listings.error.code);
  if (posts.error) console.error("[shop] cast posts", posts.error.code);
  const items = (listings.data ?? []) as MyListing[];
  const kycOk = cast.kyc_status === "approved";

  const initial: ProfileInitial = {
    nickname: cast.nickname,
    bio: cast.bio ?? "",
    avatar: image(cast.avatar_path),
    cover: image(cast.cover_path),
    photos: (cast.photo_paths ?? []).map(image).filter((p): p is UploadedImage => p !== null),
    age: cast.age,
    occupation: cast.occupation ?? "",
    heightCm: cast.height_cm,
    bodyType: cast.body_type,
    shipEstimate: cast.ship_estimate,
    supportedOptions: cast.supported_options ?? [],
    ngNote: cast.ng_note ?? "",
    acceptMessages: cast.accept_messages,
  };

  return (
    <MypageShell active="shop">
      <div className="mp-section-head mp-head-wrap">
        <h1 className="mp-section-title">
          <span className="icon-pill">🎀</span> {cast.nickname || "（名前なし）"}
        </h1>
        <span className="mp-head-links">
          <Link href="/shop" className="mp-more">
            ‹ キャラの一覧
          </Link>
          {SHOP_CAST_HOLD ? (
            <span className="mp-more is-muted">まだ公開されていません</span>
          ) : (
            <Link href={`/sellers/${cast.id}`} className="mp-more">
              公開中のページを見る →
            </Link>
          )}
          <Link href={`/messages?as=${cast.id}`} className="mp-more">
            このキャラのメッセージ →
          </Link>
        </span>
      </div>
      {!kycOk && (
        <div className="mp-empty" role="alert">
          このキャラは、店舗の確認（18歳以上・本人）の記録が済んでいないため、出品の公開とつぶやきができません。運営にお問い合わせください。
        </div>
      )}

      <div style={CARD}>
        <div className="settings-title" style={{ marginBottom: 12, justifyContent: "space-between" }}>
          <span>
            <span className="icon-pill">📦</span> 出品
          </span>
          <Link href={`/shop/casts/${cast.id}/listings/new`} className="mp-btn primary" style={{ fontSize: 13 }}>
            ＋ このキャラで出品する
          </Link>
        </div>
        {SHOP_CAST_HOLD && <div className="pt-closed-box">{SHOP_CAST_HOLD_TEXT}</div>}
        {items.length === 0 ? (
          <div className="mp-empty">まだ出品はありません。</div>
        ) : (
          <div className="my-items-list">
            {items.map((it) => (
              <MyItemRow key={it.id} item={it} kycOk={kycOk} actAs={cast.id} />
            ))}
          </div>
        )}
        {items.length >= LIST_LIMIT && <p className="mp-hint">{LIST_LIMIT} 件まで出しています。</p>}
      </div>

      <div style={CARD}>
        <div className="settings-title" style={{ marginBottom: 12 }}>
          <span className="icon-pill">✏️</span> このキャラでつぶやく
        </div>
        {SHOP_CAST_HOLD ? (
          <div className="pt-closed-box">{SHOP_CAST_POST_HOLD_TEXT}</div>
        ) : kycOk ? (
          <ShopPostComposer key={cast.id} listings={published.data ?? []} actAs={cast.id} />
        ) : (
          <p className="mp-hint">確認の記録が済むと投稿できます。</p>
        )}
        <div style={{ marginTop: 16 }}>
          {(posts.data ?? []).length === 0 ? (
            <div className="pp-empty">まだつぶやきはありません。</div>
          ) : (
            (posts.data ?? []).map((p) => <CastPostRow key={p.id} id={p.id} body={p.body} status={p.status} when={dateTimeJst(p.created_at)} actAs={cast.id} />)
          )}
        </div>
      </div>

      <div style={CARD} data-testid="cast-orders">
        <div className="settings-title" style={{ marginBottom: 12, justifyContent: "space-between" }}>
          <span>
            <span className="icon-pill">🧾</span> 注文
          </span>
          <Link href="/orders" className="mp-more">
            店舗の注文をすべて見る →
          </Link>
        </div>
        {(orders.data ?? []).length === 0 ? (
          <div className="mp-empty">まだ注文はありません。</div>
        ) : (
          <div className="mp-table-wrap">
            <table className="payout-table">
              <tbody>
                {(orders.data ?? []).map((o) => (
                  <tr key={o.id}>
                    <td>
                      <Link href={`/orders/${o.id}`}>{o.title}</Link>
                      <br />
                      <small className="mp-muted">
                        {orderNo(o.order_no)}・{dateTimeJst(o.created_at)}
                      </small>
                    </td>
                    <td>{orderStatusLabel(o.status, o.category)}</td>
                    <td>{yen(o.total)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <p className="mp-hint">注文を開くと、発送の準備・発送・取り消しができます（お届け先は代理配送でない注文の発送までだけ出ます）。</p>
      </div>

      <div style={CARD}>
        <div className="settings-title" style={{ marginBottom: 12 }}>
          <span className="icon-pill">🌸</span> プロフィール
        </div>
        <p className="mp-hint" style={{ marginTop: 0 }}>
          キャラ宛てのメッセージは、店舗が「メッセージ」の画面でキャラとして読み、返事をします。受け付けるかどうかは下の設定で替えられます（注文した購入者からは、受け付けていなくても届きます）。
        </p>
        <ProfileForm isSeller initial={initial} actAs={cast.id} />
      </div>
    </MypageShell>
  );
}
