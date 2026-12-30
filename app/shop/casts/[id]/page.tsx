/* 店舗がキャストを選んで操作する画面（店舗プラン・0037）。出品・つぶやき・注文・プロフィールをタブ（?tab=）で分ける。
   タブの無い住所（お知らせ・登録のあと）は「出品」を開く。
   どの操作も action に actAs（このキャストの id）を渡す。承認済みの自分の店のキャストかは、action（actingSeller）・RLS（acting_ids）・
   関数で確かめる。よその店のキャスト・店でない人は、ここで 404 になる（shop_cast_profile が空を返す）。 */
import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import type { UploadedImage } from "@/components/ImageUploader";
import MyItemRow, { MY_LISTING_COLUMNS, type MyListing } from "@/components/mypage/MyItemRow";
import MypageShell from "@/components/mypage/MypageShell";
import ProfileForm, { type ProfileInitial } from "@/components/mypage/ProfileForm";
import SalesOrders, { salesTabOf } from "@/components/mypage/SalesOrders";
import { CastComposer, CastPostLog } from "@/components/shop/CastPosts";
import { CastIcon } from "@/components/shop/CastSwitch";
import { pageOf } from "@/components/posts/data";
import { requireViewer } from "@/lib/auth";
import { displayName } from "@/lib/format";
import { getCastProfile, getMyShop, type CastProfile } from "@/lib/shop";
import { SHOP_CAST_HOLD, SHOP_CAST_HOLD_TEXT } from "@/lib/shop-labels";
import { avatarImage } from "@/lib/storage";
import { createClient } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "キャストの管理", robots: { index: false, follow: false } };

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

const TABS = [
  { value: "items", label: "出品" },
  { value: "tweets", label: "つぶやき" },
  { value: "orders", label: "注文" },
  { value: "profile", label: "プロフィール" },
] as const;
type Tab = (typeof TABS)[number]["value"];

export default async function ShopCastPage({ params, searchParams }: PageProps<"/shop/casts/[id]">) {
  const { id } = await params;
  const sp = await searchParams;
  const tab: Tab = TABS.find((t) => t.value === sp.tab)?.value ?? "items";
  const base = `/shop/casts/${encodeURIComponent(id)}`;
  await requireViewer(tab === "items" ? base : `${base}?tab=${tab}`);
  // 自分の店のキャストでなければ（店でない人・よその店・承認の前も）404。キャストがあることも見せない
  const cast = await getCastProfile(id);
  if (!cast || cast.status !== "active") notFound();
  const shop = await getMyShop();
  if (!shop?.ok) redirect("/shop");
  const kycOk = cast.kyc_status === "approved";
  const name = displayName(cast.nickname);

  return (
    <MypageShell active="shop">
      <div className="mp-section-head mp-head-wrap">
        <h1 className="mp-section-title">
          <CastIcon name={name} icon={avatarImage(cast.avatar_path)} /> {name}
        </h1>
        <span className="mp-head-links">
          <Link href="/shop" className="mp-more">
            ‹ キャストの一覧
          </Link>
          {SHOP_CAST_HOLD ? (
            <span className="mp-more is-muted">まだ公開されていません</span>
          ) : (
            <Link href={`/sellers/${cast.id}`} className="mp-more">
              公開中のページを見る →
            </Link>
          )}
          <Link href={`/messages?as=${cast.id}`} className="mp-more">
            このキャストのメッセージ →
          </Link>
        </span>
      </div>
      {!kycOk && (
        <div className="mp-empty" role="alert">
          このキャストは、店舗の確認（18歳以上・本人）の記録が済んでいないため、出品の公開とつぶやきができません。運営にお問い合わせください。
        </div>
      )}

      <nav className="mp-tabs" aria-label="キャストの管理">
        {TABS.map((t) => (
          <Link
            key={t.value}
            href={t.value === "items" ? `/shop/casts/${cast.id}` : `/shop/casts/${cast.id}?tab=${t.value}`}
            className={`mp-tab${tab === t.value ? " active" : ""}`}
            aria-current={tab === t.value ? "page" : undefined}
            scroll={false}
          >
            {t.label}
          </Link>
        ))}
      </nav>

      {tab === "items" && <CastItems castId={cast.id} kycOk={kycOk} />}
      {tab === "tweets" && (
        <>
          <div style={CARD}>
            <div className="settings-title" style={{ marginBottom: 12 }}>
              <span className="icon-pill">✏️</span> このキャストでつぶやく
            </div>
            <CastComposer castId={cast.id} kycOk={kycOk} />
          </div>
          <div style={CARD}>
            <CastPostLog
              castId={cast.id}
              name={cast.nickname}
              active
              all={sp.all === "1"}
              page={pageOf(Array.isArray(sp.page) ? sp.page[0] : sp.page)}
              hrefOf={(all, page) => `/shop/casts/${cast.id}?tab=tweets${all ? "&all=1" : ""}${page > 1 ? `&page=${page}` : ""}`}
            />
          </div>
        </>
      )}
      {tab === "orders" && (
        <div data-testid="cast-orders">
          <SalesOrders
            sellerIds={[cast.id]}
            tab={salesTabOf(sp.status)}
            hrefOf={(t) => `/shop/casts/${cast.id}?tab=orders${t === "all" ? "" : `&status=${t}`}`}
          />
          <p className="mp-hint">注文を開くと、発送の準備・発送・取り消しができます（お届け先は代理配送でない注文の発送までだけ出ます）。</p>
        </div>
      )}
      {tab === "profile" && (
        <div style={CARD}>
          <div className="settings-title" style={{ marginBottom: 12 }}>
            <span className="icon-pill">🌸</span> プロフィール
          </div>
          <p className="mp-hint" style={{ marginTop: 0 }}>
            キャスト宛てのメッセージは、店舗が「メッセージ」の画面でキャストとして読み、返事をします。受け付けるかどうかは下の設定で替えられます（注文した購入者からは、受け付けていなくても届きます）。
          </p>
          <ProfileForm isSeller initial={profileInitial(cast)} actAs={cast.id} />
        </div>
      )}
    </MypageShell>
  );
}

async function CastItems({ castId, kycOk }: { castId: string; kycOk: boolean }) {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("listings")
    .select(MY_LISTING_COLUMNS)
    .eq("seller_id", castId)
    .neq("status", "deleted")
    .order("created_at", { ascending: false })
    .limit(LIST_LIMIT);
  if (error) console.error("[shop] cast listings", error.code);
  const items = (data ?? []) as MyListing[];
  return (
    <div style={CARD}>
      <div className="settings-title shop-title-row">
        <span>
          <span className="icon-pill">📦</span> 出品
        </span>
        <Link href={`/shop/casts/${castId}/listings/new`} className="mp-btn primary" style={{ fontSize: 13 }}>
          ＋ このキャストで出品する
        </Link>
      </div>
      {SHOP_CAST_HOLD && <div className="pt-closed-box">{SHOP_CAST_HOLD_TEXT}</div>}
      {items.length === 0 ? (
        <div className="mp-empty">まだ出品はありません。</div>
      ) : (
        <div className="my-items-list">
          {items.map((it) => (
            <MyItemRow key={it.id} item={it} kycOk={kycOk} actAs={castId} />
          ))}
        </div>
      )}
      {items.length >= LIST_LIMIT && <p className="mp-hint">{LIST_LIMIT} 件まで出しています。</p>}
    </div>
  );
}

function profileInitial(cast: CastProfile): ProfileInitial {
  return {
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
}
