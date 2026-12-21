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
import { publicEnv } from "@/lib/env";
import { isUuid } from "@/lib/search";
import { getSettings } from "@/lib/settings";
import { ShopInfoPatchSchema, ShopInfoShape } from "@/lib/shop-rules";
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
const Limit = z.number().int().min(1, "上限は1〜20人で入れてください。").max(20, "上限は1〜20人で入れてください。");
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

/** 店舗のログインのメールアドレスを替える（運営のアドレスで仮に作った店を、先方のアドレスに替える）。確認のメールは送らない */
export async function adminChangeShopEmail(shopId: unknown, email: unknown): Promise<ActionResult> {
  return runAction(async () => {
    const me = await begin();
    const id = parse(Id, shopId);
    const next = parse(LoginEmail, email);
    const service = createServiceClient();
    // 店舗のアカウントだけ（ほかの利用者のメールはここでは替えない）
    const { data: shop, error: readError } = await service.from("shops").select("user_id").eq("user_id", id).maybeSingle();
    if (readError || !shop) throw new ActionError("この店舗が見つかりません。画面を読み込み直してください。");
    // 管理者のアカウントのメールは、ここでは替えない（DB の shop_apply でも管理者は店舗になれない）
    const { data: admin, error: adminError } = await service.from("admin_users").select("user_id").eq("user_id", id).maybeSingle();
    if (adminError || admin) throw new ActionError("このアカウントのメールアドレスは、ここでは替えられません。");
    const { error } = await service.auth.admin.updateUserById(id, { email: next, email_confirm: true });
    if (error) {
      if (error.code === "email_exists" || error.code === "user_already_exists") {
        throw new ActionError("このメールアドレスは、ほかのアカウントで使われています。");
      }
      if (error.code === "email_address_invalid") throw new ActionError("このメールアドレスは使えません。");
      console.error("[shop] メールアドレスを替えられませんでした", error.code ?? error.status);
      throw new ActionError("メールアドレスを替えられませんでした。時間をおいて、もう一度お試しください。");
    }
    const { error: logError } = await service.rpc("admin_shop_event", { p_admin: me.id, p_shop: id, p_event: "email" });
    if (logError) console.error("[shop] メールの変更の記録を残せませんでした", dbCode(logError) ?? logError.code);
    refresh(id);
    return { ok: true, message: "ログインのメールアドレスを替えました。次のログインから新しいアドレスを使います。" };
  });
}
