/* つぶやきの更新で送られた動画の値の読み方（lib/post-video-fields.ts）。npm run test:unit で流す。
   点検の4回目（Codex）: 空の videoPath（""）で今の動画が消える・videoPath を省いた更新が、別の更新で付けた動画を上書きする */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readVideoInput, videoColumns } from "../../lib/post-video-fields.ts";

test("空文字は入力の誤り。消すのは、はっきり null を送ったときだけ", () => {
  assert.equal(readVideoInput("", null), "bad", "空の videoPath で今の動画を外さない");
  assert.equal(readVideoInput("u/v.mp4", ""), "bad", "空の posterPath も誤り");
  assert.deepEqual(readVideoInput(null, null), { video: null, poster: null }, "null は外す");
  assert.deepEqual(readVideoInput(null, undefined), { video: null, poster: null });
  assert.equal(readVideoInput(null, "u/p.webp"), "bad", "動画を外すのに絵だけ送るのは誤り");
  assert.deepEqual(readVideoInput("u/v.mp4", "u/p.webp"), { video: "u/v.mp4", poster: "u/p.webp" });
  assert.deepEqual(readVideoInput("u/v.mp4", undefined), { video: "u/v.mp4", poster: null });
});

test("videoPath を省いたときは、動画の列を更新に入れない（ほかの更新で付けた動画を上書きしない）", () => {
  assert.equal(readVideoInput(undefined, undefined), "omit");
  assert.equal(readVideoInput(undefined, "u/p.webp"), "bad", "絵だけ送るのは誤り");
  const cols = videoColumns("omit");
  assert.deepEqual(cols, {});
  assert.ok(!("video_path" in cols) && !("video_poster_path" in cols), "列そのものを入れない（null も入れない）");
  assert.deepEqual(videoColumns({ video: null, poster: null }), { video_path: null, video_poster_path: null });
  assert.deepEqual(videoColumns({ video: "u/v.mp4", poster: "u/p.webp" }), { video_path: "u/v.mp4", video_poster_path: "u/p.webp" });
});
