"use client";
/* キャストの切り替え（すべて／キャストのアイコンと名前）。店舗の画面で同じ物を使う（出品・つぶやく・注文・売上・メッセージ）。
   href があればリンク（URL の ?cast=）、無ければボタン（onPick。会話の一覧）。
   スマホは横に送る1段。今の札が隠れないよう、開いたときにその札まで送る。人数が多いときは一覧から選ぶ欄も出す。 */
import { useEffect, useRef } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import "./shop.css";

export type CastSwitchItem = {
  /** ""（すべて）・own（店舗）・キャストの id */
  key: string;
  name: string;
  icon: string | null;
  href?: string;
  /** 未読などの数（0 は出さない） */
  badge?: number;
};

type Props = { items: readonly CastSwitchItem[]; active: string; onPick?: (key: string) => void; many?: number };

/** この数を超えたら、一覧から選ぶ欄も出す（幅のせまい会話の一覧は many で小さくする） */
const MANY = 8;

export default function CastSwitch({ items, active, onPick, many = MANY }: Props) {
  const router = useRouter();
  const strip = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const box = strip.current;
    const on = box?.querySelector<HTMLElement>('[data-on="1"]');
    // scrollIntoView はページごと動くので、この段だけを送る
    if (box && on) box.scrollLeft = on.offsetLeft - box.offsetLeft - 12;
  }, [active]);

  function pick(key: string) {
    if (onPick) return onPick(key);
    const href = items.find((i) => i.key === key)?.href;
    if (href) router.push(href);
  }

  return (
    <div className="cast-sw" role="group" aria-label="キャストで絞る">
      {items.length > many && (
        <select className="cast-sw-select" aria-label="キャストを一覧から選ぶ" value={active} onChange={(e) => pick(e.target.value)}>
          {items.map((i) => (
            <option key={i.key} value={i.key}>
              {i.key === "" ? "すべてのキャスト" : i.name}
            </option>
          ))}
        </select>
      )}
      <div className="cast-sw-strip" ref={strip}>
        {items.map((i) => {
          const on = i.key === active;
          const cls = `cast-chip${on ? " on" : ""}`;
          const inner = (
            <>
              {i.key !== "" && <CastIcon name={i.name} icon={i.icon} own={i.key === "own"} />}
              <span className="cast-chip-name">{i.name}</span>
              {i.badge ? <span className="cast-chip-badge">{i.badge > 99 ? "99+" : i.badge}</span> : null}
            </>
          );
          return i.href ? (
            <Link key={i.key} href={i.href} className={cls} data-on={on ? "1" : undefined} aria-current={on ? "true" : undefined} scroll={false}>
              {inner}
            </Link>
          ) : (
            <button key={i.key} type="button" className={cls} data-on={on ? "1" : undefined} aria-pressed={on} onClick={() => pick(i.key)}>
              {inner}
            </button>
          );
        })}
      </div>
    </div>
  );
}

/** 丸いアイコン（写真が無ければ名前の1文字） */
export function CastIcon({ name, icon, own = false }: { name: string; icon: string | null; own?: boolean }) {
  return (
    <span className="cast-icon" aria-hidden="true">
      {icon ? <img src={icon} alt="" loading="lazy" /> : own ? "🏪" : (Array.from(name.trim())[0] ?? "♡")}
    </span>
  );
}
