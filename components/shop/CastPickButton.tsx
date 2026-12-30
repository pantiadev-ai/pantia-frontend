"use client";
/* 「キャストを選んで出品する」。押すと、キャストの一覧の窓が開き、選ぶとそのキャストの出品の画面へ移る。
   1人だけならその場で移り、1人も居なければキャストの登録へ。 */
import { useState } from "react";
import Link from "next/link";
import { CastIcon } from "./CastSwitch";

type Props = { label: string; title: string; className: string; casts: readonly { id: string; name: string; icon: string | null; href: string }[] };

export default function CastPickButton({ label, title, className, casts }: Props) {
  const [open, setOpen] = useState(false);
  // 登録があっても選べる人が居ない（停止中だけなど）ときも、キャストの画面で状態が分かる
  if (casts.length === 0) {
    return (
      <Link href="/shop" className={className}>
        キャストの画面へ
      </Link>
    );
  }
  if (casts.length === 1) {
    return (
      <Link href={casts[0]!.href} className={className}>
        {label}
      </Link>
    );
  }
  return (
    <>
      <button type="button" className={className} onClick={() => setOpen(true)}>
        {label}
      </button>
      {open && (
        <div className="pt-modal-back" role="presentation" onClick={() => setOpen(false)} onKeyDown={(e) => e.key === "Escape" && setOpen(false)}>
          <div className="pt-modal" role="dialog" aria-modal="true" aria-label={title} onClick={(e) => e.stopPropagation()}>
            <h2>{title}</h2>
            <div className="cast-pick-list">
              {casts.map((c, i) => (
                <Link key={c.id} href={c.href} className="cast-pick-item" autoFocus={i === 0}>
                  <CastIcon name={c.name} icon={c.icon} />
                  <span>{c.name}</span>
                </Link>
              ))}
            </div>
            <div className="pt-modal-actions">
              <button type="button" className="pt-btn" onClick={() => setOpen(false)}>
                やめる
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
