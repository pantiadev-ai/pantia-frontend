"use client";
/* 注文の詳細（管理画面）の「代理配送の到着・再発送」の操作（0036）。
   ・到着を登録: 確認の窓で照合のメモ（任意・500字）を入れて確定。同じ箱で同じ荷物（追跡番号が同じ。店舗の追跡番号の無い荷物は、一緒に発送を連絡した物。0046）の発送済みの注文がまとめて到着になる（別の荷物の注文は未着のまま）。
   ・発送を完了（再発送の登録）: 確認の窓で配送会社と追跡番号を入れて確定。同じ箱の到着済みの注文をまとめて、購入者に追跡番号が届く。
   ・宛先を表示: 押すまで出さない。押すと購入者の指定先（自宅か郵便局留め）を出し、見たことが記録に残る（order.proxy_address_view）。
   窓の形は ActionButton と同じ。入力が2つあるので別の部品にした（ActionButton の op の振り分けは触らない）。 */
import { useCallback, useState, useTransition } from "react";
import { proxyArrived, proxyReship, viewProxyAddress } from "@/lib/actions/admin-proxy-reship";
import type { ActionResult } from "@/lib/action-result";
import { CARRIERS } from "@/lib/labels";
import { PROXY_NOTE_MAX, type ProxyAddress, type ProxyStage } from "@/lib/proxy-reship";
import { toneOf, useFlash } from "./Flash";
import { Modal } from "./Modal";
import { Dl } from "./parts";

type Kind = "arrived" | "reship";

