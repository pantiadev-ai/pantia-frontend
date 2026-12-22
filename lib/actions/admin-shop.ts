"use server";
/* 店舗プラン（0037）の管理画面の操作。/admin/shops から呼ぶ。

   ▼守り（28 §B1・§B6）
   ・すべて actionAdminStrict()（管理者＋二段階認証）と回数の上限から始める（lib/actions/proxy.ts と同じ）
   ・DB の関数（admin_*）が assert_admin で確かめ直し、監査ログ shop.* を残す
   ・運営が直接作る店は、代理登録と同じく「作ったばかりのアカウント」だけ。パスワードは運営が決めず、リンク（1回だけ画面に出す）から決める。
     リンクを作れるのは、まだ一度もログインしていない間だけ（DB の admin_shop_event が確かめる）
   ・ログインのメールアドレスの変更（運営のアドレスで仮に作った店を、先方のアドレスに替える）は auth の管理の API で行い、記録を残す */
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { ActionError, runAction, type ActionResult } from "@/lib/auth";
import { actionAdminStrict, adminLimit, adminThrowDb, ADMIN_RULES } from "@/lib/admin";
import { dbCode } from "@/lib/db-errors";
import { removeNewAccount } from "@/lib/discard-account";
import { publicEnv, serverEnv } from "@/lib/env";
import { mailNotSentWorthLogging } from "@/lib/mail-config";
import { isUuid } from "@/lib/search";
import { getSettings } from "@/lib/settings";
import { after } from "next/server";
import { sendMail } from "@/lib/adapters/mail";
import { SITE_NAME } from "@/lib/site";
import { CAST_LIMIT_MAX, CAST_LIMIT_MIN, CAST_LIMIT_RANGE, ShopInfoPatchSchema, ShopInfoShape } from "@/lib/shop-rules";
import { createServiceClient } from "@/lib/supabase/service";
import { hasControlChar } from "@/components/auth/rules";

type Service = ReturnType<typeof createServiceClient>;

async function begin() {
  const v = await actionAdminStrict();
  await adminLimit(ADMIN_RULES.op, v.id);
  return v;
}

function refresh(shopId?: string) {
  revalidatePath("/admin", "layout");
  if (shopId) revalidatePath(`/shops/${shopId}/legal`);
}

function parse<S extends z.ZodType>(schema: S, input: unknown): z.infer<S> {
  const r = schema.safeParse(input);
  if (!r.success) throw new ActionError(r.error.issues[0]?.message ?? "入力の内容を確かめてください。");
  return r.data;
}

const Id = z.string().refine((s) => isUuid(s), "対象が見つかりません。画面を読み込み直してください。");
const Reason = z
  .string()
  .trim()
  .min(1, "理由を入力してください（店舗に見えます）。")
  .max(200, "理由は200文字以内で入力してください。")
  .refine((s) => !hasControlChar(s), "理由に使えない文字があります。");
const Limit = z
  .number()
  .int()
  .min(CAST_LIMIT_MIN, `上限は${CAST_LIMIT_RANGE}で入れてください。`)
  .max(CAST_LIMIT_MAX, `上限は${CAST_LIMIT_RANGE}で入れてください。`);
const LoginEmail = z
  .string()
  .trim()
  .toLowerCase()
  .max(254, "メールアドレスが長すぎます。")
  .pipe(z.email({ error: "メールアドレスの形を確かめてください。" }));

/** 店の情報を DB の名前にする */
function infoJson(d: Partial<z.infer<z.ZodObject<typeof ShopInfoShape>>>) {
  const out: Record<string, string> = {};
  if (d.name !== undefined) out.name = d.name;
  if (d.repName !== undefined) out.rep_name = d.repName;
  if (d.address !== undefined) out.address = d.address;
  if (d.phone !== undefined) out.phone = d.phone;
  if (d.email !== undefined) out.email = d.email;
  if (d.payeeName !== undefined) out.payee_name = d.payeeName;
  return out;
}

/* ───────────── 承認・却下・取り消し・上限・情報 ───────────── */

