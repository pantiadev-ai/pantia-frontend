/* つぶやきの動画の位置情報を消す・確かめる（lib/video-meta.ts）。npm run test:unit で流す。
   試験の動画は tests/fixtures/video/ の小さい物（ffmpeg で作った 64×64・1秒）:
   ・plain.mp4    … 位置情報なし。moov が最後（ふつうの録画の並び）
   ・loc.mov      … iPhone と同じ名前の com.apple.quicktime.location.ISO6709（ffmpeg は moov/udta/meta に書く）と、moov/udta の ©xyz。moov が最後
   ・loc-fast.mov … 同じ位置情報で、moov が mdat より前（faststart。消すと mdat が前に動くので stco を直す）
   ・loc.webm     … Tags に LOCATION
   作り方（ffmpeg）: -f lavfi -i color=…:s=64x64:r=10:d=1 -f lavfi -i anullsrc … -c:v libx264 -c:a aac
                    -movflags use_metadata_tags -metadata com.apple.quicktime.location.ISO6709=+35.6895+139.6917+040.000/ -metadata location=… -f mov
   co64 と、映像・音以外のトラック（GoPro の位置のような中身）は、下の mkMp4 で箱を手で組んで試す。 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  VIDEO_MAX_BYTES,
  VideoError,
  cleanVideo,
  hasBytes,
  inspectVideo,
  joinParts,
  sniffVideo,
  trackChunks,
  type VideoErrorCode,
} from "../../lib/video-meta.ts";

const fixture = (name: string) => new Uint8Array(readFileSync(join(import.meta.dirname, "..", "fixtures", "video", name)));
const text = (s: string) => new Uint8Array(Buffer.from(s, "latin1"));
const LAT = text("139.6917");

/* ── 箱を手で組む ── */
const u32b = (v: number) => {
  const b = Buffer.alloc(4);
  b.writeUInt32BE(v);
  return b;
};
const u64b = (v: number) => {
  const b = Buffer.alloc(8);
  b.writeBigUInt64BE(BigInt(v));
  return b;
};
const box = (type: string, ...body: (Uint8Array | Buffer)[]) => {
  const payload = Buffer.concat(body.map((x) => Buffer.from(x)));
  return Buffer.concat([u32b(8 + payload.length), Buffer.from(type, "latin1"), payload]);
};
const full = (type: string, version: number, ...body: (Uint8Array | Buffer)[]) => box(type, Buffer.from([version, 0, 0, 0]), ...body);
const zeros = (n: number) => Buffer.alloc(n);
const u16b = (v: number) => {
  const b = Buffer.alloc(2);
  b.writeUInt16BE(v);
  return b;
};

/** 作った日時（3_600_000_000 は 2018 年ごろ）。dated に無い箱は 0 にする */
const STAMP = 3_600_000_000;
type Dated = "mvhd" | "tkhd" | "mdhd";
function mvhd(seconds: number, t = STAMP) {
  // v0: 作った日時・変えた日時・timescale・duration・のこり
  return full("mvhd", 0, u32b(t), u32b(t && t + 1), u32b(1000), u32b(Math.round(seconds * 1000)), zeros(80));
}
const tkhd = (t = STAMP) => full("tkhd", 0, u32b(t), u32b(t && t + 1), zeros(72));
const mdhd = (t = STAMP) => full("mdhd", 0, u32b(t), u32b(t && t + 1), u32b(1000), u32b(2000), zeros(4));
const hdlr = (h: string) => full("hdlr", 0, zeros(4), Buffer.from(h, "latin1"), zeros(12), Buffer.from("x\0"));
/** 古い QuickTime の音の説明（v0。PCM の sowt。stsz の大きさが 1 のときの本当の大きさは、チャンネル × ビット ÷ 8） */
const sowt = (channels: number, bits: number) =>
  full("stsd", 0, u32b(1), box("sowt", zeros(6), u16b(1), u16b(0), u16b(0), u32b(0), u16b(channels), u16b(bits), u16b(0), u16b(0), u32b(48000 * 65536)));

