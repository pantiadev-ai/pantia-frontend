/* 売り切れの商品の写真に重ねる暗い膜と「SOLD OUT／売り切れ」（先方の声 ㉙ 2026-12-01）。
   重ねる先（写真の箱）は position: relative にしておく。押せる物（♡・カードのリンク）の邪魔をしない（pointer-events: none）。
   size: sm = ランキングの小さい写真（英字だけ）・md = 一覧のカード・lg = 商品ページの大きい写真 */
export default function SoldMask({ size = "md" }: { size?: "sm" | "md" | "lg" }) {
  return (
    <div className={`cat-soldmask cat-soldmask-${size}`} data-testid="sold-mask">
      <span className="cat-soldmask-en">SOLD OUT</span>
      <span className="cat-soldmask-ja">売り切れ</span>
    </div>
  );
}
