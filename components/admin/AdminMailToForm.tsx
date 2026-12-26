"use client";
/* 運営あての知らせのメールの宛先（/admin/settings。site_settings.admin_mail_to・0039）。
   年齢確認の申請が届いたときなどに、この宛先へ知らせのメールを送る。空にすると送らずに待たせる。
   形は adminMailToInput（lib/admin-mail.ts）で確かめる。server action も DB も同じ形を確かめ直す。 */
import { useState, useTransition } from "react";
import { saveAdminMailTo } from "@/lib/actions/admin-mail";
import { adminMailToInput, ADMIN_MAIL_TO_BAD } from "@/lib/admin-mail";
import { toneOf, useFlash } from "./Flash";
import { Badge, Card } from "./parts";

export default function AdminMailToForm({ initial }: { initial: string }) {
  const [value, setValue] = useState(initial);
  const [saved, setSaved] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const flash = useFlash();
  const dirty = value.trim() !== saved;

  function save() {
    const r = adminMailToInput.safeParse(value);
    if (!r.success) {
      setError(ADMIN_MAIL_TO_BAD);
      return;
    }
    setError(null);
    const next = r.data;
    start(async () => {
      try {
        const res = await saveAdminMailTo(next);
        if (res.ok) {
          setValue(next);
          setSaved(next);
          const msg = res.message ?? "保存しました。";
          flash(msg, toneOf(msg));
        } else {
          setError(res.error);
        }
      } catch (e) {
        if (e && typeof e === "object" && "digest" in e) throw e;
        setError("通信に失敗しました。もう一度お試しください。");
      }
    });
  }

  return (
    <Card
      icon="📮"
      tone="yellow"
      title="運営あての知らせのメール"
      right={<Badge b={saved ? { cls: "badge-new", label: "送る" } : { cls: "badge-muted", label: "宛先なし（待たせる）" }} />}
    >
      <div className="adm-form">
        <p className="adm-hint" style={{ margin: 0 }}>
          年齢確認（本人確認）の申請・店舗の申込み・保留になったメッセージがあったときに、この宛先へ知らせのメールを送ります。本文に書くのは、番号・名前（ニックネーム）・日時・管理画面のページだけです（生年月日や書類、メッセージの中身は書きません）。同じ種類の知らせは1時間に1通までにまとめて送ります。
        </p>
        <div>
          <label className="adm-label" htmlFor="set-admin-mail-to">
            知らせの宛先（メールアドレス1件）
          </label>
          <input
            id="set-admin-mail-to"
            className="adm-input"
            type="email"
            inputMode="email"
            autoComplete="off"
            maxLength={254}
            placeholder="例: info@example.com"
            value={value}
            onChange={(e) => setValue(e.target.value)}
            aria-describedby="set-admin-mail-to-hint"
          />
          <p className="adm-hint" id="set-admin-mail-to-hint">
            空にすると、送らずに待たせます。届いてから3日以内の分は、宛先を入れるとすぐに送ります（3日より前の分は送りません）。
          </p>
        </div>
        {error && (
          <p className="adm-msg error" role="alert">
            {error}
          </p>
        )}
        <div>
          <button type="button" className="adm-btn primary" onClick={save} disabled={pending || !dirty}>
            {pending ? "保存中…" : "宛先を保存する"}
          </button>
        </div>
      </div>
    </Card>
  );
}
