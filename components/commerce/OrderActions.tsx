"use client";
/* 注文の詳細の操作。出品者: 発送の準備・発送の連絡・取り消し／購入者: 受け取り・レビュー。
   出せるかどうかは画面が決めるが、本当の確認は DB の関数（状態・当事者）がする */
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { FormMessage, useAction } from "@/components/useAction";
import { startThread, startThreadAs } from "@/lib/actions/chat";
import { completeOrder, deliverMediaOrder, postReview, prepareOrder, sellerCancelOrder, shipOrder } from "@/lib/actions/orders";
import { shipCarrierChoices } from "@/lib/labels";
import { CANCEL_MONEY_UNREAD, cancelShownText, type CancelShown } from "@/lib/shipping";

/** defaultCarrier: 購入者が選んだ配送方法の配送会社（郵便局留めなら日本郵便）。最初から選んでおく（店舗のキャストの注文では、これがあれば配送会社の欄を出さない） */
export function SellerActions({
  orderId,
  media,
  status,
  defaultCarrier,
  shopCast = false,
  boxOthers = 0,
  cancelNote = null,
  cancelBlocked = null,
  cancelShown = null,
}: {
  orderId: string;
  /** 画像・動画の注文（発送の代わりに、メッセージで送ったことを連絡する。0042） */
  media: boolean;
  status: string;
  defaultCarrier?: string;
  /** 店舗が自分の店のキャストの注文を扱っている（追跡番号は店舗が管理し、画面では入れない。0046） */
  shopCast?: boolean;
  /** 同じ箱でまだ発送していない、ほかの注文の数（0030。1つの箱で送り、送料は1回） */
  boxOthers?: number;
  /** 取り消すと箱の料金（送料・代理配送料）が同じ箱の注文へ移るときの一言（0032。移る額と実際の返金の額）。移らなければ null */
  cancelNote?: string | null;
  /** 取り消しの確認に要る額（同じ箱の注文の入金額）を読めなかったときの一言。あれば取り消しを止める（誤った額を見せない） */
  cancelBlocked?: string | null;
  /** 確認で見せた額（取り消しの関数に渡し、DB が実際に動く額と照らす。4回目の再点検 P1）。止めたときは null */
  cancelShown?: CancelShown | null;
}) {
  const router = useRouter();
  const { pending, error, message, run, setError } = useAction();
  const [carrier, setCarrier] = useState<string>(defaultCarrier ?? "");
  const [tracking, setTracking] = useState("");
  const [cancelOpen, setCancelOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [wholeBox, setWholeBox] = useState(true);
  // DB が「動く額が変わった」と返した今の額。あれば確認の文はこの額で出し、次に押したときはこの額で照らす
  const [changed, setChanged] = useState<CancelShown | null>(null);
  const note = changed ? cancelShownText(changed) : cancelNote;
  const shown = changed ?? cancelShown;
  const together = boxOthers > 0 && wholeBox;
  const refresh = () => router.refresh();

  function ship(e: FormEvent) {
    e.preventDefault();
    if (!carrier) return setError("配送会社を選んでください。");
    if (!shopCast && !tracking.trim()) return setError("追跡番号を入れてください。");
    if (!window.confirm("発送の連絡をします。購入者にお知らせが届きます。よろしいですか？")) return;
    run(() => shipOrder(orderId, carrier, shopCast ? "" : tracking, together), refresh);
  }

  function deliver() {
    if (!window.confirm("画像・動画を送ったことを連絡します。先にメッセージで送りましたか？ 購入者にお知らせが届き、元に戻せません。")) return;
    run(() => deliverMediaOrder(orderId), refresh);
  }

  function cancel(e: FormEvent) {
    e.preventDefault();
    if (cancelBlocked || !shown) return setError(cancelBlocked ?? CANCEL_MONEY_UNREAD);
    if (!reason.trim()) return setError("取り消す理由を書いてください。");
    const refund = note ? `この注文を取り消します。${note}。` : "この注文を取り消して、購入者に全額を返金します。";
    if (!window.confirm(`${refund}元に戻せません。よろしいですか？`)) return;
    run(async () => {
      const r = await sellerCancelOrder(orderId, reason.trim(), shown);
      if (!r.ok && "changed" in r) {
        setChanged(r.changed);
        refresh();
      }
      return r;
    }, refresh);
  }

  return (
    <div className="card">
      <h2 className="section-title">出品者の手続き</h2>
      <FormMessage error={error} message={message} />
      {(status === "paid" || status === "preparing") && (
        <>
{media ? (
            <div className="stack" data-testid="media-deliver">
              <p className="sub">支払いが済みました。取引のメッセージで画像・動画を送ったあとに、下のボタンを押してください。</p>
              <p className="hint">押すと、購入者に「画像・動画が送られました」と届きます。購入者が受け取りを連絡すると、売上が入ります。</p>
              <button type="button" className="btn primary" disabled={pending} onClick={deliver}>
                画像・動画を送ったことを連絡する
              </button>
            </div>
          ) : (
            <>            {/* ①→② の順に進める（先方の声 ㉚ 2026-12-01）。①の前は②を押せない。DB は paid からの発送も受け付けるが、画面では順番を守らせる */}
            <p className="sub">支払いが済みました。次の順に進めてください。</p>
            {boxOthers > 0 && (
              <label className="check">
                <input type="checkbox" checked={wholeBox} onChange={(e) => setWholeBox(e.target.checked)} />
                <span>同じ箱の注文（ほか{boxOthers}件）もまとめて進める（1つの箱で送り、発送の連絡も1回）</span>
              </label>
            )}
            <ol className="ship-steps">
              <li className={`ship-step${status === "paid" ? " current" : " done"}`} data-testid="ship-step-1">
                <div className="ship-step-head">
                  <span className="ship-step-num" aria-hidden="true">
                    {status === "paid" ? "1" : "✓"}
                  </span>
                  <span className="ship-step-title">発送の準備を始める</span>
                </div>
                {status === "paid" ? (
                  <div className="stack">
                    <p className="hint">
                      押すと、購入者に「発送の準備に入りました」と届きます。まだ発送したことにはならないので、先に押して大丈夫です。
                    </p>
                    <button type="button" className="btn primary" disabled={pending} onClick={() => run(() => prepareOrder(orderId, together), refresh)}>
                      発送の準備を始める
                    </button>
                  </div>
                ) : (
                  <p className="hint">済み（購入者に、発送の準備に入ったことを知らせました）</p>
                )}
              </li>
              <li className={`ship-step${status === "preparing" ? " current" : " waiting"}`} data-testid="ship-step-2">
                <div className="ship-step-head">
                  <span className="ship-step-num" aria-hidden="true">
                    2
                  </span>
                  <span className="ship-step-title">商品を発送したら「発送を連絡する」</span>
                </div>
                <p className="hint">
                  {shopCast
                    ? "配送会社に商品を出したあとに押してください。購入者に「商品が発送されました」と届きます。"
                    : "配送会社に商品を出したあと、配送会社と追跡番号を入れて押してください。購入者に「商品が発送されました」と届きます。"}
                </p>
                {shopCast && (
                  <p className="ship-step-wait" data-testid="shop-ship-note">
                    追跡番号等は店舗様での管理をお願いします。
                    <br />
                    購入者側から届いていないと連絡があった場合に、売上をお渡しできなくなってしまうため、エビデンス（送る前の商品写真・伝票・追跡番号等）を保存しておいてください。
                  </p>
                )}
                {status === "paid" ? <p className="ship-step-wait">先に ① の「発送の準備を始める」を押してください。</p> : null}
                <form className="stack" onSubmit={ship} noValidate>
                  <fieldset className="ship-fieldset" disabled={status === "paid"}>
                    {(!shopCast || !defaultCarrier) && (
                      <div className="grid-2">
                        <div className="field">
                          <label htmlFor="ship-carrier">
                            配送会社<span className="req">必須</span>
                          </label>
                          <select id="ship-carrier" value={carrier} onChange={(e) => setCarrier(e.target.value)}>
                            <option value="">選んでください</option>
                            {shipCarrierChoices(defaultCarrier).map((c) => (
                              <option key={c.value} value={c.value}>
                                {c.label}
                              </option>
                            ))}
                          </select>
                        </div>
                        {!shopCast && (
                          <div className="field">
                            <label htmlFor="ship-tracking">
                              追跡番号<span className="req">必須</span>
                            </label>
                            <input
                              id="ship-tracking"
                              type="text"
                              inputMode="text"
                              autoComplete="off"
                              maxLength={40}
                              value={tracking}
                              onChange={(e) => setTracking(e.target.value)}
                            />
                            <p className="hint">英数字とハイフン（4〜30文字）。</p>
                          </div>
                        )}
                      </div>
                    )}
                    <button type="submit" className="btn primary" disabled={pending}>
                      発送を連絡する
                    </button>
                  </fieldset>
                </form>
              </li>
            </ol>  </>
          )}
          <hr className="divider" />
          {cancelOpen ? (
            <form className="stack" onSubmit={cancel} noValidate>
              <div className="field">
                <label htmlFor="cancel-reason">
                  取り消す理由<span className="req">必須</span>
                </label>
                <textarea id="cancel-reason" rows={3} maxLength={200} value={reason} onChange={(e) => setReason(e.target.value)} />
                {cancelBlocked && (
                  <p className="pt-msg error" role="alert" data-testid="cancel-blocked">
                    {cancelBlocked}
                  </p>
                )}
                <p className="hint">
                  購入者に見えます（200文字まで）。
                  <span data-testid="cancel-note">
                    {note ? `取り消すと、${note}。商品は非公開に戻ります。` : "取り消すと全額を返金し、商品は非公開に戻ります。"}
                  </span>
                </p>
              </div>
              <div className="row wrap">
                <button type="submit" className="btn danger" disabled={pending || !!cancelBlocked}>
                  取り消して返金する
                </button>
                <button type="button" className="btn" disabled={pending} onClick={() => setCancelOpen(false)}>
                  やめる
                </button>
              </div>
            </form>
          ) : (
            <button type="button" className="link-btn" onClick={() => setCancelOpen(true)}>
              この注文を取り消す{media ? "" : "（在庫切れなど）"}
            </button>
          )}
        </>
      )}
    </div>
  );
}

export function BuyerReceive({ orderId, media = false, autoCompleteNote }: { orderId: string; media?: boolean; autoCompleteNote: string }) {
  const router = useRouter();
  const { pending, error, message, run } = useAction();
  return (
    <div className="card">
      <h2 className="section-title">受け取りの手続き</h2>
      <p className="sub">{media ? "メッセージで届いた画像・動画を確かめたら、" : "商品が届いて中身を確かめたら、"}受け取りを連絡してください。出品者に売上が入ります。</p>
      <p className="hint">{autoCompleteNote}</p>
      <FormMessage error={error} message={message} />
      <button
        type="button"
        className="btn primary"
        disabled={pending}
        onClick={() => {
          if (!window.confirm("受け取りを連絡して、取引を完了します。よろしいですか？")) return;
          run(() => completeOrder(orderId), () => router.refresh());
        }}
      >
        受け取りました
      </button>
    </div>
  );
}

export function ReviewForm({ orderId }: { orderId: string }) {
  const router = useRouter();
  const { pending, error, message, run, setError } = useAction();
  const [rating, setRating] = useState(0);
  const [body, setBody] = useState("");

  function submit(e: FormEvent) {
    e.preventDefault();
    if (rating < 1) return setError("星の数を選んでください。");
    run(() => postReview(orderId, rating, body.trim()), () => router.refresh());
  }

  return (
    <form className="card" onSubmit={submit} noValidate>
      <h2 className="section-title">レビューを書く</h2>
      <div className="field">
        <span id="rv-rating">評価</span>
        <div className="row" role="radiogroup" aria-labelledby="rv-rating">
          {[1, 2, 3, 4, 5].map((n) => (
            <button
              key={n}
              type="button"
              role="radio"
              aria-checked={rating === n}
              aria-label={`星${n}つ`}
              className={`btn small${rating >= n ? " primary" : ""}`}
              onClick={() => setRating(n)}
            >
              ★
            </button>
          ))}
        </div>
      </div>
      <div className="field">
        <label htmlFor="rv-body">感想（任意・500文字まで）</label>
        <textarea id="rv-body" rows={4} maxLength={500} value={body} onChange={(e) => setBody(e.target.value)} />
        <p className="hint">出品者のページなどに表示されます。送ったあとは直せません。</p>
      </div>
      <FormMessage error={error} message={message} />
      <button type="submit" className="btn primary" disabled={pending}>
        レビューを送る
      </button>
    </form>
  );
}

/** 相手との会話を開く。asCast を渡すと、店舗が店のキャラとして購入者との会話を開く（DB の shop_open_thread） */
export function ContactButton({ otherUserId, label, asCast }: { otherUserId: string; label: string; asCast?: string }) {
  const { pending, error, run } = useAction();
  return (
    <>
      <button
        type="button"
        className="btn small"
        disabled={pending}
        onClick={() => run(() => (asCast ? startThreadAs(asCast, otherUserId) : startThread(otherUserId)))}
      >
        {label}
      </button>
      <FormMessage error={error} />
    </>
  );
}
