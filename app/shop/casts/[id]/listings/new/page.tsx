/* 店舗がキャラとして新しく出品する（店舗プラン・0037）。今の出品のフォームに actAs（キャラの id）を渡す。
   販売手数料は店舗の率（site_settings.shop_fee_rate）。承認済みの自分の店のキャラでなければ 404。 */
import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import "@/styles/item-form.css";
import "@/components/listings/listing-form.css";
import SiteHeader from "@/components/SiteHeader";
import ListingForm from "@/components/listings/ListingForm";
import { newCastListing } from "@/components/shop/cast-listing";
import { requireViewer } from "@/lib/auth";
import { displayName } from "@/lib/format";
import { getSettings } from "@/lib/settings";
import { getCastProfile, getMyShop } from "@/lib/shop";
import { SHOP_CAST_HOLD, SHOP_CAST_HOLD_TEXT } from "@/lib/shop-labels";

export const metadata: Metadata = { title: "キャラで出品する", robots: { index: false, follow: false } };

export default async function ShopCastNewListingPage({ params }: PageProps<"/shop/casts/[id]/listings/new">) {
  const { id } = await params;
  await requireViewer(`/shop/casts/${encodeURIComponent(id)}/listings/new`);
  const [cast, settings] = await Promise.all([getCastProfile(id), getSettings()]);
  if (!cast || cast.status !== "active") notFound();
  const shop = await getMyShop();
  if (!shop || shop.status !== "approved") redirect("/shop");

  return (
    <div className="pg-item-form">
      <SiteHeader variant="form" />
      <div className="breadcrumb">
        <Link href="/shop">店舗の管理</Link>
        <span className="bc-sep">›</span>
        <Link href={`/shop/casts/${cast.id}`}>{displayName(cast.nickname)}</Link>
        <span className="bc-sep">›</span>
        <span>出品する</span>
      </div>
      <ListingForm
        listingId={null}
        status={null}
        initial={newCastListing(cast)}
        initialImages={[]}
        kycOk={cast.kyc_status === "approved"}
        feeRate={settings.shopFeeRate}
        anonymousFee={settings.anonymousFee}
        videoFee={settings.videoFee}
        extendFeePerDay={settings.extendFeePerDay}
        sellerName={displayName(cast.nickname)}
        actAs={cast.id}
        publishHold={SHOP_CAST_HOLD ? SHOP_CAST_HOLD_TEXT : null}
      />
    </div>
  );
}
