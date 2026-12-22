/* つぶやきの動画の位置情報を消す・確かめる（lib/video-meta.ts）。npm run test:unit で流す。
   試験の動画は tests/fixtures/video/ の小さい物（ffmpeg で作った 64×64・1秒）:
   ・plain.mp4    … 位置情報なし。moov が最後（ふつうの録画の並び）
   ・loc.mov      … iPhone と同じ名前の com.apple.quicktime.location.ISO6709（ffmpeg は moov/udta/meta に書く）と、moov/udta の ©xyz。moov が最後
   ・loc-fast.mov … 同じ位置情報で、moov が mdat より前（faststart。消すと mdat が前に動くので stco を直す）
   ・loc.webm     … Tags に LOCATION（WebM は受けないので、断る試験にだけ使う）
   作り方（ffmpeg）: -f lavfi -i color=…:s=64x64:r=10:d=1 -f lavfi -i anullsrc … -c:v libx264 -c:a aac
                    -movflags use_metadata_tags -metadata com.apple.quicktime.location.ISO6709=+35.6895+139.6917+040.000/ -metadata location=… -f mov
   ・sei.mp4      … H.264 の SEI（user_data_unregistered）に「GPS +35.6895+139.6917/」。3秒・音あり（AAC の頭の間 1024 サンプル）
                    作り方: -f lavfi -i color=…:s=64x64:r=10:d=3 -f lavfi -i sine=d=3 -c:v libx264 -c:a aac
                            -bsf:v "h264_metadata=sei_user_data=086f3693-b7b3-4f2c-9653-21492feee5b8+GPS +35.6895+139.6917/"
   ・hevc.mp4     … HEVC（hvc1）。x265 が hvcC の SEI の配列に、作った道具の名前と設定（x265）を書く。1秒
                    作り方: -f lavfi -i color=…:s=64x64:r=10:d=1 -c:v libx265 -tag:v hvc1
   ・spatial.mp4  … iPhone の空間オーディオの形: 映像・AAC の音（控え。有効の印なし）・apac の音（有効）。2本の音は同じ alternate_group。2秒
                    作り方: -f lavfi -i color=…:s=64x64:r=10:d=2 -f lavfi -i sine=f=440:d=2 -f lavfi -i sine=f=880:d=2 -map 0 -map 1 -map 2
                            -c:v libx264 -c:a aac -ac 1 -b:a 16k -metadata:s:a:1 title=APAC-TRACK で作り、2本目の音の stsd の項目の名前を apac に、
                            AAC の tkhd の flags を 0、apac を 3、どちらの alternate_group も 1 に書き換える
   co64 と、映像・音以外のトラック（GoPro の位置のような中身）は、下の mkMp4 で箱を手で組んで試す。 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  VIDEO_MAX_BYTES,
  VIDEO_EXTS,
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
/** tkhd（v0）。id はトラックの番号、flags は有効（1）・映画に使う（2）などの印、group は alternate_group */
const tkhd = (t = STAMP, id = 0, flags = 0, group = 0) =>
  box("tkhd", Buffer.from([0, 0, 0, flags]), u32b(t), u32b(t && t + 1), u32b(id), zeros(4), u32b(0), zeros(8), u16b(0), u16b(group), zeros(48));
const mdhd = (t = STAMP) => full("mdhd", 0, u32b(t), u32b(t && t + 1), u32b(1000), u32b(2000), zeros(4));
const hdlr = (h: string) => full("hdlr", 0, zeros(4), Buffer.from(h, "latin1"), zeros(12), Buffer.from("x\0"));
/** 古い QuickTime の音の説明（v0。stsz の大きさが 1 のときの本当の大きさは、チャンネル × ビット ÷ 8）。type は mp4a・sowt（PCM）など */
const sound = (type: string, channels: number, bits: number) =>
  full("stsd", 0, u32b(1), box(type, zeros(6), u16b(1), u16b(0), u16b(0), u32b(0), u16b(channels), u16b(bits), u16b(0), u16b(0), u32b(48000 * 65536)));

/** 長さつきの NAL（4バイトの長さ + 見出し + 中身） */
const nal = (head: number[], body: string | Buffer = "") => {
  const p = Buffer.concat([Buffer.from(head), Buffer.from(body)]);
  return Buffer.concat([u32b(p.length), p]);
};
/** 映像の説明の項目（見出しの 86 バイト + 子の箱） */
const visual = (type: string, ...kids: Buffer[]) => box(type, zeros(6), u16b(1), zeros(70), ...kids);
/** avcC（長さの桁数は4。SPS・PPS を1つずつ） */
const avcC = (lists: { sps?: Buffer[]; pps?: Buffer[] } = {}) => {
  const sps = lists.sps ?? [Buffer.from([0x67, 0x42, 0, 0x1e])];
  const pps = lists.pps ?? [Buffer.from([0x68, 0xce])];
  const items = (xs: Buffer[]) => xs.flatMap((x) => [u16b(x.length), x]);
  return box("avcC", Buffer.from([1, 0x42, 0, 0x1e, 0xff, 0xe0 | sps.length]), ...items(sps), Buffer.from([pps.length]), ...items(pps));
};
/** HEVC の NAL の見出し（種類 t・tid 1） */
const hevcHead = (t: number) => [(t << 1) & 0x7e, 0x01];
/** hvcC（長さの桁数は4）。arrays は [配列の種類, NAL の並び] */
const hvcC = (arrays: [number, Buffer[]][]) =>
  box(
    "hvcC",
    Buffer.from([1, 0x01, 0x60, 0, 0, 0, 0x90, 0, 0, 0, 0, 0, 0x5d, 0xf0, 0, 0xfc, 0xfd, 0xf8, 0xf8, 0, 0, 0x0f, arrays.length]),
    ...arrays.flatMap(([t, xs]) => [Buffer.from([0x80 | t]), u16b(xs.length), ...xs.flatMap((x) => [u16b(x.length), x])]),
  );
