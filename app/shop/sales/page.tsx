/* 店舗の売上は「売上」（/mypage/sales）にまとめた。前の住所（お知らせ・控えたリンク）から開けるように残す */
import { redirect } from "next/navigation";

export default function ShopSalesPage() {
  redirect("/mypage/sales");
}
