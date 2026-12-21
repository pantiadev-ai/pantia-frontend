/* 管理画面のつぶやき。運営のキャラを選んで、そのキャラとしてつぶやく（文・写真・動画・商品の紐づけ）。
   下に、キャラのつぶやきの一覧（新しい順）と、消す操作。本物の売手の投稿はここに出さない（非表示はモデレーションで）。
   ?as=<キャラの id> で、そのキャラを選んだ状態で開く（キャラの一覧の「つぶやく」から来る）。 */
import type { Metadata } from "next";
import Link from "next/link";
import "@/components/posts/posts.css";
import "@/components/admin/admin-posts.css";
import ActionButton from "@/components/admin/ActionButton";
import AdminPostPanel from "@/components/admin/AdminPostPanel";
import AdminShell from "@/components/admin/AdminShell";
import type { PostAuthorOption } from "@/components/admin/PostAuthorPicker";
import { characterBadge } from "@/components/admin/badges";
import { Badge, Card, Empty, Initial, Pager } from "@/components/admin/parts";
import PostVideo from "@/components/posts/PostVideo";
import { pageOf, param, rangeOf, requireAdminPage } from "@/lib/admin";
import { dateTimeJst, excerpt } from "@/lib/format";
import { isUuid } from "@/lib/search";
import { postImage, postVideo } from "@/lib/storage";
import { createServiceClient } from "@/lib/supabase/service";

export const metadata: Metadata = { title: "つぶやき" };

const STATE: Record<string, string> = { visible: "公開中", held: "確認中", hidden: "非表示" };