export async function adminApproveShop(shopId: unknown): Promise<ActionResult> {
  return runAction(async () => {
    const me = await begin();
    const id = parse(Id, shopId);
    const { error } = await createServiceClient().rpc("admin_approve_shop", { p_admin: me.id, p_shop: id });
    adminThrowDb(error);
    refresh(id);
    return { ok: true, message: "承認しました。店舗の管理画面が使えるようになりました。" };
  });
}

export async function adminRejectShop(shopId: unknown, reason: unknown): Promise<ActionResult> {
  return runAction(async () => {
    const me = await begin();
    const id = parse(Id, shopId);
    const why = parse(Reason, reason);
    const { error } = await createServiceClient().rpc("admin_reject_shop", { p_admin: me.id, p_shop: id, p_reason: why });
    adminThrowDb(error);
    refresh(id);
    return { ok: true, message: "申込みをお断りしました（理由は店舗に見えます）。" };
  });
}

export async function adminRevokeShop(shopId: unknown, reason: unknown): Promise<ActionResult> {
  return runAction(async () => {
    const me = await begin();
    const id = parse(Id, shopId);
    const why = parse(Reason, reason);
    const { error } = await createServiceClient().rpc("admin_revoke_shop", { p_admin: me.id, p_shop: id, p_reason: why });
    adminThrowDb(error);
    refresh(id);
    return { ok: true, message: "承認を取り消しました。店舗はキャラを操作できず、キャラと商品は公開されません。" };
  });
}

export async function adminSetShopLimit(shopId: unknown, castLimit: unknown): Promise<ActionResult> {
  return runAction(async () => {
    const me = await begin();
    const id = parse(Id, shopId);
    const n = parse(Limit, castLimit);
    const { error } = await createServiceClient().rpc("admin_set_shop_limit", { p_admin: me.id, p_shop: id, p_limit: n });
    if (error && dbCode(error) === "bad_state") throw new ActionError("今のキャラの数より少ない上限にはできません。");
    adminThrowDb(error);
    refresh(id);
    return { ok: true, message: `キャラの上限を${n}人にしました。` };
  });
}

export async function adminUpdateShop(shopId: unknown, patch: unknown): Promise<ActionResult> {
  return runAction(async () => {
    const me = await begin();
    const id = parse(Id, shopId);
    const d = parse(ShopInfoPatchSchema, patch);
    const info = infoJson(d);
    if (Object.keys(info).length === 0) throw new ActionError("直す項目がありません。");
    const { error } = await createServiceClient().rpc("admin_update_shop", { p_admin: me.id, p_shop: id, p_info: info });
    adminThrowDb(error);
    refresh(id);
    return { ok: true, message: "店舗の情報を直しました。" };
  });
}

/* ───────────── 運営が直接作る ───────────── */

const CreateInput = z.object({
  loginEmail: LoginEmail,
  nickname: z
    .string()
    .trim()
    .min(1, "アカウントの呼び名を入力してください。")
    .max(20, "アカウントの呼び名は20文字以内で入力してください。")
    .refine((s) => !hasControlChar(s), "呼び名に使えない文字があります。"),
  castLimit: Limit,
  ...ShopInfoShape,
});

/** パスワードを決めるリンク（generateLink はメールを送らない）。/auth/start を通す（リンクのプレビューがトークンを使わないように。proxy.ts と同じ） */
async function passwordLink(service: Service, email: string): Promise<string | null> {
  const { data, error } = await service.auth.admin.generateLink({ type: "recovery", email });
  const token = data?.properties?.hashed_token;
  if (error || !token) {
    console.error("[shop] リンクを作れませんでした", error?.code ?? error?.status);
    return null;
  }
  return `${publicEnv.siteUrl}/auth/start?${new URLSearchParams({ token_hash: token }).toString()}`;
}

type Created = { id: string; url: string | null };

