"use server";
/* 店舗プラン（0037）の店舗の本人の操作。申込み・キャラの登録・特商法の表記。
   キャラとしての出品・つぶやき・プロフィールは、今までの action に actAs（キャラの id）を渡す（lib/actions/listings.ts など）。

   ▼守り（28 §B1・§A8）
   ・すべて actionViewer（ログイン・利用中）と回数の上限から始める。店舗かどうかは DB の関数が確かめる（shop_ok・acting_ids）
   ・キャラのアカウントはサーバーが作る（auth.admin.createUser）。パスワードなし・ban で永久にログインできない・
     メールは届かないダミー・app_metadata.pantia_shop にログイン中の店の id。作った直後に shop_create_cast（service_role）で結ぶ。
     DB は「作って10分以内・未ログイン・印がこの店」の物だけを結ぶので、ほかの人のアカウントは取り込めない。結べなければ消す
   ・18歳以上・本人の確認は店舗が登録前に済ませる（パンティアは個別に確かめない）。確かめた日・方法を記録に残す */
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { actionViewer, ActionError, runAction, type ActionResult } from "@/lib/auth";
import { dbCode, throwDb } from "@/lib/db-errors";
import { removeNewAccount } from "@/lib/discard-account";
import { RULES, takeRateLimit } from "@/lib/rate-limit";
import { getSettings } from "@/lib/settings";
import { getMyShop } from "@/lib/shop";
import { CastCreateSchema, LegalSchema, ShopApplySchema, canAddCast, castEmail, checkedOnError, todayJst } from "@/lib/shop-rules";
import { createClient } from "@/lib/supabase/server";
import { createServiceClient } from "@/lib/supabase/service";

function parse<S extends z.ZodType>(schema: S, input: unknown): z.infer<S> {
  const r = schema.safeParse(input);
  if (!r.success) throw new ActionError(r.error.issues[0]?.message ?? "入力の内容を確かめてください。");
  return r.data;
}

async function limit(rule: (typeof RULES)[keyof typeof RULES], userId: string) {
  const d = await takeRateLimit([{ rule, kind: "user", id: userId }], { failClosed: true });
  if (!d.ok) throw new ActionError(d.message);
}

/* ───────────── 申し込む ───────────── */

export async function applyShop(input: unknown): Promise<ActionResult> {
  return runAction(async () => {
    const v = await actionViewer();
    const d = parse(ShopApplySchema, input);
    await limit(RULES.shopApplyUser, v.id);
    const supabase = await createClient();
    const { error } = await supabase.rpc("shop_apply", {
      p_name: d.name,
      // 代表者名と振込先の名義は申込みで聞かない（0046。空なら、前に入れた値が残る）
      p_rep: "",
      p_address: d.address,
      p_phone: d.phone,
      p_email: d.email,
      p_payee: "",
    });
    if (error && dbCode(error) === "bad_state") {
      throw new ActionError("もう申し込んでいるか、承認済みです。画面を読み込み直してください。");
    }
    throwDb(error);
    revalidatePath("/shop", "layout");
    return { ok: true, message: "店舗プランに申し込みました。運営の審査をお待ちください。" };
  });
}

/* ───────────── キャラを登録する ───────────── */

export async function createCast(input: unknown): Promise<ActionResult<{ id: string }>> {
  return runAction(async () => {
    const v = await actionViewer();
    const shop = await getMyShop();
    if (!shop?.ok) throw new ActionError("店舗プランの承認が済んでから使えます。");
    const d = parse(CastCreateSchema, input);
    const dayError = checkedOnError(d.checkedOn, todayJst());
    if (dayError) throw new ActionError(dayError);
    // DB の trigger でも止まるが、先に確かめてわかる文を出す（アカウントを作る前に）
    if (!canAddCast(shop.castCount, shop.castLimit)) {
      throw new ActionError(`キャストの登録の上限（${shop.castLimit}人）に達しています。上限を増やすときは運営にご相談ください。`);
    }
    if (!(await getSettings()).registrationOpen) {
      throw new ActionError("ただいま新規登録の受付を止めているため、キャストを登録できません。時間をおいてお試しください。");
    }
    await limit(RULES.shopCastUser, v.id);

    // handle_new_user が読む名前（nickname・role・age）。パスワードは付けない。ban で永久にログインできない
    const service = createServiceClient();
    const { data, error } = await service.auth.admin.createUser({
      email: castEmail(),
      email_confirm: true,
      user_metadata: { nickname: d.nickname, role: "seller", age: String(d.age) },
      app_metadata: { pantia_shop: v.id },
      ban_duration: "876000h",
    });
    if (error || !data.user) {
      console.error("[shop] キャストのアカウントを作れませんでした", error?.code ?? error?.status);
      throw new ActionError("キャストを登録できませんでした。時間をおいて、もう一度お試しください。");
    }
    const id = data.user.id;
    const { error: linkError } = await service.rpc("shop_create_cast", {
      p_shop: v.id,
      p_user: id,
      p_checked_on: d.checkedOn,
      p_method: d.method,
      p_note: d.note,
    });
    if (linkError) {
      // 結べなかったアカウントは残さない（作ったばかりで、何も持っていない。ログインもできない）
      await removeNewAccount(() => service.auth.admin.deleteUser(id), "shop");
      throwDb(linkError, "キャストを登録できませんでした。時間をおいて、もう一度お試しください。");
    }
    revalidatePath("/shop", "layout");
    return { ok: true, data: { id }, message: "キャストを登録しました。プロフィールを整えてから出品できます。" };
  });
}

/* ───────────── 特商法の表記 ───────────── */

export async function updateShopLegal(input: unknown): Promise<ActionResult> {
  return runAction(async () => {
    const v = await actionViewer();
    const d = parse(LegalSchema, input);
    await limit(RULES.shopLegalUser, v.id);
    const supabase = await createClient();
    const { error } = await supabase.rpc("shop_update_legal", { p_patch: d });
    throwDb(error);
    revalidatePath("/shop", "layout");
    revalidatePath(`/shops/${v.id}/legal`);
    return { ok: true, message: "特定商取引法の表記を保存しました。" };
  });
}