const HVCC_PARAMS: [number, Buffer[]][] = [
  [32, [Buffer.from([...hevcHead(32), 1, 2])]],
  [33, [Buffer.from([...hevcHead(33), 3, 4])]],
  [34, [Buffer.from([...hevcHead(34), 5])]],
];
const stsdOf = (...entries: Buffer[]) => full("stsd", 0, u32b(entries.length), ...entries);
const AVC1 = () => stsdOf(visual("avc1", avcC()));
/** 1つのチャンクに1つのサンプルの映像のトラック（サンプルは長さつきの NAL を並べた物） */
const frames = (stsd: Buffer, ...samples: Buffer[]): Track => ({ handler: "vide", per: 1, sizes: samples.map((s) => s.length), wide: false, data: samples, stsd });
/** 編集リスト（elst）の速さ 1.0 */
const R1 = 0x10000;

/** fixed があれば stsz は「みな同じ大きさ（fixed）が count 個」。stsd は音の説明などを差し込む。
   既定の stsd は説明が1つ（映像は avc1 + avcC、音は mp4a の形だけ）、stts は stsz と同じ数のサンプルで約2秒 */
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
  /** 組まない表（無い形を試す） */
  omit?: ("stsd" | "stts")[];
  /** stsc の行（[最初のチャンク, サンプルの数, 説明の番号]）。既定は [[1, per, 1]] */
  stsc?: [number, number, number][];
  /** stco の箱をそのまま使う（中身の場所は埋めない。数の多い表を試す） */
  rawStco?: Buffer;
  /** 編集リスト（elst）。entries は [区間の長さ（mvhd の単位）, media_time（-1 は空き）, 速さ（R1 が 1.0）] */
  elst?: { version?: 0 | 1; entries: [number, number, number][] };
  /** tkhd の印（既定は 3＝有効・映画に使う）と alternate_group（既定は 0）。トラックの番号は1から順 */
  flags?: number;
  group?: number;
  /** tref の箱（ほかのトラックの番号を指す） */
  tref?: Buffer;
};

