/* カートの行を、読んだときのオプションのままのときだけ書き換える（カートで配送を選び直すとき。5回目の再点検 P2）。
   ・読んでから書き戻すまでに別のタブで替えた有料のオプションを、読んだ古い値で消さない
   ・行が消えた・替わったときは changed（呼ぶ側が「カートの中身が変わりました」と断る。0件のまま成功と返さない）
   ・オプションは jsonb なので、含む（@>）と含まれる（<@）の両方で、読んだ値と同じかを見る */
import "server-only";
import type { Json } from "@/lib/database.types";
import type { DbError } from "@/lib/db-errors";
import type { createClient } from "@/lib/supabase/server";

type Client = Awaited<ReturnType<typeof createClient>>;

export async function rewriteCartRow(
  supabase: Pick<Client, "from">,
  userId: string,
  listingId: string,
  before: Json,
  values: { options: Json; shown_proxy: string },
): Promise<{ error: DbError; changed: boolean }> {
  // オプションは必ず物（{}）で入れている。それ以外の形なら、照らせないので書かない
  if (!before || typeof before !== "object" || Array.isArray(before)) return { error: null, changed: true };
  const was = before as Record<string, unknown>;
  const { data, error } = await supabase
    .from("cart_items")
    .update(values)
    .eq("user_id", userId)
    .eq("listing_id", listingId)
    .contains("options", was)
    .containedBy("options", was)
    .select("listing_id");
  if (error) return { error, changed: false };
  return { error: null, changed: (data ?? []).length === 0 };
}
