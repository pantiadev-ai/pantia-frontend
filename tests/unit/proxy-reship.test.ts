/* 代理配送の到着と再発送の形（lib/proxy-reship.ts・0036） */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  normalizeProxyNote,
  normalizeTracking,
  parseProxyAddress,
  parseProxyList,
  proxyCanReceive,
  proxyClockStart,
  proxyNoteError,
  proxyOrderNos,
  proxyReshipError,
  proxyStage,
  TRACKING_RE,
  type ProxyReshipRow,
} from "../../lib/proxy-reship.ts";

const row = (p: Partial<ProxyReshipRow> = {}): ProxyReshipRow => ({
  legacy: false,
  arrived_at: null,
  carrier: null,
  tracking_no: null,
  reshipped_at: null,
  ...p,
});

test("段階: 出品者の発送前 → 運営に未着 → 到着済み → 再発送済み。移行前の印は記録が無いあいだだけ", () => {
  assert.equal(proxyStage("paid", null), "seller");
  assert.equal(proxyStage("preparing", null), "seller");
  assert.equal(proxyStage("shipped", null), "waiting");
  assert.equal(proxyStage("shipped", row({ arrived_at: "2026-12-21T01:00:00Z" })), "arrived");
  assert.equal(proxyStage("shipped", row({ arrived_at: "x", reshipped_at: "2026-12-22T01:00:00Z" })), "reshipped");
  assert.equal(proxyStage("completed", row({ arrived_at: "x", reshipped_at: "y" })), "reshipped");
  assert.equal(proxyStage("shipped", row({ legacy: true })), "legacy");
  // 移行前の注文でも、運営が到着を登録したら段階で見せる
  assert.equal(proxyStage("shipped", row({ legacy: true, arrived_at: "x" })), "arrived");
});

test("受け取りの連絡は、発送済みで再発送のあとだけ（移行前の注文は今までどおり）。DB の complete_order と同じ", () => {
  assert.equal(proxyCanReceive("shipped", null), false);
  assert.equal(proxyCanReceive("shipped", row({ arrived_at: "x" })), false);
  assert.equal(proxyCanReceive("shipped", row({ arrived_at: "x", reshipped_at: "y" })), true);
  assert.equal(proxyCanReceive("shipped", row({ legacy: true })), true);
  assert.equal(proxyCanReceive("completed", row({ arrived_at: "x", reshipped_at: "y" })), false);
  assert.equal(proxyCanReceive("preparing", row({ legacy: true })), false);
});

test("自動の取引完了は再発送から数える。移行前の注文は出品者の発送から。まだなら null", () => {
  const shipped = "2026-12-01T00:00:00Z";
  assert.equal(proxyClockStart(shipped, null), null);
  assert.equal(proxyClockStart(shipped, row({ arrived_at: "x" })), null);
  assert.equal(proxyClockStart(shipped, row({ arrived_at: "x", reshipped_at: "2026-12-05T00:00:00Z" })), "2026-12-05T00:00:00Z");
  assert.equal(proxyClockStart(shipped, row({ legacy: true })), shipped);
});

test("照合のメモ: 改行は LF にそろえて前後の空白を除く。500字まで・改行のほかの制御文字は断る", () => {
  assert.equal(normalizeProxyNote("  中身そろい\r\n写真あり\r　"), "中身そろい\n写真あり");
  assert.equal(proxyNoteError(""), null);
  assert.equal(proxyNoteError("あ".repeat(500)), null);
  assert.equal(proxyNoteError("😀".repeat(500)), null);
  assert.ok(proxyNoteError("あ".repeat(501)));
  assert.equal(proxyNoteError("1行目\n2行目"), null);
  assert.ok(proxyNoteError("タブ\tあり"));
  assert.ok(proxyNoteError(`ベル${String.fromCharCode(7)}`));
});

test("追跡番号: 前後の空白を除いて大文字に。英数字とハイフン4〜30字（DB と同じ）", () => {
  assert.equal(normalizeTracking(" lp-1234-5678 "), "LP-1234-5678");
  assert.ok(TRACKING_RE.test("LP-1234-5678"));
  assert.ok(!TRACKING_RE.test("ABC"));
  assert.ok(!TRACKING_RE.test("A".repeat(31)));
  assert.ok(!TRACKING_RE.test("ab-1234"));
  assert.ok(!TRACKING_RE.test("1234 5678"));
});

test("DB が断った理由は管理画面の文に。知らない物は null（共通の文に任せる）", () => {
  assert.match(proxyReshipError("not_arrived") ?? "", /到着を登録/);
  assert.match(proxyReshipError("not_proxy") ?? "", /代理配送の注文ではありません/);
  assert.ok(proxyReshipError("bad_state"));
  assert.equal(proxyReshipError("not_admin"), null);
  assert.equal(proxyReshipError(null), null);
  assert.equal(proxyReshipError("constructor"), null);
});

test("戻り値の注文の番号を「注文 #1001・#1002」に", () => {
  assert.equal(proxyOrderNos({ count: 2, order_nos: [1001, 1002] }), "注文 #1001・#1002");
  assert.equal(proxyOrderNos({ count: 0, order_nos: [] }), "注文");
  assert.equal(proxyOrderNos(null), "注文");
});

test("宛先: 形が違えば null。郵便局留めの印と局名を読む", () => {
  assert.equal(parseProxyAddress(null), null);
  assert.equal(parseProxyAddress({ name: "" }), null);
  const a = parseProxyAddress({
    delivery: "post_office",
    post_office: "試験郵便局",
    name: "試験 花子",
    postal: "160-0023",
    prefecture: "東京都",
    address1: "新宿区試験町9-9-9",
    address2: "",
    phone: "",
  });
  assert.deepEqual(a, {
    delivery: "post_office",
    postOffice: "試験郵便局",
    name: "試験 花子",
    postal: "160-0023",
    prefecture: "東京都",
    address1: "新宿区試験町9-9-9",
    address2: "",
    phone: "",
  });
  assert.equal(parseProxyAddress({ delivery: "x", name: "試験 太郎" })?.delivery, "home");
});

test("一覧: 件数と行を読み、形の違う行は飛ばす", () => {
  const r = parseProxyList({
    counts: { requested: 3, waiting: 2, arrived: 1, reshipped: "x" },
    rows: [
      { id: "a", order_no: 1001, title: "t", buyer_id: "b", seller_id: "s", status: "shipped", delivery: "home", legacy: true, box_nos: [1002, "x"] },
      { id: 5, order_no: 1003 },
      null,
    ],
  });
  assert.deepEqual(r.counts, { requested: 3, waiting: 2, arrived: 1, reshipped: 0 });
  assert.equal(r.rows.length, 1);
  assert.equal(r.rows[0]!.legacy, true);
  assert.deepEqual(r.rows[0]!.box_nos, [1002]);
  assert.equal(r.rows[0]!.tracking_no, null);
  assert.deepEqual(parseProxyList(null), { counts: { requested: 0, waiting: 0, arrived: 0, reshipped: 0 }, rows: [] });
});
