/* つぶやきの動画の箱（MP4・MOV の atom、WebM の EBML 要素）を読む・書き直す。
   ・ブラウザ: 上げる前に、撮った場所（位置情報）などのメタデータの箱を消して作り直す（cleanVideo）
   ・サーバー: 置き場に移す前に、同じ箱を読み直して確かめる（inspectVideo）。ブラウザの処理を飛ばして上げられても漏らさない
   重い道具（ffmpeg.wasm など）は使わず、箱の付け外しだけで直す。映像と音の中身（mdat・Cluster）は書き換えない。
   node:test から読めるよう、import は持たない。

   ▼MP4・MOV で消す物（スマホの動画の位置情報の入り場所）
   ・moov/udta の ©xyz（Android と QuickTime の位置）・loci（3GPP の位置）
   ・moov/meta の keys・ilst（iPhone の com.apple.quicktime.location.ISO6709・機種・撮った日時）
   ・uuid の XMP（exif:GPSLatitude など）
   ・映像（vide）・音（soun）以外のトラック（GoPro の gpmd・ドローンの位置の字幕など）。トラックの中身も 0 で埋める
   ・mvhd・tkhd・mdhd の作った日時・変えた日時（0 にする）
   残すのは、上の段は ftyp・moov・mdat、moov の中は mvhd・trak・iods、trak の中は tkhd・edts・tref・mdia・tapt だけ（ほかは全部消す）。
   moov が mdat より前にある（faststart）と、moov が縮んだ分だけ mdat が前に動くので、stco・co64 の位置を直す。

   ▼WebM で消す物
   ・Tags（LOCATION などの自由な札）・Attachments・Chapters、Info の Title・DateUTC
   同じ長さの Void 要素に置き換える（長さが変わらないので、SeekHead・Cues の位置はそのまま） */

export const VIDEO_MAX_BYTES = 50 * 1024 * 1024;
export const VIDEO_MAX_SECONDS = 60;
/** 長さの余裕（60秒ちょうどで撮った動画は 60.03 秒などになる） */
export const VIDEO_SECONDS_SLACK = 0.5;
export const VIDEO_MIME = { mp4: "video/mp4", mov: "video/quicktime", webm: "video/webm" } as const;
export type VideoExt = keyof typeof VIDEO_MIME;
export const VIDEO_EXTS = Object.keys(VIDEO_MIME) as VideoExt[];

export type VideoErrorCode = "format" | "broken" | "long" | "big" | "location" | "metadata" | "novideo" | "unsupported";

export const VIDEO_MESSAGES: Record<VideoErrorCode, string> = {
  format: "MP4・MOV・WebM の動画だけ使えます。",
  broken: "動画を読み込めませんでした。別の動画でお試しください。",
  long: `動画は${VIDEO_MAX_SECONDS}秒までです。短くしてからお試しください。`,
  big: `動画は${VIDEO_MAX_BYTES / 1024 / 1024}MBまでです。`,
  location: "動画に撮った場所の情報が残っています。この画面から動画を選び直してください。",
  metadata: "動画に撮った場所などの情報が残っている可能性があります。この画面から動画を選び直してください。",
  novideo: "映像の入っていない動画は使えません。",
  unsupported: "この形式の動画は使えません。カメラで撮った動画を選んでください。",
};

export class VideoError extends Error {
  readonly code: VideoErrorCode;
  constructor(code: VideoErrorCode, detail?: string) {
    super(VIDEO_MESSAGES[code]);
    this.code = code;
    if (detail) this.cause = detail;
  }
}

/** 出来上がりの部品。range は元のファイルの [from, to)、bytes は新しく作った中身、zeros は 0 で埋める長さ */
export type VideoPart = { range: [number, number] } | { bytes: Uint8Array } | { zeros: number };

export type CleanedVideo = {
  ext: VideoExt;
  seconds: number;
  parts: VideoPart[];
  /** 出来上がりの大きさ（バイト） */
  size: number;
  /** 消した箱の名前（試験と記録のため） */
  removed: string[];
};

/* ───────────── 小道具 ───────────── */

const latin1 = (b: Uint8Array, from: number, to: number): string => {
  let s = "";
  for (let i = from; i < to; i++) s += String.fromCharCode(b[i]!);
  return s;
};
const u32 = (b: Uint8Array, o: number): number => {
  if (o + 4 > b.length) throw new VideoError("broken", "u32");
  return ((b[o]! << 24) >>> 0) + (b[o + 1]! << 16) + (b[o + 2]! << 8) + b[o + 3]!;
};
const u64 = (b: Uint8Array, o: number): number => {
  const v = u32(b, o) * 2 ** 32 + u32(b, o + 4);
  if (!Number.isSafeInteger(v)) throw new VideoError("broken", "u64");
  return v;
};
const putU32 = (b: Uint8Array, o: number, v: number) => {
  b[o] = (v >>> 24) & 0xff;
  b[o + 1] = (v >>> 16) & 0xff;
  b[o + 2] = (v >>> 8) & 0xff;
  b[o + 3] = v & 0xff;
};
const putU64 = (b: Uint8Array, o: number, v: number) => {
  putU32(b, o, Math.floor(v / 2 ** 32));
  putU32(b, o + 4, v % 2 ** 32);
};
const ascii = (s: string): Uint8Array => Uint8Array.from(s, (c) => c.charCodeAt(0));

