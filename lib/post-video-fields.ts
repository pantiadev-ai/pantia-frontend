/* つぶやきの作成・更新で送られた動画の値の読み方（lib/post-input.ts の cleanVideo と、lib/actions/posts.ts の updatePost で使う）。
   ・省いた（undefined）… 動画は変えない。更新では動画の列（video_path・video_poster_path）を入れない（別の更新で付けた動画を上書きしない）
   ・null … 動画を外す
   ・空文字（""）… 入力の誤り（外すときは null を送る。空の値で今の動画を消さない）
   node:test から読めるよう、import は持たない。 */

export type VideoInput = { video: string | null; poster: string | null };

export function readVideoInput(videoPath: string | null | undefined, posterPath: string | null | undefined): VideoInput | "omit" | "bad" {
  if (videoPath === "" || posterPath === "") return "bad";
  if (videoPath === undefined) return posterPath === undefined ? "omit" : "bad";
  if (videoPath === null) return posterPath ? "bad" : { video: null, poster: null };
  return { video: videoPath, poster: posterPath ?? null };
}

/** 更新に入れる動画の列。"omit" なら列そのものを入れない */
export function videoColumns(input: VideoInput | "omit"): { video_path?: string | null; video_poster_path?: string | null } {
  return input === "omit" ? {} : { video_path: input.video, video_poster_path: input.poster };
}