/** fixed があれば stsz は「みな同じ大きさ（fixed）が count 個」。stsd は音の説明などを差し込む */
type Track = {
  handler: string;
  per: number;
  sizes: number[];
  wide: boolean;
  data: Buffer[];
  udta?: boolean;
  stts?: [number, number][];
  fixed?: number;
  count?: number;
  stsd?: Buffer;
};

/** 手で組む MP4。moov を mdat より前に置き、トラックの中身の場所（stco・co64）を埋める。
   dated は作った日時を残す箱（既定は3つとも。ブラウザで消す前の形）。mdatTail は mdat の最後の、どのトラックも指さない中身 */
function mkMp4(opts: { seconds?: number; tracks: Track[]; extraMoov?: Buffer[]; top?: Buffer[]; dated?: Dated[]; mdatTail?: Buffer }): Uint8Array {
  const ftyp = box("ftyp", Buffer.from("isom"), u32b(512), Buffer.from("isomiso2"));
  const dated = opts.dated ?? ["mvhd", "tkhd", "mdhd"];
  const stampOf = (d: Dated) => (dated.includes(d) ? STAMP : 0);
  const build = (offsets: number[][]) =>
    box(
      "moov",
      mvhd(opts.seconds ?? 2, stampOf("mvhd")),
      ...opts.tracks.map((t, i) => {
        const offs = offsets[i]!;
        const stco = t.wide ? full("co64", 0, u32b(offs.length), ...offs.map(u64b)) : full("stco", 0, u32b(offs.length), ...offs.map(u32b));
        const stsz =
          t.fixed !== undefined
            ? full("stsz", 0, u32b(t.fixed), u32b(t.count ?? t.sizes.length))
            : full("stsz", 0, u32b(0), u32b(t.sizes.length), ...t.sizes.map(u32b));
        const stbl = box(
          "stbl",
          t.stsd ?? full("stsd", 0, u32b(0)),
          full("stts", 0, u32b((t.stts ?? []).length), ...(t.stts ?? []).flatMap(([n, d]) => [u32b(n), u32b(d)])),
          full("stsc", 0, u32b(1), u32b(1), u32b(t.per), u32b(1)),
          stsz,
          stco,
        );
        const udta = t.udta ? [box("udta", box("\u00a9xyz", Buffer.from("\0\x12\0\0+35.6895+139.6917/")))] : [];
        return box(
          "trak",
          tkhd(stampOf("tkhd")),
          box("mdia", mdhd(stampOf("mdhd")), hdlr(t.handler), box("minf", box("dinf", full("dref", 0, u32b(0))), stbl)),
          ...udta,
        );
      }),
      ...(opts.extraMoov ?? []),
    );
  const blank = opts.tracks.map((t) => t.data.map(() => 0));
  const moovLen = build(blank).length;
  // mdat の中は、トラックの中身を交互に並べる
  const chunks: { track: number; data: Buffer }[] = [];
  const most = Math.max(...opts.tracks.map((t) => t.data.length));
  for (let c = 0; c < most; c++) opts.tracks.forEach((t, i) => t.data[c] && chunks.push({ track: i, data: t.data[c]! }));
  const topExtra = Buffer.concat(opts.top ?? []);
  let at = ftyp.length + moovLen + topExtra.length + 8;
  const offsets = opts.tracks.map(() => [] as number[]);
  for (const ch of chunks) {
    offsets[ch.track]!.push(at);
    at += ch.data.length;
  }
  const mdat = box("mdat", ...chunks.map((c) => c.data), ...(opts.mdatTail ? [opts.mdatTail] : []));
  return new Uint8Array(Buffer.concat([ftyp, build(offsets), topExtra, mdat]));
}