/** 中身の中から決まった並びを探す（見つかれば true） */
export function hasBytes(hay: Uint8Array, needle: Uint8Array, from = 0, to = hay.length): boolean {
  const n = needle.length;
  if (n === 0) return false;
  const first = needle[0]!;
  for (let i = from; i <= to - n; i++) {
    if (hay[i] !== first) continue;
    let j = 1;
    while (j < n && hay[i + j] === needle[j]) j++;
    if (j === n) return true;
  }
  return false;
}

/** 位置情報の目印。長い文字の並びは偶然では出ないので、ファイルの全部で探す */
const LOCATION_LONG = ["com.apple.quicktime.location", "ISO6709", "GPSLatitude", "GPSLongitude", "exif:GPS"].map(ascii);
/** 4文字の箱の名前は、映像の中身（mdat）では偶然に出るので、箱の木（moov など）の中だけで探す */
const LOCATION_BOX = ["\u00a9xyz", "loci"].map(ascii);

/* ───────────── 形式の見分け ───────────── */

/** 中身の先頭で形式を決める（ファイル名・Content-Type は信じない）。分からなければ null */
export function sniffVideo(b: Uint8Array): VideoExt | null {
  if (b.length >= 4 && b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3) {
    try {
      return ebmlDocType(b) === "webm" ? "webm" : null;
    } catch {
      return null;
    }
  }
  if (b.length < 12) return null;
  const type = latin1(b, 4, 8);
  if (type === "ftyp") return latin1(b, 8, 12) === "qt  " ? "mov" : "mp4";
  // 古い QuickTime は ftyp が無く、いきなり moov・mdat などで始まる
  if (["moov", "mdat", "wide", "free", "skip"].includes(type)) return "mov";
  return null;
}

/* ───────────── MP4・MOV ───────────── */

type Box = { type: string; start: number; header: number; end: number };

function boxAt(b: Uint8Array, off: number, limit: number): Box {
  if (off + 8 > limit) throw new VideoError("broken", `box header @${off}`);
  let size = u32(b, off);
  const type = latin1(b, off + 4, off + 8);
  let header = 8;
  if (size === 1) {
    if (off + 16 > limit) throw new VideoError("broken", "largesize");
    size = u64(b, off + 8);
    header = 16;
  } else if (size === 0) {
    size = limit - off;
  }
  if (size < header || off + size > limit) throw new VideoError("broken", `box ${type} size`);
  return { type, start: off, header, end: off + size };
}

function boxesIn(b: Uint8Array, from: number, to: number): Box[] {
  const out: Box[] = [];
  let off = from;
  while (off < to) {
    // 末尾の詰め物（4バイト未満の 0）は無視する
    if (to - off < 8) {
      if (b.subarray(off, to).every((x) => x === 0)) break;
      throw new VideoError("broken", "trailing bytes");
    }
    const box = boxAt(b, off, to);
    out.push(box);
    off = box.end;
  }
  return out;
}

/** 中を降りて読む箱。これ以外（meta・udta など）は、消すか、そのまま写すだけ */
const CONTAINERS = new Set(["moov", "trak", "mdia", "minf", "stbl", "edts", "dinf"]);
const TOP_KEEP = new Set(["ftyp", "moov", "mdat"]);
const MOOV_KEEP = new Set(["mvhd", "trak", "iods"]);
const TRAK_KEEP = new Set(["tkhd", "edts", "tref", "mdia", "tapt"]);
/** mdia より下で消す箱（ここに無い物は残す） */
const DEEP_DROP = new Set(["udta", "meta", "uuid", "free", "skip", "wide", "XMP_", "\u00a9xyz", "loci", "Xtra", "keys", "ilst"]);
const AV_HANDLERS = new Set(["vide", "soun"]);
/** 詰め物の箱（サーバーは、中身が 0 だけなら上の段に残っていても受ける） */
const PADDING = new Set(["free", "skip", "wide"]);

type Node = { type: string; bytes: Uint8Array; kids?: Node[] };

function parseNode(b: Uint8Array, box: Box): Node {
  const bytes = b.subarray(box.start, box.end);
  if (!CONTAINERS.has(box.type)) return { type: box.type, bytes };
  return { type: box.type, bytes, kids: boxesIn(b, box.start + box.header, box.end).map((k) => parseNode(b, k)) };
}

