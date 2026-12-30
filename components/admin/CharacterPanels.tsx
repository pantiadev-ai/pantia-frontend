/* キャラ1人の管理の画面（/admin/characters/<id>）の、タブごとの中身。
   読むのはログイン中の管理者の権限（RLS の acting_ids。二段階認証まで済んだ管理者だけがキャラの分を読める）で、service_role は使わない。
   書く操作は、出品・プロフィールは actAs（lib/operated-character.ts）、つぶやきは管理者の代理投稿（ADMIN_POST_API）、
   注文・返事は注文と会話の詳しいページ（/orders/<id>・/messages/<id>）で行う。 */
import "server-only";
import Link from "next/link";
import { redirect } from "next/navigation";
import type { UploadedImage } from "@/components/ImageUploader";
import MyItemRow, { MY_LISTING_COLUMNS, type MyListing } from "@/components/mypage/MyItemRow";
import ProfileForm, { type ProfileInitial } from "@/components/mypage/ProfileForm";
import PostVideo from "@/components/posts/PostVideo";
import { listTime, toThreadRow } from "@/components/chat/view";
import { rangeOf } from "@/lib/admin";
import { dateTimeJst, orderNo, yen } from "@/lib/format";
import { characterHref, type OperatedCharacter } from "@/lib/operated-character";
import { avatarImage, postImage, postVideo } from "@/lib/storage";
import { createClient } from "@/lib/supabase/server";
import ActionButton from "./ActionButton";
import { orderBadge } from "./badges";
import CharacterPostComposer from "./CharacterPostComposer";
import { Badge, Card, Empty, hrefOf, Pager } from "./parts";

const LIST_LIMIT = 100;
const POST_LIMIT = 30;
const ORDER_LIMIT = 50;
const UNREAD = "一覧を読めませんでした。時間をおいて読み込み直してください。";
const POST_STATE: Record<string, string> = { visible: "公開中", held: "確認中", hidden: "非表示" };

type Props = { c: OperatedCharacter };

export async function CharacterItems({ c }: Props) {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("listings")
    .select(MY_LISTING_COLUMNS)
    .eq("seller_id", c.id)
    .neq("status", "deleted")
    .order("created_at", { ascending: false })
    .limit(LIST_LIMIT);
  if (error) console.error("[admin] character listings", error.code);
  const items = (data ?? []) as MyListing[];
  return (
    <Card
      icon="📦"
      title="出品"
      right={
        <Link href={`/admin/characters/${c.id}/new`} className="action-btn approve">
          ＋ このキャラで出品する
        </Link>
      }
    >
      {error ? (
        <Empty>{UNREAD}</Empty>
      ) : items.length === 0 ? (
        <Empty>まだ出品はありません。</Empty>
      ) : (
        <div className="pg-mypage">
          <div className="my-items-list">
            {items.map((it) => (
              <MyItemRow key={it.id} item={it} kycOk={c.kyc_status === "approved"} actAs={c.id} actBase={characterHref(c.id)} />
            ))}
          </div>
        </div>
      )}
      {items.length >= LIST_LIMIT && (
        <p className="adm-hint">
          新しい {LIST_LIMIT} 件まで出しています。<Link href={`/admin/items?seller=${c.id}`}>商品管理ですべて見る</Link>
        </p>
      )}
    </Card>
  );
}

