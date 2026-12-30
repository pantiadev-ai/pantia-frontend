"use client";
/* 週間ランキングの固定（/admin/ranking）の「固定する」「外す」。先方の声 ㉝ 2026-12-01。
   押すと確認の窓 → 実行 → 右下に知らせ。順位・種類・相手は server action（zod）と DB（admin_pin_ranking）でも確かめる */
import { useCallback, useState, useTransition } from "react";
import { pinRanking, unpinRanking } from "@/lib/actions/admin";
import type { ActionResult } from "@/lib/action-result";
import { toneOf, useFlash } from "./Flash";
import { Modal } from "./Modal";

export type RankKind = "sellers" | "listings";

const SLOTS = Array.from({ length: 10 }, (_, i) => i + 1);

/** 確認の窓を開いて、action を1回だけ走らせる（おすすめのボタン Recommend.tsx でも使う） */
export function useConfirmRun() {
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const flash = useFlash();
  const close = useCallback(() => {
    setOpen(false);
    setError(null);
  }, []);
  function run(fn: () => Promise<ActionResult>) {
    setError(null);
    start(async () => {
      try {
        const r = await fn();
        if (r.ok) {
          setOpen(false);
          const msg = r.message ?? "済みました。";
          flash(msg, toneOf(msg));
        } else {
          setError(r.error);
        }
      } catch (e) {
        if (e && typeof e === "object" && "digest" in e) throw e;
        setError("通信に失敗しました。もう一度お試しください。");
      }
    });
  }
  return { open, setOpen, close, error, pending, run };
}

export function ConfirmFooter({ pending, onCancel, onConfirm, label }: { pending: boolean; onCancel: () => void; onConfirm: () => void; label: string }) {
  return (
    <div className="adm-modal-actions">
      <button type="button" className="adm-btn" onClick={onCancel} disabled={pending}>
        やめる
      </button>
      <button type="button" className="adm-btn primary" onClick={onConfirm} disabled={pending}>
        {pending ? "送信中…" : label}
      </button>
    </div>
  );
}

/** 順位を選んで「固定する」。initial は最初に選んでおく順位（空いている一番上） */
export function RankingPinForm({ kind, targetId, name, initial }: { kind: RankKind; targetId: string; name: string; initial: number }) {
  const [position, setPosition] = useState(initial);
  const c = useConfirmRun();
  return (
    <div className="adm-rank-pin">
      <select
        className="adm-select adm-rank-select"
        aria-label={`「${name}」を固定する順位`}
        value={position}
        onChange={(e) => setPosition(Number(e.target.value))}
      >
        {SLOTS.map((n) => (
          <option key={n} value={n}>
            {n}位
          </option>
        ))}
      </select>
      <button type="button" className="action-btn approve" onClick={() => c.setOpen(true)}>
        固定する
      </button>
      {c.open && (
        <Modal title="順位を固定しますか？" onClose={c.close} busy={c.pending}>
          <p className="adm-pre">
            {`「${name}」を週間ランキングの${position}位に固定します。\n${position}位に固定していた相手は外れます。別の順位に固定していたなら、${position}位へ移します。\n公開の画面には、固定したことは出ません（「おすすめ」の札も付きません）。`}
          </p>
          {c.error && (
            <p className="adm-msg error" role="alert">
              {c.error}
            </p>
          )}
          <ConfirmFooter pending={c.pending} onCancel={c.close} onConfirm={() => c.run(() => pinRanking(kind, position, targetId))} label="固定する" />
        </Modal>
      )}
    </div>
  );
}

/** 固定を外す（その順位は自動の集計で埋まる） */
export function RankingUnpinButton({ kind, position, name }: { kind: RankKind; position: number; name: string }) {
  const c = useConfirmRun();
  return (
    <>
      <button type="button" className="action-btn reject" onClick={() => c.setOpen(true)}>
        外す
      </button>
      {c.open && (
        <Modal title="固定を外しますか？" onClose={c.close} busy={c.pending}>
          <p className="adm-pre">{`${position}位の「${name}」の固定を外します。${position}位は、自動の集計（この1週間の注文・お気に入り）で埋まります。`}</p>
          {c.error && (
            <p className="adm-msg error" role="alert">
              {c.error}
            </p>
          )}
          <ConfirmFooter pending={c.pending} onCancel={c.close} onConfirm={() => c.run(() => unpinRanking(kind, position))} label="外す" />
        </Modal>
      )}
    </>
  );
}