const VIDEO = (wide: boolean): Track => ({
  handler: "vide",
  per: 2,
  sizes: [10, 10, 10, 10],
  wide,
  data: [Buffer.from("V".repeat(20)), Buffer.from("W".repeat(20))],
});
const GPS: Track = {
  handler: "meta",
  per: 1,
  sizes: [16, 16],
  wide: false,
  data: [Buffer.from("GPS-SECRET-00001"), Buffer.from("GPS-SECRET-00002")],
};

/** moov の最後に udta/©xyz を足す（Android の録画と同じ場所。moov が最後のファイルだけ） */
function withAndroidLocation(mp4: Uint8Array): Uint8Array {
  const b = Buffer.from(mp4);
  let o = 0;
  while (o < b.length) {
    const size = b.readUInt32BE(o);
    if (b.toString("latin1", o + 4, o + 8) === "moov") {
      assert.equal(o + size, b.length, "moov が最後のファイルで試す");
      const udta = box("udta", box("\u00a9xyz", Buffer.from("\0\x12\x15\xc7+35.6895+139.6917/")));
      const moov = Buffer.concat([u32b(size + udta.length), b.subarray(o + 4, o + size), udta]);
      return new Uint8Array(Buffer.concat([b.subarray(0, o), moov]));
    }
    o += size;
  }
  throw new Error("moov が無い");
}

function code(fn: () => unknown): VideoErrorCode | "ok" {
  try {
    fn();
    return "ok";
  } catch (e) {
    if (e instanceof VideoError) return e.code;
    throw e;
  }
}

/** 書き直しの前後で、残したトラックの中身（チャンク）が同じバイトを指しているか */
function sameChunks(before: Uint8Array, after: Uint8Array) {
  const a = trackChunks(before).filter((t) => t.handler === "vide" || t.handler === "soun");
  const b = trackChunks(after);
  assert.deepEqual(
    b.map((t) => t.handler),
    a.map((t) => t.handler),
    "映像と音のトラックだけが、同じ順で残る",
  );
  a.forEach((t, i) => {
    const u = b[i]!;
    assert.equal(u.chunks.length, t.chunks.length);
    t.chunks.forEach(([off, len], j) => {
      const [off2, len2] = u.chunks[j]!;
      assert.equal(len2, len);
      assert.deepEqual(Buffer.from(after.subarray(off2, off2 + len2)), Buffer.from(before.subarray(off, off + len)), `${t.handler} の ${j + 1} 番目の中身`);
    });
  });
  return { a, b };
}

function cleaned(src: Uint8Array) {
  const c = cleanVideo(src);
  const out = joinParts(src, c.parts);
  assert.equal(out.length, c.size, "出来上がりの大きさが合う");
  return { c, out };
}

test("形式は中身の先頭で決める（MP4・MOV・WebM）", () => {
  assert.equal(sniffVideo(fixture("plain.mp4")), "mp4");
  assert.equal(sniffVideo(fixture("loc.mov")), "mov");
  assert.equal(sniffVideo(fixture("loc.webm")), "webm");
  assert.equal(sniffVideo(text("<html><body>not a video</body></html>")), null);
  assert.equal(sniffVideo(new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0])), null);
});

test("iPhone の MOV（moov が最後）: 位置情報を消し、映像と音の中身はそのまま", () => {
  const src = fixture("loc.mov");
  assert.ok(hasBytes(src, LAT), "試験の動画に位置が入っている");
  assert.equal(code(() => inspectVideo(src, "mov")), "location", "直す前はサーバーが位置情報を見つけて断る");
  const { c, out } = cleaned(src);
  assert.equal(c.ext, "mov");
  assert.ok(Math.abs(c.seconds - 1) < 0.2, `長さ ${c.seconds}`);
  assert.ok(c.removed.includes("moov/udta"), c.removed.join(","));
  assert.ok(!hasBytes(out, LAT), "緯度経度の文字が残らない");
  assert.ok(!hasBytes(out, text("com.apple.quicktime")), "iPhone のメタデータの名前が残らない");
  sameChunks(src, out);
  assert.ok(inspectVideo(out, "mov").seconds > 0.5, "直したあとはサーバーの確かめを通る");
});

