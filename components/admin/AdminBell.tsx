"use client";
/* 管理画面の右上のベル（先方の声 ㉞ 2026-12-01）。押すと未処理の一覧（件数とその画面へのリンク）が開く。
   前は /admin へのリンクだけで、ダッシュボードにいると押しても何も変わらなかった。
   閉じる: もう一度押す・外を押す・Esc・項目を押す・ページを移る */
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useId, useRef, useState } from "react";
import type { BellItem } from "@/lib/admin-bell";

export default function AdminBell({ items, total }: { items: BellItem[]; total: number }) {
  const [open, setOpen] = useState(false);
  const pathname = usePathname();
  const [openedAt, setOpenedAt] = useState(pathname);
  const box = useRef<HTMLDivElement>(null);
  const id = useId();

  // ページを移ったら閉じる（描画の中で前の場所と比べる。effect で閉じると1回余計に描く）
  if (openedAt !== pathname) {
    setOpenedAt(pathname);
    setOpen(false);
  }

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const close = () => setOpen(false);

  return (
    <div className="adm-bell" ref={box}>
      <button
        type="button"
        className="topbar-icon"
        aria-expanded={open}
        aria-controls={id}
        aria-label={total > 0 ? `お知らせ（未処理 ${total}件）` : "お知らせ（未処理はありません）"}
        onClick={() => setOpen((v) => !v)}
      >
        🔔{total > 0 && <span className="notif-dot" />}
      </button>
      {open ? (
        <div className="adm-bell-pop" id={id} role="region" aria-label="未処理のお知らせ">
          <div className="adm-bell-head">未処理のお知らせ</div>
          {items.length === 0 ? (
            <p className="adm-bell-empty">未処理はありません</p>
          ) : (
            <ul className="adm-bell-list">
              {items.map((it) => (
                <li key={it.key}>
                  <Link href={it.href} className="adm-bell-item" onClick={close}>
                    <span className="adm-bell-icon" aria-hidden="true">
                      {it.icon}
                    </span>
                    <span className="adm-bell-label">{it.label}</span>
                    <span className="adm-bell-count">{it.count > 99 ? "99+" : it.count}件</span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
          <Link href="/admin" className="adm-bell-foot" onClick={close}>
            ダッシュボードを開く →
          </Link>
        </div>
      ) : null}
    </div>
  );
}