export async function adminCreateShop(input: unknown): Promise<ActionResult<Created>> {
  return runAction<Created>(async () => {
    const me = await begin();
    const v = parse(CreateInput, input);
    if (!(await getSettings()).registrationOpen) {
      throw new ActionError("新規登録の受付を止めているため作れません。サイト設定で受付を再開してから行ってください。");
    }
    const service = createServiceClient();
    const { data, error } = await service.auth.admin.createUser({
      email: v.loginEmail,
      email_confirm: true,
      user_metadata: { nickname: v.nickname, role: "seller" },
    });
    if (error || !data.user) {
      if (error?.code === "email_exists" || error?.code === "user_already_exists") {
        throw new ActionError("このメールアドレスはもう登録されています。");
      }
      if (error?.code === "email_address_invalid") throw new ActionError("このメールアドレスは使えません。");
      console.error("[shop] 店舗のアカウントを作れませんでした", error?.code ?? error?.status);
      throw new ActionError("アカウントを作れませんでした。時間をおいて、もう一度お試しください。");
    }
    const id = data.user.id;
    const { error: shopError } = await service.rpc("admin_create_shop", {
      p_admin: me.id,
      p_user: id,
      p_info: infoJson(v),
      p_limit: v.castLimit,
    });
    if (shopError) {
      if (!(await removeNewAccount(() => service.auth.admin.deleteUser(id), "shop"))) {
        throw new ActionError(
          `店舗にできませんでした。作ったアカウント（ID: ${id}）も消せずに残っています。ユーザー管理でこの ID を探し、「利用を停止」で止めてください。`,
        );
      }
      adminThrowDb(shopError);
    }
    refresh(id);

    const later = "店舗を作りました。ただし、パスワードを決めるリンクを作れませんでした。店舗の詳細から作り直せます。";
    const { error: markError } = await service.rpc("admin_shop_event", { p_admin: me.id, p_shop: id, p_event: "link" });
    if (markError) return { ok: true, data: { id, url: null }, message: later };
    const url = await passwordLink(service, v.loginEmail);
    if (!url) return { ok: true, data: { id, url: null }, message: later };
    return { ok: true, data: { id, url }, message: "店舗を作りました。リンクを開いて、パスワードを決めてください。" };
  });
}

/** パスワードを決めるリンクを作り直す（運営が直接作り、まだ一度もログインしていない店だけ） */
export async function adminShopIssueLink(shopId: unknown): Promise<ActionResult<{ url: string }>> {
  return runAction(async () => {
    const me = await begin();
    const id = parse(Id, shopId);
    const service = createServiceClient();
    const { data: found, error: findError } = await service.auth.admin.getUserById(id);
    const email = found?.user?.email;
    if (findError || !email) throw new ActionError("このアカウントが見つかりません。画面を読み込み直してください。");
    const { error } = await service.rpc("admin_shop_event", { p_admin: me.id, p_shop: id, p_event: "link" });
    if (error && dbCode(error) === "bad_state") {
      throw new ActionError("この店舗は、もうログインしています（パスワードを忘れたときは、ログイン画面の「パスワードを忘れた方」から）。");
    }
    adminThrowDb(error);
    const url = await passwordLink(service, email);
    if (!url) throw new ActionError("リンクを作れませんでした。時間をおいて、もう一度お試しください。");
    return { ok: true, data: { url } };
  });
}

const ONLY_ADMIN_MADE = "ログインのメールアドレスを替えられるのは、運営が直接作った店舗だけです。";

/** ログインのメールを替えたことを、前のアドレスへ知らせる（応答のあとに送る。送れなくても替えたことは取り消さない） */
function noticeOldEmail(to: string, userId: string): void {
  const mail = {
    to,
    userId,
    kind: "shop.email_change",
    subject: `【${SITE_NAME}】ログインのメールアドレスを変更しました`,
    text: [
      `${SITE_NAME}の店舗のアカウントの、ログインのメールアドレスを運営が変更しました。`,
      "次のログインからは、新しいメールアドレスを使います。このアドレスではログインできません。",
      "",
      "心当たりがないときは、お問い合わせからご連絡ください。",
      `${publicEnv.siteUrl}/contact`,
    ].join("\n"),
  };
  try {
    after(async () => {
      try {
        // 送れなかったときも sendMail は投げずに { sent: false } を返す（控えの mail_outbox に理由が残る）。
        // mock（既定）はいつも sent=false なので、live のときだけログに残す
        const r = await sendMail(mail);
        if (mailNotSentWorthLogging(r.sent, serverEnv.mailMode)) {
          console.error("[shop] 前のアドレスへの知らせを送れませんでした（控えに理由があります）");
        }
      } catch (e) {
        console.error("[shop] 前のアドレスへの知らせを送れませんでした", e instanceof Error ? e.message : e);
      }
    });
  } catch {
    // after() はリクエストの中でしか呼べない
  }
}

