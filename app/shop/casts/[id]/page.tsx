/* 店舗がキャラを選んで操作する画面（店舗プラン・0037）。プロフィールの編集・出品の一覧と状態の操作・つぶやきの投稿と削除。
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
import CastPostComposer from "@/components/shop/CastPostComposer";
import CastPostRow from "@/components/shop/CastPostRow";
import { requireViewer } from "@/lib/auth";
import { dateTimeJst } from "@/lib/format";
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

export default async function ShopCastPage({ params }: PageProps<"/shop/casts/[id]">) {
  const { id } = await params;
  await requireViewer(`/shop/casts/${encodeURIComponent(id)}`);
  // 自分の店のキャラでなければ（店でない人・よその店・承認の前も）404。キャラがあることも見せない
  const cast = await getCastProfile(id);
  if (!cast || cast.status !== "active") notFound();
  const shop = await getMyShop();
  if (!shop?.ok) redirect("/shop");

  const supabase = await createClient();
  const [listings, published, posts] = await Promise.all([
    supabase.from("listings").select(MY_LISTING_COLUMNS).eq("seller_id", cast.id).neq("status", "deleted").order("created_at", { ascending: false }).limit(LIST_LIMIT),
    supabase.from("listings").select("id, title").eq("seller_id", cast.id).eq("status", "published").order("created_at", { ascending: false }).limit(50),
    supabase.from("posts").select("id, body, status, created_at").eq("author_id", cast.id).order("created_at", { ascending: false }).limit(POST_LIMIT),
  ]);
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
    acceptMessages: false,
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
          <CastPostComposer key={cast.id} listings={published.data ?? []} actAs={cast.id} />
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

      <div style={CARD}>
        <div className="settings-title" style={{ marginBottom: 12 }}>
          <span className="icon-pill">🌸</span> プロフィール
        </div>
        <p className="mp-hint" style={{ marginTop: 0 }}>
          キャラ宛てのメッセージは受け付けない設定です（店舗はキャラのメッセージを読めないため）。
        </p>
        <ProfileForm isSeller initial={initial} actAs={cast.id} />
      </div>
    </MypageShell>
  );
}
