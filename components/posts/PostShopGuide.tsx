/* 店舗のアカウント（承認済み）に、つぶやきの投稿欄の代わりに出す案内（/tweets・/timeline・/mypage/tweets）。
   店舗のつぶやきはキャストごとに書く。書く所は /mypage/tweets（キャストを選ぶ） */
import Link from "next/link";

export default function PostShopGuide({ className }: { className?: string }) {
  return (
    <div className={className ? `pp-kyc-guide ${className}` : "pp-kyc-guide"} role="note">
      <p>店舗のつぶやきは、「つぶやく」でキャストを選んで投稿します。</p>
      <Link href="/mypage/tweets" className="tweet-act-btn">
        つぶやく画面へ →
      </Link>
    </div>
  );
}