/** 店舗のログインのメールアドレスを替える（運営のアドレスで仮に作った店を、先方のアドレスに替える）。確認のメールは送らない。
   替えられるのは運営が直接作った店（created_via = 'admin'）だけ。申し込んだだけの利用者のアドレスを替えると、
   パスワードの再設定で運営がその人のアカウントに入れてしまう（#48 の点検 P1）。
   順番: DB の admin_shop_event（email → shop.email_change_try）で確かめて記録を残す → 替える →
   替えられたら email_done（shop.email_change）、替えられなければ email_failed（shop.email_change_failed）を残す → 前のアドレスへ知らせる。
   替える前に「替えました」を残すと、替えに失敗しても替えた記録が残るので、3つに分けた（#48 の点検 P2） */
export async function adminChangeShopEmail(shopId: unknown, email: unknown): Promise<ActionResult> {
  return runAction(async () => {
    const me = await begin();
    const id = parse(Id, shopId);
    const next = parse(LoginEmail, email);
    const service = createServiceClient();
    const { data: shop, error: readError } = await service.from("shops").select("user_id, created_via").eq("user_id", id).maybeSingle();
    if (readError || !shop) throw new ActionError("この店舗が見つかりません。画面を読み込み直してください。");
    if (shop.created_via !== "admin") throw new ActionError(ONLY_ADMIN_MADE);
    // 管理者のアカウントのメールは、ここでは替えない（DB の shop_apply でも管理者は店舗になれない）
    const { data: admin, error: adminError } = await service.from("admin_users").select("user_id").eq("user_id", id).maybeSingle();
    if (adminError || admin) throw new ActionError("このアカウントのメールアドレスは、ここでは替えられません。");
    const { data: found, error: findError } = await service.auth.admin.getUserById(id);
    if (findError || !found?.user) throw new ActionError("このアカウントが見つかりません。画面を読み込み直してください。");
    const before = found.user.email ?? null;
    if (before && before.toLowerCase() === next) throw new ActionError("今と同じメールアドレスです。");
    // 替える前に DB で確かめて記録を残す。通らなければ替えない
    const { error: logError } = await service.rpc("admin_shop_event", { p_admin: me.id, p_shop: id, p_event: "email" });
    if (logError && dbCode(logError) === "bad_state") throw new ActionError(ONLY_ADMIN_MADE);
    adminThrowDb(logError);
    const { error } = await service.auth.admin.updateUserById(id, { email: next, email_confirm: true });
    if (error) {
      const { error: failError } = await service.rpc("admin_shop_event", { p_admin: me.id, p_shop: id, p_event: "email_failed" });
      if (failError) console.error("[shop] メールの変更の失敗を記録できませんでした", dbCode(failError) ?? failError.code);
      refresh(id);
      if (error.code === "email_exists" || error.code === "user_already_exists") {
        throw new ActionError("このメールアドレスは、ほかのアカウントで使われています。");
      }
      if (error.code === "email_address_invalid") throw new ActionError("このメールアドレスは使えません。");
      console.error("[shop] メールアドレスを替えられませんでした", error.code ?? error.status);
      throw new ActionError("メールアドレスを替えられませんでした。時間をおいて、もう一度お試しください。");
    }
    // 替え自体は済んでいる。替えたあとの記録が残せなくても、画面は成功のまま返す（替える前の記録 try は残っている）
    const { error: doneError } = await service.rpc("admin_shop_event", { p_admin: me.id, p_shop: id, p_event: "email_done" });
    if (doneError) console.error("[shop] メールの変更を記録できませんでした（替えは済んでいます）", dbCode(doneError) ?? doneError.code);
    // 前のアドレスへの知らせは応答のあとに送る（送れたかは、まだ分からない）
    if (before) noticeOldEmail(before, id);
    refresh(id);
    return {
      ok: true,
      message: before
        ? "ログインのメールアドレスを替えました。次のログインから新しいアドレスを使います。前のアドレスにも知らせを送ります。"
        : "ログインのメールアドレスを替えました。次のログインから新しいアドレスを使います。",
    };
  });
}
