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

/** 映像と音のトラックの中身が、どれも mdat の中にあり、映像の中身が1つ以上あるかを確かめる。
   seconds は中身の並びの長さ（秒）、used は中身のある所（[始まり, 終わり) を並べてつないだ物） */
function checkMedia(top: Box[], traks: Node[]): { seconds: number; used: [number, number][] } {
  const mdats = top.filter((x) => x.type === "mdat");
  let videoBytes = 0;
  let longest = 0;
  const spans: [number, number][] = [];
  for (const t of traks) {
    const h = handlerOf(t);
    for (const [off, len] of chunkRanges(t)) {
      if (len === 0) continue;
      if (!mdats.some((m) => off >= m.start + m.header && off + len <= m.end)) throw new VideoError("broken", `${h} chunk outside mdat`);
      if (h === "vide") videoBytes += len;
      spans.push([off, off + len]);
    }
    longest = Math.max(longest, sttsSeconds(t));
  }
  if (videoBytes === 0) throw new VideoError("novideo", "no video samples");
  spans.sort((x, y) => x[0] - y[0]);
  const used: [number, number][] = [];
  for (const [s, e] of spans) {
    const last = used[used.length - 1];
    if (last && s <= last[1]) last[1] = Math.max(last[1], e);
    else used.push([s, e]);
  }
  return { seconds: longest, used };
}

/** mdat の中の、どのトラックも指さない所（[始まり, 終わり) の並び）。ドラレコの座標（freeGPS）などが入る */
function unusedInMdat(mdat: Box, used: [number, number][]): [number, number][] {
  const out: [number, number][] = [];
  let p = mdat.start + mdat.header;
  for (const [s, e] of used) {
    if (e <= p || s >= mdat.end) continue;
    if (s > p) out.push([p, s]);
    p = Math.max(p, e);
  }
  if (p < mdat.end) out.push([p, mdat.end]);
  return out;
}

/** mvhd・tkhd・mdhd に、作った日時・変えた日時が残っているか */
function hasTimes(n: Node | undefined): boolean {
  if (!n) return false;
  const b = n.bytes;
  const width = b[8] === 1 ? 16 : 8;
  return b.length >= 12 + width && b.subarray(12, 12 + width).some((v) => v !== 0);
}

/** [s, e) が 0 だけか（大きい mdat でも速いように、ふつうのループで見る） */
function allZero(b: Uint8Array, s: number, e: number): boolean {
  for (let i = s; i < e; i++) if (b[i] !== 0) return false;
  return true;
}

/** moov の大きさの上限（ブラウザもサーバーも、これより大きい箱の木は読まない） */
const MOOV_MAX_BYTES = 16 * 1024 * 1024;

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

/** 1本のトラックのサンプルの数の上限。表を細工した動画で、読むのが長く回らないように
   （映像は 60.5 秒 × 毎秒 480 コマ。音などは 60.5 秒 × 192,000（PCM は1サンプルが1つ）） */
const MAX_VIDEO_SAMPLES = Math.ceil((VIDEO_MAX_SECONDS + VIDEO_SECONDS_SLACK) * 480);
const MAX_OTHER_SAMPLES = Math.ceil((VIDEO_MAX_SECONDS + VIDEO_SECONDS_SLACK) * 192_000);

/** トラックの中身の場所（[元の位置, 長さ] の並び）。stsc・stsz（stz2）・stco（co64）から求める。
   読む回数はサンプルとチャンクの数まで（どちらも上限と、表の箱の大きさで区切る）。表の食い違いは断る */
function chunkRanges(trak: Node): [number, number][] {
  const stbl = path(trak, "mdia", "minf", "stbl");
  if (!stbl) return [];
  const stco = kid(stbl, "stco") ?? kid(stbl, "co64");
  if (!stco) return [];
  const offsets = readOffsets(stco);
  if (offsets.length === 0) return [];
  const stsc = kid(stbl, "stsc");
  const table = sampleTable(kid(stbl, "stsz") ?? kid(stbl, "stz2"));
  if (!stsc || !table) throw new VideoError("unsupported", "track tables");
  const limit = handlerOf(trak) === "vide" ? MAX_VIDEO_SAMPLES : MAX_OTHER_SAMPLES;
  // どのチャンクにもサンプルが1つ以上あるので、チャンクの数はサンプルの数より多くならない
  if (table.count > limit || offsets.length > table.count) throw new VideoError("unsupported", "sample count");
  const bytesOf = table.fixed === 1 && handlerOf(trak) === "soun" ? legacyAudioBytes(stbl) : (samples: number) => samples * table.fixed;

  const s = stsc.bytes;
  const count = u32(s, 12);
  if (count === 0 || 16 + count * 12 > s.length) throw new VideoError("broken", "stsc");
  const runs: { first: number; per: number }[] = [];
  for (let i = 0; i < count; i++) {
    const first = u32(s, 16 + i * 12);
    // 並びは1番のチャンクから、番号の小さい順
    if (i === 0 ? first !== 1 : first <= runs[i - 1]!.first) throw new VideoError("unsupported", "stsc order");
    runs.push({ first, per: u32(s, 20 + i * 12) });
  }
  const out: [number, number][] = [];
  let sample = 0;
  let r = 0;
  for (let c = 0; c < offsets.length; c++) {
    const chunkNo = c + 1;
    while (r + 1 < runs.length && runs[r + 1]!.first <= chunkNo) r++;
    const per = runs[r]!.per;
    // 1つのチャンクのサンプルの数は、残りのサンプルの数まで（4億などと書いた表で回り続けない）
    if (per === 0 || per > table.count - sample) throw new VideoError("unsupported", "stsc samples");
    let len: number;
    if (table.fixed) len = bytesOf(per);
    else {
      len = 0;
      for (let k = 0; k < per; k++) len += table.at(sample + k);
    }
    sample += per;
    out.push([offsets[c]!, len]);
  }
  return out;
}

