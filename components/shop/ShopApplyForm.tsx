"use client";
/* 店舗プランの申込み（/shop）。入れた物は運営が審査し、承認すると店舗の管理が使える（0037 の shop_apply）。
   入力の確かめは lib/shop-rules.ts の ShopApplySchema と同じ（サーバーの action と DB でも確かめ直す）。 */
import { useState } from "react";
import { useRouter } from "next/navigation";
import { applyShop } from "@/lib/actions/shop";
import { FormMessage, useAction } from "@/components/useAction";

export type ShopApplyInitial = {
  name: string;
  repName: string;
  address: string;
  phone: string;
  email: string;
  payeeName: string;
};

const FIELDS = [
  { key: "name", label: "店舗名（屋号・法人名）", max: 60, hint: "特定商取引法の表記に「販売業者」として出ます。", type: "text", auto: "organization" },
  { key: "repName", label: "代表者名", max: 40, hint: "特定商取引法の表記に出ます。", type: "text", auto: "name" },
  { key: "address", label: "所在地", max: 200, hint: "特定商取引法の表記に出ます。", type: "text", auto: "street-address" },
  { key: "phone", label: "電話番号", max: 13, hint: "ハイフンは無くてもかまいません。表記に出すかは承認のあとに選べます。", type: "tel", auto: "tel" },
  { key: "email", label: "連絡先のメールアドレス", max: 254, hint: "キャラ宛てのお知らせもここへ届きます。表記にも出ます。", type: "email", auto: "email" },
  { key: "payeeName", label: "振込先の名義", max: 60, hint: "原則、申し込んだ法人の名義か代表者の名義です。売上はこの名義の口座へまとめて振り込みます。", type: "text", auto: "off" },
] as const;

export default function ShopApplyForm({ initial, again }: { initial: ShopApplyInitial; again: boolean }) {
  const router = useRouter();
  const { pending, error, message, run } = useAction();
  const [v, setV] = useState<ShopApplyInitial>(initial);
  const [agree, setAgree] = useState(false);

  function submit(e: React.FormEvent) {
    e.preventDefault();
    run(
      () => applyShop({ ...v, agree }),
      () => router.refresh(),
    );
  }

  return (
    <form className="mp-form" onSubmit={submit} noValidate>
      {FIELDS.map((f) => (
        <div className="mp-field" key={f.key}>
          <label className="mp-label" htmlFor={`sa-${f.key}`}>
            {f.label}
            <span className="mp-req">必須</span>
          </label>
          <input
            id={`sa-${f.key}`}
            className="mp-input"
            type={f.type}
            maxLength={f.max}
            value={v[f.key]}
            onChange={(e) => setV({ ...v, [f.key]: e.target.value })}
            autoComplete={f.auto}
            disabled={pending}
            required
          />
          <span className="mp-hint">{f.hint}</span>
        </div>
      ))}
      <label className="mp-field" style={{ flexDirection: "row", alignItems: "flex-start", gap: 8 }}>
        <input type="checkbox" checked={agree} onChange={(e) => setAgree(e.target.checked)} disabled={pending} style={{ marginTop: 4 }} />
        <span className="mp-hint" style={{ color: "var(--text-main)" }}>
          店舗の情報を特定商取引法の表記に出すことに同意します。キャラ（キャスト）を登録する前に、18歳以上であることと本人であることを店舗が確かめ、その記録を残すことを約束します。
        </span>
      </label>
      <FormMessage error={error} message={message} />
      <div className="mp-actions">
        <button type="submit" className="mp-btn primary" disabled={pending}>
          {pending ? "送信しています…" : again ? "もう一度申し込む" : "店舗プランに申し込む"}
        </button>
      </div>
    </form>
  );
}
