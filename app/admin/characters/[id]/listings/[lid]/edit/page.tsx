/* 管理者がキャラの出品を編集する（0043）。店舗の app/shop/casts/[id]/listings/[lid]/edit と同じ形で、読むのは管理者の権限（RLS の acting_ids）。
   運営が止めた（hidden）・削除した（deleted）出品は開けない。売り切れは直せないことを出す。 */
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import "@/styles/item-form.css";
import "@/components/listings/listing-form.css";
import ListingForm, { type ListingFormStatus } from "@/components/listings/ListingForm";
import { CAST_LISTING_COLUMNS, castListingValues } from "@/components/shop/cast-listing";
import { requireAdminPage } from "@/lib/admin";
import { feeRateFor } from "@/lib/fee-rate";
import { displayName } from "@/lib/format";
import { characterHref, getOperatedCharacter } from "@/lib/operated-character";
import { isUuid } from "@/lib/search";
import { getSettings } from "@/lib/settings";
import { createClient } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "キャラの出品を編集する" };

export default async function AdminCharacterEditListingPage({ params, searchParams }: PageProps<"/admin/characters/[id]/listings/[lid]/edit">) {
  await requireAdminPage();
  const { id, lid } = await params;
  const justSaved = (await searchParams).saved === "draft" ? "draft" : null;
  if (!isUuid(lid)) notFound();
  const c = await getOperatedCharacter(id);
  if (!c) notFound();

  const supabase = await createClient();
  const [settings, res] = await Promise.all([
    getSettings(),
    supabase.from("listings").select(CAST_LISTING_COLUMNS).eq("id", lid).eq("seller_id", c.id).maybeSingle(),
  ]);
  if (res.error) console.error("[admin] character listing edit", res.error.code);
  const l = res.data as (Record<string, unknown> & { id: string; status: string; image_paths: string[] | null }) | null;
  if (!l || l.status === "deleted" || l.status === "hidden") notFound();
  const name = displayName(c.nickname);
  const back = characterHref(c.id, "items");

  const header = (
    <div className="breadcrumb">
      <Link href="/admin">管理画面</Link>
      <span className="bc-sep">›</span>
      <Link href="/admin/characters">キャラ</Link>
      <span className="bc-sep">›</span>
      <Link href={back}>{name}</Link>
      <span className="bc-sep">›</span>
      <span>出品を編集する</span>
    </div>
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
              <Link href={back}>キャラの管理へ戻る →</Link>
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
        kycOk={c.kyc_status === "approved"}
        feeRate={feeRateFor(c.is_shop, settings)}
        anonymousFee={settings.anonymousFee}
        videoFee={settings.videoFee}
        extendFeePerDay={settings.extendFeePerDay}
        sellerName={name}
        justSaved={justSaved}
        actAs={c.id}
        actBase={characterHref(c.id)}
      />
    </div>
  );
}
