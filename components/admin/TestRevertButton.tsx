"use client";
/* 注文管理の「テスト取引として戻す」（0029）。押すと確かめの窓で何が起きるかを見せ、確定で DB の関数を1回呼ぶ。
   窓の形は ActionButton と同じ。何が起きるかを箇条書きで見せたいので別の部品にした（ActionButton の op の振り分けは触らない）。 */
import { useCallback, useState, useTransition } from "react";
import { revertTestOrder } from "@/lib/actions/admin-test-revert";
import { excerpt, orderNo } from "@/lib/format";
import { toneOf, useFlash } from "./Flash";
import { Modal } from "./Modal";

export default function TestRevertButton({
  orderId,
  no,
  title,
  reverted,
}: {
  orderId: string;
  no: number;
  /** 商品名（窓に出す） */
  title: string;
  /** もう戻した注文（ボタンの代わりに札を出す） */
  reverted: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const flash = useFlash();

  const close = useCallback(() => {
    setOpen(false);
    setError(null);
  }, []);

  if (reverted) return <span className="adm-muted">テスト取引として戻し済み</span>;

  function submit() {
    setError(null);
    start(async () => {
      try {
        const r = await revertTestOrder(orderId);
        if (r.ok) {
          setOpen(false);
          const msg = r.message ?? "テスト取引として戻しました。";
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

  const body = [
    `注文 ${orderNo(no)}（${excerpt(title, 24)}）を、テストで買った注文として元に戻します。`,
    "・注文を取り消します（返金の手続きはしません。返金待ちの印も外します）",
    "・売上と販売数を戻します（取引完了の注文は、出品者の売上の残高から受け取り額を引きます）",
    "・商品を公開に戻します（運営の非表示・削除済みの商品はそのままです）",
    "・購入者・出品者へのお知らせとメールは送りません",
  ].join("\n");

  return (
    <>
      <button type="button" className="action-btn warn" onClick={() => setOpen(true)}>
        テスト取引として戻す
      </button>
      {open && (
        <Modal title="テスト取引として戻しますか？" onClose={close} busy={pending}>
          <p className="adm-pre">{body}</p>
          <p>
            <strong>本番の取引には使わないでください。</strong>運営がテストで買った注文だけに使います。
          </p>
          {error && (
            <p className="adm-msg error" role="alert">
              {error}
            </p>
          )}
          <div className="adm-modal-actions">
            <button type="button" className="adm-btn" onClick={close} disabled={pending}>
              やめる
            </button>
            <button type="button" className="adm-btn danger" onClick={submit} disabled={pending}>
              {pending ? "送信中…" : "テスト取引として戻す"}
            </button>
          </div>
        </Modal>
      )}
    </>
  );
}
