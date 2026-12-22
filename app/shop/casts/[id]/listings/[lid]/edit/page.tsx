/* 店舗がキャラの出品を編集する（店舗プラン・0037）。読むのは店舗の権限（RLS の listings_read が acting_ids で通す）。
   運営が止めた（hidden）・削除した（deleted）出品は開けない。売り切れは直せないことを出す（app/listings/[id]/edit と同じ）。 */
import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import "@/styles/item-form.css";
import "@/components/listings/listing-form.css";
import SiteHeader from "@/components/SiteHeader";
import ListingForm, { type ListingFormStatus } from "@/components/listings/ListingForm";
import { CAST_LISTING_COLUMNS, castListingValues } from "@/components/shop/cast-listing";
import { requireViewer } from "@/lib/auth";
import { displayName } from "@/lib/format";
import { isUuid } from "@/lib/search";
import { getSettings } from "@/lib/settings";
import { getCastProfile, getMyShop } from "@/lib/shop";
import { SHOP_CAST_HOLD, SHOP_CAST_HOLD_TEXT } from "@/lib/shop-labels";
import { createClient } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "キャラの出品を編集する", robots: { index: false, follow: false } };

export default async function ShopCastEditListingPage({ params, searchParams }: PageProps<"/shop/casts/[id]/listings/[lid]/edit">) {
  const { id, lid } = await params;
  const justSaved = (await searchParams).saved === "draft" ? "draft" : null;
  await requireViewer(`/shop/casts/${encodeURIComponent(id)}/listings/${encodeURIComponent(lid)}/edit`);
  if (!isUuid(lid)) notFound();
  const cast = await getCastProfile(id);
  if (!cast || cast.status !== "active") notFound();
  const shop = await getMyShop();
  if (!shop || shop.status !== "approved") redirect("/shop");

  const supabase = await createClient();
  const [settings, res] = await Promise.all([
    getSettings(),
    supabase.from("listings").select(CAST_LISTING_COLUMNS).eq("id", lid).eq("seller_id", cast.id).maybeSingle(),
  ]);
  if (res.error) console.error("[shop] cast listing edit", res.error.code);
  const l = res.data as (Record<string, unknown> & { id: string; status: string; image_paths: string[] | null }) | null;
  if (!l || l.status === "deleted" || l.status === "hidden") notFound();

  const header = (
    <>
      <SiteHeader variant="form" />
      <div className="breadcrumb">
        <Link href="/shop">店舗の管理</Link>
        <span className="bc-sep">›</span>
        <Link href={`/shop/casts/${cast.id}`}>{displayName(cast.nickname)}</Link>
        <span className="bc-sep">›</span>
        <span>出品を編集する</span>
      </div>
    </>
  );

  if (l.status !== "draft" && l.status !== "published" && l.status !== "private") {
    return (
      <div className="pg-item-form">
        {header}
        <main className="layout" style={{ gridTemplateColumns: "1fr" }}>
          <div className="form-section">
            <div className="form-card lf-closed">
              {l.status === "sold" ? "売り切れの出品は編集できません。" : "この出品は今は編集できません。"}
              <br />
              <Link href={`/items/${l.id}`}>商品ページを見る →</Link>
              <br />
              <Link href={`/shop/casts/${cast.id}`}>キャラの管理へ戻る →</Link>
            </div>
          </div>
        </main>
      </div>
    );
  }
  const { values, images } = castListingValues(l);

  return (
    <div className="pg-item-form">
      {header}
      <ListingForm
        listingId={l.id}
        status={l.status as ListingFormStatus}
        initial={values}
        initialImages={images}
        kycOk={cast.kyc_status === "approved"}
        feeRate={settings.shopFeeRate}
        anonymousFee={settings.anonymousFee}
        videoFee={settings.videoFee}
        extendFeePerDay={settings.extendFeePerDay}
        sellerName={displayName(cast.nickname)}
        justSaved={justSaved}
        actAs={cast.id}
        publishHold={SHOP_CAST_HOLD ? SHOP_CAST_HOLD_TEXT : null}
      />
    </div>
  );
}
