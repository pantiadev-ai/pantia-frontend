/* キャストのつぶやきの欄（/mypage/tweets と /shop/casts/<id>?tab=tweets で共用）。
   履歴はキャストごとに最新3件だけ出す（先方の決め）。古い物は消さず、「前のつぶやきも見る」で全部を開ける。
   公開のページ（つぶやき・出品者のページ）には、今までどおり全部残る。読む範囲は RLS（acting_ids） */
import Link from "next/link";
import "@/components/posts/posts.css";
import { PAGE_SIZE } from "@/components/posts/data";
import { dateTimeJst, displayName, num } from "@/lib/format";
import { CAST_POST_LATEST, SHOP_CAST_HOLD, SHOP_CAST_POST_HOLD_TEXT } from "@/lib/shop-labels";
import { postImage } from "@/lib/storage";
import { createClient } from "@/lib/supabase/server";
import CastPostRow from "./CastPostRow";
import ShopPostComposer from "./ShopPostComposer";

export async function CastComposer({ castId, kycOk }: { castId: string; kycOk: boolean }) {
  if (SHOP_CAST_HOLD) return <div className="pt-closed-box">{SHOP_CAST_POST_HOLD_TEXT}</div>;
  if (!kycOk) return <p className="mp-hint">このキャストは、店舗の確認（18歳以上・本人）の記録が済むと投稿できます。</p>;
  const supabase = await createClient();
  const { data } = await supabase
    .from("listings")
    .select("id, title")
    .eq("seller_id", castId)
    .eq("status", "published")
    .order("created_at", { ascending: false })
    .limit(50);
  return <ShopPostComposer key={castId} listings={data ?? []} actAs={castId} />;
}

type LogProps = {
  castId: string;
  name: string;
  /** 操作できる（利用中の）キャストか。停止中は見るだけ */
  active: boolean;
  /** 全部を開いているか（false なら最新だけ） */
  all: boolean;
  page: number;
  /** 全部を開く・閉じる・ページを送るリンク */
  hrefOf: (all: boolean, page: number) => string;
};

export async function CastPostLog({ castId, name, active, all, page, hrefOf }: LogProps) {
  const supabase = await createClient();
  const size = all ? PAGE_SIZE : CAST_POST_LATEST;
  const from = all ? (page - 1) * PAGE_SIZE : 0;
  const { data, count, error } = await supabase
    .from("posts")
    .select("id, body, image_paths, video_path, status, created_at", { count: "exact" })
    .eq("author_id", castId)
    .order("created_at", { ascending: false })
    .range(from, from + size - 1);
  // PGRST103 は、つぶやきの数より先のページを開いたとき（空のページとして出す）
  if (error && error.code !== "PGRST103") {
    console.error("[shop] cast posts", error.code);
    return <div className="pp-empty">つぶやきを読み込めませんでした。時間をおいて、もう一度お試しください。</div>;
  }
  const rows = data ?? [];
  const total = count ?? rows.length;
  if (rows.length === 0) {
    return (
      <div className="pp-empty">
        {all && page > 1 ? <Link href={hrefOf(true, 1)}>はじめのページへ</Link> : `${displayName(name)}のつぶやきは、まだありません。`}
      </div>
    );
  }
  return (
    <div data-testid="cast-posts" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      {rows.map((p) => (
        <CastPostRow
          key={p.id}
          id={p.id}
          body={p.body}
          status={p.status}
          when={dateTimeJst(p.created_at)}
          images={p.image_paths.map(postImage).filter((u): u is string => !!u)}
          hasVideo={!!p.video_path}
          actAs={active ? castId : null}
        />
      ))}
      {all ? (
        <div className="load-more pp-pager">
          {page > 1 && (
            <Link className="btn-load" href={hrefOf(true, page - 1)}>
              ← 前のページ
            </Link>
          )}
          {from + rows.length < total && (
            <Link className="btn-load" href={hrefOf(true, page + 1)}>
              もっと見る
            </Link>
          )}
          <Link className="btn-load" href={hrefOf(false, 1)} scroll={false}>
            最新の{CAST_POST_LATEST}件だけにする
          </Link>
        </div>
      ) : (
        total > rows.length && (
          <Link className="mp-more cast-posts-more" href={hrefOf(true, 1)} scroll={false}>
            前のつぶやきも見る（全{num(total)}件） →
          </Link>
        )
      )}
    </div>
  );
}