function readOffsets(n: Node): number[] {
  const b = n.bytes;
  const count = u32(b, 12);
  const wide = n.type === "co64";
  if (16 + count * (wide ? 8 : 4) > b.length) throw new VideoError("broken", n.type);
  const out: number[] = [];
  for (let i = 0; i < count; i++) out.push(wide ? u64(b, 16 + i * 8) : u32(b, 16 + i * 4));
  return out;
}

/** サンプルの大きさの表。fixed は「みな同じ大きさ」のときの大きさ（違うときは 0）。表の数が箱に収まらなければ断る */
function sampleTable(n: Node | undefined): { count: number; fixed: number; at: (i: number) => number } | null {
  if (!n) return null;
  const b = n.bytes;
  if (n.type === "stsz") {
    const fixed = u32(b, 12);
    const count = u32(b, 16);
    if (!fixed && 20 + count * 4 > b.length) throw new VideoError("broken", "stsz");
    return { count, fixed, at: (i) => u32(b, 20 + i * 4) };
  }
  const field = b[15];
  const count = u32(b, 16);
  if ((field !== 4 && field !== 8 && field !== 16) || 20 + Math.ceil((count * field) / 8) > b.length) throw new VideoError("broken", "stz2");
  return {
    count,
    fixed: 0,
    at: (i) => {
      if (field === 16) return (b[20 + i * 2]! << 8) + b[21 + i * 2]!;
      if (field === 8) return b[20 + i]!;
      const v = b[20 + (i >> 1)]!;
      return i % 2 === 0 ? v >> 4 : v & 0x0f;
    },
  };
}

const u16 = (b: Uint8Array, o: number): number => {
  if (o + 2 > b.length) throw new VideoError("broken", "u16");
  return (b[o]! << 8) + b[o + 1]!;
};

/** 古い QuickTime の音（stsz の大きさが 1）の、サンプルの数 → 本当のバイト数。音の説明（stsd の最初の項目）の版で求め方が違う */
function legacyAudioBytes(stbl: Node): (samples: number) => number {
  const stsd = kid(stbl, "stsd");
  if (!stsd || u32(stsd.bytes, 12) < 1) throw new VideoError("unsupported", "legacy audio stsd");
  const b = stsd.bytes;
  const e = 16;
  const version = u16(b, e + 16);
  if (version === 0) {
    const perFrame = u16(b, e + 24) * (u16(b, e + 26) / 8);
    if (perFrame >= 1 && Number.isInteger(perFrame)) return (n) => n * perFrame;
  } else if (version === 1) {
    const perPacket = u32(b, e + 36);
    const perFrame = u32(b, e + 44);
    if (perPacket > 0 && perFrame > 0) return (n) => Math.ceil(n / perPacket) * perFrame;
  } else if (version === 2) {
    const bytes = u32(b, e + 64);
    const frames = u32(b, e + 68);
    if (bytes > 0 && frames > 0) return (n) => Math.ceil(n / frames) * bytes;
  }
  throw new VideoError("unsupported", "legacy audio");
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
  if (moovs[0]!.end - moovs[0]!.start > MOOV_MAX_BYTES) throw new VideoError("unsupported", "moov too big");

  const removed: string[] = [];
  const dropTracks: Node[] = [];
  const moov = pruneMoov(parseNode(b, moovs[0]!), removed, dropTracks);
  const mvhd = kid(moov, "mvhd");
  if (!mvhd) throw new VideoError("broken", "mvhd");
  if (!moov.kids!.some((k) => k.type === "trak" && handlerOf(k) === "vide")) throw new VideoError("novideo");
  // 長さは、申告（mvhd）と中身の並び（stts）の長い方。中身が mdat の外を指す・映像の中身が無い動画は断る
  const media = checkMedia(
    top,
    moov.kids!.filter((k) => k.type === "trak"),
  );
  const seconds = Math.max(mvhdSeconds(mvhd), media.seconds);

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
    // mdat の中の、残すトラック（映像と音）が指さない所を 0 にする（消すトラックの中身と、どのトラックも指さない座標など。場所は動かさない）
    const holes = unusedInMdat(box, media.used);
    let p = box.start;
    for (const [s, e] of holes) {
      if (s > p) parts.push({ range: [p, s] });
      parts.push({ zeros: e - s });
      p = e;
    }
    if (p < box.end) parts.push({ range: [p, box.end] });
    if (holes.length > 0 && !removed.includes("mdat/unused")) removed.push("mdat/unused");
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
  if (moovs[0]!.end - moovs[0]!.start > MOOV_MAX_BYTES) throw new VideoError("unsupported", "moov too big");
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
    // 作った日時・変えた日時（ブラウザで 0 にする）
    if (hasTimes(kid(k, "tkhd")) || hasTimes(path(k, "mdia", "mdhd"))) throw new VideoError("metadata", "trak times");
  }
  if (!video) throw new VideoError("novideo");
  const mvhd = kid(moov, "mvhd");
  if (!mvhd) throw new VideoError("broken", "mvhd");
  if (hasTimes(mvhd)) throw new VideoError("metadata", "mvhd times");
  const media = checkMedia(
    top,
    (moov.kids ?? []).filter((k) => k.type === "trak"),
  );
  // mdat の中の、どのトラックも指さない所は 0 だけ（ブラウザで 0 にする。座標などを残さない）
  for (const m of top.filter((x) => x.type === "mdat")) {
    for (const [s, e] of unusedInMdat(m, media.used)) {
      if (!allZero(b, s, e)) throw new VideoError("metadata", "unused mdat data");
    }
  }
  return Math.max(mvhdSeconds(mvhd), media.seconds);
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