export default async function AdminTweetsPage({ searchParams }: PageProps<"/admin/tweets">) {
  await requireAdminPage();
  const sp = await searchParams;
  const as = param(sp, "as", 40);
  const page = pageOf(sp);
  const [from, to] = rangeOf(page);
  const service = createServiceClient();

  // キャラ（退会済みは出さない）。人前に出せない（停止中・本人確認の前）キャラは、理由を付けて選べないようにする。
  // 選ぶ欄には新しい順に 200 人まで。?as= で指したキャラは、200 人の外でも1人ずつ読んで足す（キャラの一覧の「つぶやく」から来る）
  const charCols = "user_id, note, profile:profiles!character_accounts_user_id_fkey!inner(id, nickname, status, kyc_status, role)" as const;
  const chars = await service
    .from("character_accounts")
    .select(charCols)
    .neq("profile.status", "withdrawn")
    .order("marked_at", { ascending: false })
    .limit(200);
  if (chars.error) console.error("[admin] tweets characters", chars.error.message);
  const rows = [...(chars.data ?? [])];
  if (isUuid(as) && !rows.some((r) => r.user_id === as)) {
    const one = await service.from("character_accounts").select(charCols).neq("profile.status", "withdrawn").eq("user_id", as).maybeSingle();
    if (one.error) console.error("[admin] tweets character", one.error.message);
    if (one.data) rows.push(one.data);
  }
  const options: PostAuthorOption[] = rows.map((r) => ({
    id: r.user_id,
    name: r.profile.nickname || "（名前なし）",
    note: excerpt(r.note ?? "", 20),
    blocked:
      r.profile.role !== "seller"
        ? "売手ではありません"
        : r.profile.status !== "active"
          ? "停止中"
          : r.profile.kyc_status !== "approved"
            ? "本人確認の前"
            : null,
  }));
  const nameOf = new Map(options.map((o) => [o.id, o.name]));
  const filter = isUuid(as) && nameOf.has(as) ? as : "";
  // つぶやけるのは、選べる（人前に出せる）キャラだけ
  const actAs = filter && !options.find((o) => o.id === filter)?.blocked ? filter : "";

  // 一覧は、キャラ（character_accounts にいる人）のつぶやき全部を新しい順にページ送り（キャラの人数で切らない）
  let postsQuery = service
    .from("posts")
    .select(
      "id, author_id, body, image_paths, video_path, video_poster_path, status, like_count, comment_count, created_at, author:profiles!posts_author_id_fkey!inner(nickname, character:character_accounts!character_accounts_user_id_fkey!inner(user_id))",
      { count: "exact" },
    );
  if (filter) postsQuery = postsQuery.eq("author_id", filter);
  const [listingRows, posts] = await Promise.all([
    actAs
      ? service.from("listings").select("id, title").eq("seller_id", actAs).eq("status", "published").order("created_at", { ascending: false }).limit(200)
      : Promise.resolve({ data: [] as { id: string; title: string }[], error: null }),
    postsQuery.order("created_at", { ascending: false }).range(from, to),
  ]);
  if (listingRows.error) console.error("[admin] tweets listings", listingRows.error.message);
  if (posts.error) console.error("[admin] tweets posts", posts.error.message);
  const listings = (listingRows.data ?? []).map((l) => ({ id: l.id, title: l.title }));
  const list = posts.data ?? [];

  return (
    <AdminShell active="tweets" title="つぶやき">
      <Card icon="💭" title="キャラとしてつぶやく">
        {rows.length === 0 ? (
          <Empty>
            まだキャラはいません。<Link href="/admin/characters">キャラ</Link>の画面で作るか、ユーザーの詳細で「キャラにする」で印を付けます。
          </Empty>
        ) : (
          <AdminPostPanel key={actAs} options={options} listings={listings} actAs={actAs} />
        )}
        <ul className="adm-hint" style={{ margin: "10px 0 0", paddingLeft: 18, lineHeight: 1.9, fontSize: 12 }}>
          <li>つぶやけるのは運営のキャラだけです。本物の売手の名前ではつぶやけません。</li>
          <li>つぶやきにはキャラの名前が出ます。投稿した管理者は、アクティビティログ（post.character_create）に残ります。</li>
          <li>動画は1本・60秒・50MBまで。撮った場所の情報は上げる前に消し、サーバーでも確かめます。</li>
        </ul>
      </Card>

      <div className="table-card">
        <div className="adm-post-filter">
          <strong>キャラのつぶやき</strong>
          {filter ? (
            <span>
              「{nameOf.get(filter)}」だけ表示中 <Link href="/admin/tweets">すべてのキャラ</Link>
            </span>
          ) : null}
        </div>
        {posts.error ? (
          <Empty>一覧を読めませんでした。時間をおいて読み込み直してください。</Empty>
        ) : list.length === 0 ? (
          <Empty>まだキャラのつぶやきはありません。</Empty>
        ) : (
          <div className="adm-scroll">
            <table>
              <thead>
                <tr>
                  <th>キャラ</th>
                  <th>つぶやき</th>
                  <th>状態</th>
                  <th>日時</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                {list.map((p) => {
                  const name = p.author?.nickname || nameOf.get(p.author_id) || "キャラ";
                  const imgs = (p.image_paths ?? []).map((x) => postImage(x)).filter((u): u is string => !!u);
                  const video = postVideo(p.video_path);
                  return (
                    <tr key={p.id}>
                      <td>
                        <Initial name={name} />
                        <Link href={`/admin/tweets?as=${p.author_id}`} className="td-name adm-link">
                          {name}
                        </Link>{" "}
                        <Badge b={characterBadge} />
                      </td>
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
                      <td>{STATE[p.status] ?? p.status}</td>
                      <td className="adm-muted">{dateTimeJst(p.created_at)}</td>
                      <td>
                        <div className="adm-actions">
                          {/* 公開のページは、確認中（held）を投稿者本人にしか見せない（管理者でも 404）。公開中の物だけ開ける */}
                          {p.status === "visible" && (
                            <Link href={`/tweets/${p.id}`} className="action-btn" target="_blank">
                              開く
                            </Link>
                          )}
                          {p.status === "held" && (
                            <Link href="/admin/moderation" className="action-btn">
                              確認待ちへ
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
        <Pager base="/admin/tweets" q={{ as: filter }} page={page} total={posts.count ?? 0} />
      </div>
    </AdminShell>
  );
}
