/* 出品者の手数料の率・手数料・入金額・出品者の負担（orders.fee_rate・fee・seller_net・seller_charge）を、出品者の自分の注文の
   分だけ読む（0035 の 13）。出品者の負担は、500 円の注文に移すと 個人 425・店舗 450 になり率が分かるので、これも表から読まない。
   ・この3つは表から読まない。購入者に見せると、店舗の率（10%）から出品者が店舗かが分かってしまう（SECURITY.md の「店舗の印」）。
     本番では新しいアプリを出したあとに、列の許可を外す（supabase/post-deploy/20_hide_seller_money.sql）
   ・DB の public.seller_order_money は、ログイン中の人が出品者の注文（店舗なら店のキャラの注文も。0040）だけを返す。ほかの注文（購入者として見る注文）は 0 で埋める
   ・読めなかったときは null（呼ぶ側で額を出さない。¥0 と見せない） */
import "server-only";
import type { createClient } from "@/lib/supabase/server";

type Client = Awaited<ReturnType<typeof createClient>>;

export type SellerMoney = { fee_rate: number; fee: number; seller_net: number; seller_charge: number };

/** DB の関数が1回に受ける id の数（seller_order_money の [1:500]） */
const CHUNK = 500;

const ZERO: SellerMoney = { fee_rate: 0, fee: 0, seller_net: 0, seller_charge: 0 };

/** id ごとの額。読めなかったときは null（呼ぶ側は注文の一覧を残し、額だけ出さない。4回目の再点検 P2） */
export async function sellerMoneyMap(supabase: Client, rows: readonly { id: string }[]): Promise<Map<string, SellerMoney> | null> {
  const found = new Map<string, SellerMoney>();
  const ids = [...new Set(rows.map((r) => r.id))];
  for (let i = 0; i < ids.length; i += CHUNK) {
    const { data, error } = await supabase.rpc("seller_order_money", { p_ids: ids.slice(i, i + CHUNK) });
    if (error) {
      console.error("[seller-money]", error.message);
      return null;
    }
    for (const m of data ?? [])
      found.set(m.id, { fee_rate: Number(m.fee_rate), fee: m.fee, seller_net: m.seller_net, seller_charge: m.seller_charge });
  }
  return found;
}

export async function withSellerMoney<T extends { id: string }>(supabase: Client, rows: readonly T[]): Promise<(T & SellerMoney)[] | null> {
  if (rows.length === 0) return [];
  const found = await sellerMoneyMap(supabase, rows);
  if (!found) return null;
  return rows.map((r) => ({ ...r, ...(found.get(r.id) ?? ZERO) }));
}

/** 1件の注文に額を足す。見ている人が出品者でなければ呼ばずに 0 で埋める（購入者の画面は、この関数が落ちても開ける。
    支払い待ちの画面で2回呼ばない。4回目の再点検 P2）。出品者のときに読めなければ null。
    sellers は見ている人が「その人として」扱える出品者（本人の id か、店舗なら本人と店のキャラの id。0040） */
export async function sellerMoneyFor<T extends { id: string; seller_id: string | null }>(
  supabase: Client,
  row: T,
  sellers: string | ReadonlySet<string>,
): Promise<(T & SellerMoney) | null> {
  const mine = typeof sellers === "string" ? row.seller_id === sellers : !!row.seller_id && sellers.has(row.seller_id);
  if (!mine) return { ...row, ...ZERO };
  const rows = await withSellerMoney(supabase, [row]);
  return rows ? rows[0]! : null;
}

/** 額を読めなかったときに、注文の行の内訳の代わりに出す一言（注文の一覧は残す） */
export const SELLER_MONEY_UNREAD = "手数料と入金額を読めませんでした（ページを読み直してください）";
