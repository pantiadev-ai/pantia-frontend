/* つぶやきの動画の箱（MP4・MOV の atom）を読む・書き直す。受けるのはスマホで撮る MP4（Android）と MOV（iPhone）だけ（WebM は受けない）。
   ・ブラウザ: 上げる前に、撮った場所（位置情報）などのメタデータの箱を消して作り直す（cleanVideo）
   ・サーバー: 置き場に移す前に、同じ箱を読み直して確かめる（inspectVideo）。ブラウザの処理を飛ばして上げられても漏らさない
   重い道具（ffmpeg.wasm など）は使わず、箱の付け外しだけで直す。映像と音の中身は書き換えない（どのトラックも指さない所は 0 にする）。
   node:test から読めるよう、import は持たない。

   ▼MP4・MOV で消す物（スマホの動画の位置情報の入り場所）
   ・moov/udta の ©xyz（Android と QuickTime の位置）・loci（3GPP の位置）
   ・moov/meta の keys・ilst（iPhone の com.apple.quicktime.location.ISO6709・機種・撮った日時）
   ・uuid の XMP（exif:GPSLatitude など）
   ・映像（vide）・音（soun）以外のトラック（GoPro の gpmd・ドローンの位置の字幕など）。トラックの中身も 0 で埋める
   ・mvhd・tkhd・mdhd の作った日時・変えた日時（0 にする）
   残すのは、上の段は ftyp・moov・mdat、moov の中は mvhd・trak・iods、trak の中は tkhd・edts・tref・mdia・tapt だけ（ほかは全部消す）。
   moov が mdat より前にある（faststart）と、moov が縮んだ分だけ mdat が前に動くので、stco・co64 の位置を直す。

   ▼WebM は受けない（2026-12-22 の決め）
   スマホで撮る動画は MP4 と MOV。WebM は、点検のたびに読み落としの穴（字幕・メタデータのトラック、ブロックの長さ、要素の数）が出たので、
   ブラウザもサーバーも「MP4 か MOV」で断る（形式の見分けで null）。 */

export const VIDEO_MAX_BYTES = 50 * 1024 * 1024;
export const VIDEO_MAX_SECONDS = 60;
/** 長さの余裕（60秒ちょうどで撮った動画は 60.03 秒などになる） */
export const VIDEO_SECONDS_SLACK = 0.5;
export const VIDEO_MIME = { mp4: "video/mp4", mov: "video/quicktime" } as const;
export type VideoExt = keyof typeof VIDEO_MIME;
export const VIDEO_EXTS = Object.keys(VIDEO_MIME) as VideoExt[];

export type VideoErrorCode = "format" | "broken" | "long" | "big" | "location" | "metadata" | "novideo" | "unsupported";

