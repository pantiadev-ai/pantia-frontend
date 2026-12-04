/* 管理画面の「テスト取引として戻す」（DB の admin_revert_test_order・0029）の結果の文。
   戻り値 {order_no, prev_status, listing_status, ledger} と、止めたときの pantia:〇〇 を、運営が読める日本語にする。
   node:test から読むので import は置かない。 */

const ERRORS: Record<string, string> = {
  test_reverted: "この注文はもうテスト取引として戻してあります。画面を読み込み直してください。",
  revert_review: "この注文にはレビューが付いているため、戻せません。",
  revert_payout: "この売上が入ったあとに出品者が振込申請をしているため、戻せません。",
  revert_balance: "戻すと出品者の売上の残高がマイナスになるため、戻せません。",
  revert_ledger: "売上の記録がこの注文の状態と合わないため、自動では戻せません。開発の担当に知らせてください。",
  not_found: "注文が見つかりません。画面を読み込み直してください。",
};

/** 商品の行き先ごとの文。公開に戻らなかったときは「ただし」で始める（右下の知らせが注意の色になる） */
const LISTING: Record<string, string> = {
  published: "商品は公開に戻りました。",
  private: "ただし、出品者がいま公開できない状態のため、商品は非公開にしました。",
  hidden: "ただし、商品は運営の非表示のままです。",
  deleted: "ただし、商品は削除済みのままです。",
  sold: "ただし、商品はほかの注文で売れているため、売り切れのままです。",
};

/** 止めたときの理由（知らないコードは null。管理画面の共通の文に任せる） */
export function testRevertError(code: string | null): string | null {
  return code && Object.hasOwn(ERRORS, code) ? ERRORS[code]! : null;
}

/** 戻せたときの文 */
export function testRevertDone(data: unknown): string {
  const d = data && typeof data === "object" && !Array.isArray(data) ? (data as Record<string, unknown>) : {};
  const no = typeof d.order_no === "number" ? `注文 #${d.order_no} を` : "";
  const listing = typeof d.listing_status === "string" && Object.hasOwn(LISTING, d.listing_status) ? LISTING[d.listing_status]! : "";
  const ledger = typeof d.ledger === "number" && Number.isFinite(d.ledger) && d.ledger < 0 ? d.ledger : 0;
  const money = ledger < 0 ? `出品者の売上の残高から ¥${Math.round(-ledger).toLocaleString("ja-JP")} を引きました。` : "";
  return `${no}テスト取引として戻しました。${listing}${money}`;
}