function nodeSize(n: Node): number {
  return n.kids ? 8 + n.kids.reduce((s, k) => s + nodeSize(k), 0) : n.bytes.length;
}

function writeNode(n: Node, out: Uint8Array, at: number): number {
  if (!n.kids) {
    out.set(n.bytes, at);
    return at + n.bytes.length;
  }
  const size = nodeSize(n);
  putU32(out, at, size);
  out.set(ascii(n.type), at + 4);
  let p = at + 8;
  for (const k of n.kids) p = writeNode(k, out, p);
  return p;
}

const kid = (n: Node, type: string): Node | undefined => n.kids?.find((k) => k.type === type);
const path = (n: Node, ...types: string[]): Node | undefined => types.reduce<Node | undefined>((cur, t) => (cur ? kid(cur, t) : undefined), n);

/** トラックの種類（mdia/hdlr の handler_type。QuickTime の component subtype も同じ位置） */
function handlerOf(trak: Node): string {
  const hdlr = path(trak, "mdia", "hdlr");
  if (!hdlr || hdlr.bytes.length < 20) return "";
  return latin1(hdlr.bytes, 16, 20);
}

/** mvhd・mdhd の timescale（どちらも v0 は 20 バイト目、v1 は 28 バイト目） */
function timescaleOf(n: Node): number {
  const b = n.bytes;
  return b[8] === 1 ? u32(b, 28) : u32(b, 20);
}

/** トラックの中身の並び（stts）の長さ（秒）。申告（mvhd の duration）とは別に、映像と音の実際の長さを見る */
function sttsSeconds(trak: Node): number {
  const mdhd = path(trak, "mdia", "mdhd");
  const stts = path(trak, "mdia", "minf", "stbl", "stts");
  if (!mdhd || !stts) return 0;
  const scale = timescaleOf(mdhd);
  if (!scale) throw new VideoError("broken", "mdhd timescale 0");
  const b = stts.bytes;
  const count = u32(b, 12);
  if (16 + count * 8 > b.length) throw new VideoError("broken", "stts");
  let total = 0;
  for (let i = 0; i < count; i++) total += u32(b, 16 + i * 8) * u32(b, 20 + i * 8);
  return total / scale;
}

/** 映像と音のトラックの中身が、どれも mdat の中にあり、映像の中身が1つ以上あるかを確かめて、中身の並びの長さ（秒）を返す */
function checkMedia(top: Box[], traks: Node[]): number {
  const mdats = top.filter((x) => x.type === "mdat");
  let videoBytes = 0;
  let longest = 0;
  for (const t of traks) {
    const h = handlerOf(t);
    for (const [off, len] of chunkRanges(t)) {
      if (len === 0) continue;
      if (!mdats.some((m) => off >= m.start + m.header && off + len <= m.end)) throw new VideoError("broken", `${h} chunk outside mdat`);
      if (h === "vide") videoBytes += len;
    }
    longest = Math.max(longest, sttsSeconds(t));
  }
  if (videoBytes === 0) throw new VideoError("novideo", "no video samples");
  return longest;
}

/** mvhd の長さ（秒） */
function mvhdSeconds(mvhd: Node): number {
  const b = mvhd.bytes;
  const v1 = b[8] === 1;
  const scale = v1 ? u32(b, 28) : u32(b, 20);
  const duration = v1 ? u64(b, 32) : u32(b, 24);
  if (!scale) throw new VideoError("broken", "timescale 0");
  return duration / scale;
}

/** mvhd・tkhd・mdhd の作った日時・変えた日時を 0 にした写し */
function zeroTimes(n: Node): Node {
  const b = Uint8Array.from(n.bytes);
  const width = b[8] === 1 ? 16 : 8;
  if (b.length >= 12 + width) b.fill(0, 12, 12 + width);
  return { type: n.type, bytes: b };
}

/** 消すトラックの中身の場所（[元の位置, 長さ] の並び）。stsc・stsz（stz2）・stco（co64）から求める */
function chunkRanges(trak: Node): [number, number][] {
  const stbl = path(trak, "mdia", "minf", "stbl");
  if (!stbl) return [];
  const stco = kid(stbl, "stco") ?? kid(stbl, "co64");
  if (!stco) return [];
  const offsets = readOffsets(stco);
  if (offsets.length === 0) return [];
  const stsc = kid(stbl, "stsc");
  const sizes = sampleSizes(kid(stbl, "stsz") ?? kid(stbl, "stz2"));
  if (!stsc || !sizes) throw new VideoError("unsupported", "track tables");
  const s = stsc.bytes;
  const runs: { first: number; per: number }[] = [];
  const count = u32(s, 12);
  for (let i = 0; i < count; i++) runs.push({ first: u32(s, 16 + i * 12), per: u32(s, 20 + i * 12) });
  const out: [number, number][] = [];
  let sample = 0;
  for (let c = 0; c < offsets.length; c++) {
    const chunkNo = c + 1;
    let per = 0;
    for (const r of runs) if (r.first <= chunkNo) per = r.per;
    let len = 0;
    for (let k = 0; k < per; k++) len += sizes(sample++);
    out.push([offsets[c]!, len]);
  }
  return out;
}

