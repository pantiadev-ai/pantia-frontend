/* 会話の一覧の行の変換（my_threads の1行 → 画面の形） */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  AS_OWN,
  castListOnTarget,
  castListResult,
  castListView,
  castTargetOf,
  createLatestGate,
  sideOf,
  threadsByAs,
  threadStateOf,
  toThreadRow,
  type CastList,
} from "../../components/chat/view.ts";

const base = {
  thread_id: "00000000-0000-4000-8000-000000000001",
  other_id: "00000000-0000-4000-8000-000000000002",
  other_name: "みさき",
  other_avatar: null,
  other_role: "seller",
  other_last_seen: null,
  other_verified: true,
  last_message_at: "2026-11-18T01:00:00+00:00",
  preview: "こんにちは",
  unread: 0,
  muted: false,
};

test("交渉中の札が付いた会話は、画面の行でも negotiating が true", () => {
  assert.equal(toThreadRow({ ...base, negotiating: true }).negotiating, true);
});

test("札の無い会話は false", () => {
  assert.equal(toThreadRow({ ...base, negotiating: false }).negotiating, false);
});

test("negotiating の列が無い古い行（配備の途中）は false", () => {
  assert.equal(toThreadRow(base).negotiating, false);
});

/* 開いている会話の読み直し（loadLatest）が返す状態。つなぎ直し・15秒ごとの読み直しで、見出しの札もこれで最新にする */
const SELLER = "00000000-0000-4000-8000-00000000000a";
const BUYER = "00000000-0000-4000-8000-00000000000b";
const thread = { seller_id: SELLER, seller_last_read_at: "2026-11-18T01:00:00+00:00", buyer_last_read_at: "2026-11-18T02:00:00+00:00" };

test("読み直しの結果に交渉中が入る（Realtime が切れている間に売手が付けた札も、戻ったときに出る）", () => {
  assert.deepEqual(threadStateOf({ ...thread, negotiating: true }, BUYER), { otherReadAt: thread.seller_last_read_at, negotiating: true });
  assert.deepEqual(threadStateOf({ ...thread, negotiating: false }, SELLER), { otherReadAt: thread.buyer_last_read_at, negotiating: false });
});

test("読み直しで negotiating の列が無い古い行（配備の途中）は false", () => {
  assert.equal(threadStateOf(thread, BUYER).negotiating, false);
  assert.equal(threadStateOf({ ...thread, negotiating: null }, BUYER).negotiating, false);
});

/* 店舗プラン（0040）: 店舗はキャラとして会話を持つ。一覧の行にキャラの呼び名、会話の画面の自分の側はキャラ */
const CAST = "00000000-0000-4000-8000-00000000000c";
const SHOP = "00000000-0000-4000-8000-00000000000d";

test("店舗がキャラとして持つ会話の行には、キャラの id と呼び名が付く", () => {
  const r = toThreadRow({ ...base, other_role: "buyer", as_id: CAST, as_name: "きゃら" });
  assert.equal(r.asId, CAST);
  assert.equal(r.asName, "きゃら");
});

test("自分の会話（as_name が null）と、as の列が無い古い行は、キャラの呼び名なし", () => {
  assert.equal(toThreadRow({ ...base, as_id: SELLER, as_name: null }).asName, null);
  assert.equal(toThreadRow(base).asName, null);
  assert.equal(toThreadRow(base).asId, null);
});

test("自分の側: 購入者は本人、出品者は本人、店舗はキャラ", () => {
  const t = { seller_id: CAST, buyer_id: BUYER };
  assert.equal(sideOf(t, BUYER), BUYER);
  assert.equal(sideOf(t, SHOP), CAST);
  assert.equal(sideOf({ seller_id: SELLER, buyer_id: BUYER }, SELLER), SELLER);
});

test("店舗が開いたキャラの会話の「相手の既読」は購入者の既読時刻（自分の側＝キャラで見る）", () => {
  const t = { ...thread, seller_id: CAST, buyer_id: BUYER };
  assert.equal(threadStateOf(t, sideOf(t, SHOP)).otherReadAt, thread.buyer_last_read_at);
});

