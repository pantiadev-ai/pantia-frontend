/* 店舗のアカウント（承認済み）に、つぶやきの投稿欄の代わりに出す案内（/tweets・/timeline・/mypage/tweets）。
   店舗のつぶやきはキャラごとに書く。左のメニューの「つぶやく」を押せなくしたのとそろえる（shopNavOff） */
import Link from "next/link";

export default function PostShopGuide({ className }: { className?: string }) {
  return (
    <div className={className ? `pp-kyc-guide ${className}` : "pp-kyc-guide"} role="note">
      <p>店舗のつぶやきは、「店舗の管理」でキャラを選んで投稿します。</p>
      <Link href="/shop" className="tweet-act-btn">
        店舗の管理へ →
      </Link>
    </div>
  );
}