function readOffsets(n: Node): number[] {
  const b = n.bytes;
  const count = u32(b, 12);
  const wide = n.type === "co64";
  const out: number[] = [];
  for (let i = 0; i < count; i++) out.push(wide ? u64(b, 16 + i * 8) : u32(b, 16 + i * 4));
  return out;
}

function sampleSizes(n: Node | undefined): ((i: number) => number) | null {
  if (!n) return null;
  const b = n.bytes;
  if (n.type === "stsz") {
    const fixed = u32(b, 12);
    const count = u32(b, 16);
    return (i) => (i >= count ? 0 : fixed || u32(b, 20 + i * 4));
  }
  const field = b[15]!;
  const count = u32(b, 16);
  return (i) => {
    if (i >= count) return 0;
    if (field === 16) return (b[20 + i * 2]! << 8) + b[21 + i * 2]!;
    if (field === 8) return b[20 + i]!;
    const v = b[20 + (i >> 1)]!;
    return i % 2 === 0 ? v >> 4 : v & 0x0f;
  };
}

/** moov の木から、残す物だけの木を作る。消した箱の名前を removed に足す */
function pruneMoov(moov: Node, removed: string[], dropTracks: Node[]): Node {
  const kids: Node[] = [];
  for (const k of moov.kids ?? []) {
    if (k.type === "mvex" || k.type === "cmov") throw new VideoError("unsupported", k.type);
    if (!MOOV_KEEP.has(k.type)) {
      removed.push(`moov/${k.type}`);
      continue;
    }
    if (k.type === "mvhd") kids.push(zeroTimes(k));
    else if (k.type === "trak") {
      const h = handlerOf(k);
      if (!AV_HANDLERS.has(h)) {
        removed.push(`trak(${h || "?"})`);
        dropTracks.push(k);
        continue;
      }
      kids.push(pruneTrak(k, removed));
    } else kids.push(k);
  }
  return { type: "moov", bytes: moov.bytes, kids };
}

function pruneTrak(trak: Node, removed: string[]): Node {
  const kids: Node[] = [];
  for (const k of trak.kids ?? []) {
    if (!TRAK_KEEP.has(k.type)) {
      removed.push(`trak/${k.type}`);
      continue;
    }
    kids.push(k.type === "tkhd" ? zeroTimes(k) : pruneDeep(k, removed));
  }
  return { type: "trak", bytes: trak.bytes, kids };
}

function pruneDeep(n: Node, removed: string[]): Node {
  if (n.type === "mdhd") return zeroTimes(n);
  if (!n.kids) return n;
  const kids: Node[] = [];
  for (const k of n.kids) {
    if (DEEP_DROP.has(k.type)) {
      removed.push(`${n.type}/${k.type}`);
      continue;
    }
    kids.push(pruneDeep(k, removed));
  }
  return { type: n.type, bytes: n.bytes, kids };
}

/** 木の中の stco・co64 を全部集める */
function offsetBoxes(n: Node, out: Node[] = []): Node[] {
  if (n.type === "stco" || n.type === "co64") out.push(n);
  for (const k of n.kids ?? []) offsetBoxes(k, out);
  return out;
}

