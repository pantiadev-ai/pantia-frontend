"use server";
/* 管理画面の操作（運営だけ）。

   ▼守り（28 §B1・§B6）
   ・すべての操作は actionAdminStrict()（管理者＋二段階認証まで済んだセッション）で始める。
     例外は二段階認証そのもの（mfaEnroll／mfaVerify）だけで、こちらは actionAdmin()＋回数の上限。
   ・受け取った値は zod で形を確かめ、DB には1つずつ選んで渡す（受け取った object をそのまま渡さない）。
   ・DB の admin_* 関数は service_role でだけ呼べる。p_admin には actionAdminStrict() で確かめた本人の id だけを入れる
     （DB 側でも assert_admin で管理者かを確かめ直す）。
   ・理由が要る操作（停止・退会・却下・キャンセルなど）は、ここでも DB でも理由を必須にする。 */
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import type { SettingsValues } from "@/components/admin/SettingsForm";
import { SETTINGS_COLUMNS, settingsValuesOf } from "@/components/admin/settings-input";
import { refundOrder } from "@/lib/adapters/payment";
import type { RetryResult } from "@/lib/action-result";
import { actionAdmin, ActionError, runAction, type ActionResult } from "@/lib/auth";
import { actionAdminStrict, adminLimit, adminThrowDb, ADMIN_RULES } from "@/lib/admin";
import { BANNED_WORD_MAX, BANNED_WORDS_MAX, bannedWordsError } from "@/lib/banned-words";
import { parseBankView, type BankView } from "@/lib/character-bank";
import { dbCode, dbMessage } from "@/lib/db-errors";
import { ImageError, processImage, type ImageKind } from "@/lib/images";
import { INCOMPLETE, ListingSchema, isComplete, listingRow, listingRowError, type ParsedListing } from "@/lib/listing-input";
import { mailTemplateInput } from "@/lib/mail-templates";
import { jstLocalToIso, publishedAtError } from "@/lib/published-at";
import { isUuid } from "@/lib/search";
import { adminCancelBody, cancelShownText, parseCancelShown, type CancelShown } from "@/lib/shipping";
import { SITE_NAME } from "@/lib/site";
import { publicImageUrl } from "@/lib/storage";
import { putImage, removeImages, signedUrls, type Bucket } from "@/lib/storage-server";
import { purgeWithdrawnVideos } from "@/lib/post-video-server";
import { createClient } from "@/lib/supabase/server";
import { createServiceClient } from "@/lib/supabase/service";
import { shownProfileOptions } from "@/lib/listing-options";

/* ───────────── 共通の小道具 ───────────── */

/** 管理の操作の入口（管理者＋aal2＋回数の上限） */
async function begin() {
  const v = await actionAdminStrict();
  await adminLimit(ADMIN_RULES.op, v.id);
  return v;
}

/** 管理画面のどのページにも数字（未処理の件数など）が出るので、/admin の下をまとめて作り直す */
function refresh() {
  revalidatePath("/admin", "layout");
}

function parse<S extends z.ZodType>(schema: S, input: unknown): z.infer<S> {
  const r = schema.safeParse(input);
  if (!r.success) throw new ActionError(r.error.issues[0]?.message ?? "入力の内容を確かめてください。");
  return r.data;
}

const Id = z.string().refine((s) => isUuid(s), "対象が見つかりません。画面を読み込み直してください。");

/** 必須の理由（前後の空白を除いて1文字以上） */
const need = (max: number, label = "理由") =>
  z
    .string()
    .trim()
    .min(1, `${label}を入力してください。`)
    .max(max, `${label}は${max}文字以内で入力してください。`);

/** 任意の理由・メモ */
const optional = (max: number, label = "理由") => z.string().trim().max(max, `${label}は${max}文字以内で入力してください。`);

/** jsonb の戻り値から文字の配列を取り出す（形が違えば空） */
function strings(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
}

