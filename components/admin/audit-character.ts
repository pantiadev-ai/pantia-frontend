/* 管理者が運営のキャラとしてした操作の記録（0043。character.*）を、管理画面で読める1行の文にする（audit.ts の describeAudit から呼ぶ）。
   actor はその管理者。detail.cast_id（注文は detail.seller）がキャラ。キャラを作った・印を付けた記録（user.character_*）は audit.ts。 */
type Tone = "pk" | "green" | "yellow" | "red" | "blue";
type Make<T> = (icon: string, tone: Tone, tag: string, text: string) => T;

/** キャラとしての操作の記録でなければ null */
export function describeCharacterAudit<T>(action: string, d: Record<string, unknown>, by: string, v: Make<T>): T | null {
  const no = typeof d.order_no === "number" || typeof d.order_no === "string" ? ` #${d.order_no}` : "";
  switch (action) {
    case "character.listing_insert":
      return v("📦", "pk", "キャラ", `${by}キャラとして出品しました`);
    case "character.listing_update":
      return v("📦", "blue", "キャラ", `${by}キャラの出品を直しました`);
    case "character.post_insert":
      return v("💭", "pk", "キャラ", `${by}キャラとしてつぶやきました`);
    case "character.post_update":
      return v("💭", "blue", "キャラ", `${by}キャラのつぶやきを直しました`);
    case "character.post_delete":
      return v("💭", "yellow", "キャラ", `${by}キャラのつぶやきを消しました`);
    case "character.message_send":
      return v("💬", "pk", "キャラ", `${by}キャラとしてメッセージを送りました${d.status === "held" ? "（確認待ちで止まっています）" : ""}`);
    case "character.profile_update":
      return v("🌸", "blue", "キャラ", `${by}キャラのプロフィールを直しました`);
    case "character.order_prepare":
      return v("📦", "blue", "キャラ", `${by}キャラの注文${no} を発送の準備にしました`);
    case "character.order_ship":
      return v("🚚", "green", "キャラ", `${by}キャラの注文${no} を発送しました`);
    case "character.order_deliver":
      return v("🎞", "green", "キャラ", `${by}キャラの注文${no} の画像・動画を送ったと連絡しました`);
    default:
      return null;
  }
}
