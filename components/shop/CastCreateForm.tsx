"use client";
/* キャラ（キャスト）を登録する（/shop）。登録の前に、店舗が「18歳以上・本人」を確かめたことを必ず確認してもらう。
   確かめた日・方法・メモは記録に残る（0037 の shop_casts・監査ログ kyc.shop_confirm）。パンティアは個別に確かめない。
   登録できたら、そのキャラの管理（/shop/casts/<id>）へ移る。 */
import { useState } from "react";
import { useRouter } from "next/navigation";
import { createCast } from "@/lib/actions/shop";
import { CHECK_METHODS, type CheckMethod } from "@/lib/shop-labels";
import { FormMessage, useAction } from "@/components/useAction";

export default function CastCreateForm({ today, full }: { today: string; full: boolean }) {
  const router = useRouter();
  const { pending, error, run, setError } = useAction();
  const [nickname, setNickname] = useState("");
  const [age, setAge] = useState("");
  const [checkedOn, setCheckedOn] = useState(today);
  const [method, setMethod] = useState<CheckMethod | "">("");
  const [note, setNote] = useState("");
  const [confirmed, setConfirmed] = useState(false);

  function submit(e: React.FormEvent) {
    e.preventDefault();
    const n = Number(age.trim());
    if (!Number.isInteger(n) || n < 18 || n > 99) {
      setError("年齢は18〜99で入力してください。");
      return;
    }
    if (method === "") {
      setError("確認の方法を選んでください。");
      return;
    }
    run(
      () => createCast({ nickname, age: n, checkedOn, method, note, confirmed }),
      (d) => {
        if (d?.id) router.push(`/shop/casts/${d.id}`);
        else router.refresh();
      },
    );
  }

  const busy = pending || full;

  return (
    <form className="mp-form" onSubmit={submit} noValidate>
      <div className="mp-row">
        <div className="mp-field">
          <label className="mp-label" htmlFor="cc-nickname">
            キャラの名前<span className="mp-req">必須</span>
          </label>
          <input
            id="cc-nickname"
            className="mp-input"
            maxLength={20}
            value={nickname}
            onChange={(e) => setNickname(e.target.value)}
            autoComplete="off"
            disabled={busy}
            required
          />
          <span className="mp-hint">20字まで。サイトに出ます。本名は入れないでください。</span>
        </div>
        <div className="mp-field">
          <label className="mp-label" htmlFor="cc-age">
            年齢<span className="mp-req">必須</span>
          </label>
          <input
            id="cc-age"
            className="mp-input"
            inputMode="numeric"
            maxLength={2}
            value={age}
            onChange={(e) => setAge(e.target.value)}
            placeholder="例: 24"
            autoComplete="off"
            disabled={busy}
            required
          />
          <span className="mp-hint">18〜99。</span>
        </div>
      </div>

      <div className="settings-section" style={{ marginTop: 4 }}>
        <div className="settings-title">
          <span className="icon-pill">🪪</span> 年齢と本人の確認（店舗が行います）
        </div>
        <div className="mp-form">
          <div className="mp-row">
            <div className="mp-field">
              <label className="mp-label" htmlFor="cc-checked">
                確認した日<span className="mp-req">必須</span>
              </label>
              <input
                id="cc-checked"
                className="mp-input"
                type="date"
                max={today}
                value={checkedOn}
                onChange={(e) => setCheckedOn(e.target.value)}
                disabled={busy}
                required
              />
            </div>
            <div className="mp-field">
              <label className="mp-label" htmlFor="cc-method">
                確認の方法<span className="mp-req">必須</span>
              </label>
              <select id="cc-method" className="mp-select" value={method} onChange={(e) => setMethod(e.target.value as CheckMethod | "")} disabled={busy}>
                <option value="">選んでください</option>
                {CHECK_METHODS.map((m) => (
                  <option key={m.value} value={m.value}>
                    {m.label}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <div className="mp-field">
            <label className="mp-label" htmlFor="cc-note">
              確認のメモ{method === "other" ? <span className="mp-req">必須</span> : "（任意）"}
            </label>
            <textarea id="cc-note" className="mp-textarea" maxLength={200} value={note} onChange={(e) => setNote(e.target.value)} disabled={busy} />
            <span className="mp-hint">
              {Array.from(note).length}/200字。確かめた書類の種類などを書きます（書類の番号・本名・住所は書かないでください）。サイトには出ません。
            </span>
          </div>
          <label className="mp-field" style={{ flexDirection: "row", alignItems: "flex-start", gap: 8 }}>
            <input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} disabled={busy} style={{ marginTop: 4 }} />
            <span className="mp-hint" style={{ color: "var(--text-main)" }}>
              このキャストが18歳以上であることと本人であることを、登録の前に店舗が身分証などで確かめました。
            </span>
          </label>
        </div>
      </div>

      <FormMessage error={error} />
      <div className="mp-actions">
        <button type="submit" className="mp-btn primary" disabled={busy}>
          {pending ? "登録しています…" : "キャラを登録する"}
        </button>
      </div>
    </form>
  );
}