export const VIDEO_MESSAGES: Record<VideoErrorCode, string> = {
  format: "MP4 か MOV の動画を選んでください。",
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

/** 中身の先頭で形式を決める（ファイル名・Content-Type は信じない）。MP4・MOV でなければ null（WebM も null） */
export function sniffVideo(b: Uint8Array): VideoExt | null {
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

/** 箱の数の上限。上の段（ftyp・moov・mdat など）と moov の木。細工した動画で、読む・照らすのが長く回らないように
   （ふつうの録画は、上の段が 10 個まで、moov の木が数百個まで） */
const MAX_TOP_BOXES = 64;
const MAX_MOOV_BOXES = 4096;
type Budget = { left: number };

function boxesIn(b: Uint8Array, from: number, to: number, budget: Budget): Box[] {
  const out: Box[] = [];
  let off = from;
  while (off < to) {
    if (--budget.left < 0) throw new VideoError("unsupported", "too many boxes");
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

function parseNode(b: Uint8Array, box: Box, budget: Budget = { left: MAX_MOOV_BOXES }): Node {
  const bytes = b.subarray(box.start, box.end);
  if (!CONTAINERS.has(box.type)) return { type: box.type, bytes };
  return { type: box.type, bytes, kids: boxesIn(b, box.start + box.header, box.end, budget).map((k) => parseNode(b, k, budget)) };
}

/** 上の段の箱（数の上限つき） */
const topBoxes = (b: Uint8Array): Box[] => boxesIn(b, 0, b.length, { left: MAX_TOP_BOXES });

/** 並んだ物（始まりの順・重ならない）から、始まりが x 以下で最も後ろの物の番号（無ければ -1）。二分探索 */
function lastAtOrBefore<T>(xs: T[], x: number, startOf: (t: T) => number): number {
  let lo = 0;
  let hi = xs.length - 1;
  let hit = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (startOf(xs[mid]!) <= x) {
      hit = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return hit;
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

/** トラックの中身の並び（stts）の長さ（秒）。申告（mvhd の duration）とは別に、映像と音の実際の長さを見る。
   stts は必ず要り、サンプルの数は stsz の数（samples）と同じこと。長さが 0 のトラックも断る */
function sttsSeconds(trak: Node, samples: number): number {
  const mdhd = path(trak, "mdia", "mdhd");
  const stts = path(trak, "mdia", "minf", "stbl", "stts");
  if (!mdhd || !stts) throw new VideoError("broken", "no stts");
  const scale = timescaleOf(mdhd);
  if (!scale) throw new VideoError("broken", "mdhd timescale 0");
  const b = stts.bytes;
  const count = u32(b, 12);
  if (count === 0 || 16 + count * 8 > b.length) throw new VideoError("broken", "stts");
  let total = 0;
  let n = 0;
  for (let i = 0; i < count; i++) {
    const k = u32(b, 16 + i * 8);
    n += k;
    total += k * u32(b, 20 + i * 8);
  }
  if (n !== samples) throw new VideoError("broken", "stts samples");
  if (total <= 0) throw new VideoError("broken", "stts duration");
  return total / scale;
}

/** 中身の説明（stsd）が1つ以上あり、最初の説明が箱に収まること（映像・音の形式が分からない動画は再生できない） */
function checkDescription(trak: Node) {
  const stsd = path(trak, "mdia", "minf", "stbl", "stsd");
  if (!stsd || stsd.bytes.length < 24 || u32(stsd.bytes, 12) < 1) throw new VideoError("broken", "stsd");
  const size = u32(stsd.bytes, 16);
  if (size < 8 || 16 + size > stsd.bytes.length) throw new VideoError("broken", "stsd entry");
}

/** 1つの動画のチャンクの数の上限（全部のトラックで）。ふつうの 60 秒の録画は数千 */
const MAX_CHUNKS = 250_000;

/** 映像と音のトラックの中身が、どれも mdat の中にあり、映像の中身が1つ以上あるかを確かめる。
   seconds は中身の並びの長さ（秒）、used は中身のある所（[始まり, 終わり) を並べてつないだ物） */
function checkMedia(top: Box[], traks: Node[]): { seconds: number; used: [number, number][] } {
  // 上の段の箱はファイルの順に並び、重ならない（始まりで二分探索できる）
  const mdats = top.filter((x) => x.type === "mdat");
  let videoBytes = 0;
  let longest = 0;
  let chunks = 0;
  const spans: [number, number][] = [];
  for (const t of traks) {
    const h = handlerOf(t);
    checkDescription(t);
    const { ranges, samples } = chunkRanges(t);
    chunks += ranges.length;
    if (chunks > MAX_CHUNKS) throw new VideoError("unsupported", "chunk count");
    for (const [off, len] of ranges) {
      if (len === 0) continue;
      const m = mdats[lastAtOrBefore(mdats, off, (x) => x.start + x.header)];
      if (!m || off + len > m.end) throw new VideoError("broken", `${h} chunk outside mdat`);
      if (h === "vide") videoBytes += len;
      spans.push([off, off + len]);
    }
    longest = Math.max(longest, sttsSeconds(t, samples));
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
  // used は始まりの順に並び、重ならない。mdat の始まりより前で終わる物は飛ばす（二分探索）
  for (let i = Math.max(0, lastAtOrBefore(used, p, (u) => u[0])); i < used.length; i++) {
    const [s, e] = used[i]!;
    if (s >= mdat.end) break;
    if (e <= p) continue;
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

/** トラックの中身の場所（ranges は [元の位置, 長さ] の並び）と、サンプルの数。stsc・stsz（stz2）・stco（co64）から求める。
   表はどれも要る。読む回数はサンプルとチャンクの数まで（どちらも上限と、表の箱の大きさで区切る）。表の食い違いは断る */
function chunkRanges(trak: Node): { ranges: [number, number][]; samples: number } {
  const stbl = path(trak, "mdia", "minf", "stbl");
  if (!stbl) throw new VideoError("broken", "no stbl");
  const stco = kid(stbl, "stco") ?? kid(stbl, "co64");
  if (!stco) throw new VideoError("broken", "no stco");
  const offsets = readOffsets(stco);
  if (offsets.length === 0) throw new VideoError("broken", "empty track");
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
  // stsc で数えたサンプルの数は、stsz の数と同じ（足りない・余る表は再生できない）
  if (sample !== table.count) throw new VideoError("broken", "stsc samples");
  return { ranges: out, samples: table.count };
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
  const top = topBoxes(b);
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
    const m = mdats[lastAtOrBefore(mdats, x, (p) => p.box.start + p.box.header)];
    if (!m || x > m.box.end) throw new VideoError("broken", `chunk offset ${x} outside mdat`);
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
  const top = topBoxes(b);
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
  const out = cleanMp4(b, ext);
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
  const top = topBoxes(b);
  const moov = top.find((x) => x.type === "moov");
  if (!moov) throw new VideoError("broken", "moov");
  return (parseNode(b, moov).kids ?? [])
    .filter((k) => k.type === "trak")
    .map((t) => ({ handler: handlerOf(t), chunks: chunkRanges(t).ranges }));
}

/** サーバーの確かめ。形式が ext と合い、位置情報などが残っておらず、長さが上限までなら秒を返す（だめなら VideoError） */
export function inspectVideo(b: Uint8Array, ext: VideoExt): { seconds: number } {
  if (b.length === 0) throw new VideoError("broken", "empty");
  if (b.length > VIDEO_MAX_BYTES) throw new VideoError("big");
  if (sniffVideo(b) !== ext) throw new VideoError("format");
  // 長い目印は、どの形式でもファイルの全部で探す
  if (LOCATION_LONG.some((n) => hasBytes(b, n))) throw new VideoError("location", "pattern");
  const seconds = inspectMp4(b);
  checkLength(seconds);
  return { seconds };
}