function record(v: unknown): Record<string, unknown> {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

/** 画像・書類を消す（1回に送る数を区切る）。消せなかった数を返す */
async function purge(bucket: Bucket, paths: string[]): Promise<number> {
  let failed = 0;
  for (let i = 0; i < paths.length; i += 500) {
    const chunk = paths.slice(i, i + 500);
    const r = await removeImages(bucket, chunk);
    if (r.error) {
      console.error("[admin] 画像を消せませんでした", bucket, r.error);
      failed += chunk.length;
    }
  }
  return failed;
}

/* ───────────── 二段階認証（/admin/mfa） ───────────── */

/** 認証アプリ（TOTP）の登録を始める。QR とシークレットを返す（まだ確定していない） */
export async function mfaEnroll(): Promise<ActionResult<{ factorId: string; qr: string; secret: string }>> {
  return runAction(async () => {
    const v = await actionAdmin();
    await adminLimit(ADMIN_RULES.mfa, v.id);
    const supabase = await createClient();
    const { data: list, error: listErr } = await supabase.auth.mfa.listFactors();
    if (listErr || !list) throw new ActionError("二段階認証の状態を読めませんでした。時間をおいて、もう一度お試しください。");
    if (list.totp.length > 0) {
      throw new ActionError("認証アプリはもう登録済みです。画面を読み込み直して、認証コードを入れてください。");
    }
    // 途中で止めた登録（未確認）が残っていると、同じ名前で登録できないので消しておく
    for (const f of list.all) {
      if (f.factor_type === "totp" && f.status !== "verified") {
        await supabase.auth.mfa.unenroll({ factorId: f.id });
      }
    }
    const { data, error } = await supabase.auth.mfa.enroll({
      factorType: "totp",
      friendlyName: `${SITE_NAME} 管理`,
      issuer: SITE_NAME,
    });
    if (error || !data) throw new ActionError("認証アプリの登録を始められませんでした。時間をおいて、もう一度お試しください。");
    // QR は SVG の文字（頭に <?xml …?> や注釈が付くことがある）。# などで途切れないよう、エンコードし直して data URL にする（画面では <img> で出すだけ）
    const raw = data.totp.qr_code;
    const comma = raw.indexOf(",");
    const svg = raw.startsWith("data:") && comma >= 0 ? raw.slice(comma + 1) : raw;
    if (!svg.includes("<svg")) throw new ActionError("QR コードを作れませんでした。");
    const qr = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
    return { ok: true, data: { factorId: data.id, qr, secret: data.totp.secret } };
  });
}

const CodeSchema = z.object({
  factorId: Id,
  code: z
    .string()
    .trim()
    .regex(/^\d{6}$/, "認証アプリに出ている6桁の数字を入れてください。"),
});

/** 6桁のコードを確かめて、セッションを aal2 に上げる。済んだら管理画面へ */
export async function mfaVerify(factorId: string, code: string): Promise<ActionResult> {
  return runAction(async () => {
    const v = await actionAdmin();
    await adminLimit(ADMIN_RULES.mfa, v.id);
    const input = parse(CodeSchema, { factorId, code });
    const supabase = await createClient();
    // 本人の TOTP の factor だけを受け付ける（画面から来た id をそのまま信じない）
    const { data: list, error: listErr } = await supabase.auth.mfa.listFactors();
    if (listErr || !list) throw new ActionError("二段階認証の状態を読めませんでした。時間をおいて、もう一度お試しください。");
    const factor = list.all.find((f) => f.id === input.factorId && f.factor_type === "totp");
    if (!factor) throw new ActionError("認証アプリの登録が見つかりません。画面を読み込み直してください。");
    const { data: ch, error: chErr } = await supabase.auth.mfa.challenge({ factorId: factor.id });
    if (chErr || !ch) throw new ActionError("認証を始められませんでした。時間をおいて、もう一度お試しください。");
    const { error } = await supabase.auth.mfa.verify({ factorId: factor.id, challengeId: ch.id, code: input.code });
    if (error) throw new ActionError("認証コードが違うか、時間切れです。アプリに出ている新しいコードを入れてください。");
    refresh();
    redirect("/admin");
  });
}

/* ───────────── 利用者 ───────────── */

/** 警告（記録が残り、本人に通知が届く） */
export async function warnUser(userId: string, reason: string): Promise<ActionResult> {
  return runAction(async () => {
    const v = await begin();
    const input = parse(z.object({ userId: Id, reason: need(300, "警告の内容") }), { userId, reason });
    const { error } = await createServiceClient().rpc("admin_warn_user", {
      p_admin: v.id,
      p_user: input.userId,
      p_reason: input.reason,
    });
    adminThrowDb(error);
    refresh();
    return { ok: true, message: "警告を送りました。" };
  });
}

/** 利用停止（理由は必須）／停止の解除（理由は任意） */
export async function setUserStatus(userId: string, status: string, reason: string): Promise<ActionResult> {
  return runAction(async () => {
    const v = await begin();
    const base = parse(z.object({ userId: Id, status: z.enum(["active", "suspended"], "操作が違います。") }), {
      userId,
      status,
    });
    const why = parse(base.status === "suspended" ? need(500, "停止の理由") : optional(500, "メモ"), reason);
    const { error } = await createServiceClient().rpc("admin_set_user_status", {
      p_admin: v.id,
      p_user: base.userId,
      p_status: base.status,
      p_reason: why,
    });
    adminThrowDb(error);
    refresh();
    return { ok: true, message: base.status === "suspended" ? "利用を停止しました。" : "停止を解除しました。" };
  });
}

/** 強制退会（停止中の人だけ）。画像・書類を消し、ログインも止める */
export async function withdrawUser(userId: string, reason: string): Promise<ActionResult> {
  return runAction(async () => {
    const v = await begin();
    const input = parse(z.object({ userId: Id, reason: need(500, "退会の理由") }), { userId, reason });
    const service = createServiceClient();
    const { data, error } = await service.rpc("admin_withdraw_user", {
      p_admin: v.id,
      p_user: input.userId,
      p_reason: input.reason,
    });
    adminThrowDb(error);

    // DB の記録は退会済みになった。ここから先は失敗しても退会は取り消さず、残った物を知らせる
    const paths = record(record(data).purge_paths);
    const buckets: Bucket[] = ["avatars", "listing-images", "post-images", "kyc-documents"];
    let failed = 0;
    for (const b of buckets) failed += await purge(b, strings(paths[b]));
    // つぶやきの動画（post-videos）も消す
    failed += await purgeWithdrawnVideos(data);

    // Auth の利用者も止める（同じアカウントで入り直せないように）
    const { error: banErr } = await service.auth.admin.updateUserById(input.userId, { ban_duration: "876000h" });
    if (banErr) console.error("[admin] ログインを止められませんでした", banErr.message);

    refresh();
    const notes: string[] = [];
    if (failed > 0) notes.push(`画像・動画・書類のうち ${failed} 件を消せませんでした（Supabase の Storage から手で消してください）`);
    if (banErr) notes.push("ログインの停止に失敗しました（Supabase の Authentication から手で止めてください）");
    return { ok: true, message: notes.length ? `退会にしました。ただし、${notes.join("。")}。` : "退会にしました。" };
  });
}

/* プロフィールの編集（本人の編集画面と同じ項目）。メールアドレスとパスワードは扱わない。
   出品者だけの項目は、購入者のときは DB が書かない（admin_update_profile） */

const UUID_RE = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const ImagePath = z.string().regex(new RegExp(`^${UUID_RE}/${UUID_RE}\\.webp$`), "画像をもう一度選び直してください。");

function hasCtrl(s: string): boolean {
  for (const ch of s) {
    const n = ch.codePointAt(0) ?? 0;
    if (n < 0x20 || (n >= 0x7f && n <= 0x9f)) return true;
  }
  return false;
}

/* DB の CHECK（20261015000002_core.sql の profiles と 20261109000014 の photo_paths）を写したもの */
const AdminProfileSchema = z
  .object({
    nickname: z
      .string()
      .trim()
      .min(1, "ニックネームは1〜20字で入れてください。")
      .max(20, "ニックネームは1〜20字で入れてください。")
      .refine((s) => !hasCtrl(s), "ニックネームに使えない文字があります。"),
    bio: z.string().trim().max(1000, "自己紹介は1000字以内で入れてください。"),
    avatar_path: ImagePath.nullable(),
    cover_path: ImagePath.nullable(),
    photo_paths: z.array(ImagePath).max(6, "プロフィール写真は6枚までです。"),
    age: z.number().int().min(18).max(99).nullable(),
    occupation: z
      .string()
      .trim()
      .max(20, "職業は20字以内で入れてください。")
      .refine((s) => !hasCtrl(s), "職業に使えない文字があります。"),
    height_cm: z.number().int().min(120).max(200).nullable(),
    body_type: z.enum(["slim", "normal", "glamour", "chubby"]).nullable(),
    ship_estimate: z.enum(["same_next", "d1_2", "d2_3", "d3_5"]).nullable(),
    supported_options: z.array(z.enum(["photo", "days", "same_day", "anonymous", "letter", "request", "bundle"])).max(7),
    ng_note: z.string().trim().max(200, "NG・注意事項は200字以内で入れてください。"),
    accept_messages: z.boolean(),
  })
  .strict();

export type AdminProfileInput = z.input<typeof AdminProfileSchema>;

/** 管理者がプロフィールを直す。理由は必須で、記録（user.profile_edit）に残る。使わなくなった画像は置き場から消す */
export async function adminUpdateProfile(userId: string, input: AdminProfileInput, reason: string): Promise<ActionResult> {
  return runAction(async () => {
    const v = await begin();
    const id = parse(Id, userId);
    const why = parse(need(500, "直した理由"), reason);
    const d = parse(AdminProfileSchema, input);
    // 画像はその人のフォルダの物だけ（DB の paths_ok でも止まる）
    const own = (p: string | null) => p == null || p.startsWith(`${id}/`);
    const photos = Array.from(new Set(d.photo_paths));
    if (!own(d.avatar_path) || !own(d.cover_path) || !photos.every(own)) {
      throw new ActionError("画像をもう一度選び直してください。");
    }
    const { data, error } = await createServiceClient().rpc("admin_update_profile", {
      p_admin: v.id,
      p_user: id,
      p_nickname: d.nickname,
      p_bio: d.bio,
      p_avatar_path: d.avatar_path,
      p_cover_path: d.cover_path,
      p_photo_paths: photos,
      p_age: d.age,
      p_occupation: d.occupation || null,
      p_height_cm: d.height_cm,
      p_body_type: d.body_type,
      p_ship_estimate: d.ship_estimate,
      // 代理配送（前の値）は受けても保存しない（選択肢から外した。開いたままの前の画面から来ても止めない）
      p_supported_options: shownProfileOptions(Array.from(new Set(d.supported_options))),
      p_ng_note: d.ng_note,
      p_accept_messages: d.accept_messages,
      p_reason: why,
    });
    adminThrowDb(error);
    // 保存は済んでいるので、消せなくても取り消さない（残った物は容量の問題だけ）
    await purge("avatars", strings(data).filter((p) => p.startsWith(`${id}/`)));
    refresh();
    revalidatePath(`/sellers/${id}`);
    return { ok: true, message: "プロフィールを直しました。" };
  });
}

const ADMIN_UPLOAD_KIND: Record<"avatar" | "cover" | "photo", ImageKind> = { avatar: "avatar", cover: "cover", photo: "photo" };

/** 管理者が、本人の代わりに本人のフォルダへ画像を上げる（プロフィールの編集の前段）。カバーと写真は出品者だけ */
export async function adminUploadProfileImage(form: FormData): Promise<ActionResult<{ path: string; url: string }>> {
  return runAction(async () => {
    await begin();
    const id = parse(Id, String(form.get("userId") ?? ""));
    const kind = parse(z.enum(["avatar", "cover", "photo"], "画像の種類が違います。"), String(form.get("kind") ?? ""));
    const { data: target, error } = await createServiceClient()
      .from("profiles")
      .select("role, status")
      .eq("id", id)
      .maybeSingle();
    adminThrowDb(error);
    if (!target || target.status === "withdrawn") throw new ActionError("対象が見つかりません。画面を読み込み直してください。");
    if (kind !== "avatar" && target.role !== "seller") throw new ActionError("カバー画像とプロフィール写真は出品者だけです。");

    let data: Buffer;
    try {
      ({ data } = await processImage(form.get("file"), ADMIN_UPLOAD_KIND[kind]));
    } catch (e) {
      if (e instanceof ImageError) throw new ActionError(e.message);
      throw e;
    }
    const path = await putImage("avatars", id, data);
    return { ok: true, data: { path, url: publicImageUrl("avatars", path) ?? "" } };
  });
}

/** ロールの変更申請（出品者⇔購入者）の承認・却下。却下は理由が要る */
export async function decideRoleChange(requestId: string, approve: boolean, reason: string): Promise<ActionResult> {
  return runAction(async () => {
    const v = await begin();
    const base = parse(z.object({ requestId: Id, approve: z.boolean() }), { requestId, approve });
    const why = parse(base.approve ? optional(200) : need(200, "却下の理由"), reason);
    const { error } = await createServiceClient().rpc("admin_role_change_decide", {
      p_admin: v.id,
      p_req: base.requestId,
      p_approve: base.approve,
      p_reason: why,
    });
    adminThrowDb(error);
    refresh();
    return { ok: true, message: base.approve ? "ロールの変更を承認しました。" : "ロールの変更を却下しました。" };
  });
}

/* ───────────── キャラ（運営で入れた売手） ─────────────
   運営のメールで登録した売手に「キャラ」の印を付け、管理画面からキャラの名前で出品する。
   取引と出品の編集は、キャラの管理の画面（/admin/characters/<id>。0043）で行う。
   印を付けると本人確認は「済み」になる（DB の admin_mark_character が記録 kyc.character_skip を残す）。 */

const NOT_MARKABLE =
  "キャラにできるのは、利用中の売手（管理者・自分・本人確認の審査中か却下の人を除く）で、まだキャラでない人だけです。画面を読み込み直してください。";
const NOT_CHARACTER = "キャラの印が付いていません。画面を読み込み直してください。";

/** 売手のアカウントに「キャラ」の印を付ける（メモは任意。代理登録の人は必須で、空なら DB が bad_reason で断る） */
export async function markCharacter(userId: string, note: string): Promise<ActionResult> {
  return runAction(async () => {
    const v = await begin();
    const id = parse(Id, userId);
    const memo = parse(optional(200, "メモ"), note);
    const { error } = await createServiceClient().rpc("admin_mark_character", { p_admin: v.id, p_user: id, p_note: memo });
    const code = error ? dbCode(error) : null;
    if (code === "bad_state" || code === "bad_request") throw new ActionError(NOT_MARKABLE);
    if (code === "bad_reason") throw new ActionError("代理登録で作った人をキャラにするときは、メモ（キャラにする理由）を書いてください。");
    adminThrowDb(error);
    refresh();
    return { ok: true, message: "キャラにしました。" };
  });
}

/** 「キャラ」の印を外す（本人確認と出品はそのまま） */
export async function unmarkCharacter(userId: string): Promise<ActionResult> {
  return runAction(async () => {
    const v = await begin();
    const id = parse(Id, userId);
    const { error } = await createServiceClient().rpc("admin_unmark_character", { p_admin: v.id, p_user: id });
    if (error && dbCode(error) === "bad_state") throw new ActionError(NOT_CHARACTER);
    adminThrowDb(error);
    refresh();
    return { ok: true, message: "キャラを外しました。" };
  });
}

/* ───────────── 店舗（販売手数料の率。0034） ─────────────
   店舗の印は管理者だけが替える（本人は書けない。DB の admin_set_shop が記録 user.shop_on / user.shop_off を残す）。 */

/** 出品者に「店舗」の印を付ける（true）・外す（false）。店舗の販売手数料は site_settings.shop_fee_rate。
    fromRate・toRate は確認の窓に出した「替わる前の率」と「替わったあとの率」（小数）。
    どちらかが今の率と違えば DB が pantia:fee_rate_changed で断る（PR #43 の再点検 3・4回目の点検） */
export async function setShop(userId: string, isShop: boolean, fromRate: number, toRate: number): Promise<ActionResult> {
  return runAction(async () => {
    const v = await begin();
    const rate = z.number("画面を読み込み直してください。").min(0, "画面を読み込み直してください。").max(0.5, "画面を読み込み直してください。");
    const input = parse(z.object({ userId: Id, isShop: z.boolean("操作が違います。"), fromRate: rate, toRate: rate }), {
      userId,
      isShop,
      fromRate,
      toRate,
    });
    const { error } = await createServiceClient().rpc("admin_set_shop", {
      p_admin: v.id,
      p_user: input.userId,
      p_is_shop: input.isShop,
      p_from: input.fromRate,
      p_to: input.toRate,
    });
    const code = error ? dbCode(error) : null;
    if (code === "bad_state" || code === "bad_request") {
      throw new ActionError(
        input.isShop
          ? "店舗にできるのは、利用中か停止中の出品者（自分を除く）で、まだ店舗でない人だけです。画面を読み込み直してください。"
          : "店舗の印が付いていません。画面を読み込み直してください。",
      );
    }
    adminThrowDb(error);
    refresh();
    return { ok: true, message: input.isShop ? "店舗にしました。" : "店舗の印を外しました。" };
  });
}

/** キャラの振込先の口座を全桁で見る（運営がキャラとして受け取る口座だけ）。見るたびに bank_account.view が記録に残る。
    一般の売手の口座は DB が bad_state で断る（画面では下4桁のまま） */
export async function viewCharacterBank(userId: string): Promise<ActionResult<BankView | null>> {
  return runAction(async () => {
    const v = await begin();
    const id = parse(Id, userId);
    const { data, error } = await createServiceClient().rpc("admin_character_bank", { p_admin: v.id, p_user: id });
    if (error && dbCode(error) === "bad_state") throw new ActionError("キャラの口座だけ見られます。");
    adminThrowDb(error);
    return { ok: true, data: parseBankView(data) };
  });
}

async function assertCharacter(id: string) {
  const { data, error } = await createServiceClient()
    .from("character_accounts")
    .select("user_id")
    .eq("user_id", id)
    .maybeSingle();
  adminThrowDb(error);
  if (!data) throw new ActionError(NOT_CHARACTER);
}

/** キャラの出品の写真を、キャラのフォルダ（listing-images の <キャラの id>/）へ上げる */
export async function adminUploadCharacterImage(form: FormData): Promise<ActionResult<{ path: string; url: string }>> {
  return runAction(async () => {
    await begin();
    const id = parse(Id, String(form.get("userId") ?? ""));
    await assertCharacter(id);
    let data: Buffer;
    try {
      ({ data } = await processImage(form.get("file"), "listing"));
    } catch (e) {
      if (e instanceof ImageError) throw new ActionError(e.message);
      throw e;
    }
    const path = await putImage("listing-images", id, data);
    return { ok: true, data: { path, url: publicImageUrl("listing-images", path) ?? "" } };
  });
}

/** キャラの名前で新しく出品する（下書きか公開）。編集はキャラの管理の画面で行う */
export async function saveCharacterListing(
  characterId: string,
  input: ParsedListing,
  intent: "draft" | "publish",
): Promise<ActionResult<{ id: string; status: "draft" | "published" }>> {
  return runAction(async () => {
    const v = await begin();
    const id = parse(Id, characterId);
    const how = parse(z.enum(["draft", "publish"], "操作が違います。"), intent);
    const parsed = ListingSchema.safeParse(input);
    if (!parsed.success) throw new ActionError("入力の内容を確かめてください。");
    const d = parsed.data;
    const inputError = listingRowError(d, id);
    if (inputError) throw new ActionError(inputError);
    if (how === "publish" && !isComplete(d)) throw new ActionError(INCOMPLETE);

    const { data, error } = await createServiceClient().rpc("admin_create_character_listing", {
      p_admin: v.id,
      p_seller: id,
      p_row: listingRow(d),
      p_publish: how === "publish",
    });
    if (error && dbCode(error) === "bad_state") {
      throw new ActionError("キャラの印が無いか、キャラが今は公開できない状態です（停止中など）。画面を読み込み直してください。");
    }
    adminThrowDb(error, "保存できませんでした。入力の内容を確かめてください。");
    if (typeof data !== "string" || !isUuid(data)) throw new ActionError("保存できませんでした。");

    const status = how === "publish" ? "published" : "draft";
    revalidatePath("/items");
    revalidatePath(`/items/${data}`);
    revalidatePath("/mypage/items");
    refresh();
    return { ok: true, data: { id: data, status }, message: status === "published" ? "出品しました。" : "下書きに保存しました。" };
  });
}

/* ───────────── 出品 ───────────── */

/** 出品の非表示（理由は必須。出品者に通知が届く）／公開・非公開に戻す */
export async function setListingStatus(listingId: string, status: string, reason: string): Promise<ActionResult> {
  return runAction(async () => {
    const v = await begin();
    const base = parse(
      z.object({ listingId: Id, status: z.enum(["hidden", "published", "private"], "操作が違います。") }),
      { listingId, status },
    );
    const why = parse(base.status === "hidden" ? need(200, "非表示の理由") : optional(200, "メモ"), reason);
    const { error } = await createServiceClient().rpc("admin_set_listing_status", {
      p_admin: v.id,
      p_listing: base.listingId,
      p_status: base.status,
      p_reason: why,
    });
    adminThrowDb(
      error,
      base.status === "published" ? "公開に戻せませんでした。出品者が停止中か、出品の内容がそろっていない可能性があります。" : undefined,
    );
    refresh();
    const label = base.status === "hidden" ? "非表示にしました。" : base.status === "published" ? "公開に戻しました。" : "非公開に戻しました。";
    return { ok: true, message: label };
  });
}

/** 運営の判断で売り切れにする（公開・非公開の出品だけ）。外からはふつうの売り切れに見え、売上には数えない */
export async function markListingSold(listingId: string, reason: string): Promise<ActionResult> {
  return runAction(async () => {
    const v = await begin();
    const id = parse(Id, listingId);
    const why = parse(optional(200, "理由"), reason);
    const { error } = await createServiceClient().rpc("admin_mark_sold", { p_admin: v.id, p_listing: id, p_reason: why });
    if (error && dbCode(error) === "reserved") {
      throw new ActionError("この商品には入金待ちの注文があります。入金かキャンセルで注文が終わってから行ってください。");
    }
    adminThrowDb(error);
    refresh();
    return { ok: true, message: "売り切れにしました。" };
  });
}

/** 運営が付けた売り切れを戻す。元の状態に戻す（売手がいま公開できなければ非公開） */
export async function unmarkListingSold(listingId: string): Promise<ActionResult> {
  return runAction(async () => {
    const v = await begin();
    const id = parse(Id, listingId);
    const { data, error } = await createServiceClient().rpc("admin_unmark_sold", { p_admin: v.id, p_listing: id });
    if (error && dbCode(error) === "bad_state") {
      throw new ActionError("戻せるのは、運営が売り切れにした商品だけです（入金済みの注文がある商品は戻せません）。画面を読み込み直してください。");
    }
    adminThrowDb(error);
    refresh();
    return { ok: true, message: data === "private" ? "非公開に戻しました。" : "公開に戻しました。" };
  });
}

/** 運営が出品日（published_at）を変える。商品ページの「出品日」と新着の並びが変わる。
    フォロワーへの知らせは出し直さない。local は窓の欄の値（日本時間の「2026-11-20T23:30」） */
export async function setListingPublishedAt(listingId: unknown, local: unknown): Promise<ActionResult> {
  return runAction(async () => {
    const v = await begin();
    const id = parse(Id, listingId);
    const at = jstLocalToIso(parse(z.string().max(32, "日時を確かめてください。"), local));
    if (!at) throw new ActionError("日時を確かめてください。");
    const bad = publishedAtError(at, new Date());
    if (bad) throw new ActionError(bad);
    const { error } = await createServiceClient().rpc("admin_set_listing_published_at", { p_admin: v.id, p_listing: id, p_at: at });
    if (error && dbCode(error) === "bad_state") {
      throw new ActionError("下書きと削除済みの商品は、出品日を変えられません。画面を読み込み直してください。");
    }
    if (error && dbCode(error) === "bad_request") {
      throw new ActionError("日時か商品を確かめてください。画面を読み込み直してください。");
    }
    adminThrowDb(error);
    refresh();
    return { ok: true, message: "出品日を変えました。" };
  });
}

/* ───────────── 週間ランキングの固定（先方の声 ㉝ 2026-12-01） ───────────── */

const RankKind = z.enum(["sellers", "listings"], "種類を確かめてください。画面を読み込み直してください。");
const RankPosition = z.coerce
  .number("順位は1〜10位から選んでください。")
  .int("順位は1〜10位から選んでください。")
  .min(1, "順位は1〜10位から選んでください。")
  .max(10, "順位は1〜10位から選んでください。");

/** 公開のランキング（/ranking とトップの週間ランキング）を作り直す（順位の固定・おすすめの両方で使う） */
function refreshRanking() {
  refresh();
  revalidatePath("/ranking");
  revalidatePath("/");
}

/** 女の子・商品を週間ランキングの1〜10位に固定する。その順位にいた相手は外れ、同じ相手の別の順位の固定は移す */
export async function pinRanking(kind: unknown, position: unknown, targetId: unknown): Promise<ActionResult> {
  return runAction(async () => {
    const v = await begin();
    const k = parse(RankKind, kind);
    const pos = parse(RankPosition, position);
    const id = parse(Id, targetId);
    const { error } = await createServiceClient().rpc("admin_pin_ranking", { p_admin: v.id, p_kind: k, p_position: pos, p_target: id });
    if (error && dbCode(error) === "not_found") {
      throw new ActionError(`${k === "sellers" ? "その女の子" : "その商品"}が見つかりません。画面を読み込み直してください。`);
    }
    if (error && dbCode(error) === "bad_state") {
      throw new ActionError(
        k === "sellers"
          ? "固定できるのは、利用中で本人確認が済んだ女の子だけです。"
          : "固定できるのは、公開中か売り切れの商品（フォロワー限定を除く）だけです。",
      );
    }
    adminThrowDb(error);
    refreshRanking();
    return { ok: true, message: `${pos}位に固定しました。` };
  });
}

/** 固定を外す。その順位は自動の集計で埋まる */
export async function unpinRanking(kind: unknown, position: unknown): Promise<ActionResult> {
  return runAction(async () => {
    const v = await begin();
    const k = parse(RankKind, kind);
    const pos = parse(RankPosition, position);
    const { error } = await createServiceClient().rpc("admin_unpin_ranking", { p_admin: v.id, p_kind: k, p_position: pos });
    adminThrowDb(error);
    refreshRanking();
    return { ok: true, message: `${pos}位の固定を外しました。` };
  });
}

/* ───────────── おすすめ（先方の依頼 2026-12-30。順位の固定とは別の機能。0044） ───────────── */

/** 女の子・商品をおすすめに選ぶ。ランキングに出ているとき「おすすめ」の札が付く（順位は動かない） */
export async function recommend(kind: unknown, targetId: unknown): Promise<ActionResult> {
  return runAction(async () => {
    const v = await begin();
    const k = parse(RankKind, kind);
    const id = parse(Id, targetId);
    const { error } = await createServiceClient().rpc("admin_recommend", { p_admin: v.id, p_kind: k, p_target: id });
    if (error && dbCode(error) === "not_found") {
      throw new ActionError(`${k === "sellers" ? "その女の子" : "その商品"}が見つかりません。画面を読み込み直してください。`);
    }
    if (error && dbCode(error) === "bad_state") {
      throw new ActionError(
        k === "sellers"
          ? "おすすめにできるのは、利用中で本人確認が済んだ女の子だけです。"
          : "おすすめにできるのは、公開中か売り切れの商品（フォロワー限定と、出品者が利用中でない物を除く）だけです。",
      );
    }
    adminThrowDb(error);
    refreshRanking();
    return { ok: true, message: "おすすめにしました。" };
  });
}

/** おすすめから外す。出せなくなった相手（停止・非公開など）も外せる */
export async function unrecommend(kind: unknown, targetId: unknown): Promise<ActionResult> {
  return runAction(async () => {
    const v = await begin();
    const k = parse(RankKind, kind);
    const id = parse(Id, targetId);
    const { error } = await createServiceClient().rpc("admin_unrecommend", { p_admin: v.id, p_kind: k, p_target: id });
    adminThrowDb(error);
    refreshRanking();
    return { ok: true, message: "おすすめから外しました。" };
  });
}

/* ───────────── 注文・返金 ───────────── */

/** 運営による注文のキャンセル。支払い済みなら、続けて返金を試す */
/** JSON の文字（画面の確認で見せた額・DB の detail）を CancelShown として読む。読めなければ null */
function shownOf(json: unknown): CancelShown | null {
  if (typeof json !== "string" || json.length > 20_000) return null;
  try {
    return parseCancelShown(JSON.parse(json));
  } catch {
    return null;
  }
}

/** 運営の取り消し（→ 返金）。shownJson は確認で見せた額（lib/shipping.ts の CancelShown の JSON）。DB は実際に動く額と照らし、
    違えば止めて今の額を返す。そのときは確認の文と送る額を今の物に替えて返し、もう一度押してもらう（5回目の再点検 P1・P2） */
export async function cancelOrder(orderId: string, reason: string, shownJson: string): Promise<ActionResult | RetryResult> {
  return runAction<undefined>(async () => {
    const v = await begin();
    const input = parse(z.object({ orderId: Id, reason: need(200, "キャンセルの理由") }), { orderId, reason });
    const seen = shownOf(shownJson);
    if (!seen) throw new ActionError("取り消しの額を確かめられませんでした。ページを読み直してから取り消してください。");
    const { data, error } = await createServiceClient().rpc("admin_cancel_order_shown", {
      p_admin: v.id,
      p_order: input.orderId,
      p_reason: input.reason,
      p_shown: seen,
    });
    if (dbCode(error) === "cancel_changed") {
      const now = shownOf(error?.details);
      refresh();
      // 今の額を読めなければ、ページを読み直してもらう（読み直したときの額で確かめ直す）
      if (!now) throw new ActionError(dbMessage(error));
      const retry: RetryResult = {
        ok: false,
        error: "取り消しで動く額が、確かめたときから変わりました（同じ箱の注文が変わりました）。上の今の額を確かめて、よければもう一度「キャンセルする」を押してください。",
        retry: { sub: JSON.stringify(now), body: adminCancelBody(cancelShownText(now), now.refund) },
      };
      return retry;
    }
    adminThrowDb(error);
    const out = record(data);
    const no = typeof out.order_no === "number" ? `#${out.order_no}` : "";
    if (out.needs_refund !== true) {
      refresh();
      return { ok: true, message: `注文 ${no} をキャンセルしました（未払いのため返金はありません）。` };
    }
    const r = await refundOrder(input.orderId);
    refresh();
    if (r.ok) return { ok: true, message: `注文 ${no} をキャンセルし、返金しました。` };
    if (r.manual) {
      return {
        ok: true,
        message: `注文 ${no} をキャンセルしました。銀行振込の注文なので、購入者の口座へ返金の振込をしてから、「返金待ち」で「返金済みにする」を押してください。`,
      };
    }
    return {
      ok: true,
      message: `注文 ${no} をキャンセルしました。ただし、返金の手続きが要る状態です（${r.error}）。「返金待ち」から返金をやり直してください。`,
    };
  });
}

/** 返金待ち（キャンセル済み・返金がまだ）の返金をやり直す */
export async function retryRefund(orderId: string): Promise<ActionResult> {
  return runAction(async () => {
    await begin();
    const input = parse(z.object({ orderId: Id }), { orderId });
    const { data: o, error } = await createServiceClient()
      .from("orders")
      .select("id, order_no, needs_refund, refunded_at")
      .eq("id", input.orderId)
      .maybeSingle();
    adminThrowDb(error);
    if (!o) throw new ActionError("注文が見つかりません。");
    if (o.refunded_at) throw new ActionError("この注文はもう返金済みです。");
    if (!o.needs_refund) throw new ActionError("この注文は返金待ちではありません。");
    const r = await refundOrder(o.id);
    refresh();
    if (!r.ok && r.manual) {
      throw new ActionError("銀行振込の注文は自動では返金できません。購入者の口座へ振り込んでから「返金済みにする」を押してください。");
    }
    if (!r.ok) throw new ActionError(`返金できませんでした（${r.error}）。返金の手続きが要る状態のままです。`);
    return { ok: true, message: `注文 #${o.order_no} を返金しました。` };
  });
}

/** 銀行振込の注文の返金を、運営が購入者の口座へ振り込んで済ませたあとの印（メモは任意） */
export async function markTransferRefunded(orderId: string, note: string): Promise<ActionResult> {
  return runAction(async () => {
    const v = await begin();
    const input = parse(z.object({ orderId: Id, note: optional(100, "メモ") }), { orderId, note });
    const { error } = await createServiceClient().rpc("admin_mark_refunded_manual", {
      p_admin: v.id,
      p_order: input.orderId,
      p_note: input.note,
    });
    adminThrowDb(error);
    refresh();
    revalidatePath(`/orders/${input.orderId}`);
    return { ok: true, message: "返金済みにしました。購入者にお知らせしました。" };
  });
}

/** 「3,825」「３８２５円」などを円の整数にする（読めなければ null） */
function yenAmount(text: string): number | null {
  const s = text
    .normalize("NFKC")
    .replace(/[,\s円¥]/g, "");
  if (!/^[0-9]{1,9}$/.test(s)) return null;
  const n = Number(s);
  return n >= 1 && n <= 100_000_000 ? n : null;
}

/** 運営の口座への振込を確かめる（通帳で見た入金額を入れる）。金額が請求額と違えば確定しない */
export async function confirmTransfer(groupId: string, amountText: string): Promise<ActionResult> {
  return runAction(async () => {
    const v = await begin();
    const input = parse(z.object({ groupId: Id, amount: z.string().max(20, "入金額を確かめてください。") }), {
      groupId,
      amount: amountText,
    });
    const amount = yenAmount(input.amount);
    if (amount === null) throw new ActionError("入金額を半角の数字で入れてください（例：3825）。");
    const { data, error } = await createServiceClient().rpc("admin_confirm_transfer", {
      p_admin: v.id,
      p_group: input.groupId,
      p_amount: amount,
    });
    adminThrowDb(error);
    const out = record(data);
    const expected = typeof out.expected === "number" ? `${out.expected.toLocaleString("ja-JP")}円` : "請求額";
    refresh();
    revalidatePath("/orders", "layout");
    revalidatePath("/checkout/transfer");
    switch (out.result) {
      case "paid":
        return { ok: true, message: "入金を確認しました。出品者に「発送してください」とお知らせしました。" };
      case "revived":
        return { ok: true, message: "期限のあとの入金でしたが、商品がまだ売れていなかったので注文を生き返らせました。" };
      case "refund_needed":
        return {
          ok: true,
          message: "期限のあとの入金で、商品はもう売れていました。「返金待ち」に入れたので、購入者へ返金の振込をしてください。",
        };
      case "already":
        return { ok: true, message: "この振込は、もう確認済みです。" };
      case "amount_mismatch":
        throw new ActionError(`入金額が請求額（${expected}）と違うため、確定していません。金額を確かめてください。`);
      default:
        throw new ActionError("入金を確かめられませんでした。画面を読み込み直してください。");
    }
  });
}

/* ───────────── 振込・台帳 ───────────── */

/** 振込を「振込済み」にする（運営が銀行で振り込んだあとに押す） */
export async function payPayout(payoutId: string): Promise<ActionResult> {
  return runAction(async () => {
    const v = await begin();
    const input = parse(z.object({ payoutId: Id }), { payoutId });
    const { error } = await createServiceClient().rpc("admin_payout_pay", { p_admin: v.id, p_payout: input.payoutId });
    adminThrowDb(error);
    refresh();
    return { ok: true, message: "振込済みにしました。出品者に通知しました。" };
  });
}

/** 振込申請の却下（理由は必須。申請額は残高に戻る） */
export async function rejectPayout(payoutId: string, reason: string): Promise<ActionResult> {
  return runAction(async () => {
    const v = await begin();
    const input = parse(z.object({ payoutId: Id, reason: need(200, "却下の理由") }), { payoutId, reason });
    const { error } = await createServiceClient().rpc("admin_payout_reject", {
      p_admin: v.id,
      p_payout: input.payoutId,
      p_reason: input.reason,
    });
    adminThrowDb(error);
    refresh();
    return { ok: true, message: "振込申請を却下し、申請額を残高に戻しました。" };
  });
}

const LedgerSchema = z.object({
  userId: Id,
  amount: z
    .number("金額を数字で入れてください。")
    .int("金額は円単位の整数で入れてください。")
    .refine((n) => n !== 0, "0円の調整はできません。")
    .refine((n) => Math.abs(n) <= 1_000_000, "1回の調整は100万円までです。"),
  note: need(100, "調整の理由"),
  orderNo: z
    .string()
    .trim()
    .transform((s) => s.replace(/^#/, ""))
    .refine((s) => s === "" || /^\d{1,12}$/.test(s), "注文番号は数字で入れてください。"),
});

/** 台帳の手動の調整（返金のあとの差し引きなど）。理由は必須 */
export async function adjustLedger(userId: string, amount: number, note: string, orderNo: string): Promise<ActionResult> {
  return runAction(async () => {
    const v = await begin();
    const input = parse(LedgerSchema, { userId, amount, note, orderNo });
    const service = createServiceClient();
    let orderId: string | undefined;
    if (input.orderNo !== "") {
      // 注文番号は、この利用者が出品者か購入者の注文だけを受け付ける
      const { data: o, error } = await service
        .from("orders")
        .select("id, seller_id, buyer_id")
        .eq("order_no", Number(input.orderNo))
        .maybeSingle();
      adminThrowDb(error);
      if (!o || (o.seller_id !== input.userId && o.buyer_id !== input.userId)) {
        throw new ActionError("その注文番号は、この利用者の注文ではありません。");
      }
      orderId = o.id;
    }
    const { error } = await service.rpc("admin_ledger_adjust", {
      p_admin: v.id,
      p_user: input.userId,
      p_amount: input.amount,
      p_note: input.note,
      ...(orderId ? { p_order: orderId } : {}),
    });
    adminThrowDb(error);
    refresh();
    return { ok: true, message: `台帳に ${input.amount > 0 ? "+" : ""}${input.amount.toLocaleString("ja-JP")}円 の調整を記録しました。` };
  });
}

/* ───────────── 本人確認 ───────────── */

/** 審査を始める（書類を見る）。見たことは記録に残る。期限5分の URL を返す */
export async function kycStartReview(appId: string): Promise<ActionResult<{ urls: string[] }>> {
  return runAction(async () => {
    const v = await begin();
    const input = parse(z.object({ appId: Id }), { appId });
    const service = createServiceClient();
    const { data: app, error } = await service
      .from("kyc_applications")
      .select("id, document_paths")
      .eq("id", input.appId)
      .maybeSingle();
    adminThrowDb(error);
    if (!app) throw new ActionError("申請が見つかりません。");
    const { error: startErr } = await service.rpc("admin_kyc_start_review", { p_admin: v.id, p_app: input.appId });
    adminThrowDb(startErr);
    const paths = app.document_paths ?? [];
    if (paths.length === 0) throw new ActionError("書類はもう消してあります（審査が済んだ申請です）。");
    const map = await signedUrls("kyc-documents", paths);
    const urls = paths.map((p) => map[p]).filter((u): u is string => typeof u === "string");
    if (urls.length === 0) throw new ActionError("書類を開けませんでした。時間をおいて、もう一度お試しください。");
    refresh();
    return { ok: true, data: { urls } };
  });
}

const KycDecideSchema = z.object({
  appId: Id,
  approve: z.boolean(),
  underage: z.boolean(),
  allowResubmit: z.boolean(),
});

/** 承認・却下。却下は理由が要る。18歳未満なら却下＋利用停止（DB が行う）。済んだら書類を消す */
export async function kycDecide(
  appId: string,
  approve: boolean,
  reason: string,
  underage: boolean,
  allowResubmit: boolean,
): Promise<ActionResult> {
  return runAction(async () => {
    const v = await begin();
    const base = parse(KycDecideSchema, { appId, approve, underage, allowResubmit });
    if (base.approve && base.underage) throw new ActionError("18歳未満にチェックを入れたまま承認はできません。");
    const why = parse(base.approve ? optional(200) : need(200, "却下の理由"), reason);
    const service = createServiceClient();
    const { data, error } = await service.rpc("admin_kyc_decide", {
      p_admin: v.id,
      p_app: base.appId,
      p_approve: base.approve,
      p_reason: why,
      p_underage: base.underage,
      p_allow_resubmit: base.allowResubmit && !base.underage,
    });
    adminThrowDb(error);

    // 審査が済んだ書類は残さない（消せたら印を付ける。消せなければ印は付けず、あとで消せるように残す）
    const failed = await purge("kyc-documents", strings(record(data).purge_paths));
    if (failed === 0) {
      const { error: markErr } = await service.rpc("kyc_mark_purged", { p_app: base.appId });
      if (markErr) console.error("[admin] 書類を消した印を付けられませんでした", markErr.message);
    }
    refresh();
    const head = base.approve ? "承認しました。" : base.underage ? "却下し、18歳未満のため利用を停止しました。" : "却下しました。";
    return {
      ok: true,
      message: failed > 0 ? `${head}ただし、書類 ${failed} 件を消せませんでした（Supabase の Storage から手で消してください）。` : `${head}書類は消しました。`,
    };
  });
}

/** 却下した申請の再申請を受け付ける */
export async function kycAllowResubmit(appId: string): Promise<ActionResult> {
  return runAction(async () => {
    const v = await begin();
    const input = parse(z.object({ appId: Id }), { appId });
    const { error } = await createServiceClient().rpc("admin_kyc_allow_resubmit", { p_admin: v.id, p_app: input.appId });
    adminThrowDb(error);
    refresh();
    return { ok: true, message: "再申請を受け付けるようにしました。本人に通知しました。" };
  });
}

/* ───────────── 通報・モデレーション ───────────── */

/** 通報の状態を変える（対応中・対応済み・問題なし・未対応に戻す） */
export async function updateReport(reportId: string, status: string, note: string): Promise<ActionResult> {
  return runAction(async () => {
    const v = await begin();
    const input = parse(
      z.object({
        reportId: Id,
        status: z.enum(["open", "reviewing", "resolved", "dismissed"], "操作が違います。"),
        note: optional(500, "対応のメモ"),
      }),
      { reportId, status, note },
    );
    const { error } = await createServiceClient().rpc("admin_report_update", {
      p_admin: v.id,
      p_report: input.reportId,
      p_status: input.status,
      p_note: input.note,
    });
    adminThrowDb(error);
    refresh();
    return { ok: true, message: "通報の状態を変えました。" };
  });
}

/** 保留（自動で止めた投稿・コメント・メッセージ・レビュー）の公開・非表示 */
export async function moderate(type: string, id: string, action: string): Promise<ActionResult> {
  return runAction(async () => {
    const v = await begin();
    const input = parse(
      z.object({
        type: z.enum(["message", "post", "comment", "review"], "種類が違います。"),
        id: Id,
        action: z.enum(["approve", "hide"], "操作が違います。"),
      }),
      { type, id, action },
    );
    const { error } = await createServiceClient().rpc("admin_moderate", {
      p_admin: v.id,
      p_type: input.type,
      p_id: input.id,
      p_action: input.action,
    });
    adminThrowDb(error);
    refresh();
    return { ok: true, message: input.action === "approve" ? "公開しました。" : "非表示にしました。" };
  });
}

/* ───────────── 利用者同士の会話（理由を残して開く。開くと見るは操作ログに残る） ───────────── */

/** 会話を開く（理由は必須。開いてから30分、その管理者だけが中身を見られる） */
export async function openThreadForReview(threadId: string, reason: string): Promise<ActionResult> {
  return runAction(async () => {
    const v = await begin();
    const input = parse(z.object({ threadId: Id, reason: need(200, "確認の理由") }), { threadId, reason });
    const { error } = await createServiceClient().rpc("admin_open_thread", {
      p_admin: v.id,
      p_thread: input.threadId,
      p_reason: input.reason,
    });
    adminThrowDb(error);
    refresh();
    return { ok: true, message: "会話を開きました。30分のあいだ見られます。" };
  });
}

/* ───────────── サイト設定 ───────────── */

const yen = (min: number, max: number, label: string) =>
  z
    .number(`${label}を数字で入れてください。`)
    .int(`${label}は整数で入れてください。`)
    .min(min, `${label}は${min.toLocaleString("ja-JP")}以上にしてください。`)
    .max(max, `${label}は${max.toLocaleString("ja-JP")}以下にしてください。`);

const SettingsSchema = z.object({
  feePercent: z
    .number("手数料率を数字で入れてください。")
    .min(0, "手数料率は0%以上にしてください。")
    .max(49.9, "手数料率は49.9%以下にしてください。")
    .refine((n) => Math.abs(n * 10 - Math.round(n * 10)) < 1e-6, "手数料率は小数第1位までで入れてください。"),
  // 店舗の出品者の手数料率（0034。DB は 0 以上 0.5 未満）
  shopFeePercent: z
    .number("店舗の手数料率を数字で入れてください。")
    .min(0, "店舗の手数料率は0%以上にしてください。")
    .max(49.9, "店舗の手数料率は49.9%以下にしてください。")
    .refine((n) => Math.abs(n * 10 - Math.round(n * 10)) < 1e-6, "店舗の手数料率は小数第1位までで入れてください。"),
  anonymousFee: yen(0, 5000, "代理配送料"),
  videoFee: yen(0, 10000, "動画オプションの料金"),
  extendFeePerDay: yen(0, 10000, "着用日数の延長料金"),
  minPayout: yen(1, 1_000_000, "最低振込額"),
  payoutFee: yen(0, 1000, "振込手数料"),
  autoCompleteDays: yen(1, 30, "自動で取引完了にするまでの日数"),
  registrationOpen: z.boolean(),
  maintenance: z.boolean(),
  notice: optional(500, "お知らせ"),
  mailOrder: z.boolean(),
  mailKyc: z.boolean(),
  mailPayout: z.boolean(),
  modSpamFilter: z.boolean(),
  showPresence: z.boolean(),
  forwardingAddress: optional(300, "代理配送の送り先"),
  transferEnabled: z.boolean(),
  transferBank: optional(30, "銀行名"),
  transferBranch: optional(30, "支店名"),
  transferType: z.enum(["ordinary", "checking"], "口座の種別を選んでください。"),
  transferNumber: z
    .string()
    .trim()
    .regex(/^([0-9]{7})?$/, "口座番号は7桁の数字で入れてください。"),
  transferHolder: optional(40, "口座名義"),
  // 画面を開いたとき（最後に保存したとき）の振込先と受付の状態。振込先を変える・受付をオンにするときに一緒に送る（DB が必ず求める）。
  // DB が今の値と比べ、違えば pantia:settings_conflict で断る（PR #43 の点検 Codex P1・再点検 P1）。DB の値そのままと比べるので trim しない
  transferExpected: z.object(
    {
      transferEnabled: z.boolean(),
      transferBank: z.string().max(30),
      transferBranch: z.string().max(30),
      transferType: z.string().max(10),
      transferNumber: z.string().max(7),
      transferHolder: z.string().max(40),
    },
    "画面を読み込み直してから、もう一度お試しください。",
  ),
  // メッセージの禁止ワード。細かい決まりは bannedWordsError と DB の banned_words_ok
  bannedWords: z
    .array(z.string().max(BANNED_WORD_MAX * 2), "禁止ワードを確かめてください。")
    .max(BANNED_WORDS_MAX * 2, `禁止ワードは${BANNED_WORDS_MAX}語までです。`),
})
  // 画面は変えた項目だけを送る（開いたままの古い画面で保存しても、ほかの管理者が変えた項目を前の値に戻さない。PR #43 の点検 P2）。
  // ただし振込先（銀行名・支店名・種別・口座番号・名義）は5つまとめて、開いたときの振込先と一緒に送る（同 P1。DB が確かめる: pantia:bad_request）。
  // 振込先がそろっているかは、今の値と合わせて DB の admin_update_settings が確かめる（pantia:transfer_incomplete）
  .partial();

export type SettingsInput = z.input<typeof SettingsSchema>;

/** サイト設定の保存（決まった項目のうち、送られてきた＝変えた項目だけ。手数料率は % で受けて小数に直す）。
    保存できたら今の値（ほかの管理者が変えた項目も入る）を返す。画面はこれで入力欄と比べる元をそろえる（PR #43 の再点検 P2） */
export async function updateSettings(raw: SettingsInput): Promise<ActionResult<SettingsValues>> {
  return runAction(async () => {
    const v = await begin();
    const s = parse(SettingsSchema, raw);
    if (s.bannedWords !== undefined) {
      const wordsError = bannedWordsError(s.bannedWords);
      if (wordsError) throw new ActionError(wordsError);
    }
    const rate = (percent: number | undefined) => (percent === undefined ? undefined : Math.round(percent * 10) / 1000);
    // 列を1つずつ選んで渡す（受け取った object をそのまま渡さない）。送られてこなかった項目（undefined）は下で落とす
    const all = {
      fee_rate: rate(s.feePercent),
      shop_fee_rate: rate(s.shopFeePercent),
      anonymous_fee: s.anonymousFee,
      video_fee: s.videoFee,
      extend_fee_per_day: s.extendFeePerDay,
      min_payout: s.minPayout,
      payout_fee: s.payoutFee,
      auto_complete_days: s.autoCompleteDays,
      registration_open: s.registrationOpen,
      maintenance: s.maintenance,
      notice: s.notice,
      mail_order: s.mailOrder,
      mail_kyc: s.mailKyc,
      mail_payout: s.mailPayout,
      mod_spam_filter: s.modSpamFilter,
      show_presence: s.showPresence,
      forwarding_address: s.forwardingAddress,
      // 運営の口座（振込の受付）。監査ログには口座番号を残さない（DB が「変えた」だけ書く）
      transfer_enabled: s.transferEnabled,
      transfer_bank: s.transferBank,
      transfer_branch: s.transferBranch,
      transfer_type: s.transferType,
      transfer_number: s.transferNumber,
      transfer_holder: s.transferHolder,
      // 開いたときの振込先（DB が今の振込先と比べる。監査ログには残さない）
      transfer_expected: s.transferExpected && {
        transfer_enabled: s.transferExpected.transferEnabled,
        transfer_bank: s.transferExpected.transferBank,
        transfer_branch: s.transferExpected.transferBranch,
        transfer_type: s.transferExpected.transferType,
        transfer_number: s.transferExpected.transferNumber,
        transfer_holder: s.transferExpected.transferHolder,
      },
      // 監査ログには語を残さず、語の数だけ（DB が書く）
      banned_words: s.bannedWords,
    };
    const patch = Object.fromEntries(Object.entries(all).filter(([, x]) => x !== undefined));
    // 開いたときの振込先（transfer_expected）だけでは、変えた項目にならない
    if (Object.keys(patch).every((k) => k === "transfer_expected")) throw new ActionError("変えた項目がありません。");
    const service = createServiceClient();
    const { error } = await service.rpc("admin_update_settings", { p_admin: v.id, p_patch: patch });
    adminThrowDb(error);
    // 保存のあとの今の値。読めなければ返さない（画面は送った値で比べる元をそろえる）
    const { data: now, error: readError } = await service.from("site_settings").select(SETTINGS_COLUMNS).limit(1).maybeSingle();
    if (readError) console.error("[admin] site_settings", readError.message);
    refresh();
    // お知らせ・メンテナンスの帯はすべてのページに出るので、全体も作り直す
    revalidatePath("/", "layout");
    return { ok: true, message: "設定を保存しました。", data: now ? settingsValuesOf(now) : undefined };
  });
}

/* ───────────── メールの文面 ───────────── */

const MAIL_TEMPLATE_BAD = "件名は100字まで、本文は2000字まで。改行は件名に入れられません。";

/** お知らせのメールの件名と書き出しを書き換える（表 mail_templates）。両方とも空なら既定の文面に戻す */
export async function saveMailTemplate(input: { key: string; subject: string; body: string }): Promise<ActionResult> {
  return runAction(async () => {
    const v = await begin();
    const t = parse(mailTemplateInput, input);
    const { error } = await createServiceClient().rpc("admin_set_mail_template", {
      p_admin: v.id,
      p_key: t.key,
      p_subject: t.subject,
      p_body: t.body,
    });
    if (error && dbCode(error) === "bad_request") throw new ActionError(MAIL_TEMPLATE_BAD);
    adminThrowDb(error);
    refresh();
    return { ok: true, message: t.subject === "" && t.body === "" ? "既定の文面に戻しました。" : "文面を保存しました。" };
  });
}