test("moov が mdat より前の MOV（faststart）: moov が縮んだ分、stco の位置を前に直す", () => {
  const src = fixture("loc-fast.mov");
  const tops = (b: Uint8Array) => {
    const out: string[] = [];
    for (let o = 0; o < b.length; o += Buffer.from(b).readUInt32BE(o)) out.push(Buffer.from(b).toString("latin1", o + 4, o + 8));
    return out;
  };
  assert.ok(tops(src).indexOf("moov") < tops(src).indexOf("mdat"), "試験の動画は moov が先");
  const { out } = cleaned(src);
  assert.ok(out.length < src.length, "メタデータの分だけ小さくなる");
  const { a, b } = sameChunks(src, out);
  const shift = a[0]!.chunks[0]![0] - b[0]!.chunks[0]![0];
  assert.ok(shift > 0, `中身の位置が前に動いている（${shift} バイト）`);
  assert.ok(!hasBytes(out, LAT));
  assert.equal(code(() => inspectVideo(out, "mov")), "ok");
});

test("Android の MP4（moov/udta の ©xyz）: 消して、サーバーの確かめを通る", () => {
  const plain = fixture("plain.mp4");
  // ffmpeg の動画にも moov/udta（書いた道具の名前）がある。サーバーは、ブラウザで消した形だけを受ける
  assert.equal(code(() => inspectVideo(plain, "mp4")), "metadata");
  assert.equal(code(() => inspectVideo(cleaned(plain).out, "mp4")), "ok", "位置情報の無い動画も、消したあとは通る");
  const src = withAndroidLocation(plain);
  assert.equal(code(() => inspectVideo(src, "mp4")), "location");
  const { out } = cleaned(src);
  assert.ok(!hasBytes(out, LAT));
  sameChunks(src, out);
  assert.equal(code(() => inspectVideo(out, "mp4")), "ok");
});

test("co64 と位置のトラック（GoPro のような中身）: トラックを外し、その中身も 0 で埋め、co64 の位置を直す", () => {
  const src = mkMp4({
    tracks: [{ ...VIDEO(true), udta: true }, GPS],
    extraMoov: [box("meta", full("hdlr", 0, zeros(4), Buffer.from("mdta"), zeros(12)), box("keys", Buffer.from("com.apple.quicktime.location.ISO6709")))],
    top: [box("uuid", zeros(16), Buffer.from("<x:xmpmeta><exif:GPSLatitude>35,41N</exif:GPSLatitude></x:xmpmeta>"))],
  });
  assert.deepEqual(
    trackChunks(src).map((t) => t.handler),
    ["vide", "meta"],
  );
  assert.equal(code(() => inspectVideo(src, "mp4")), "location");
  const { c, out } = cleaned(src);
  assert.ok(["trak(meta)", "uuid", "moov/meta", "trak/udta"].every((x) => c.removed.includes(x)), c.removed.join(","));
  assert.ok(!hasBytes(out, text("GPS-SECRET")), "外したトラックの中身（mdat の中）も残らない");
  assert.ok(!hasBytes(out, LAT) && !hasBytes(out, text("GPSLatitude")));
  const { a, b } = sameChunks(src, out);
  assert.ok(a[0]!.chunks[0]![0] > b[0]!.chunks[0]![0], "co64 の位置も前に直る");
  assert.equal(code(() => inspectVideo(out, "mp4")), "ok");
  // 作った日時は 0 になる（mvhd の 12〜20 バイト目）
  const moovAt = Buffer.from(out).indexOf("mvhd") - 4;
  assert.equal(Buffer.from(out).readUInt32BE(moovAt + 12), 0);
});