// 「キャストで絞る」（/messages?as=<キャラ>）。店のキャラなら会話が無くても絞る（ほかのキャラの会話を出さない）
const C1 = "00000000-0000-4000-8000-0000000000c1";
const C2 = "00000000-0000-4000-8000-0000000000c2";
const rowsAs = [
  { threadId: "t1", asId: C1, asName: "いち" },
  { threadId: "t2", asId: C2, asName: "に" },
  { threadId: "t3", asId: SHOP, asName: null },
];

test("キャラで絞ると、そのキャラあての会話だけ", () => {
  const r = threadsByAs(rowsAs, C1, new Set([C1, C2]));
  assert.equal(r.as, C1);
  assert.deepEqual(r.rows.map((x) => x.threadId), ["t1"]);
});

test("会話の無い店のキャラで絞ると、空（ほかのキャラの会話を出さない）", () => {
  const C3 = "00000000-0000-4000-8000-0000000000c3";
  const r = threadsByAs(rowsAs, C3, new Set([C1, C2, C3]));
  assert.equal(r.as, C3);
  assert.deepEqual(r.rows, []);
});

test("店のキャラでない id は「すべて」として扱う", () => {
  const r = threadsByAs(rowsAs, "00000000-0000-4000-8000-0000000000ff", new Set([C1, C2]));
  assert.equal(r.as, "");
  assert.equal(r.rows.length, 3);
});

test("店舗あて（own）は、キャラの印の無い会話だけ", () => {
  const r = threadsByAs(rowsAs, AS_OWN, new Set([C1, C2]));
  assert.equal(r.as, AS_OWN);
  assert.deepEqual(r.rows.map((x) => x.threadId), ["t3"]);
});

test("一覧に出ているキャラは、店のキャラの一覧に無くても絞れる（読み込みに失敗したとき）", () => {
  const r = threadsByAs(rowsAs, C2, new Set());
  assert.deepEqual(r.rows.map((x) => x.threadId), ["t2"]);
});

// キャラで絞ったときの一覧の状態（読み込み中・読めた・失敗の3つ。全体の一覧とは混ぜない）
test("まだ読んでいない・別のキャラの物しか無いときは「読み込み中」（「無い」とは言わない）", () => {
  assert.deepEqual(castListView(null, C1), { status: "loading", rows: [] });
  assert.deepEqual(castListView({ as: C2, status: "ok", rows: [{ threadId: "t2" }] }, C1), { status: "loading", rows: [] });
});

test("読めたら、その一覧だけ。0件も「読めた」（空の表示はこのときだけ）", () => {
  assert.deepEqual(castListView({ as: C1, status: "ok", rows: [{ threadId: "t1" }] }, C1), { status: "ok", rows: [{ threadId: "t1" }] });
  assert.deepEqual(castListView({ as: C1, status: "ok", rows: [] }, C1), { status: "ok", rows: [] });
});

test("失敗は「失敗」で、一覧は出さない", () => {
  assert.deepEqual(castListView({ as: C1, status: "error", rows: [] }, C1), { status: "error", rows: [] });
});

test("読んだ結果: 読めたら「読めた」、選んだときの失敗は「失敗」", () => {
  assert.deepEqual(castListResult(null, C1, [{ threadId: "t1" }], false), { as: C1, status: "ok", rows: [{ threadId: "t1" }] });
  assert.deepEqual(castListResult({ as: C1, status: "ok", rows: [{ threadId: "t1" }] }, C1, null, false), { as: C1, status: "error", rows: [] });
});

test("Realtime の読み直しの失敗は、同じキャラの読めた一覧を残す。別のキャラの物は残さない", () => {
  const prev = { as: C1, status: "ok" as const, rows: [{ threadId: "t1" }] };
  assert.equal(castListResult(prev, C1, null, true), prev);
  assert.deepEqual(castListResult(prev, C2, null, true), { as: C2, status: "error", rows: [] });
});