function elstBox(e: NonNullable<Track["elst"]>) {
  const v1 = e.version === 1;
  const items = e.entries.map(([seg, time, rate]) => {
    const b = Buffer.alloc(v1 ? 20 : 12);
    if (v1) {
      b.writeBigUInt64BE(BigInt(seg), 0);
      b.writeBigInt64BE(BigInt(time), 8);
      b.writeUInt32BE(rate, 16);
    } else {
      b.writeUInt32BE(seg, 0);
      b.writeInt32BE(time, 4);
      b.writeUInt32BE(rate, 8);
    }
    return b;
  });
  return box("edts", full("elst", v1 ? 1 : 0, u32b(items.length), ...items));
}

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
        const stco =
          t.rawStco ?? (t.wide ? full("co64", 0, u32b(offs.length), ...offs.map(u64b)) : full("stco", 0, u32b(offs.length), ...offs.map(u32b)));
        const stsc = t.stsc ?? [[1, t.per, 1]];
        const desc = t.handler === "vide" ? AVC1() : full("stsd", 0, u32b(1), box(t.handler === "soun" ? "mp4a" : "mett", zeros(16)));
        const stsz =
          t.fixed !== undefined
            ? full("stsz", 0, u32b(t.fixed), u32b(t.count ?? t.sizes.length))
            : full("stsz", 0, u32b(0), u32b(t.sizes.length), ...t.sizes.map(u32b));
        const samples = t.count ?? t.sizes.length;
        const stts = t.stts ?? [[samples, Math.max(1, Math.floor(2000 / Math.max(1, samples)))]];
        const stbl = box(
          "stbl",
          ...(t.omit?.includes("stsd") ? [] : [t.stsd ?? desc]),
          ...(t.omit?.includes("stts") ? [] : [full("stts", 0, u32b(stts.length), ...stts.flatMap(([n, d]) => [u32b(n), u32b(d)]))]),
          full("stsc", 0, u32b(stsc.length), ...stsc.flatMap((r) => r.map(u32b))),
          stsz,
          stco,
        );
        const udta = t.udta ? [box("udta", box("\u00a9xyz", Buffer.from("\0\x12\0\0+35.6895+139.6917/")))] : [];
        return box(
          "trak",
          tkhd(stampOf("tkhd"), i + 1, t.flags ?? 3, t.group ?? 0),
          ...(t.tref ? [t.tref] : []),
          ...(t.elst ? [elstBox(t.elst)] : []),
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

/** 映像の中身は、長さつきの NAL（H.264 の IDR と、ふつうのスライス）。1つのサンプルが 10 バイト */
const VIDEO = (wide: boolean): Track => ({
  handler: "vide",
  per: 2,
  sizes: [10, 10, 10, 10],
  wide,
  data: [Buffer.concat([nal([0x65], "VVVVV"), nal([0x41], "VVVVV")]), Buffer.concat([nal([0x41], "WWWWW"), nal([0x41], "WWWWW")])],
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

/** H.264（長さ4バイト）の映像の中身が、書き直しのあとにどうなるか（試験の側で別に求める）。
   絵になる NAL（スライス・SPS・PPS など）はそのまま、SEI など絵にならない NAL は、見出し（種類 0）も中身も 0 になる */
const AVC_PICTURE = new Set([1, 2, 3, 4, 5, 7, 8, 9, 10, 11, 13, 14, 15, 19, 20, 21]);
function avcAfter(chunk: Buffer): Buffer {
  const out = Buffer.from(chunk);
  for (let p = 0; p < out.length; ) {
    const n = out.readUInt32BE(p);
    if (!AVC_PICTURE.has(out[p + 4]! & 0x1f)) out.fill(0, p + 4, p + 4 + n);
    p += 4 + n;
  }
  return out;
}

/** 映像のトラックの中身（チャンク）を、別のファイルの同じトラックの中身で上書きした写し（大きさが同じこと） */
function withVideoOf(target: Uint8Array, src: Uint8Array): Uint8Array {
  const out = Buffer.from(target);
  const from = trackChunks(src).find((t) => t.handler === "vide")!.chunks;
  const to = trackChunks(target).find((t) => t.handler === "vide")!.chunks;
  from.forEach(([off, len], i) => {
    const [off2, len2] = to[i]!;
    assert.equal(len2, len);
    Buffer.from(src).copy(out, off2, off, off + len);
  });
  return new Uint8Array(out);
}

/** 書き直しの前後で、残したトラックの中身（チャンク）が同じバイトを指しているか。映像は avcAfter の形と比べる */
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
      const was = Buffer.from(before.subarray(off, off + len));
      assert.deepEqual(Buffer.from(after.subarray(off2, off2 + len2)), t.handler === "vide" ? avcAfter(was) : was, `${t.handler} の ${j + 1} 番目の中身`);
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

test("形式は中身の先頭で決める（MP4・MOV）", () => {
  assert.equal(sniffVideo(fixture("plain.mp4")), "mp4");
  assert.equal(sniffVideo(fixture("loc.mov")), "mov");
  assert.equal(sniffVideo(fixture("loc.webm")), null, "WebM は受けない");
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

test("WebM は受けない: ブラウザもサーバーも「MP4 か MOV」で断る", () => {
  const src = fixture("loc.webm");
  assert.equal(sniffVideo(src), null, "WebM は使える形式に入らない");
  assert.equal(code(() => cleanVideo(src)), "format", "ブラウザは断る");
  assert.equal(code(() => inspectVideo(src, "mp4")), "format", "サーバーも断る");
  assert.match(new VideoError("format").message, /MP4 か MOV/);
  assert.deepEqual(VIDEO_EXTS, ["mp4", "mov"]);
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

test("中身の無い動画・申告より長い中身は断る（MP4・MOV）", () => {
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
  // 古い QuickTime の並び（stsz の大きさが 1）: 本当の大きさ（サンプル × 2チャンネル × 2バイト）を中身として残す
  const legacy = (type: string) =>
    mkMp4({
      dated: [],
      tracks: [
        VIDEO(false),
        { handler: "soun", per: 4, sizes: [], fixed: 1, count: 8, wide: false, stsd: sound(type, 2, 16), data: [Buffer.from("P".repeat(16)), Buffer.from("Q".repeat(16))] },
      ],
    });
  const p = cleaned(legacy("mp4a")).out;
  assert.ok(hasBytes(p, text("P".repeat(16))) && hasBytes(p, text("Q".repeat(16))), "音の中身は消えない");
  assert.equal(code(() => inspectVideo(p, "mp4")), "ok");
  // 音の形式は AAC（mp4a）だけ。PCM（sowt）は断る（点検の4回目）
  assert.equal(code(() => cleanVideo(legacy("sowt"))), "unsupported");
});

/* ── 点検の3回目（Codex）の指摘 ── */

test("箱の数の多い動画（空の mdat を10万個・moov の中の箱を5千個）でも、すぐに終わって断る", () => {
  const empties = Buffer.concat(Array.from({ length: 100_000 }, () => box("mdat")));
  const chunks = 3000;
  const manyMdat = mkMp4({
    dated: [],
    tracks: [{ handler: "vide", per: 1, sizes: Array(chunks).fill(1), wide: false, data: Array.from({ length: chunks }, () => Buffer.from("A")) }],
    top: [empties],
  });
  const manyBoxes = mkMp4({ dated: [], tracks: [VIDEO(false)], extraMoov: Array.from({ length: 5000 }, () => box("iods")) });
  for (const [name, src] of [
    ["空の mdat が10万個", manyMdat],
    ["moov の中の箱が5千個", manyBoxes],
  ] as const) {
    const t0 = performance.now();
    const server = code(() => inspectVideo(src, "mp4"));
    const browser = code(() => cleanVideo(src));
    const ms = performance.now() - t0;
    assert.ok(ms < 300, `${name}: すぐに終わる（${Math.round(ms)}ms かかった）`);
    assert.equal(server, "unsupported", `${name}: サーバーは断る`);
    assert.equal(browser, "unsupported", `${name}: ブラウザも断る`);
  }
  // ふつうの数（チャンク3千・mdat 1つ）は通る
  const plainMany = mkMp4({
    dated: [],
    tracks: [{ handler: "vide", per: 1, sizes: Array(chunks).fill(5), wide: false, data: Array.from({ length: chunks }, () => nal([0x41])) }],
  });
  assert.equal(code(() => inspectVideo(cleaned(plainMany).out, "mp4")), "ok");
});

test("時間の表（stts）・説明（stsd）が無い・空・サンプルの数の食い違う動画は断る（MP4・MOV）", () => {
  assert.equal(code(() => inspectVideo(mkMp4({ dated: [], tracks: [VIDEO(false)] }), "mp4")), "ok", "試験の形: 表がそろっていれば通る");
  const cases: [string, Partial<Track>][] = [
    ["映像の stts が無い", { omit: ["stts"] }],
    ["映像の stts が空", { stts: [] }],
    ["stts のサンプルの数が stsz と違う", { stts: [[3, 500]] }],
    ["映像の説明（stsd）が空", { stsd: full("stsd", 0, u32b(0)) }],
    ["映像の説明（stsd）が無い", { omit: ["stsd"] }],
    // stsc から数えたサンプル（2チャンク × 2 = 4）が stsz の数（6）より少ない
    ["stsc で数えたサンプルの数が stsz と違う", { sizes: [10, 10, 10, 10, 10, 10], stts: [[6, 300]] }],
  ];
  for (const [name, t] of cases) {
    const src = mkMp4({ dated: [], tracks: [{ ...VIDEO(false), ...t }] });
    assert.equal(code(() => inspectVideo(src, "mp4")), "broken", `サーバー: ${name}`);
    assert.equal(code(() => cleanVideo(src)), "broken", `ブラウザ: ${name}`);
  }
  // 音のトラックも同じ（時間の表の無い音）
  const audio: Track = { handler: "soun", per: 1, sizes: [8, 8], wide: false, data: [Buffer.from("a".repeat(8)), Buffer.from("b".repeat(8))] };
  assert.equal(code(() => inspectVideo(mkMp4({ dated: [], tracks: [VIDEO(false), audio] }), "mp4")), "ok", "試験の形: 音の表もそろっていれば通る");
  const noStts = mkMp4({ dated: [], tracks: [VIDEO(false), { ...audio, omit: ["stts"] }] });
  assert.equal(code(() => inspectVideo(noStts, "mp4")), "broken", "サーバー: 音の stts が無い");
  assert.equal(code(() => cleanVideo(noStts)), "broken", "ブラウザ: 音の stts が無い");
});

/* ── 点検の4回目（Codex）の指摘 ── */

function thrown(fn: () => unknown): VideoError {
  try {
    fn();
  } catch (e) {
    if (e instanceof VideoError) return e;
    throw e;
  }
  throw new Error("断られなかった");
}

/** 名前が type の箱を、ファイルの頭から n 番目（0 から）に見つけた所の始まり（箱の大きさの位置） */
function boxAtIndex(b: Uint8Array, type: string, n = 0): number {
  let at = -1;
  for (let i = 0; i <= n; i++) {
    at = Buffer.from(b).indexOf(type, at + 1, "latin1");
    assert.ok(at > 0, `${type} が ${n + 1} つある`);
  }
  return at - 4;
}

test("H.264 の SEI（撮った場所を書く機械がある）: 中身を 0 にし、種類を 0 に替える。長さは変えない。サーバーは SEI の残る動画を断る", () => {
  const src = fixture("sei.mp4");
  const GPS_TEXT = text("GPS +35.6895");
  assert.ok(hasBytes(src, GPS_TEXT), "試験の動画の SEI に GPS の文字がある");
  const { c, out } = cleaned(src);
  assert.ok(!hasBytes(out, GPS_TEXT), "SEI の GPS の文字が残らない");
  assert.ok(!hasBytes(out, text("x264")), "x264 が SEI に書いた設定も残らない");
  assert.ok(c.removed.includes("video/nal"), c.removed.join(","));
  sameChunks(src, out);
  assert.equal(code(() => inspectVideo(out, "mp4")), "ok");
  // ほかは直した形で、映像の中身だけ元に戻す（SEI が残る）と、サーバーは断る
  assert.equal(code(() => inspectVideo(withVideoOf(out, src), "mp4")), "metadata");
  // 付属の動画（x264 の SEI がある）も同じ
  for (const name of ["plain.mp4", "loc.mov", "loc-fast.mov"]) {
    const f = fixture(name);
    const o = cleaned(f).out;
    assert.ok(hasBytes(f, text("x264")) && !hasBytes(o, text("x264")), `${name}: SEI が消える`);
    assert.equal(code(() => inspectVideo(withVideoOf(o, f), name.endsWith(".mov") ? "mov" : "mp4")), "metadata", `${name}: SEI を戻すと断る`);
  }
});

test("H.264: 絵にならない NAL（決まっていない種類 24 など）も 0 にする。サーバーは中身の残る物を断る", () => {
  const src = mkMp4({ dated: [], tracks: [frames(AVC1(), Buffer.concat([nal([0x18], "GPS +35.6895+139.6917/"), nal([0x65], "IIII")]), nal([0x41], "PP"))] });
  assert.equal(code(() => inspectVideo(src, "mp4")), "metadata", "サーバーは断る");
  const { out } = cleaned(src);
  assert.ok(!hasBytes(out, LAT), "中身が残らない");
  assert.ok(hasBytes(out, text("IIII")) && hasBytes(out, text("PP")), "絵の中身は残る");
  assert.equal(code(() => inspectVideo(out, "mp4")), "ok");
  // avcC に SPS・PPS でない NAL（SEI）があれば断る（ふつうの録画には無い）
  const odd = mkMp4({ dated: [], tracks: [{ ...VIDEO(false), stsd: stsdOf(visual("avc1", avcC({ sps: [Buffer.from([0x06, 0x05, 0x10, ...text("GPS")])] }))) }] });
  assert.equal(code(() => cleanVideo(odd)), "unsupported");
  assert.notEqual(code(() => inspectVideo(odd, "mp4")), "ok");
});

test("NAL の長さが 0・サンプルの終わりを越える・長さの桁が足りない動画は、壊れた動画として断る", () => {
  const cases: [string, Buffer][] = [
    ["長さが 0", Buffer.concat([u32b(0), Buffer.from([0x65, 1, 2, 3, 4, 5])])],
    ["サンプルの終わりを越える", Buffer.concat([u32b(20), Buffer.from([0x65, 1, 2, 3, 4, 5])])],
    ["長さの桁が足りない", Buffer.concat([nal([0x65], "VVV"), Buffer.from([0, 0])])],
  ];
  for (const [name, sample] of cases) {
    const src = mkMp4({ dated: [], tracks: [frames(AVC1(), sample)] });
    assert.equal(code(() => cleanVideo(src)), "broken", `ブラウザ: ${name}`);
    assert.equal(code(() => inspectVideo(src, "mp4")), "broken", `サーバー: ${name}`);
  }
});

test("HEVC の SEI: サンプルの中は 0 にして種類を 48 に、hvcC の SEI の配列は外す。サーバーは残る物を断る", () => {
  const src = fixture("hevc.mp4");
  assert.ok(hasBytes(src, text("x265")), "試験の動画に x265 の SEI がある");
  const { out } = cleaned(src);
  assert.ok(!hasBytes(out, text("x265")), "hvcC の SEI の配列と、作った道具の名前が残らない");
  assert.equal(code(() => inspectVideo(out, "mp4")), "ok");

  const SEI = Buffer.from([...hevcHead(39), ...text("GPS +35.6895+139.6917/")]);
  const IDR = nal(hevcHead(19), "IIII");
  const mk = (stsd: Buffer, ...samples: Buffer[]) => mkMp4({ dated: [], tracks: [frames(stsd, ...samples)] });
  // hvcC の配列に SEI がある
  const inConfig = mk(stsdOf(visual("hvc1", hvcC([...HVCC_PARAMS, [39, [SEI]]]))), IDR);
  assert.equal(code(() => inspectVideo(inConfig, "mp4")), "metadata", "サーバー: hvcC の SEI");
  const a = cleaned(inConfig).out;
  assert.ok(!hasBytes(a, LAT), "hvcC の SEI の配列を外す");
  assert.ok(hasBytes(a, Buffer.from([...hevcHead(33), 3, 4])), "SPS は残る");
  assert.equal(code(() => inspectVideo(a, "mp4")), "ok");
  // hvcC の配列のあとに余り（文字）がある: ブラウザは外し、サーバーは断る
  const tailed = mkMp4({ dated: [], tracks: [frames(stsdOf(visual("hvc1", box("hvcC", hvcC(HVCC_PARAMS).subarray(8), Buffer.from("GPS-TAIL")))), IDR)] });
  assert.equal(code(() => inspectVideo(tailed, "mp4")), "metadata", "サーバー: hvcC の余り");
  const t2 = cleaned(tailed).out;
  assert.ok(!hasBytes(t2, text("GPS-TAIL")), "ブラウザで外す");
  assert.equal(code(() => inspectVideo(t2, "mp4")), "ok");
  // サンプルに SEI（前・後ろ）と、決まっていない種類（50）がある
  const inSample = mk(
    stsdOf(visual("hvc1", hvcC(HVCC_PARAMS))),
    Buffer.concat([nal(hevcHead(39), "GPS +35.6895"), IDR, nal(hevcHead(40), "139.6917")]),
    Buffer.concat([nal(hevcHead(50), "GPS-UNSPEC"), nal(hevcHead(1), "PPPP")]),
  );
  assert.equal(code(() => inspectVideo(inSample, "mp4")), "metadata", "サーバー: サンプルの SEI");
  const b = cleaned(inSample).out;
  assert.ok(!hasBytes(b, LAT) && !hasBytes(b, text("GPS")), "サンプルの SEI と決まっていない種類の中身が残らない");
  assert.ok(hasBytes(b, text("IIII")) && hasBytes(b, text("PPPP")), "絵の中身は残る");
  assert.equal(code(() => inspectVideo(b, "mp4")), "ok");
  // Dolby Vision（iPhone の HDR）の RPU（種類 62）は、説明に dvvC があるときだけ残す（絵の明るさの決まり。位置は入らない）
  const rpu = nal(hevcHead(62), "RPU-DATA");
  const dv = cleaned(mk(stsdOf(visual("hvc1", hvcC(HVCC_PARAMS), box("dvvC", zeros(24)))), Buffer.concat([IDR, rpu]))).out;
  assert.ok(hasBytes(dv, text("RPU-DATA")), "Dolby Vision の RPU は残る");
  assert.equal(code(() => inspectVideo(dv, "mp4")), "ok");
  const noDv = mk(stsdOf(visual("hvc1", hvcC(HVCC_PARAMS))), Buffer.concat([IDR, rpu]));
  assert.ok(!hasBytes(cleaned(noDv).out, text("RPU-DATA")), "dvvC が無ければ 0 にする");
  assert.equal(code(() => inspectVideo(noDv, "mp4")), "metadata");
});

test("編集リスト（elst）: ふつうの形（頭の間・頭の空きだけ）は通し、切り取った形は「書き出し直して」で断る", () => {
  assert.match(new VideoError("edited").message, /アプリで切り取った動画は、いったん保存（書き出し）し直してから上げてください/);
  const sei = fixture("sei.mp4");
  assert.equal(code(() => cleanVideo(sei)), "ok", "ffmpeg の録画（映像は B フレームの遅れ 0.2 秒、音は AAC の頭の間 1024）は通る");
  // 3秒の動画の映像の区間を半分（1.5秒）にする / 音の区間を半分にする
  const halved = (src: Uint8Array, n: number) => {
    const half = Buffer.from(src);
    const at = boxAtIndex(half, "elst", n);
    half.writeUInt32BE(half.readUInt32BE(at + 16) / 2, at + 16);
    return new Uint8Array(half);
  };
  const ok = cleaned(sei).out;
  assert.equal(code(() => inspectVideo(ok, "mp4")), "ok", "試験の形: 直した形はサーバーを通る");
  for (const n of [0, 1]) {
    const what = n === 0 ? "映像" : "音";
    assert.equal(code(() => cleanVideo(halved(sei, n))), "edited", `ブラウザ: ${what}の区間が半分`);
    assert.equal(code(() => inspectVideo(halved(ok, n), "mp4")), "edited", `サーバー: ${what}の区間が半分`);
  }
  const mk = (elst: NonNullable<Track["elst"]>) => mkMp4({ dated: [], tracks: [{ ...VIDEO(false), elst }] });
  const cases: [string, NonNullable<Track["elst"]>, VideoErrorCode | "ok"][] = [
    ["区間が中身と同じ", { entries: [[2000, 0, R1]] }, "ok"],
    ["頭の間 0.3 秒", { entries: [[1700, 300, R1]] }, "ok"],
    ["頭の空き 0.3 秒", { entries: [[300, -1, R1], [2000, 0, R1]] }, "ok"],
    ["版 1 の形", { version: 1, entries: [[2000, 0, R1]] }, "ok"],
    ["区間が半分", { entries: [[1000, 0, R1]] }, "edited"],
    ["版 1 で区間が半分", { version: 1, entries: [[1000, 0, R1]] }, "edited"],
    ["区間が中身より長い", { entries: [[3000, 0, R1]] }, "edited"],
    ["切り貼り（区間が2つ）", { entries: [[1000, 0, R1], [1000, 1000, R1]] }, "edited"],
    ["速さが2", { entries: [[1000, 0, 2 * R1]] }, "edited"],
    ["速さの端数", { entries: [[2000, 0, R1 + 1]] }, "edited"],
    ["頭の空きが長い（0.8 秒）", { entries: [[800, -1, R1], [2000, 0, R1]] }, "edited"],
    ["始まりが遅い（0.8 秒）", { entries: [[1200, 800, R1]] }, "edited"],
    ["空きだけ", { entries: [[2000, -1, R1]] }, "edited"],
    ["項目が3つ", { entries: [[100, -1, R1], [100, -1, R1], [2000, 0, R1]] }, "edited"],
  ];
  for (const [name, elst, want] of cases) {
    const src = mk(elst);
    assert.equal(code(() => cleanVideo(src)), want, `ブラウザ: ${name}`);
    assert.equal(code(() => inspectVideo(src, "mp4")), want, `サーバー: ${name}`);
  }
});

test("サンプルの説明: stsc の説明の番号は 1 から stsd の数まで。説明の種類は avc1・avc3・hvc1・hev1・mp4a だけ", () => {
  // 付属の動画の stsc の説明の番号を 2 にする（stsd の説明は1つ）
  const sei = Buffer.from(fixture("sei.mp4"));
  const at = boxAtIndex(sei, "stsc");
  for (let i = 0; i < sei.readUInt32BE(at + 12); i++) sei.writeUInt32BE(2, at + 24 + i * 12);
  assert.equal(code(() => cleanVideo(sei)), "broken", "ブラウザ: 無い説明の番号");
  const two = (no: number) => mkMp4({ dated: [], tracks: [{ ...VIDEO(false), stsd: stsdOf(visual("avc1", avcC()), visual("avc1", avcC())), stsc: [[1, 2, no]] }] });
  assert.equal(code(() => inspectVideo(two(2), "mp4")), "ok", "説明が2つなら 2 は通る");
  for (const no of [0, 3]) {
    assert.equal(code(() => cleanVideo(two(no))), "broken", `ブラウザ: 番号 ${no}`);
    assert.equal(code(() => inspectVideo(two(no), "mp4")), "broken", `サーバー: 番号 ${no}`);
  }
  // 2つ目の説明が使えない形式（mp4v）
  const mixed = mkMp4({ dated: [], tracks: [{ ...VIDEO(false), stsd: stsdOf(visual("avc1", avcC()), visual("mp4v")) }] });
  assert.equal(code(() => cleanVideo(mixed)), "unsupported");
  assert.equal(code(() => inspectVideo(mixed, "mp4")), "unsupported");
  // 映像の説明に avcC が無い
  const bare = mkMp4({ dated: [], tracks: [{ ...VIDEO(false), stsd: stsdOf(visual("avc1")) }] });
  assert.equal(code(() => cleanVideo(bare)), "unsupported");
});

test("チャンクの数は、表の見出しで先に照らす（16MB の moov に 390 万件の stco でも、配列を作る前に断る）", () => {
  const N = 3_900_000;
  const huge = mkMp4({ dated: [], tracks: [{ ...VIDEO(false), rawStco: full("stco", 0, u32b(N), zeros(N * 4)) }] });
  const t0 = performance.now();
  const server = thrown(() => inspectVideo(huge, "mp4"));
  const browser = thrown(() => cleanVideo(huge));
  const ms = performance.now() - t0;
  assert.equal(server.code, "unsupported");
  assert.equal(server.cause, "chunk count", "サーバー: 見出しの数で断る");
  assert.equal(browser.cause, "chunk count", "ブラウザ: 見出しの数で断る");
  assert.ok(ms < 2000, `${Math.round(ms)}ms`);
  // stsc の行の数がチャンクの数より多い
  const rows = mkMp4({ dated: [], tracks: [{ ...VIDEO(false), stsc: [[1, 2, 1], [2, 2, 1], [3, 2, 1]] }] });
  assert.equal(thrown(() => inspectVideo(rows, "mp4")).cause, "stsc count");
});

/* ── 点検の5回目（Opus の点検役）の指摘 ── */

/** トラックごとの印（tkhd の v0 を読む）と tref の参照 */
function tracksOf(b: Uint8Array) {
  const buf = Buffer.from(b);
  const kids = (o: number, e: number) => {
    const xs: { type: string; o: number; e: number }[] = [];
    while (o + 8 <= e) {
      const s = buf.readUInt32BE(o);
      xs.push({ type: buf.toString("latin1", o + 4, o + 8), o, e: o + s });
      o += s;
    }
    return xs;
  };
  const moov = kids(0, buf.length).find((x) => x.type === "moov")!;
  return kids(moov.o + 8, moov.e)
    .filter((x) => x.type === "trak")
    .map((t) => {
      const tk = kids(t.o + 8, t.e);
      const th = tk.find((x) => x.type === "tkhd")!;
      const mdia = tk.find((x) => x.type === "mdia")!;
      const h = kids(mdia.o + 8, mdia.e).find((x) => x.type === "hdlr")!;
      const tref = tk.find((x) => x.type === "tref");
      const refs = tref
        ? kids(tref.o + 8, tref.e).map((r): [string, number[]] => [r.type, Array.from({ length: (r.e - r.o - 8) / 4 }, (_, i) => buf.readUInt32BE(r.o + 8 + i * 4))])
        : [];
      return { handler: buf.toString("latin1", h.o + 16, h.o + 20), id: buf.readUInt32BE(th.o + 20), enabled: buf[th.o + 11]! & 1, group: buf.readUInt16BE(th.o + 42), refs };
    });
}

test("iPhone の空間オーディオ（AAC と apac の2本の音）: apac のトラックを外し（中身も 0）、控えだった AAC を有効にして通す", () => {
  const src = fixture("spatial.mp4");
  assert.deepEqual(
    tracksOf(src).map((t) => [t.handler, t.enabled, t.group]),
    [
      ["vide", 1, 0],
      ["soun", 0, 1],
      ["soun", 1, 1],
    ],
    "試験の形: AAC は控え（有効の印なし）、apac が有効、2本の音は同じ組",
  );
  const { c, out } = cleaned(src);
  assert.ok(c.removed.includes("trak(soun:apac)"), c.removed.join(","));
  assert.ok(!hasBytes(out, text("apac")) && !hasBytes(out, text("APAC-TRACK")), "apac の説明と題名が残らない");
  const after = tracksOf(out);
  assert.deepEqual(
    after.map((t) => t.handler),
    ["vide", "soun"],
  );
  assert.equal(after[1]!.enabled, 1, "残した AAC は有効（Safari で音が出ない形を残さない）");
  // 映像と AAC の中身はそのまま、apac の中身（mdat の中）は 0
  const [v0, a0, p0] = trackChunks(src);
  const [v1, a1] = trackChunks(out);
  const shift = v1!.chunks[0]![0] - v0!.chunks[0]![0];
  a0!.chunks.forEach(([off, len], i) => assert.deepEqual(Buffer.from(out.subarray(a1!.chunks[i]![0], a1!.chunks[i]![0] + len)), Buffer.from(src.subarray(off, off + len))));
  for (const [off, len] of p0!.chunks) assert.ok(out.subarray(off + shift, off + shift + len).every((x) => x === 0), "apac の中身は 0");
  assert.equal(code(() => inspectVideo(out, "mp4")), "ok");
  assert.notEqual(code(() => inspectVideo(src, "mp4")), "ok", "サーバーは、mp4a でない音が残っていれば断る");
});

test("使えない形式のトラックは外す（音は mp4a 以外・映像は avc1・avc3・hvc1・hev1 以外）。外して音か映像が無くなる動画は断る。tref の参照も直す", () => {
  const AAC: Track = { handler: "soun", per: 1, sizes: [8, 8], wide: false, data: [Buffer.from("a".repeat(8)), Buffer.from("b".repeat(8))] };
  // 音が PCM（sowt）だけ: 外すと音が無くなるので断る
  const pcm = mkMp4({ dated: [], tracks: [VIDEO(false), { ...AAC, stsd: sound("sowt", 1, 16), data: [Buffer.from("PCM-ONLY")] , sizes: [8], per: 1 }] });
  assert.equal(code(() => cleanVideo(pcm)), "unsupported", "音が AAC でない物だけ");
  // 使えない形式（mp4v）の映像のトラックが、もう1本ある: 外して通す。中身も 0
  const extra = mkMp4({ dated: [], tracks: [VIDEO(false), { ...VIDEO(false), stsd: stsdOf(visual("mp4v")), data: [Buffer.from("MP4V-SECRET-0000-0000"), Buffer.from("MP4V-SECRET-1111-1111")] }] });
  const e = cleaned(extra);
  assert.ok(e.c.removed.includes("trak(vide:mp4v)"), e.c.removed.join(","));
  assert.ok(!hasBytes(e.out, text("MP4V-SECRET")));
  assert.equal(code(() => inspectVideo(e.out, "mp4")), "ok");
  // 映像が使えない形式だけ: 断る
  assert.equal(code(() => cleanVideo(mkMp4({ dated: [], tracks: [{ ...VIDEO(false), stsd: stsdOf(visual("mp4v")) }] }))), "unsupported");
  // tref: 外したトラック（3番の apac）を指す参照を外し、残すトラックへの参照は残す
  const refs = mkMp4({
    dated: [],
    tracks: [
      { ...VIDEO(false), tref: box("tref", box("cdep", u32b(2), u32b(3)), box("vdep", u32b(3))) },
      { ...AAC, flags: 0, group: 1, tref: box("tref", box("fall", u32b(3))) },
      { ...AAC, stsd: stsdOf(box("apac", zeros(28))), group: 1, data: [Buffer.from("APAC-000"), Buffer.from("APAC-111")] },
    ],
  });
  const r = cleaned(refs).out;
  const t = tracksOf(r);
  assert.deepEqual(t[0]!.refs, [["cdep", [2]]], "映像の参照は、残す音（2番）だけ");
  assert.deepEqual(t[1]!.refs, [], "外した apac だけを指す tref は外す");
  assert.equal(t[1]!.enabled, 1);
  assert.ok(!hasBytes(r, text("APAC-")));
  assert.equal(code(() => inspectVideo(r, "mp4")), "ok");
});

test("50MB の目安（スマホの標準の画質で iPhone は約50秒・Android は約20〜30秒）を、大きすぎるときの文に出す", () => {
  const m = new VideoError("big").message;
  assert.match(m, /50MB/);
  assert.match(m, /iPhone は約50秒/);
  assert.match(m, /Android は約20〜30秒/);
  assert.match(m, /画質を下げるか短く切って/);
});