function cleanMp4(b: Uint8Array, ext: VideoExt): CleanedVideo {
  const top = boxesIn(b, 0, b.length);
  if (top.some((x) => x.type === "moof")) throw new VideoError("unsupported", "fragmented");
  const moovs = top.filter((x) => x.type === "moov");
  if (moovs.length !== 1) throw new VideoError("broken", "moov count");
  if (moovs[0]!.end - moovs[0]!.start > 16 * 1024 * 1024) throw new VideoError("unsupported", "moov too big");

  const removed: string[] = [];
  const dropTracks: Node[] = [];
  const moov = pruneMoov(parseNode(b, moovs[0]!), removed, dropTracks);
  const mvhd = kid(moov, "mvhd");
  if (!mvhd) throw new VideoError("broken", "mvhd");
  if (!moov.kids!.some((k) => k.type === "trak" && handlerOf(k) === "vide")) throw new VideoError("novideo");
  // 長さは、申告（mvhd）と中身の並び（stts）の長い方。中身が mdat の外を指す・映像の中身が無い動画は断る
  const seconds = Math.max(
    mvhdSeconds(mvhd),
    checkMedia(
      top,
      moov.kids!.filter((k) => k.type === "trak"),
    ),
  );

  // 消すトラックの中身（mdat の中）は 0 で埋める（場所は動かさない）
  const zero: [number, number][] = dropTracks.flatMap(chunkRanges).filter(([, len]) => len > 0);

  // 上の段の並べ直し。残す箱の新しい始まりを決める
  const kept = top.filter((x) => {
    if (TOP_KEEP.has(x.type)) return true;
    removed.push(x.type);
    return false;
  });
  const moovSize = nodeSize(moov);
  const placed: { box: Box; at: number }[] = [];
  let at = 0;
  for (const box of kept) {
    placed.push({ box, at });
    at += box.type === "moov" ? moovSize : box.end - box.start;
  }
  const total = at;

  // 元の位置 → 新しい位置（映像と音の中身は mdat の中だけにある）
  const mdats = placed.filter((p) => p.box.type === "mdat");
  const mapOffset = (x: number): number => {
    const m = mdats.find((p) => x >= p.box.start + p.box.header && x <= p.box.end);
    if (!m) throw new VideoError("broken", `chunk offset ${x} outside mdat`);
    return m.at + (x - m.box.start);
  };
  for (const n of offsetBoxes(moov)) {
    const bytes = Uint8Array.from(n.bytes);
    const count = u32(bytes, 12);
    const wide = n.type === "co64";
    for (let i = 0; i < count; i++) {
      const o = 16 + i * (wide ? 8 : 4);
      const next = mapOffset(wide ? u64(bytes, o) : u32(bytes, o));
      if (wide) putU64(bytes, o, next);
      else putU32(bytes, o, next);
    }
    n.bytes = bytes;
  }

  const moovBytes = new Uint8Array(moovSize);
  writeNode(moov, moovBytes, 0);

  const parts: VideoPart[] = [];
  for (const { box } of placed) {
    if (box.type === "moov") {
      parts.push({ bytes: moovBytes });
      continue;
    }
    if (box.type !== "mdat") {
      parts.push({ range: [box.start, box.end] });
      continue;
    }
    // mdat の中の、消すトラックの場所を 0 にする
    const holes = zero
      .map(([o, len]) => [Math.max(o, box.start + box.header), Math.min(o + len, box.end)] as [number, number])
      .filter(([s, e]) => e > s)
      .sort((x, y) => x[0] - y[0]);
    let p = box.start;
    for (const [s, e] of holes) {
      if (s > p) parts.push({ range: [p, s] });
      const from = Math.max(s, p);
      if (e > from) parts.push({ zeros: e - from });
      p = Math.max(p, e);
    }
    if (p < box.end) parts.push({ range: [p, box.end] });
  }
  return { ext, seconds, parts, size: total, removed };
}

/** サーバーの確かめ（MP4・MOV）。ブラウザで直した形（残す箱だけ・映像と音のトラックだけ）でなければ断る */
function inspectMp4(b: Uint8Array): number {
  const top = boxesIn(b, 0, b.length);
  if (top.some((x) => x.type === "moof")) throw new VideoError("unsupported", "fragmented");
  // 箱の木（mdat 以外）で、位置の箱の名前を探す
  for (const x of top) {
    if (x.type === "mdat") continue;
    if (LOCATION_BOX.some((n) => hasBytes(b, n, x.start, x.end))) throw new VideoError("location", `box in ${x.type}`);
  }
  const moovs = top.filter((x) => x.type === "moov");
  if (moovs.length !== 1) throw new VideoError("broken", "moov count");
  // 上の段は ftyp・moov・mdat と、中身が空（0 だけ）の詰め物の箱だけを受ける
  const extra = top.find((x) => !TOP_KEEP.has(x.type) && !(PADDING.has(x.type) && b.subarray(x.start + x.header, x.end).every((v) => v === 0)));
  if (extra) throw new VideoError("metadata", `top ${extra.type}`);
  const moov = parseNode(b, moovs[0]!);
  let video = false;
  for (const k of moov.kids ?? []) {
    if (!MOOV_KEEP.has(k.type)) throw new VideoError("metadata", `moov/${k.type}`);
    if (k.type !== "trak") continue;
    const h = handlerOf(k);
    if (!AV_HANDLERS.has(h)) throw new VideoError("metadata", `trak ${h}`);
    if (h === "vide") video = true;
    for (const t of k.kids ?? []) if (!TRAK_KEEP.has(t.type)) throw new VideoError("metadata", `trak/${t.type}`);
    const deep = (n: Node) => {
      for (const c of n.kids ?? []) {
        if (DEEP_DROP.has(c.type)) throw new VideoError("metadata", `${n.type}/${c.type}`);
        deep(c);
      }
    };
    deep(k);
  }
  if (!video) throw new VideoError("novideo");
  const mvhd = kid(moov, "mvhd");
  if (!mvhd) throw new VideoError("broken", "mvhd");
  return Math.max(
    mvhdSeconds(mvhd),
    checkMedia(
      top,
      (moov.kids ?? []).filter((k) => k.type === "trak"),
    ),
  );
}

