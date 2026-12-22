"use client";
/* 店舗の詳細（/admin/shops/<id>）の操作のボタン。押すと確認の窓 → 入力（理由・人数・メール）→ 実行。
   承認・却下・取り消し・キャラの上限・ログインのメールアドレス・パスワードのリンク・店舗の情報の修正（店舗プラン・0037）。
   対象の id はここでは確かめず、server action（zod）と DB（assert_admin・状態の確かめ）が確かめる。 */
import { useCallback, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import {
  adminApproveShop,
  adminChangeShopEmail,
  adminRejectShop,
  adminRevokeShop,
  adminSetShopLimit,
  adminShopIssueLink,
  adminUpdateShop,
} from "@/lib/actions/admin-shop";
import type { ActionResult } from "@/lib/action-result";
import { CAST_LIMIT_MAX, CAST_LIMIT_RANGE } from "@/lib/shop-labels";
import { LinkBox } from "./CharacterLinkIssuer";
import { toneOf, useFlash } from "./Flash";
import { Modal } from "./Modal";

export type ShopOp = "approve" | "reject" | "revoke" | "limit" | "email" | "link";

const SPEC: Record<ShopOp, { label: string; title: string; body: string; input: "none" | "reason" | "number" | "email"; inputLabel?: string; confirm: string; danger?: boolean; tone?: string }> = {
  approve: {
    label: "承認する",
    title: "この店舗を承認しますか？",
    body: "承認すると、店舗の管理画面（キャラの登録・代理の出品とつぶやき）が使えるようになります。\n今はキャラの公開の準備中のため、キャラの出品は下書きだけで、つぶやきはまだできません。\n購入者のアカウントで申し込んだ人は出品者になり、アカウントの呼び名が出品者として公開されます（取引中の購入があると承認できません）。\n販売手数料は店舗の率になります。\nアクティビティログに残ります。",
    input: "none",
    confirm: "承認する",
    tone: "approve",
  },
  reject: {
    label: "お断りする",
    title: "申込みをお断りしますか？",
    body: "理由は店舗の画面に出ます。店舗は内容を直して申し込み直せます。",
    input: "reason",
    inputLabel: "理由（必須・店舗に見えます）",
    confirm: "お断りする",
    danger: true,
    tone: "reject",
  },
  revoke: {
    label: "承認を取り消す",
    title: "承認を取り消しますか？",
    body: "取り消すと、店舗はキャラを操作できなくなり、キャラのページと商品は公開されなくなります。\n取引中の注文はそのまま残ります。\n理由は店舗の画面に出ます。",
    input: "reason",
    inputLabel: "理由（必須・店舗に見えます）",
    confirm: "取り消す",
    danger: true,
    tone: "reject",
  },
  limit: {
    label: "キャラの上限を替える",
    title: "キャラの上限を替える",
    body: `${CAST_LIMIT_RANGE}の間で決めます（既定は5人）。今のキャラの数より少なくはできません。`,
    input: "number",
    inputLabel: "上限（人）",
    confirm: "替える",
  },
  email: {
    label: "ログインのメールを替える",
    title: "ログインのメールアドレスを替える",
    body: "運営が直接作った店舗（運営のアドレスで仮に作った店舗）を、先方のアドレスに替えるときに使います。\n確認のメールは送りません。次のログインから新しいアドレスを使います。\n前のアドレスに「変更しました」を知らせます。アクティビティログに残ります。",
    input: "email",
    inputLabel: "新しいメールアドレス",
    confirm: "替える",
  },
  link: {
    label: "パスワードのリンク",
    title: "パスワードを決めるリンクを作りますか？",
    body: "まだ一度もログインしていない店舗だけ作れます。\n新しく作ると、前のリンクは使えなくなります。",
    input: "none",
    confirm: "作る",
  },
};

function call(op: ShopOp, id: string, value: string): Promise<ActionResult<unknown>> {
  switch (op) {
    case "approve":
      return adminApproveShop(id);
    case "reject":
      return adminRejectShop(id, value);
    case "revoke":
      return adminRevokeShop(id, value);
    case "limit":
      return adminSetShopLimit(id, Number(value));
    case "email":
      return adminChangeShopEmail(id, value);
    case "link":
      return adminShopIssueLink(id);
  }
}

export function ShopOpButton({ op, id, initial = "" }: { op: ShopOp; id: string; initial?: string }) {
  const s = SPEC[op];
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState(initial);
  const [url, setUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const flash = useFlash();

  const close = useCallback(() => {
    setOpen(false);
    setError(null);
  }, []);

  function submit() {
    setError(null);
    if (s.input !== "none" && value.trim() === "") {
      setError(`${s.inputLabel ?? "値"}を入れてください。`);
      return;
    }
    start(async () => {
      try {
        const r = await call(op, id, value.trim());
        if (!r.ok) {
          setError(r.error);
          return;
        }
        setOpen(false);
        if (op === "link") {
          const d = r.data as { url?: string } | undefined;
          if (d?.url) setUrl(d.url);
        } else {
          const msg = r.message ?? "済みました。";
          flash(msg, toneOf(msg));
          router.refresh();
        }
      } catch (e) {
        if (e && typeof e === "object" && "digest" in e) throw e;
        setError("通信に失敗しました。もう一度お試しください。");
      }
    });
  }

  return (
    <>
      <button type="button" className={`action-btn ${s.tone ?? ""}`.trim()} onClick={() => setOpen(true)}>
        {s.label}
      </button>
      {open && (
        <Modal title={s.title} onClose={close} busy={pending}>
          <p className="adm-pre">{s.body}</p>
          {s.input !== "none" && (
            <div>
              <label className="adm-label" htmlFor={`shop-op-${op}`}>
                {s.inputLabel}
              </label>
              {s.input === "reason" ? (
                <textarea id={`shop-op-${op}`} className="adm-textarea" maxLength={200} value={value} onChange={(e) => setValue(e.target.value)} disabled={pending} />
              ) : (
                <input
                  id={`shop-op-${op}`}
                  className="adm-input"
                  type={s.input === "number" ? "number" : "email"}
                  min={s.input === "number" ? 1 : undefined}
                  max={s.input === "number" ? CAST_LIMIT_MAX : undefined}
                  maxLength={s.input === "email" ? 254 : undefined}
                  value={value}
                  onChange={(e) => setValue(e.target.value)}
                  autoComplete="off"
                  disabled={pending}
                />
              )}
            </div>
          )}
          {error && (
            <p className="adm-msg error" role="alert">
              {error}
            </p>
          )}
          <div className="adm-modal-actions">
            <button type="button" className="adm-btn" onClick={close} disabled={pending}>
              やめる
            </button>
            <button type="button" className={`adm-btn ${s.danger ? "danger" : "primary"}`} onClick={submit} disabled={pending}>
              {pending ? "送信中…" : s.confirm}
            </button>
          </div>
        </Modal>
      )}
      {url && (
        <Modal title="パスワードを決めるリンク" onClose={() => setUrl(null)}>
          <LinkBox url={url} onClose={() => setUrl(null)} />
        </Modal>
      )}
    </>
  );
}

export type ShopInfo = { name: string; repName: string; address: string; phone: string; email: string; payeeName: string };

const INFO_FIELDS: { key: keyof ShopInfo; label: string; max: number }[] = [
  { key: "name", label: "店舗名（屋号・法人名）", max: 60 },
  { key: "repName", label: "代表者名", max: 40 },
  { key: "address", label: "所在地", max: 200 },
  { key: "phone", label: "電話番号", max: 13 },
  { key: "email", label: "連絡先のメールアドレス（表記とキャラのお知らせの宛先）", max: 254 },
  { key: "payeeName", label: "振込先の名義", max: 60 },
];

/** 店舗の情報を直す（替えた項目だけ送る。記録には替えた項目の名前だけ残る） */
export function ShopInfoEditor({ id, initial }: { id: string; initial: ShopInfo }) {
  const router = useRouter();
  const [v, setV] = useState<ShopInfo>(initial);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const flash = useFlash();

  function submit() {
    setError(null);
    const patch: Partial<ShopInfo> = {};
    for (const f of INFO_FIELDS) if (v[f.key] !== initial[f.key]) patch[f.key] = v[f.key];
    if (Object.keys(patch).length === 0) {
      setError("替えた項目がありません。");
      return;
    }
    start(async () => {
      try {
        const r = await adminUpdateShop(id, patch);
        if (!r.ok) {
          setError(r.error);
          return;
        }
        const msg = r.message ?? "直しました。";
        flash(msg, toneOf(msg));
        router.refresh();
      } catch (e) {
        if (e && typeof e === "object" && "digest" in e) throw e;
        setError("通信に失敗しました。もう一度お試しください。");
      }
    });
  }

  return (
    <div className="adm-form">
      {INFO_FIELDS.map((f) => (
        <div key={f.key}>
          <label className="adm-label" htmlFor={`shop-info-${f.key}`}>
            {f.label}
          </label>
          <input
            id={`shop-info-${f.key}`}
            className="adm-input"
            maxLength={f.max}
            value={v[f.key]}
            onChange={(e) => setV({ ...v, [f.key]: e.target.value })}
            autoComplete="off"
            disabled={pending}
          />
        </div>
      ))}
      {error && (
        <p className="adm-msg error" role="alert">
          {error}
        </p>
      )}
      <div>
        <button type="button" className="adm-save" onClick={submit} disabled={pending}>
          {pending ? "保存中…" : "情報を直す"}
        </button>
      </div>
    </div>
  );
}
