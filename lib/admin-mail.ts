/* 運営あての知らせのメール（年齢確認の申請が届いた、など。0039）の件名と本文・宛先の入力。
   ・積むのは DB の enqueue_admin_mail だけ（年齢確認は kyc_applications の trigger が積む）。拾って送るのは lib/mail-dispatch.ts。
   ・本文は DB が作った物をそのまま載せ、リンク（サイトの中のパスだけ）と署名を足す。件名の頭に【サイト名】を付ける。
   ・宛先は site_settings.admin_mail_to（管理画面のサイト設定で変える。空のあいだは送らずに待たせる）。
   ・サーバーの部品を読まない形にしてある（tests/unit から直に試すため）。 */
import { z } from "zod";
import { SITE_NAME } from "./site.ts";

export type AdminMailRow = { kind: string; subject: string; body: string; link: string | null };

// mail_outbox は件名200字・本文10000字まで
const SUBJECT_MAX = 200;
const BODY_MAX = 9000;

function cut(s: string, max: number): string {
  const chars = Array.from(s);
  return chars.length > max ? chars.slice(0, max).join("").trimEnd() : s;
}

/** サイトの中のパスだけ通す（外の URL・// や /\ で始まる物・空白の入った物は落とす） */
function siteLink(link: string | null): string | null {
  if (!link || !link.startsWith("/") || link.startsWith("//") || link.startsWith("/\\") || /[\s\u0000-\u001f\u007f]/.test(link)) return null;
  return link;
}

/** 運営あての知らせのメールの件名と本文 */
export function composeAdminMail(row: AdminMailRow, siteUrl: string): { subject: string; text: string } {
  const title = row.subject.replace(/[\u0000-\u001f\u007f-\u009f]/g, " ").trim() || "運営へのお知らせ";
  const subject = cut(`【${SITE_NAME}】${title}`, SUBJECT_MAX);
  const body = row.body.replace(/\r\n?/g, "\n").replace(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/g, "").trim();
  const lines: string[] = [];
  if (body) lines.push(cut(body, BODY_MAX), "");
  const link = siteLink(row.link);
  if (link) lines.push("管理画面で確かめる:", `${siteUrl}${link}`, "");
  lines.push("――", SITE_NAME, "このメールは、運営あての自動のお知らせです。");
  return { subject, text: lines.join("\n") };
}

/** 管理画面で入れる宛先。空（送らずに待たせる）か、アドレス1件。DB の admin_set_admin_mail_to も同じ形を確かめ直す */
export const ADMIN_MAIL_TO_BAD = "メールアドレスを1件だけ、正しい形で入力してください（空にすると、送らずに待たせます）。";
export const adminMailToInput = z
  .string()
  .trim()
  .max(254, ADMIN_MAIL_TO_BAD)
  .refine((v) => v === "" || (z.email().safeParse(v).success && /^[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$/.test(v)), ADMIN_MAIL_TO_BAD);