test("WebM: Tags の LOCATION を同じ長さの Void にする", () => {
  const src = fixture("loc.webm");
  assert.ok(hasBytes(src, LAT));
  assert.equal(code(() => inspectVideo(src, "webm")), "location");
  const { c, out } = cleaned(src);
  assert.equal(out.length, src.length, "長さは変わらない");
  assert.ok(Math.abs(c.seconds - 1) < 0.2, `長さ ${c.seconds}`);
  assert.ok(!hasBytes(out, LAT) && !hasBytes(out, text("E2E-VIDEO")), "位置と題名が残らない");
  assert.equal(code(() => inspectVideo(out, "webm")), "ok");
});

test("サーバーの確かめ: 残った位置情報・メタデータ・形式の食い違い・長さ・分割形式を断る", () => {
  const plain = cleaned(fixture("plain.mp4")).out;
  // 箱の名前を変えても、位置の目印は箱の木の中で見つける
  const hidden = new Uint8Array(Buffer.concat([Buffer.from(plain), box("free", box("\u00a9xyz", Buffer.from("+35.6895+139.6917/")))]));
  assert.equal(code(() => inspectVideo(hidden, "mp4")), "location");
  // 位置ではないメタデータ（題名など）が残っていても断る（ブラウザで消した形しか受けない）
  const titled = new Uint8Array(Buffer.concat([Buffer.from(plain), box("free", Buffer.from("hello"))]));
  assert.equal(code(() => inspectVideo(titled, "mp4")), "metadata");
  assert.equal(code(() => inspectVideo(plain, "mov")), "format", "中身と拡張子の食い違い");
  assert.equal(code(() => inspectVideo(text("x".repeat(64)), "mp4")), "format");
  assert.equal(code(() => inspectVideo(mkMp4({ dated: [], seconds: 61, tracks: [VIDEO(false)] }), "mp4")), "long");
  assert.equal(code(() => inspectVideo(mkMp4({ dated: [], seconds: 60.3, tracks: [VIDEO(false)] }), "mp4")), "ok", "60秒ちょうどの録画の端数は通す");
  assert.equal(code(() => cleanVideo(mkMp4({ seconds: 75, tracks: [VIDEO(false)] }))), "long", "ブラウザでも同じ長さで止める");
  assert.equal(code(() => inspectVideo(mkMp4({ tracks: [{ ...GPS }] }), "mp4")), "metadata", "映像の無い動画（位置のトラックだけ）");
  assert.equal(code(() => cleanVideo(mkMp4({ tracks: [{ ...VIDEO(false), handler: "soun" }] }))), "novideo");
  const frag = new Uint8Array(Buffer.concat([Buffer.from(plain), box("moof", full("mfhd", 0, u32b(1)))]));
  assert.equal(code(() => cleanVideo(frag)), "unsupported");
  assert.equal(code(() => inspectVideo(new Uint8Array(VIDEO_MAX_BYTES + 1), "mp4")), "big");
  assert.equal(code(() => cleanVideo(new Uint8Array(VIDEO_MAX_BYTES + 1))), "big");
  assert.equal(code(() => cleanVideo(plain.subarray(0, 900))), "broken", "途中で切れた動画");
});

/* ── WebM を手で組む（EBML。長さは 8 バイトの vint） ── */
const ebml = (id: number[], ...body: (Uint8Array | Buffer)[]) => {
  const payload = Buffer.concat(body.map((x) => Buffer.from(x)));
  const size = Buffer.alloc(8);
  size[0] = 0x01;
  size.writeUIntBE(payload.length, 2, 6);
  return Buffer.concat([Buffer.from(id), size, payload]);
};
const ebUint = (id: number[], v: number) => ebml(id, Buffer.from([(v >>> 24) & 0xff, (v >>> 16) & 0xff, (v >>> 8) & 0xff, v & 0xff]));
const ebFloat = (id: number[], v: number) => {
  const b = Buffer.alloc(8);
  b.writeDoubleBE(v);
  return ebml(id, b);
};
/** 映像1本の WebM。durationMs は Info の Duration（申告の長さ）、blocks は [Cluster の時刻, そのブロックの相対の時刻] の並び。
   seg・info・cluster は、Segment の直下・Info の中・最初の Cluster の中に足す要素 */
