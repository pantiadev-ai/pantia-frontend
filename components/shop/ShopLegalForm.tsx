"use client";
/* 店舗の特定商取引法の表記の、店舗が書く欄（/shop/legal）。販売業者・代表者・所在地・メールは申込みの内容を出し、ここでは直さない
   （直すときは運営へ。振込先の名義と結び付いているため）。電話番号は「請求があれば遅滞なく開示」を選べる。 */
import { useState } from "react";
import { useRouter } from "next/navigation";
import { updateShopLegal } from "@/lib/actions/shop";
import { LEGAL_FIELDS } from "@/lib/shop-labels";
import type { LegalInput } from "@/lib/shop-rules";
import { FormMessage, useAction } from "@/components/useAction";

export default function ShopLegalForm({ initial }: { initial: LegalInput }) {
  const router = useRouter();
  const { pending, error, message, run } = useAction();
  const [v, setV] = useState<LegalInput>(initial);

  function submit(e: React.FormEvent) {
    e.preventDefault();
    run(
      () => updateShopLegal(v),
      () => router.refresh(),
    );
  }

  return (
    <form className="mp-form" onSubmit={submit} noValidate>
      {LEGAL_FIELDS.map((f) => (
        <div className="mp-field" key={f.key}>
          <label className="mp-label" htmlFor={`lg-${f.key}`}>
            {f.label}
            <span className="mp-req">必須</span>
          </label>
          <textarea
            id={`lg-${f.key}`}
            className="mp-textarea"
            maxLength={500}
            value={v[f.key]}
            onChange={(e) => setV({ ...v, [f.key]: e.target.value })}
            disabled={pending}
            required
          />
          <span className="mp-hint">{Array.from(v[f.key]).length}/500字</span>
        </div>
      ))}
      <label className="mp-field" style={{ flexDirection: "row", alignItems: "flex-start", gap: 8 }}>
        <input
          type="checkbox"
          checked={v.legal_phone_public}
          onChange={(e) => setV({ ...v, legal_phone_public: e.target.checked })}
          disabled={pending}
          style={{ marginTop: 4 }}
        />
        <span className="mp-hint" style={{ color: "var(--text-main)" }}>
          電話番号を表記に出す（外すと「請求があれば遅滞なく開示します」と出ます）
        </span>
      </label>
      <FormMessage error={error} message={message} />
      <div className="mp-actions">
        <button type="submit" className="mp-btn primary" disabled={pending}>
          {pending ? "保存しています…" : "保存する"}
        </button>
      </div>
    </form>
  );
}