/** Info の中で残す要素（TimecodeScale・Duration・MuxingApp・WritingApp・SegmentUID・Void・CRC-32）。
   題名（Title）・作った日時（DateUTC）・ファイル名などは、ブラウザで Void にし、サーバーは断る */
const INFO_KEEP = new Set<number>([ID.TimecodeScale, ID.Duration, 0x4d80, 0x5741, 0x73a4, ID.Void, ID.CRC32]);

type WebmDrop = { start: number; end: number; what: string; location: boolean };

/** ブラウザで Void（中身は 0）にする所。サーバーは、1つでもあれば断る。
   ・Segment の直下・Info・Cluster の中の、残す要素の外の物（Tags・Title・DateUTC・知らない要素など）
   ・中身が 0 でない Void と、4バイトでない CRC-32（Segment・SeekHead・Info・Tracks・TrackEntry・Cues・Cluster・BlockGroup の中） */
function webmDrops(b: Uint8Array, kids: El[]): WebmDrop[] {
  const out: WebmDrop[] = [];
  const loc = ascii("LOCATION");
  const add = (e: El, what: string) => out.push({ start: e.start, end: e.end, what, location: hasBytes(b, loc, e.start, e.end) });
  const sweep = (list: El[], keep: Set<number> | null, where: string, inner: boolean) => {
    for (const e of list) {
      // 中の段で長さの分からない要素は、どこまでか決められないので断る（Segment の直下の Cluster は segmentChildren が区切った）
      if (inner && e.unknown) throw new VideoError("unsupported", `unknown-size ${where}`);
      if (keep && !keep.has(e.id)) add(e, `${where}/0x${e.id.toString(16)}`);
      else if (e.id === ID.Void && !allZero(b, e.data, e.end)) add(e, `${where}/void`);
      else if (e.id === ID.CRC32 && e.end - e.data !== 4) add(e, `${where}/crc32`);
    }
  };
  sweep(kids, WEBM_KEEP, "segment", false);
  for (const k of kids) {
    if (!WEBM_KEEP.has(k.id) || k.id === ID.Void || k.id === ID.CRC32) continue;
    const inside = elsIn(b, k.data, k.end);
    if (k.id === ID.Info) sweep(inside, INFO_KEEP, "info", true);
    else if (k.id === ID.Cluster) {
      sweep(inside, CLUSTER_KIDS, "cluster", true);
      for (const g of inside) if (g.id === ID.BlockGroup) sweep(elsIn(b, g.data, g.end), null, "blockgroup", true);
    } else if (k.id === ID.Tracks) {
      sweep(inside, null, "tracks", true);
      for (const t of inside) if (t.id === ID.TrackEntry) sweep(elsIn(b, t.data, t.end), null, "track", true);
    } else sweep(inside, null, k.id === ID.Cues ? "cues" : "seekhead", true);
  }
  return out.sort((x, y) => x.start - y.start);
}

function cleanWebm(b: Uint8Array): CleanedVideo {
  const { kids } = segmentChildren(b);
  const drops = webmDrops(b, kids);
  const seconds = webmSeconds(b, kids);
  const parts: VideoPart[] = [];
  let p = 0;
  for (const { start, end } of drops) {
    if (start > p) parts.push({ range: [p, start] });
    parts.push({ bytes: voidOf(end - start) });
    p = end;
  }
  if (p < b.length) parts.push({ range: [p, b.length] });
  return { ext: "webm", seconds, parts, size: b.length, removed: drops.map((d) => d.what) };
}

function inspectWebm(b: Uint8Array): number {
  const { kids } = segmentChildren(b);
  const drops = webmDrops(b, kids);
  if (drops.length > 0) {
    const located = drops.find((d) => d.location);
    throw new VideoError(located ? "location" : "metadata", (located ?? drops[0]!).what);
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