function mkWebm(opts: { durationMs?: number; blocks: [number, number][]; trackType?: number; seg?: Buffer[]; info?: Buffer[]; cluster?: Buffer[] }): Uint8Array {
  const head = ebml([0x1a, 0x45, 0xdf, 0xa3], ebml([0x42, 0x82], Buffer.from("webm")));
  const info = ebml(
    [0x15, 0x49, 0xa9, 0x66],
    ebUint([0x2a, 0xd7, 0xb1], 1_000_000),
    ...(opts.durationMs ? [ebFloat([0x44, 0x89], opts.durationMs)] : []),
    ...(opts.info ?? []),
  );
  const tracks = ebml([0x16, 0x54, 0xae, 0x6b], ebml([0xae], ebUint([0xd7], 1), ebUint([0x83], opts.trackType ?? 1)));
  const clusters = opts.blocks.map(([tc, rel], i) =>
    ebml(
      [0x1f, 0x43, 0xb6, 0x75],
      ebUint([0xe7], tc),
      ebml([0xa3], Buffer.from([0x81, (rel >> 8) & 0xff, rel & 0xff, 0x80]), Buffer.from("FRAME")),
      ...(i === 0 ? (opts.cluster ?? []) : []),
    ),
  );
  return new Uint8Array(Buffer.concat([head, ebml([0x18, 0x53, 0x80, 0x67], info, tracks, ...(opts.seg ?? []), ...clusters)]));
}

test("WebM: 2本をつないだ動画（2つ目の Segment）は、ブラウザでもサーバーでも断る", () => {
  const src = fixture("loc.webm");
  const twice = new Uint8Array(Buffer.concat([Buffer.from(src), Buffer.from(src)]));
  assert.equal(code(() => cleanVideo(twice)), "unsupported", "読まずに写す所を残さない");
  // ブラウザの処理を飛ばし、1本目だけ消して2本目を位置情報つきのまま付けた形
  const half = new Uint8Array(Buffer.concat([Buffer.from(cleaned(src).out), Buffer.from(src)]));
  assert.ok(hasBytes(half, LAT), "試験の形: 2本目に位置が残っている");
  assert.notEqual(code(() => inspectVideo(half, "webm")), "ok", "サーバーも通さない");
  // 末尾の 0 の詰め物だけなら受ける
  const padded = new Uint8Array(Buffer.concat([Buffer.from(cleaned(src).out), zeros(64)]));
  assert.equal(code(() => inspectVideo(padded, "webm")), "ok");
});

test("WebM: Segment の直下の知らない要素は、ブラウザで Void にし、サーバーは断る", () => {
  const { out } = cleaned(fixture("loc.webm"));
  // 消したあとの Void（0xEC）の名前を、知らない要素（0xFB）に替える。中身は同じ長さの 0
  const at = Buffer.from(out).indexOf(Buffer.from([0xec, 0x01]));
  assert.ok(at > 0, "試験の形: Void がある");
  const odd = Uint8Array.from(out);
  odd[at] = 0xfb;
  assert.equal(code(() => inspectVideo(odd, "webm")), "metadata");
  const again = cleaned(odd).out;
  assert.equal(again[at], 0xec, "ブラウザは Void に戻す");
  assert.equal(code(() => inspectVideo(again, "webm")), "ok");
});

