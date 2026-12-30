/* 通知の一覧（/reactions と /admin/reactions で同じ物を使う）。1行が、つぶやき1件・商品1件・フォロー1人ぶん。 */
import Link from "next/link";
import { dateTimeJst, relTime } from "@/lib/format";
import { reactionHref, reactionIcon, reactionText, type ReactionRow } from "@/lib/reactions";
import "./reactions.css";

type Props = {
  rows: ReactionRow[];
  now: Date;
  /** だれあてかの印（店のキャスト・運営のキャラ）。印を出さない行は null */
  ownerLabel: (r: ReactionRow) => string | null;
};

export default function ReactionList({ rows, now, ownerLabel }: Props) {
  return (
    <ul className="rx-list">
      {rows.map((r) => {
        const owner = ownerLabel(r);
        const target = r.post_id ?? r.listing_id;
        return (
          <li key={target ? `${r.kind}:${target}` : `${r.kind}:${r.owner_id}:${r.latest_at}:${r.actor_seller ?? r.actor_name}`}>
            <Link href={reactionHref(r)} className={`rx-item${r.unread > 0 ? " unread" : ""}`}>
              <span className="rx-icon" aria-hidden="true">
                {reactionIcon(r.kind)}
              </span>
              <span className="rx-main">
                {owner ? <span className="rx-owner">🎀 {owner}あて</span> : null}
                <span className="rx-text">{reactionText(r)}</span>
                {r.subject ? <span className="rx-subject">{r.subject}</span> : null}
              </span>
              <span className="rx-side">
                <time dateTime={r.latest_at} title={dateTimeJst(r.latest_at)}>
                  {relTime(r.latest_at, now)}
                </time>
                {r.unread > 0 ? <span className="rx-dot" role="img" aria-label="未読" /> : null}
              </span>
            </Link>
          </li>
        );
      })}
    </ul>
  );
}
