/* 店舗の「つぶやく」（/mypage/tweets）。キャストを選んで書き、履歴はキャストごとに見る。
   「すべて」では、キャストごとに最新のつぶやきを並べる。1人だけの店は、選ばずにその人で書ける */
import Link from "next/link";
import { activeCasts, castFace, castSwitchItems, type ShopScope } from "@/lib/shop-scope";
import { CAST_POST_LATEST } from "@/lib/shop-labels";
import { CastComposer, CastPostLog } from "./CastPosts";
import CastPickButton from "./CastPickButton";
import CastSwitch, { CastIcon } from "./CastSwitch";

const PATH = "/mypage/tweets";

export function tweetsHref(cast: string, all = false, page = 1): string {
  const p = new URLSearchParams();
  if (cast) p.set("cast", cast);
  if (all) p.set("all", "1");
  if (page > 1) p.set("page", String(page));
  return p.size ? `${PATH}?${p}` : PATH;
}

export default function ShopTweets({ scope, hasOwn, all, page }: { scope: ShopScope; hasOwn: boolean; all: boolean; page: number }) {
  const active = activeCasts(scope);
  const one = scope.cast ?? (scope.casts.length === 1 ? scope.casts[0]! : null);

  return (
    <>
      <CastSwitch items={castSwitchItems(scope, (c) => tweetsHref(c), hasOwn)} active={scope.pick} />
      {one ? (
        <>
          <div className="shop-card">
            <div className="shop-card-head">
              <span className="shop-card-name">
                <CastIcon {...castFace(one)} /> {castFace(one).name}としてつぶやく
              </span>
            </div>
            {one.status === "active" ? (
              <CastComposer castId={one.id} kycOk={one.kycStatus === "approved"} />
            ) : (
              <p className="mp-hint">このキャストは停止中のため、投稿できません。</p>
            )}
          </div>
          <div className="shop-card">
            <div className="shop-card-head">
              <h2 className="mp-section-title">
                <span className="icon-pill">📋</span> {all ? "これまでのつぶやき" : `最新のつぶやき（${CAST_POST_LATEST}件まで）`}
              </h2>
            </div>
            <CastPostLog castId={one.id} name={one.nickname} active={one.status === "active"} all={all} page={page} hrefOf={(a, n) => tweetsHref(one.id, a, n)} />
          </div>
        </>
      ) : (
        <>
          <div className="shop-card">
            <div className="shop-card-head">
              <span className="shop-card-name">✏️ どのキャストとしてつぶやくかを選んでください</span>
              <CastPickButton
                className="mp-btn primary"
                label="キャストを選んでつぶやく"
                title="どのキャストでつぶやきますか？"
                casts={active.map((c) => ({ ...castFace(c), href: tweetsHref(c.id) }))}
              />
            </div>
            <p className="mp-hint">つぶやきは、選んだキャストの名前とアイコンで、フォロワーのタイムラインとつぶやき一覧に出ます。</p>
          </div>
          {scope.casts.map((c) => (
            <div className="shop-card" key={c.id} data-testid="cast-tweets">
              <div className="shop-card-head">
                <Link href={tweetsHref(c.id)} className="shop-card-name">
                  <CastIcon {...castFace(c)} /> {castFace(c).name}
                </Link>
                {c.status === "active" ? (
                  <Link href={tweetsHref(c.id)} className="mp-more">
                    このキャストでつぶやく →
                  </Link>
                ) : (
                  <span className="mp-muted">停止中</span>
                )}
              </div>
              <CastPostLog castId={c.id} name={c.nickname} active={c.status === "active"} all={false} page={1} hrefOf={(a, n) => tweetsHref(c.id, a, n)} />
            </div>
          ))}
        </>
      )}
    </>
  );
}