test("中身の無い動画・申告より長い中身は断る（MP4・MOV・WebM）", () => {
  // moov が先の MOV から mdat を取り除く → 映像の中身が無い
  const fast = cleaned(fixture("loc-fast.mov")).out;
  const b = Buffer.from(fast);
  let o = 0;
  let noMdat: Uint8Array | null = null;
  while (o < b.length) {
    const size = b.readUInt32BE(o);
    if (b.toString("latin1", o + 4, o + 8) === "mdat") noMdat = new Uint8Array(Buffer.concat([b.subarray(0, o), b.subarray(o + size)]));
    o += size;
  }
  assert.ok(noMdat, "試験の形: mdat を取り除けた");
  assert.notEqual(code(() => inspectVideo(noMdat!, "mov")), "ok", "サーバーは中身の無い動画を通さない");
  assert.notEqual(code(() => cleanVideo(noMdat!)), "ok");
  // mvhd では1秒と申告し、映像の並び（stts）は 120 秒ぶん
  const liar = mkMp4({ dated: [], seconds: 1, tracks: [{ ...VIDEO(false), stts: [[4, 30_000]] }] });
  assert.equal(code(() => inspectVideo(liar, "mp4")), "long", "長さは申告だけで決めない");
  assert.equal(code(() => cleanVideo(liar)), "long");
  assert.equal(code(() => inspectVideo(mkMp4({ dated: [], seconds: 2, tracks: [{ ...VIDEO(false), stts: [[4, 500]] }] }), "mp4")), "ok", "並びが2秒なら通る");
  // WebM: Duration は1秒、ブロックは 120 秒の所にある
  assert.equal(code(() => inspectVideo(mkWebm({ durationMs: 1000, blocks: [[0, 0], [120_000, 0]] }), "webm")), "long");
  assert.equal(code(() => cleanVideo(mkWebm({ durationMs: 1000, blocks: [[0, 0], [120_000, 0]] }))), "long");
  assert.equal(code(() => inspectVideo(mkWebm({ durationMs: 1000, blocks: [[0, 0], [0, 900]] }), "webm")), "ok");
  // WebM: 映像のトラックはあるが、ブロックが1つも無い
  assert.equal(code(() => inspectVideo(mkWebm({ durationMs: 1000, blocks: [] }), "webm")), "novideo");
  assert.equal(code(() => cleanVideo(mkWebm({ durationMs: 1000, blocks: [] }))), "novideo");
});

/* ── 点検の2回目の指摘 ── */

test("細工した表（1つのチャンクに4億のサンプル）でも、すぐに終わって断る。サンプルの数・moov の大きさにも上限", () => {
  const evil = mkMp4({
    dated: [],
    tracks: [{ handler: "vide", per: 400_000_000, sizes: [], fixed: 1, count: 4, wide: false, data: ["A", "B", "C", "D"].map((x) => Buffer.from(x)) }],
  });
  assert.ok(evil.length < 1000, `試験の形: 小さいファイル（${evil.length} バイト）`);
  const t0 = performance.now();
  const server = code(() => inspectVideo(evil, "mp4"));
  const browser = code(() => cleanVideo(evil));
  const ms = performance.now() - t0;
  assert.ok(ms < 300, `すぐに終わる（${Math.round(ms)}ms かかった）`);
  assert.equal(server, "unsupported", "サーバーは断る");
  assert.equal(browser, "unsupported", "ブラウザも断る");
  // 映像のサンプルが上限（60秒 × 毎秒 480 コマ）より多い
  const many = mkMp4({ dated: [], tracks: [{ handler: "vide", per: 1, sizes: [], fixed: 1, count: 100_000, wide: false, data: [Buffer.from("A")] }] });
  assert.equal(code(() => inspectVideo(many, "mp4")), "unsupported");
  // moov が 16MB を超える動画は、ブラウザと同じくサーバーも断る
  const fat = mkMp4({ dated: [], tracks: [VIDEO(false)], extraMoov: [box("iods", zeros(17 * 1024 * 1024))] });
  assert.equal(code(() => cleanVideo(fat)), "unsupported");
  assert.equal(code(() => inspectVideo(fat, "mp4")), "unsupported");
});

