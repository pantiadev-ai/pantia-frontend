"use client";
/* マイページの「過去のつぶやき」1行（見本 mypage.html の tweet-log-item）。
   固定（ピン留め）・その場での編集・削除。閲覧数は作らない（CONVENTIONS §5）。
   動画は1本（写真とは一緒にしない）。編集で外す・替えると、前の動画は置き場からも消える（lib/actions/posts.ts）。 */
import { useEffect, useEffectEvent, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import ImageUploader, { type UploadedImage } from "@/components/ImageUploader";
import { FormMessage, useAction } from "@/components/useAction";
import { deletePost, setPinned, updatePost } from "@/lib/actions/posts";
import { POST_URL_ERROR, containsUrl } from "@/lib/post-url";
import { SELLER_API } from "./composer-api";
import PostVideo from "./PostVideo";
import VideoPicker, { type PostVideoValue } from "./VideoPicker";

const MAX = 140;

export type MyPost = {
  id: string;
  body: string;
  images: UploadedImage[];
  video: PostVideoValue | null;
  listingId: string | null;
  listingTitle: string | null;
  pinned: boolean;
  status: "visible" | "held" | "hidden";
  likeCount: number;
  commentCount: number;
  /** 表示用の日時（サーバーで整えた文字） */
  when: string;
  edited: boolean;
};

export default function MyPostItem({
  post,
  listings,
  canEdit,
}: {
  post: MyPost;
  listings: { id: string; title: string }[];
  /** 本人確認済みの出品者か（編集は本人確認が要る） */
  canEdit: boolean;
}) {
  const router = useRouter();
  const { pending, error, message, run } = useAction();
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(post.body);
  const [images, setImages] = useState<UploadedImage[]>(post.images);
  const [listingId, setListingId] = useState(post.listingId ?? "");
  const [video, setVideo] = useState<PostVideoValue | null>(post.video);
  const [videoBusy, setVideoBusy] = useState(false);
  const [imageBusy, setImageBusy] = useState(false);

  // 編集の途中で欄ごと消えたら（画面を離れたなど）、上げ終わった新しい動画（つぶやきに付いていない物）を、やめるときと同じく置き場から消す。
  // 保存したあと（editing が false）は、その動画はつぶやきに付いているので消さない
  const dropUnsaved = useEffectEvent(() => {
    if (editing && video && video.path !== post.video?.path) {
      void SELLER_API.discardVideo?.({ path: video.path, posterPath: video.posterPath }).catch(() => null);
    }
  });
  useEffect(() => () => dropUnsaved(), []);

  const count = Array.from(text).length;
  const over = count > MAX;
  // 前からある URL 入りのつぶやきは、本文を変えなければ保存できる（DB の posts_url_guard と同じ）
  const hasUrl = editing && text.trim() !== post.body && containsUrl(text);
  // 今の紐づけ先が選べる一覧に無い（売り切れ・非公開など）ときも、選び直さなければそのまま残す
  const options =
    post.listingId && !listings.some((l) => l.id === post.listingId)
      ? [{ id: post.listingId, title: post.listingTitle ?? "（今の紐づけ先）" }, ...listings]
      : listings;

  function save() {
    if (text.trim() === "" || over || hasUrl || videoBusy || imageBusy) return;
    run(
      () =>
        updatePost(post.id, {
          body: text,
          imagePaths: images.map((i) => i.path),
          listingId: listingId || null,
          videoPath: video?.path ?? null,
          posterPath: video?.posterPath ?? null,
        }),
      () => {
        setEditing(false);
        router.refresh();
      },
    );
  }

  // やめたら、編集の前の値に戻す。上げている最中の写真・動画の欄は消え、その結果は戻した値に足されない（ImageUploader・VideoPicker）。
  // 上げ終わっていた新しい動画（と絵）は、つぶやきに付いていないので、置き場からその場で消す
  function cancel() {
    if (video && video.path !== post.video?.path) {
      void SELLER_API.discardVideo?.({ path: video.path, posterPath: video.posterPath }).catch(() => null);
    }
    setText(post.body);
    setImages(post.images);
    setVideo(post.video);
    setListingId(post.listingId ?? "");
    setImageBusy(false);
    setVideoBusy(false);
    setEditing(false);
  }

  function remove() {
    if (!window.confirm("このつぶやきを削除しますか？（元に戻せません）")) return;
    run(() => deletePost(post.id), () => router.refresh());
  }

  return (
    <div className={`tweet-log-item${post.pinned ? " pp-pinned" : ""}`}>
      <div className="pp-log-head">
        <span className="pp-log-when">
          {post.pinned && <span className="pp-pin">📌 固定中</span>}
          {post.when}
          {post.edited && "（編集済み）"}
          {post.status === "held" && <span className="pp-state held">確認中</span>}
          {post.status === "hidden" && <span className="pp-state hidden">運営により非表示</span>}
        </span>
        {!editing && (
          <div className="pp-log-tools">
            {post.status === "visible" && (
              <button
                type="button"
                className="tweet-act-btn"
                disabled={pending}
                onClick={() => run(() => setPinned(post.id, !post.pinned), () => router.refresh())}
              >
                {post.pinned ? "固定を外す" : "固定する"}
              </button>
            )}
            {canEdit && post.status !== "hidden" && (
              <button type="button" className="tweet-act-btn" disabled={pending} onClick={() => setEditing(true)}>
                編集
              </button>
            )}
            <button type="button" className="tweet-act-btn danger" disabled={pending} onClick={remove}>
              削除
            </button>
          </div>
        )}
      </div>

      {editing ? (
        <div className="pp-edit">
          <textarea value={text} onChange={(e) => setText(e.target.value)} aria-label="本文" disabled={pending} />
          <div className="pp-edit-row">
            <span className={`pp-count${over ? " over" : count > MAX - 20 ? " warn" : ""}`}>
              {count}/{MAX}
            </span>
          </div>
          {!video && (
            <ImageUploader kind="post" value={images} onChange={setImages} max={4} disabled={pending || videoBusy} onBusy={setImageBusy} label="写真を追加" />
          )}
          {images.length === 0 && <VideoPicker value={video} onChange={setVideo} api={SELLER_API} disabled={pending || imageBusy} onBusy={setVideoBusy} />}
          <select className="pp-select" value={listingId} onChange={(e) => setListingId(e.target.value)} aria-label="紐づける商品" disabled={pending}>
            <option value="">商品を紐づけない</option>
            {options.map((l) => (
              <option key={l.id} value={l.id}>
                {l.title}
              </option>
            ))}
          </select>
          <div className="pp-edit-row">
            <button type="button" className="tweet-act-btn" onClick={cancel} disabled={pending}>
              やめる
            </button>
            <button type="button" className="pt-btn primary" onClick={save} disabled={pending || videoBusy || imageBusy || over || hasUrl || text.trim() === ""}>
              {pending ? "保存中…" : "保存する"}
            </button>
          </div>
        </div>
      ) : (
        <>
          <div className="pp-log-body">{post.body}</div>
          {post.images.length > 0 && (
            <div className="pp-log-imgs">
              {post.images.map((img, i) => (
                <img key={img.path} src={img.url} alt={`写真${i + 1}`} loading="lazy" />
              ))}
            </div>
          )}
          {post.video && <PostVideo url={post.video.url} posterUrl={post.video.posterUrl} className="small" />}
          {post.listingId && post.listingTitle && (
            <Link href={`/items/${post.listingId}`} className="pp-log-listing">
              🛍 {post.listingTitle}
            </Link>
          )}
        </>
      )}

      <FormMessage error={hasUrl ? POST_URL_ERROR : error} message={message} />

      <div className="pp-log-foot">
        <span>♡ {post.likeCount}</span>
        <span>💬 {post.commentCount}</span>
        {post.status !== "hidden" && (
          <Link href={`/tweets/${post.id}`} className="pp-log-open">
            投稿を見る →
          </Link>
        )}
      </div>
    </div>
  );
}