/* ───────────── WebM（EBML） ───────────── */

const ID = {
  EBML: 0x1a45dfa3,
  DocType: 0x4282,
  Segment: 0x18538067,
  SeekHead: 0x114d9b74,
  Info: 0x1549a966,
  Tracks: 0x1654ae6b,
  Cluster: 0x1f43b675,
  Cues: 0x1c53bb6b,
  Tags: 0x1254c367,
  Attachments: 0x1941a469,
  Chapters: 0x1043a770,
  Void: 0xec,
  TimecodeScale: 0x2ad7b1,
  Duration: 0x4489,
  Title: 0x7ba9,
  DateUTC: 0x4461,
  TrackEntry: 0xae,
  TrackType: 0x83,
  Timecode: 0xe7,
  SimpleBlock: 0xa3,
  BlockGroup: 0xa0,
  Block: 0xa1,
  TrackNumber: 0xd7,
  CRC32: 0xbf,
} as const;
const LEVEL1 = new Set<number>([ID.SeekHead, ID.Info, ID.Tracks, ID.Cluster, ID.Cues, ID.Tags, ID.Attachments, ID.Chapters]);
const WEBM_DROP = new Set<number>([ID.Tags, ID.Attachments, ID.Chapters]);
/** Segment の直下で残す要素。これ以外（Tags などと、知らない要素）は、ブラウザで Void にし、サーバーは断る */
const WEBM_KEEP = new Set<number>([ID.SeekHead, ID.Info, ID.Tracks, ID.Cluster, ID.Cues, ID.Void, ID.CRC32]);
/** Cluster の中に来る要素（Timecode・SilentTracks・Position・PrevSize・SimpleBlock・BlockGroup・EncryptedBlock・Void・CRC-32） */
const CLUSTER_KIDS = new Set<number>([ID.Timecode, 0x5854, 0xa7, 0xab, ID.SimpleBlock, ID.BlockGroup, 0xaf, ID.Void, ID.CRC32]);

type El = { id: number; start: number; data: number; end: number; unknown: boolean };

function elAt(b: Uint8Array, off: number, limit: number): El {
  const first = b[off];
  if (first === undefined || first === 0) throw new VideoError("broken", `ebml id @${off}`);
  const idLen = Math.clz32(first) - 23;
  if (idLen > 4 || off + idLen > limit) throw new VideoError("broken", "ebml id length");
  let id = 0;
  for (let i = 0; i < idLen; i++) id = id * 256 + b[off + i]!;
  const so = off + idLen;
  const s0 = b[so];
  if (s0 === undefined || s0 === 0) throw new VideoError("broken", "ebml size");
  const sizeLen = Math.clz32(s0) - 23;
  if (so + sizeLen > limit) throw new VideoError("broken", "ebml size length");
  let size = s0 & (0xff >> sizeLen);
  let allOnes = size === 0xff >> sizeLen;
  for (let i = 1; i < sizeLen; i++) {
    const x = b[so + i]!;
    if (x !== 0xff) allOnes = false;
    size = size * 256 + x;
  }
  const data = so + sizeLen;
  if (allOnes) return { id, start: off, data, end: limit, unknown: true };
  if (!Number.isSafeInteger(size) || data + size > limit) throw new VideoError("broken", "ebml element size");
  return { id, start: off, data, end: data + size, unknown: false };
}

function elsIn(b: Uint8Array, from: number, to: number): El[] {
  const out: El[] = [];
  let off = from;
  while (off < to) {
    const el = elAt(b, off, to);
    out.push(el);
    off = el.end;
  }
  return out;
}

const uint = (b: Uint8Array, el: El): number => {
  let v = 0;
  for (let i = el.data; i < el.end; i++) v = v * 256 + b[i]!;
  return v;
};

const float = (b: Uint8Array, el: El): number => {
  const view = new DataView(b.buffer, b.byteOffset + el.data, el.end - el.data);
  return el.end - el.data === 4 ? view.getFloat32(0) : el.end - el.data === 8 ? view.getFloat64(0) : NaN;
};

function ebmlDocType(b: Uint8Array): string {
  const head = elAt(b, 0, b.length);
  if (head.id !== ID.EBML || head.unknown) throw new VideoError("broken", "ebml header");
  const doc = elsIn(b, head.data, head.end).find((e) => e.id === ID.DocType);
  return doc ? latin1(b, doc.data, doc.end).replace(/\0+$/, "") : "";
}

/** Segment の直下の要素を並べる。長さの分からない Cluster は、Cluster の中に来ない要素の手前までとする。
   Segment は1つだけ。そのあとに 0 の詰め物でない中身（2つ目の Segment など）があれば断る（読まずに写す所を残さない） */