// 読み込みの連番（画面と同じ道: 絞る先が替わると「読み込み中」から → 最後に出した読み込みの結果だけを使う）
type Row = { threadId: string };
function settle(gate: ReturnType<typeof createLatestGate>, id: number, state: CastList<Row> | null, as: string, rows: Row[] | null, bg = false) {
  return gate.isLatest(id) ? castListResult(state, as, rows, bg) : state;
}

test("A → すべて → A: 2回目が読めたあとに1回目の失敗が届いても、一覧は「読めた」のまま", () => {
  const gate = createLatestGate();
  let state = castListOnTarget<Row>(C1);
  const first = gate.begin();
  gate.cancel(); // すべての会話
  state = castListOnTarget<Row>(null);
  state = castListOnTarget<Row>(C1); // 選び直す（同じキャラ）
  const second = gate.begin();
  state = settle(gate, second, state, C1, [{ threadId: "t1" }, { threadId: "t9" }]);
  state = settle(gate, first, state, C1, null);
  assert.deepEqual(castListView(state, C1), { status: "ok", rows: [{ threadId: "t1" }, { threadId: "t9" }] });
});

test("A → すべて → A: 1回目の古い一覧が遅れて届いても、新しい一覧を上書きしない", () => {
  const gate = createLatestGate();
  const first = gate.begin();
  gate.cancel();
  let state = castListOnTarget<Row>(C1);
  const second = gate.begin();
  state = settle(gate, second, state, C1, [{ threadId: "t1" }, { threadId: "t9" }]);
  state = settle(gate, first, state, C1, [{ threadId: "t1" }]);
  assert.deepEqual(castListView(state, C1).rows, [{ threadId: "t1" }, { threadId: "t9" }]);
});

test("絞りを外したあとに届いた結果は捨てる（すべての会話の間に、キャラの一覧を作らない）", () => {
  const gate = createLatestGate();
  const first = gate.begin();
  gate.cancel();
  assert.equal(settle(gate, first, castListOnTarget<Row>(null), C1, [{ threadId: "t1" }]), null);
});

test("選んだあとの Realtime の読み直しが、選んだときの読み込みより後に出たら、その結果を使う", () => {
  const gate = createLatestGate();
  let state = castListOnTarget<Row>(C1);
  const pick = gate.begin();
  const bg = gate.begin();
  state = settle(gate, bg, state, C1, [{ threadId: "t9" }], true);
  state = settle(gate, pick, state, C1, [{ threadId: "t1" }]);
  assert.deepEqual(castListView(state, C1).rows, [{ threadId: "t9" }]);
});

test("絞る先は、いま選んでいる値から決める（すべて・店舗あては null）", () => {
  assert.equal(castTargetOf(""), null);
  assert.equal(castTargetOf(AS_OWN), null);
  assert.equal(castTargetOf(C1), C1);
});

test("店のキャラの一覧が読めず URL のキャラが一覧にも無い → あとで会話が届くと、絞る先になり「読み込み中」から読む", () => {
  // はじめ: 店のキャラの一覧は空（読めなかった）・一覧にもそのキャラが無い → すべての会話
  const before = castTargetOf(threadsByAs([{ threadId: "t3", asId: SHOP, asName: null }], C1, new Set()).as);
  assert.equal(before, null);
  // Realtime の読み直しで、そのキャラの会話が届いた → 絞る先になる（画面はここで読み込みを始める）
  const rows = [
    { threadId: "t1", asId: C1, asName: "いち" },
    { threadId: "t3", asId: SHOP, asName: null },
  ];
  const after = castTargetOf(threadsByAs(rows, C1, new Set([C1])).as);
  assert.equal(after, C1);
  assert.notEqual(after, before);
  assert.deepEqual(castListView(castListOnTarget<Row>(after), C1), { status: "loading", rows: [] });
});
