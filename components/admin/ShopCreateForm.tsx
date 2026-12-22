"use client";
/* 運営が直接、承認済みの店舗を作る（/admin/shops。店舗プラン・0037）。
   運営のアドレスで仮に作り、あとで「ログインのメールアドレスを替える」で先方のアドレスにする使い方を想定する。
   作れたら、パスワードを決めるリンクを窓に1回だけ出す（キャラの作成と同じ LinkBox）。 */
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { adminCreateShop } from "@/lib/actions/admin-shop";
import { CAST_LIMIT_MAX, CAST_LIMIT_MIN, CAST_LIMIT_RANGE } from "@/lib/shop-labels";
import { LinkBox } from "./CharacterLinkIssuer";
import { toneOf, useFlash } from "./Flash";
import { Modal } from "./Modal";

type Form = {
  loginEmail: string;
  nickname: string;
  castLimit: string;
  name: string;
  repName: string;
  address: string;
  phone: string;
  email: string;
  payeeName: string;
};

const EMPTY: Form = { loginEmail: "", nickname: "", castLimit: "5", name: "", repName: "", address: "", phone: "", email: "", payeeName: "" };

const FIELDS: { key: keyof Form; label: string; max: number; type?: string; hint?: string }[] = [
  { key: "loginEmail", label: "ログインのメールアドレス（必須）", max: 254, type: "email", hint: "運営が受け取れるアドレスで仮に作り、あとで先方のアドレスに替えられます。" },
  { key: "nickname", label: "アカウントの呼び名（必須・20文字まで）", max: 20, hint: "マイページの左上に出る名前です。" },
  { key: "castLimit", label: `キャラの上限（必須・${CAST_LIMIT_RANGE}）`, max: 2, type: "number" },
  { key: "name", label: "店舗名（屋号・法人名）（必須）", max: 60 },
  { key: "repName", label: "代表者名（必須）", max: 40 },
  { key: "address", label: "所在地（必須）", max: 200 },
  { key: "phone", label: "電話番号（必須）", max: 13, type: "tel" },
  { key: "email", label: "連絡先のメールアドレス（必須・表記とキャラのお知らせの宛先）", max: 254, type: "email" },
  { key: "payeeName", label: "振込先の名義（必須）", max: 60 },
];

export default function ShopCreateForm({ closed }: { closed: boolean }) {
  const router = useRouter();
  const [v, setV] = useState<Form>(EMPTY);
  const [error, setError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [made, setMade] = useState<{ id: string; url: string | null } | null>(null);
  const [pending, start] = useTransition();
  const flash = useFlash();

  function open() {
    const missing = FIELDS.find((f) => v[f.key].trim() === "");
    if (missing) {
      setError(`${missing.label.replace(/（.*$/, "")}を入力してください。`);
      return;
    }
    const n = Number(v.castLimit);
    if (!Number.isInteger(n) || n < CAST_LIMIT_MIN || n > CAST_LIMIT_MAX) {
      setError(`キャラの上限は${CAST_LIMIT_RANGE}で入れてください。`);
      return;
    }
    setError(null);
    setConfirming(true);
  }

  function submit() {
    start(async () => {
      try {
        const r = await adminCreateShop({ ...v, castLimit: Number(v.castLimit) });
        setConfirming(false);
        if (r.ok && r.data) {
          const msg = r.message ?? "店舗を作りました。";
          flash(msg, toneOf(msg));
          setMade(r.data);
          setV(EMPTY);
          router.refresh();
        } else if (!r.ok) {
          setError(r.error);
        }
      } catch (e) {
        if (e && typeof e === "object" && "digest" in e) throw e;
        setConfirming(false);
        setError("通信に失敗しました。もう一度お試しください。");
      }
    });
  }

  const busy = pending || closed;

  return (
    <div className="adm-form">
      {closed && (
        <p className="adm-msg error" role="alert">
          新規登録の受付を止めているため、店舗も作れません。サイト設定で受付を再開してから行ってください。
        </p>
      )}
      {FIELDS.map((f) => (
        <div key={f.key}>
          <label className="adm-label" htmlFor={`shop-${f.key}`}>
            {f.label}
          </label>
          <input
            id={`shop-${f.key}`}
            className="adm-input"
            type={f.type ?? "text"}
            min={f.type === "number" ? 1 : undefined}
            max={f.type === "number" ? 20 : undefined}
            maxLength={f.type === "number" ? undefined : f.max}
            value={v[f.key]}
            onChange={(e) => setV({ ...v, [f.key]: e.target.value })}
            autoComplete="off"
            disabled={busy}
          />
          {f.hint && <div className="adm-hint">{f.hint}</div>}
        </div>
      ))}
      {error && (
        <p className="adm-msg error" role="alert">
          {error}
        </p>
      )}
      <div>
        <button type="button" className="adm-save" onClick={open} disabled={busy}>
          店舗を作る（承認済み）
        </button>
      </div>
      {confirming && (
        <Modal title="店舗を作りますか？" onClose={() => setConfirming(false)} busy={pending}>
          <p>
            店舗「<strong>{v.name.trim()}</strong>」を承認済みで作ります。ログインのメールアドレスは{" "}
            <strong style={{ overflowWrap: "anywhere" }}>{v.loginEmail.trim()}</strong>、キャラの上限は {v.castLimit} 人です。
          </p>
          <ul className="adm-hint" style={{ margin: 0, paddingLeft: 18, lineHeight: 1.8 }}>
            <li>作ったことはアクティビティログに残ります。</li>
            <li>パスワードは運営が決めず、このあと出るリンクから決めます。</li>
          </ul>
          <div className="adm-modal-actions">
            <button type="button" className="adm-btn" onClick={() => setConfirming(false)} disabled={pending}>
              やめる
            </button>
            <button type="button" className="adm-btn primary" onClick={submit} disabled={pending}>
              {pending ? "作成中…" : "作る"}
            </button>
          </div>
        </Modal>
      )}
      {made && (
        <Modal title="店舗を作りました" onClose={() => setMade(null)}>
          {made.url ? (
            <LinkBox url={made.url} onClose={() => setMade(null)} />
          ) : (
            <>
              <p>パスワードを決めるリンクを作れませんでした。店舗の詳細の「パスワードのリンク」から作り直せます。</p>
              <div className="adm-modal-actions">
                <button type="button" className="adm-btn" onClick={() => setMade(null)}>
                  閉じる
                </button>
              </div>
            </>
          )}
        </Modal>
      )}
    </div>
  );
}
