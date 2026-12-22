"use client";
/* 店舗の管理の、キャラのつぶやき1行（/shop/casts/<id>）。店舗ができるのは削除だけ（固定・編集は第1段では作らない）。
   消すときは deleteCastPost（lib/actions/shop-posts.ts）に actAs（キャラの id）を渡す。作者かどうかは action と RLS（acting_ids）で確かめる。 */
import { useRouter } from "next/navigation";
import { FormMessage, useAction } from "@/components/useAction";
import { deleteCastPost } from "@/lib/actions/shop-posts";

export default function CastPostRow({
  id,
  body,
  when,
  status,
  actAs,
}: {
  id: string;
  body: string;
  when: string;
  status: string;
  actAs: string;
}) {
  const router = useRouter();
  const { pending, error, run } = useAction();

  function remove() {
    if (!window.confirm("このつぶやきを削除しますか？（元に戻せません）")) return;
    run(
      () => deleteCastPost(id, actAs),
      () => router.refresh(),
    );
  }

  return (
    <div className="tweet-log-item">
      <div className="pp-log-head">
        <span className="pp-log-when">
          {when}
          {status === "held" && <span className="pp-pin"> ・確認中</span>}
          {status === "hidden" && <span className="pp-pin"> ・非表示</span>}
        </span>
        <button type="button" className="tweet-act-btn danger" disabled={pending} onClick={remove}>
          削除
        </button>
      </div>
      <p style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere", margin: "6px 0 0" }}>{body}</p>
      <FormMessage error={error} />
    </div>
  );
}
