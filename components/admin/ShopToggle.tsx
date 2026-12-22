"use client";
/* 出品者の「店舗」の印を付ける・外す（0034。ユーザーの詳細の「販売手数料」の欄）。
   押すと確認の窓に、替わる前と後の率を出す。印を替えるのは管理者だけ（DB の admin_set_shop が記録を残す）。
   確認の窓に出した「替わる前の率」と「替わったあとの率」を一緒に送る。窓を開いたあとでほかの管理者がどちらかの率を変えていたら、
   DB が断る（PR #43 の再点検 3・4回目の点検）。
   ActionButton と同じ形だが、ほかの作業と同じファイルを触らないよう、部品を分けた。 */
import { useCallback, useState, useTransition } from "react";
import { setShop } from "@/lib/actions/admin";
import { feePercentLabel } from "@/lib/fee-rate";
import { toneOf, useFlash } from "./Flash";
import { Modal } from "./Modal";

export default function ShopToggle({
  userId,
  userName,
  isShop,
  shopRate,
  baseRate,
}: {
  userId: string;
  /** 確認の窓に出す名前（「〇〇さん」の形） */
  userName: string;
  isShop: boolean;
  /** 店舗の率（0.1 のような小数。site_settings.shop_fee_rate） */
  shopRate: number;
  /** 個人の率（0.15 のような小数。site_settings.fee_rate） */
  baseRate: number;
}) {
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const flash = useFlash();
  const next = !isShop;

  const close = useCallback(() => {
    setOpen(false);
    setError(null);
  }, []);

  function submit() {
    setError(null);
    start(async () => {
      try {
        const r = await setShop(userId, next, fromRate, toRate);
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

  // 替わる前と後の率（確認の窓に出し、そのまま送る）
  const fromRate = isShop ? shopRate : baseRate;
  const toRate = isShop ? baseRate : shopRate;
  const from = feePercentLabel(fromRate);
  const to = feePercentLabel(toRate);
  // 文は iPhone mini の窓（約22字）でも語の途中で割れないよう、行を短く分ける（e2e 90 と同じ考え）
  const body = [
    `販売手数料が ${from} から ${to} になります。`,
    "これからの注文から替わります。",
    "前の注文の手数料はそのままです。",
    "アクティビティログに残ります。",
  ].join("\n");

  return (
    <>
      <button type="button" className={`action-btn ${next ? "approve" : ""}`.trim()} onClick={() => setOpen(true)}>
        {next ? "店舗にする" : "店舗の印を外す"}
      </button>
      {open && (
        <Modal title={next ? `${userName}を店舗にする` : `${userName}の店舗の印を外す`} onClose={close} busy={pending}>
          <p className="adm-pre">{body}</p>
          {error && (
            <p className="adm-msg error" role="alert">
              {error}
            </p>
          )}
          <div className="adm-modal-actions">
            <button type="button" className="adm-btn" onClick={close} disabled={pending}>
              やめる
            </button>
            <button type="button" className="adm-btn primary" onClick={submit} disabled={pending}>
              {pending ? "送信中…" : next ? "店舗にする" : "外す"}
            </button>
          </div>
        </Modal>
      )}
    </>
  );
}
