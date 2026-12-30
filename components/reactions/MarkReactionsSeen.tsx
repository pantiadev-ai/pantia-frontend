"use client";
/* 通知の画面を開いたら、既読にする（1回だけ。今の表示の「未読」の印はそのまま残す） */
import { useEffect, useRef } from "react";
import { adminMarkReactionsRead, markReactionsRead } from "@/lib/actions/reactions";

export default function MarkReactionsSeen({ owner, before, admin = false }: { owner: string | null; before: string; admin?: boolean }) {
  const done = useRef("");
  useEffect(() => {
    const key = `${owner ?? ""}|${before}`;
    if (done.current === key) return;
    done.current = key;
    (admin ? adminMarkReactionsRead : markReactionsRead)({ owner, before }).catch(() => {
      // 既読にできなくても、次に開いたときにもう一度試す
    });
  }, [owner, before, admin]);
  return null;
}