test("サーバーは、作った日時の残る MP4（mvhd・tkhd・mdhd）を断る。ブラウザで消せば通る", () => {
  assert.equal(code(() => inspectVideo(mkMp4({ dated: [], tracks: [VIDEO(false)] }), "mp4")), "ok");
  for (const d of ["mvhd", "tkhd", "mdhd"] as const) {
    const src = mkMp4({ dated: [d], tracks: [VIDEO(false)] });
    assert.equal(code(() => inspectVideo(src, "mp4")), "metadata", `${d} の日時が残っている`);
    assert.equal(code(() => inspectVideo(cleaned(src).out, "mp4")), "ok", `${d}: ブラウザで消せば通る`);
  }
});

test("MP4: mdat の中の、どのトラックも指さない所（ドラレコの freeGPS のような座標）は 0 にし、サーバーは断る", () => {
  const src = mkMp4({ dated: [], tracks: [VIDEO(false)], mdatTail: Buffer.from("freeGPS LOCATION +35.6895+139.6917/") });
  assert.ok(hasBytes(src, LAT), "試験の形: mdat の最後に座標がある");
  assert.equal(code(() => inspectVideo(src, "mp4")), "metadata", "サーバーは通さない");
  const { out } = cleaned(src);
  assert.ok(!hasBytes(out, LAT) && !hasBytes(out, text("freeGPS")), "ブラウザで 0 にする");
  sameChunks(src, out);
  assert.equal(code(() => inspectVideo(out, "mp4")), "ok");
  // 古い QuickTime の PCM（stsz の大きさが 1）: 本当の大きさ（サンプル × 2チャンネル × 2バイト）を中身として残す
  const pcm = mkMp4({
    dated: [],
    tracks: [VIDEO(false), { handler: "soun", per: 4, sizes: [], fixed: 1, count: 8, wide: false, stsd: sowt(2, 16), data: [Buffer.from("P".repeat(16)), Buffer.from("Q".repeat(16))] }],
  });
  const p = cleaned(pcm).out;
  assert.ok(hasBytes(p, text("P".repeat(16))) && hasBytes(p, text("Q".repeat(16))), "音の中身は消えない");
  assert.equal(code(() => inspectVideo(p, "mp4")), "ok");
});

test("WebM: Void の中身・Info の題名と日時・Cluster の中の Tags は、ブラウザで消し、サーバーは断る", () => {
  const hide = text("LOCATION +35.6895+139.6917/");
  const one: [number, number][] = [[0, 0]];
  const cases: [string, Uint8Array][] = [
    ["Segment の直下の Void", mkWebm({ durationMs: 1000, blocks: one, seg: [ebml([0xec], hide)] })],
    ["Info の中の Void", mkWebm({ durationMs: 1000, blocks: one, info: [ebml([0xec], hide)] })],
    ["Info の題名と日時", mkWebm({ durationMs: 1000, blocks: one, info: [ebml([0x7b, 0xa9], text("My trip")), ebml([0x44, 0x61], u64b(1))] })],
    ["Cluster の中の Tags", mkWebm({ durationMs: 1000, blocks: one, cluster: [ebml([0x12, 0x54, 0xc3, 0x67], hide)] })],
    ["Cluster の中の Void", mkWebm({ durationMs: 1000, blocks: one, cluster: [ebml([0xec], hide)] })],
  ];
  assert.equal(code(() => inspectVideo(mkWebm({ durationMs: 1000, blocks: one }), "webm")), "ok", "何も足さなければ通る");
  for (const [name, src] of cases) {
    assert.notEqual(code(() => inspectVideo(src, "webm")), "ok", `${name}: サーバーは通さない`);
    const { out } = cleaned(src);
    assert.equal(out.length, src.length, `${name}: 長さは変わらない`);
    assert.ok(!hasBytes(out, LAT) && !hasBytes(out, text("My trip")), `${name}: ブラウザで消える`);
    assert.equal(code(() => inspectVideo(out, "webm")), "ok", `${name}: 消したあとは通る`);
  }
});
