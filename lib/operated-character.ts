/* 管理者が代わりに操作するキャラ（運営で入れた売手。0043）のサーバーの部品。
   ・キャラとしてログインし直すことはしない。ログイン中の管理者の権限で書き、DB の acting_ids（RLS）と acts_for（関数）が通す
   ・通すのは、管理者・利用中・二段階認証（aal2）まで済んだセッションだけ。決めるのは DB の operated_character_ids で、ここは読むだけ
   ・管理者自身の用事（お知らせ・会話の一覧・買い物）には混ざらない（DB の own_ids） */
import "server-only";
import { cache } from "react";
import { isUuid } from "@/lib/search";
import { createClient } from "@/lib/supabase/server";
import type { CastProfile } from "@/lib/shop";

/** is_shop は手数料の率の種類（運営が付ける店舗の率の印） */
export type OperatedCharacter = CastProfile & { is_shop: boolean };

/** 操作できるキャラのプロフィール。管理者でない・二段階認証の前・キャラでない・止めてあるキャラなら null */
export const getOperatedCharacter = cache(async (id: string): Promise<OperatedCharacter | null> => {
  if (!isUuid(id)) return null;
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("operated_character_profile", { p_user: id });
  if (error) {
    console.error("[character] operated_character_profile", error.code);
    return null;
  }
  return (data?.[0] as OperatedCharacter | undefined) ?? null;
});

/** キャラ1人の管理の画面。tab は出品（items）・つぶやき（tweets）・注文（orders）・メッセージ（messages）・プロフィール（profile） */
export type CharacterTab = "items" | "tweets" | "orders" | "messages" | "profile";
export function characterHref(id: string, tab?: CharacterTab): string {
  return tab ? `/admin/characters/${id}?tab=${tab}` : `/admin/characters/${id}`;
}
