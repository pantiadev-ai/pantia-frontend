/* 出品者のアカウントで、ほかの出品者のページ・商品のページを見たときの、押せない送るボタンと理由。
   出品者どうしの会話は DB（open_thread）が断る。ボタンごと消していたら、客先に「送るボタンが無くなった」と
   思われたので、場所を残して理由を添える（2026-11-10） */
export const SELLER_CANNOT_MESSAGE = "出品者のアカウントからは送れません（購入者のアカウントで送れます）";
/** 店舗のキャラへは送れない（第2段。店はキャラあての会話を読めないので DB の open_thread・send_message が断る） */
export const SHOP_CAST_CANNOT_MESSAGE = "店舗のキャラへのメッセージは、まだ使えません。店舗への連絡は、店舗の特定商取引法に基づく表記をご覧ください。";

type Props = {
  /** 理由の文の id（ボタンの aria-describedby に使う。ページの中で1つだけ） */
  id: string;
  className?: string;
  noteClassName?: string;
  /** 理由の文（既定は出品者のアカウントの理由） */
  note?: string;
};

export default function SellerMessageDisabled({ id, className, noteClassName, note = SELLER_CANNOT_MESSAGE }: Props) {
  return (
    <>
      <button type="button" className={className} disabled aria-describedby={id}>
        ✉ メッセージを送る
      </button>
      <p id={id} className={noteClassName}>
        {note}
      </p>
    </>
  );
}