function segmentChildren(b: Uint8Array): { seg: El; kids: El[] } {
  const head = elAt(b, 0, b.length);
  const seg = elAt(b, head.end, b.length);
  if (seg.id !== ID.Segment) throw new VideoError("broken", "segment");
  if (!b.subarray(seg.end).every((x) => x === 0)) throw new VideoError("unsupported", "data after segment");
  const kids: El[] = [];
  let off = seg.data;
  while (off < seg.end) {
    // 末尾の詰め物は無視する
    if (b[off] === 0 && b.subarray(off, seg.end).every((x) => x === 0)) break;
    const el = elAt(b, off, seg.end);
    if (el.unknown) {
      if (el.id !== ID.Cluster) throw new VideoError("unsupported", "unknown-size element");
      let p = el.data;
      while (p < seg.end) {
        const c = elAt(b, p, seg.end);
        if (LEVEL1.has(c.id) || !CLUSTER_KIDS.has(c.id)) break;
        if (c.unknown) throw new VideoError("unsupported", "unknown-size child");
        p = c.end;
      }
      el.end = p;
    }
    kids.push(el);
    off = el.end;
  }
  return { seg, kids };
}

/** EBML の vint の値（Block の頭のトラック番号） */
function vintAt(b: Uint8Array, off: number, limit: number): { value: number; length: number } | null {
  const first = b[off];
  if (first === undefined || first === 0) return null;
  const length = Math.clz32(first) - 23;
  if (off + length > limit) return null;
  let value = first & (0xff >> length);
  for (let i = 1; i < length; i++) value = value * 256 + b[off + i]!;
  return { value, length };
}

/** 映像のトラックの番号 */
function webmVideoTracks(b: Uint8Array, kids: El[]): Set<number> {
  const out = new Set<number>();
  for (const tracks of kids.filter((k) => k.id === ID.Tracks)) {
    for (const t of elsIn(b, tracks.data, tracks.end).filter((e) => e.id === ID.TrackEntry)) {
      const parts = elsIn(b, t.data, t.end);
      const type = parts.find((e) => e.id === ID.TrackType);
      const num = parts.find((e) => e.id === ID.TrackNumber);
      if (type && num && uint(b, type) === 1) out.add(uint(b, num));
    }
  }
  return out;
}

/** 長さ（秒）。申告（Info の Duration）と、ブロックの実際の時刻の長い方。映像のブロックが1つも無ければ断る */
function webmSeconds(b: Uint8Array, kids: El[]): number {
  const info = kids.find((k) => k.id === ID.Info);
  const infoKids = info ? elsIn(b, info.data, info.end) : [];
  const scaleEl = infoKids.find((e) => e.id === ID.TimecodeScale);
  const scale = scaleEl ? uint(b, scaleEl) : 1_000_000;
  const durEl = infoKids.find((e) => e.id === ID.Duration);
  const d = durEl ? float(b, durEl) : NaN;
  const declared = Number.isFinite(d) && d > 0 ? d : 0;
  const video = webmVideoTracks(b, kids);
  if (video.size === 0) throw new VideoError("novideo");
  let max = -1;
  let frames = 0;
  for (const c of kids) {
    if (c.id !== ID.Cluster) continue;
    const parts = elsIn(b, c.data, c.end);
    const tcEl = parts.find((e) => e.id === ID.Timecode);
    const tc = tcEl ? uint(b, tcEl) : 0;
    for (const p of parts) {
      const block = p.id === ID.SimpleBlock ? p : p.id === ID.BlockGroup ? elsIn(b, p.data, p.end).find((e) => e.id === ID.Block) : undefined;
      if (!block) continue;
      const tn = vintAt(b, block.data, block.end);
      if (!tn) continue;
      const o = block.data + tn.length;
      if (o + 2 > block.end) continue;
      const rel = ((b[o]! << 24) >> 16) | b[o + 1]!;
      max = Math.max(max, tc + rel);
      // 時刻（2バイト）とフラグ（1バイト）のあとに中身があるブロックだけを、映像のコマとして数える
      if (video.has(tn.value) && o + 3 < block.end) frames++;
    }
  }
  if (frames === 0) throw new VideoError("novideo", "no video frames");
  return (Math.max(declared, max) * scale) / 1e9;
}

/** 長さ L の Void 要素（中身は 0） */
function voidOf(length: number): Uint8Array {
  if (length < 2) throw new VideoError("broken", "void too short");
  const out = new Uint8Array(length);
  out[0] = ID.Void;
  if (length >= 9) {
    out[1] = 0x01;
    const v = length - 9;
    for (let i = 0; i < 7; i++) out[8 - i] = Math.floor(v / 256 ** i) % 256;
  } else {
    out[1] = 0x80 | (length - 2);
  }
  return out;
}