export default function ProxyReshipPanel({
  orderId,
  stage,
  canOperate,
  boxNote,
  compact = false,
}: {
  orderId: string;
  stage: ProxyStage;
  /** 注文が発送済み（出品者が運営へ送った）で、まだ取引が終わっていない */
  canOperate: boolean;
  /** 同じ箱の注文の案内（まとめて登録されることを窓に出す）。無ければ空 */
  boxNote: string;
  /** 一覧の行の中: ボタンだけ（宛先の表示は詳細で） */
  compact?: boolean;
}) {
  const [open, setOpen] = useState<Kind | null>(null);
  const [note, setNote] = useState("");
  const [carrier, setCarrier] = useState("");
  const [tracking, setTracking] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  // undefined＝まだ押していない、null＝お届け先の記録が無い（取引の終わりから90日で消える）
  const [address, setAddress] = useState<ProxyAddress | null | undefined>(undefined);
  const [addrError, setAddrError] = useState<string | null>(null);
  const [loading, startAddr] = useTransition();
  const flash = useFlash();

  const close = useCallback(() => {
    setOpen(null);
    setError(null);
  }, []);

  const canArrive = canOperate && (stage === "waiting" || stage === "legacy");
  const canReship = canOperate && stage === "arrived";

  function run(fn: () => Promise<ActionResult>) {
    setError(null);
    start(async () => {
      try {
        const r = await fn();
        if (r.ok) {
          setOpen(null);
          setNote("");
          setTracking("");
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

  function submit() {
    if (open === "arrived") return run(() => proxyArrived(orderId, note));
    if (!carrier) return setError("配送会社を選んでください。");
    if (!tracking.trim()) return setError("追跡番号を入力してください。");
    run(() => proxyReship(orderId, carrier, tracking));
  }

  function showAddress() {
    setAddrError(null);
    startAddr(async () => {
      try {
        const r = await viewProxyAddress(orderId);
        if (r.ok) setAddress(r.data ?? null);
        else setAddrError(r.error);
      } catch (e) {
        if (e && typeof e === "object" && "digest" in e) throw e;
        setAddrError("通信に失敗しました。もう一度お試しください。");
      }
    });
  }

  return (
    <div>
      <div className="adm-actions">
        {canArrive && (
          <button type="button" className="action-btn approve" onClick={() => setOpen("arrived")}>
            到着を登録
          </button>
        )}
        {canReship && (
          <button type="button" className="action-btn approve" onClick={() => setOpen("reship")}>
            発送を完了
          </button>
        )}
      </div>

      {canOperate && !compact && (
        <div className="adm-form" style={{ marginTop: 12 }}>
          <div className="adm-label">購入者のお届け先</div>
          {address === undefined ? (
            <div>
              <button type="button" className="adm-save" onClick={showAddress} disabled={loading}>
                {loading ? "読み込み中…" : "宛先を表示"}
              </button>
              {addrError && (
                <p className="adm-msg error" role="alert">
                  {addrError}
                </p>
              )}
            </div>
          ) : address === null ? (
            <p className="adm-muted">お届け先の記録がありません。</p>
          ) : (
            <div style={{ overflowWrap: "anywhere" }} data-testid="proxy-address">
              <Dl
                rows={[
                  ["受け取り方", address.delivery === "post_office" ? "郵便局留め" : "自宅など"],
                  ["郵便局", address.delivery === "post_office" ? `${address.postOffice}留` : ""],
                  ["郵便番号", `〒${address.postal}`],
                  ["住所", `${address.prefecture}${address.address1}${address.address2 ? ` ${address.address2}` : ""}`],
                  ["氏名", `${address.name} 様`],
                  ["電話", address.phone],
                ]}
              />
            </div>
          )}
          <p className="adm-hint">
            表示した記録が残ります（誰がいつ見たか）。運営の名義で、この宛先へ発送してください。出品者には伝えません。
          </p>
        </div>
      )}

      {open && (
        <Modal title={open === "arrived" ? "到着を登録しますか？" : "発送を完了しますか？"} onClose={close} busy={pending}>
          {open === "arrived" ? (
            <>
              <p className="adm-pre">
                {[
                  "出品者から運営に届いた商品の到着を登録します。",
                  "注文の内容（商品・オプション）と中身を照らし合わせてから押してください。",
                  boxNote,
                ]
                  .filter(Boolean)
                  .join("\n")}
              </p>
              <label className="adm-label" htmlFor={`pr-note-${orderId}`}>
                照合のメモ（任意）
              </label>
              <textarea
                id={`pr-note-${orderId}`}
                className="adm-textarea"
                value={note}
                maxLength={PROXY_NOTE_MAX}
                onChange={(e) => setNote(e.target.value)}
                disabled={pending}
              />
              <div className="adm-hint">
                {Array.from(note).length} / {PROXY_NOTE_MAX}文字。運営の控えです（出品者・購入者には見せません）。住所・氏名・電話は書かないでください。
              </div>
            </>
          ) : (
            <>
              <p className="adm-pre">
                {[
                  "購入者の指定先へ、運営の名義で発送したことを登録します。",
                  "購入者には配送会社と追跡番号、出品者には発送が済んだことだけのお知らせが届きます。",
                  "購入者の受け取りの連絡か、発送から決まった日数で取引が完了します。",
                  boxNote,
                ]
                  .filter(Boolean)
                  .join("\n")}
              </p>
              <label className="adm-label" htmlFor={`pr-carrier-${orderId}`}>
                配送会社
              </label>
              <select
                id={`pr-carrier-${orderId}`}
                className="adm-select"
                value={carrier}
                onChange={(e) => setCarrier(e.target.value)}
                disabled={pending}
              >
                <option value="">選んでください</option>
                {CARRIERS.map((c) => (
                  <option key={c.value} value={c.value}>
                    {c.label}
                  </option>
                ))}
              </select>
              <label className="adm-label" htmlFor={`pr-tracking-${orderId}`} style={{ marginTop: 10 }}>
                追跡番号
              </label>
              <input
                id={`pr-tracking-${orderId}`}
                className="adm-input"
                value={tracking}
                maxLength={40}
                autoComplete="off"
                inputMode="text"
                onChange={(e) => setTracking(e.target.value)}
                disabled={pending}
              />
              <div className="adm-hint">英数字とハイフン4〜30字</div>
            </>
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
            <button type="button" className="adm-btn primary" onClick={submit} disabled={pending}>
              {pending ? "送信中…" : open === "arrived" ? "到着を登録する" : "発送を完了する"}
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
}
