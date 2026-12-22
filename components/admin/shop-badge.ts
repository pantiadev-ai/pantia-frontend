/* 店舗プラン（0037）の店の状態の札。一覧と詳細で使う */
import { shopStatusLabel } from "@/lib/shop-rules";
import type { BadgeInfo } from "./badges";

export function shopBadge(status: string): BadgeInfo {
  const cls = status === "approved" ? "badge-active" : status === "pending" ? "badge-pending" : "badge-reject";
  return { cls, label: shopStatusLabel(status) };
}
