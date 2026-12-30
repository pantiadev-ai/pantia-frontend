"use client";
/* 「おすすめ」（/admin/recommendations）の「おすすめにする」「外す」。先方の依頼 2026-12-30「順位の手動操作とは機能を別にしたい」。
   押すと確認の窓 → 実行 → 右下に知らせ。種類・相手は server action（zod）と DB（admin_recommend）でも確かめる */
import { recommend, unrecommend } from "@/lib/actions/admin";
import { Modal } from "./Modal";
import { ConfirmFooter, useConfirmRun, type RankKind } from "./RankingPin";

export function RecommendButton({ kind, targetId, name, on }: { kind: RankKind; targetId: string; name: string; on: boolean }) {
  const c = useConfirmRun();
  const label = on ? "外す" : "おすすめにする";
  return (
    <>
      <button type="button" className={`action-btn ${on ? "reject" : "approve"}`} onClick={() => c.setOpen(true)}>
        {label}
      </button>
      {c.open && (
        <Modal title={on ? "おすすめから外しますか？" : "おすすめにしますか？"} onClose={c.close} busy={c.pending}>
          <p className="adm-pre">
            {on
              ? `「${name}」の「おすすめ」の札を外します。ランキングの順位は変わりません。`
              : `「${name}」がランキングに出ているとき、「おすすめ」の札を付けます。ランキングの順位は変わりません。`}
          </p>
          {c.error && (
            <p className="adm-msg error" role="alert">
              {c.error}
            </p>
          )}
          <ConfirmFooter
            pending={c.pending}
            onCancel={c.close}
            onConfirm={() => c.run(() => (on ? unrecommend(kind, targetId) : recommend(kind, targetId)))}
            label={label}
          />
        </Modal>
      )}
    </>
  );
}