export async function CharacterTweets({ c }: Props) {
  const supabase = await createClient();
  const [listings, posts] = await Promise.all([
    supabase.from("listings").select("id, title").eq("seller_id", c.id).eq("status", "published").order("created_at", { ascending: false }).limit(200),
    supabase
      .from("posts")
      .select("id, body, image_paths, video_path, video_poster_path, status, like_count, comment_count, created_at")
      .eq("author_id", c.id)
      .order("created_at", { ascending: false })
      .limit(POST_LIMIT),
  ]);
  if (listings.error) console.error("[admin] character post listings", listings.error.code);
  if (posts.error) console.error("[admin] character posts", posts.error.code);
  const list = posts.data ?? [];
  return (
    <>
      <Card icon="💭" title="このキャラでつぶやく">
        {c.kyc_status === "approved" ? (
          <div className="pg-mypage adm-post-composer">
            <CharacterPostComposer actAs={c.id} listings={listings.data ?? []} />
          </div>
        ) : (
          <p className="adm-hint">本人確認が済みになっていないため、つぶやけません。ユーザーの詳細で確かめてください。</p>
        )}
      </Card>
      <div className="table-card">
        {posts.error ? (
          <Empty>{UNREAD}</Empty>
        ) : list.length === 0 ? (
          <Empty>まだつぶやきはありません。</Empty>
        ) : (
          <div className="adm-scroll">
            <table>
              <thead>
                <tr>
                  <th>つぶやき</th>
                  <th>状態</th>
                  <th>日時</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                {list.map((p) => {
                  const imgs = (p.image_paths ?? []).map((x) => postImage(x)).filter((u): u is string => !!u);
                  const video = postVideo(p.video_path);
                  return (
                    <tr key={p.id}>
                      <td style={{ maxWidth: 420 }}>
                        <div className="adm-pre">{p.body}</div>
                        {imgs.length > 0 && (
                          <div className="adm-docs">
                            {imgs.map((src) => (
                              <a key={src} href={src} target="_blank" rel="noopener noreferrer">
                                <img src={src} alt="添付の写真" loading="lazy" />
                              </a>
                            ))}
                          </div>
                        )}
                        {video && <PostVideo url={video} posterUrl={postImage(p.video_poster_path)} className="small" />}
                        <div className="adm-hint">
                          ♡ {p.like_count} ・ 💬 {p.comment_count}
                        </div>
                      </td>
                      <td>{POST_STATE[p.status] ?? p.status}</td>
                      <td className="adm-muted">{dateTimeJst(p.created_at)}</td>
                      <td>
                        <div className="adm-actions">
                          {p.status === "visible" && (
                            <Link href={`/tweets/${p.id}`} className="action-btn" target="_blank">
                              開く
                            </Link>
                          )}
                          <ActionButton
                            op="post.delete"
                            id={p.id}
                            label="削除"
                            className="reject"
                            title="このつぶやきを削除しますか？"
                            body="写真・動画も置き場から消えます。元に戻せません。"
                            reason="optional"
                            reasonLabel="削除の理由（任意・ログに残ります）"
                            confirmLabel="削除する"
                            danger
                          />
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        {list.length >= POST_LIMIT && (
          <p className="adm-hint" style={{ padding: "0 18px 14px" }}>
            新しい {POST_LIMIT} 件まで出しています。<Link href={`/admin/tweets?as=${c.id}`}>つぶやきの画面ですべて見る</Link>
          </p>
        )}
      </div>
    </>
  );
}

/** list: どちらの表の page か（open＝対応中、done＝発送済み・終わった注文） */
export async function CharacterOrders({ c, list, page }: Props & { list: "open" | "done"; page: number }) {
  const supabase = await createClient();
  const base = () => supabase.from("orders").select("id, order_no, title, category, total, status, created_at", { count: "exact" }).eq("seller_id", c.id);
  const openPage = list === "open" ? page : 1;
  const donePage = list === "done" ? page : 1;
  const [open, rest] = await Promise.all([
    // 対応中（発送がまだ）は古い順。待たせている注文を上に出す
    base().in("status", ["paid", "preparing"]).order("created_at", { ascending: true }).order("id").range(...rangeOf(openPage, ORDER_LIMIT)),
    base().not("status", "in", "(paid,preparing,pending)").order("created_at", { ascending: false }).order("id").range(...rangeOf(donePage, ORDER_LIMIT)),
  ]);
  // 最後のページの最後の1件が片づいたときは、残っている最後のページへ
  const cur = list === "open" ? open : rest;
  if (page > 1 && (cur.error ? cur.error.code === "PGRST103" : cur.data.length === 0))
    redirect(hrefOf(characterHref(c.id), { tab: "orders", list, page: Math.max(1, Math.ceil((cur.count ?? 0) / ORDER_LIMIT)) }));
  if (open.error) console.error("[admin] character orders", open.error.code);
  if (rest.error) console.error("[admin] character orders", rest.error.code);
  const pager = (key: "open" | "done", at: number, total: number | null) =>
    at > 1 || (total ?? 0) > ORDER_LIMIT ? (
      <Pager base={characterHref(c.id)} q={{ tab: "orders", list: key }} page={at} total={total ?? 0} size={ORDER_LIMIT} />
    ) : null;
  const table = (rows: NonNullable<typeof open.data>, act: string) => (
    <div className="adm-scroll">
      <table>
        <thead>
          <tr>
            <th>注文</th>
            <th>状態</th>
            <th>金額</th>
            <th>日時</th>
            <th>操作</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((o) => (
            <tr key={o.id}>
              <td>
                <Link href={`/orders/${o.id}`} className="td-name adm-link">
                  {o.title}
                </Link>
                <div className="adm-muted">{orderNo(o.order_no)}</div>
              </td>
              <td>
                <Badge b={orderBadge(o.status, o.category)} />
              </td>
              <td>{yen(o.total)}</td>
              <td className="adm-muted">{dateTimeJst(o.created_at)}</td>
              <td>
                <Link href={`/orders/${o.id}`} className="action-btn">
                  {act}
                </Link>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
  return (
    <>
      <Card icon="🚚" tone="yellow" title="対応中の注文">
        {open.error ? <Empty>{UNREAD}</Empty> : open.data.length === 0 ? <Empty>対応中の注文はありません。</Empty> : table(open.data, "発送・取り消し")}
        {pager("open", openPage, open.count)}
        <p className="adm-hint">開くと、お届け先（代理配送なら運営の送り先）と、発送の準備・発送・取り消しの操作が出ます。支払い待ちの注文は出しません。</p>
      </Card>
      <Card icon="🧾" tone="blue" title="発送済み・終わった注文">
        {rest.error ? <Empty>{UNREAD}</Empty> : rest.data.length === 0 ? <Empty>まだありません。</Empty> : table(rest.data, "開く")}
        {pager("done", donePage, rest.count)}
      </Card>
    </>
  );
}

export async function CharacterMessages({ c }: Props) {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("my_threads", { p_as: c.id });
  if (error) console.error("[admin] character threads", error.code);
  const rows = (data ?? []).map(toThreadRow);
  return (
    <Card icon="💬" title="メッセージ">
      {!c.accept_messages && (
        <p className="adm-hint">今は、購入した人からのメッセージだけを受け付けています。「プロフィール」で替えられます。</p>
      )}
      {error ? (
        <Empty>{UNREAD}</Empty>
      ) : rows.length === 0 ? (
        <Empty>まだメッセージはありません。</Empty>
      ) : (
        <div className="adm-scroll">
          <table>
            <thead>
              <tr>
                <th>相手</th>
                <th>最後のメッセージ</th>
                <th>日時</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((t) => (
                <tr key={t.threadId}>
                  <td>
                    <Link href={`/messages/${t.threadId}`} className="td-name adm-link">
                      {t.name}
                    </Link>
                    {t.unread > 0 && <span className="adm-chara-count" aria-label={`未読${t.unread}件`}>{t.unread}</span>}
                  </td>
                  <td className="adm-muted" style={{ maxWidth: 360, overflowWrap: "anywhere" }}>
                    {t.preview}
                  </td>
                  <td className="adm-muted">{t.lastMessageAt ? listTime(t.lastMessageAt) : ""}</td>
                  <td>
                    <Link href={`/messages/${t.threadId}`} className="action-btn">
                      読む・返事
                    </Link>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}

function image(path: string | null): UploadedImage | null {
  const url = avatarImage(path);
  return path && url ? { path, url } : null;
}

export function CharacterProfile({ c }: Props) {
  const initial: ProfileInitial = {
    nickname: c.nickname,
    bio: c.bio ?? "",
    avatar: image(c.avatar_path),
    cover: image(c.cover_path),
    photos: (c.photo_paths ?? []).map(image).filter((p): p is UploadedImage => p !== null),
    age: c.age,
    occupation: c.occupation ?? "",
    heightCm: c.height_cm,
    bodyType: c.body_type,
    shipEstimate: c.ship_estimate,
    supportedOptions: c.supported_options ?? [],
    ngNote: c.ng_note ?? "",
    acceptMessages: c.accept_messages,
  };
  return (
    <Card icon="🌸" title="プロフィール">
      <div className="pg-mypage">
        <ProfileForm isSeller initial={initial} actAs={c.id} />
      </div>
    </Card>
  );
}