function cleanWebm(b: Uint8Array): CleanedVideo {
  const { kids } = segmentChildren(b);
  const seconds = webmSeconds(b, kids);
  const removed: string[] = [];
  const voids: [number, number][] = [];
  for (const k of kids) {
    // Tags・Attachments・Chapters と、知らない要素は Void にする（Void はそのまま）
    if (!WEBM_KEEP.has(k.id)) {
      removed.push(`0x${k.id.toString(16)}`);
      voids.push([k.start, k.end]);
    }
    if (k.id === ID.Info) {
      for (const e of elsIn(b, k.data, k.end)) {
        if (e.id === ID.Title || e.id === ID.DateUTC) {
          removed.push(`Info/0x${e.id.toString(16)}`);
          voids.push([e.start, e.end]);
        }
      }
    }
  }
  voids.sort((x, y) => x[0] - y[0]);
  const parts: VideoPart[] = [];
  let p = 0;
  for (const [s, e] of voids) {
    if (s > p) parts.push({ range: [p, s] });
    parts.push({ bytes: voidOf(e - s) });
    p = e;
  }
  if (p < b.length) parts.push({ range: [p, b.length] });
  return { ext: "webm", seconds, parts, size: b.length, removed };
}

function inspectWebm(b: Uint8Array): number {
  const { kids } = segmentChildren(b);
  const drop = kids.find((k) => !WEBM_KEEP.has(k.id));
  if (drop) {
    const loc = ascii("LOCATION");
    const tagged = WEBM_DROP.has(drop.id) && hasBytes(b, loc, drop.start, drop.end);
    throw new VideoError(tagged ? "location" : "metadata", `0x${drop.id.toString(16)}`);
  }
  return webmSeconds(b, kids);
}

/* ───────────── 外から使う物 ───────────── */

function checkLength(seconds: number) {
  if (!Number.isFinite(seconds) || seconds <= 0) throw new VideoError("broken", "duration");
  if (seconds > VIDEO_MAX_SECONDS + VIDEO_SECONDS_SLACK) throw new VideoError("long");
}

/** ブラウザで上げる前に、位置情報などのメタデータを消した作り直しの部品を返す（だめなら VideoError） */
export function cleanVideo(b: Uint8Array): CleanedVideo {
  if (b.length === 0) throw new VideoError("broken", "empty");
  if (b.length > VIDEO_MAX_BYTES) throw new VideoError("big");
  const ext = sniffVideo(b);
  if (!ext) throw new VideoError("format");
  const out = ext === "webm" ? cleanWebm(b) : cleanMp4(b, ext);
  checkLength(out.seconds);
  return out;
}

/** 部品を1つの中身にまとめる（試験とサーバーで使う。ブラウザは Blob にまとめる） */
export function joinParts(src: Uint8Array, parts: VideoPart[]): Uint8Array {
  const size = parts.reduce((s, p) => s + ("range" in p ? p.range[1] - p.range[0] : "bytes" in p ? p.bytes.length : p.zeros), 0);
  const out = new Uint8Array(size);
  let at = 0;
  for (const p of parts) {
    if ("range" in p) {
      out.set(src.subarray(p.range[0], p.range[1]), at);
      at += p.range[1] - p.range[0];
    } else if ("bytes" in p) {
      out.set(p.bytes, at);
      at += p.bytes.length;
    } else at += p.zeros;
  }
  return out;
}

/** MP4・MOV のトラックごとの中身の場所（試験で、書き直しの前後で同じ中身を指すかを見るのに使う） */
export function trackChunks(b: Uint8Array): { handler: string; chunks: [number, number][] }[] {
  const top = boxesIn(b, 0, b.length);
  const moov = top.find((x) => x.type === "moov");
  if (!moov) throw new VideoError("broken", "moov");
  return (parseNode(b, moov).kids ?? [])
    .filter((k) => k.type === "trak")
    .map((t) => ({ handler: handlerOf(t), chunks: chunkRanges(t) }));
}

/** サーバーの確かめ。形式が ext と合い、位置情報などが残っておらず、長さが上限までなら秒を返す（だめなら VideoError） */
export function inspectVideo(b: Uint8Array, ext: VideoExt): { seconds: number } {
  if (b.length === 0) throw new VideoError("broken", "empty");
  if (b.length > VIDEO_MAX_BYTES) throw new VideoError("big");
  if (sniffVideo(b) !== ext) throw new VideoError("format");
  // 長い目印は、どの形式でもファイルの全部で探す
  if (LOCATION_LONG.some((n) => hasBytes(b, n))) throw new VideoError("location", "pattern");
  const seconds = ext === "webm" ? inspectWebm(b) : inspectMp4(b);
  checkLength(seconds);
  return { seconds };
}
