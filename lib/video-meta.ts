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
/** 50MB の目安（投稿欄・ヘルプ・規約・大きすぎるときの文で同じ物を出す）。スマホの標準の画質（iPhone は 1080p・30fps の HEVC で約 60MB／分、
   Android は 1080p の H.264 で約 100〜150MB／分）だと、60秒より前に 50MB になる */
export const VIDEO_SIZE_HINT = `スマホの標準の画質では、iPhone は約50秒・Android は約20〜30秒で${VIDEO_MAX_BYTES / 1024 / 1024}MBになります。長いときは、画質を下げるか短く切ってください。`;

export type VideoErrorCode = "format" | "broken" | "long" | "big" | "location" | "metadata" | "novideo" | "unsupported" | "edited";

export const VIDEO_MESSAGES: Record<VideoErrorCode, string> = {
  format: "MP4 か MOV の動画を選んでください。",
  broken: "動画を読み込めませんでした。別の動画でお試しください。",
  long: `動画は${VIDEO_MAX_SECONDS}秒までです。短くしてからお試しください。`,
  big: `動画は${VIDEO_MAX_BYTES / 1024 / 1024}MBまでです。${VIDEO_SIZE_HINT}`,
  location: "動画に撮った場所の情報が残っています。この画面から動画を選び直してください。",
  metadata: "動画に撮った場所などの情報が残っている可能性があります。この画面から動画を選び直してください。",
  novideo: "映像の入っていない動画は使えません。",
  unsupported: "この形式の動画は使えません。カメラで撮った動画を選んでください。",
  edited: "アプリで切り取った動画は、いったん保存（書き出し）し直してから上げてください。",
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

/* ───────────── 中身の説明（stsd）と、映像の NAL ─────────────
   映像の中身は「長さつきの NAL」の並び。絵になる NAL（スライス・SPS・PPS など）のほかに、SEI（機械が撮った場所や設定を書くことがある）・
   詰め物・決まっていない種類の NAL があり、再生には使われない。ブラウザは、絵にならない NAL の見出しを「決まっていない種類」（H.264 は 0、
   HEVC は 48）に替えて中身を 0 で埋める（長さは変えないので、stsz・stco は直さない）。サーバーは、その形でない物が残っていれば断る。
   hvcC（HEVC の説明）の SEI の配列は外す（説明の箱が縮むので、箱の木を書き直す）。avcC は SPS・PPS だけを受ける。 */

/** 受ける形式。映像は H.264（avc1・avc3）と HEVC（hvc1・hev1）、音は AAC（mp4a）だけ */
const VIDEO_CODECS = new Set(["avc1", "avc3", "hvc1", "hev1"]);
const AUDIO_CODECS = new Set(["mp4a"]);
/** 1つのトラックの説明の数の上限（ふつうの録画は1つ） */
const MAX_DESCRIPTIONS = 4;
/** 映像の説明の項目の、子の箱が始まる位置（見出し 8・予約 6・番号 2・映像の決まり 70） */
const VISUAL_HEADER = 86;
/** 映像の説明の項目の、作った道具の名前（compressorname・32 バイトの自由な文字）の場所。ブラウザで 0 にする */
const COMPRESSOR_NAME: [number, number] = [50, 82];
/** 絵になる NAL の種類。H.264: スライス 1〜5・SPS 7・PPS 8・区切り 9〜11・SPS の拡張 13・SVC と MVC の 14・15・19〜21 */
const AVC_PICTURE = new Set([1, 2, 3, 4, 5, 7, 8, 9, 10, 11, 13, 14, 15, 19, 20, 21]);
/** HEVC: スライス 0〜9・16〜21、VPS・SPS・PPS 32〜34、区切り 35〜37 */
const HEVC_PICTURE = new Set([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 16, 17, 18, 19, 20, 21, 32, 33, 34, 35, 36, 37]);
/** avcC・hvcC に入れてよい NAL（SPS・PPS・SPS の拡張／VPS・SPS・PPS） */
const AVC_CONFIG_NALS = new Set([7, 8, 13]);
const HEVC_CONFIG_NALS = new Set([32, 33, 34]);
const HEVC_SEI = new Set([39, 40]);
/** Dolby Vision（iPhone の HDR）の RPU（HEVC の種類 62。絵の明るさの決まり）。説明に Dolby Vision の箱があるときだけ残す */
const DV_RPU = 62;
const DOLBY_VISION = new Set(["dvcC", "dvvC", "dvwC"]);
/** 消した NAL の見出し（H.264 は種類 0、HEVC は種類 48・tid 1） */
const AVC_BLANK = Uint8Array.of(0x00);
const HEVC_BLANK = Uint8Array.of(0x60, 0x01);
/** 1つの動画の NAL の数の上限（説明の中とサンプルの中の全部。60 秒 × 毎秒 480 コマ × 1コマに十数個より多い） */
const MAX_NALS = 500_000;

/** 映像の説明（音は null）。lengthSize は NAL の長さの桁数（バイト） */
type Desc = { hevc: boolean; lengthSize: number; dv: boolean } | null;
/** NAL の書き換え（元の位置 at から len バイトを、head と 0 で埋める） */
type Patch = { at: number; head: Uint8Array; len: number };

const sameBytes = (b: Uint8Array, at: number, x: Uint8Array): boolean => x.every((v, i) => b[at + i] === v);

/** avcC の SPS・PPS の並びを読み、NAL の長さの桁数を返す。SPS・PPS でない NAL があれば断る（ふつうの録画には無い） */
function avcConfig(c: Uint8Array, nals: Budget): number {
  if (c.length < 7) throw new VideoError("broken", "avcC");
  const lengthSize = (c[4]! & 3) + 1;
  let p = 5;
  for (const mask of [0x1f, 0xff]) {
    if (p >= c.length) throw new VideoError("broken", "avcC");
    const n = c[p]! & mask;
    p++;
    for (let i = 0; i < n; i++) {
      if (--nals.left < 0) throw new VideoError("unsupported", "nal count");
      const len = u16(c, p);
      p += 2;
      if (len === 0 || p + len > c.length) throw new VideoError("broken", "avcC nal");
      if (!AVC_CONFIG_NALS.has(c[p]! & 0x1f)) throw new VideoError("unsupported", "avcC nal type");
      p += len;
    }
  }
  return lengthSize;
}

/** hvcC を読み、NAL の長さの桁数と、SEI の配列と配列のあとの余りを外した中身（外す物が無ければ null）を返す。
   サーバー（clean でない）は、SEI の配列か、0 でない余りが残っていれば断る。配列の NAL は、みな配列の種類と同じこと */
function hevcConfig(c: Uint8Array, clean: boolean, nals: Budget): { lengthSize: number; body: Uint8Array | null } {
  if (c.length < 23) throw new VideoError("broken", "hvcC");
  const lengthSize = (c[21]! & 3) + 1;
  const arrays = c[22]!;
  const keep: [number, number][] = [];
  let p = 23;
  for (let i = 0; i < arrays; i++) {
    const from = p;
    if (p + 3 > c.length) throw new VideoError("broken", "hvcC array");
    const type = c[p]! & 0x3f;
    const n = u16(c, p + 1);
    p += 3;
    if (!HEVC_CONFIG_NALS.has(type) && !HEVC_SEI.has(type)) throw new VideoError("unsupported", "hvcC array type");
    for (let k = 0; k < n; k++) {
      if (--nals.left < 0) throw new VideoError("unsupported", "nal count");
      const len = u16(c, p);
      p += 2;
      if (len < 2 || p + len > c.length) throw new VideoError("broken", "hvcC nal");
      if (((c[p]! >> 1) & 0x3f) !== type) throw new VideoError("unsupported", "hvcC nal type");
      p += len;
    }
    if (!HEVC_SEI.has(type)) keep.push([from, p]);
    else if (!clean) throw new VideoError("metadata", "hvcC sei");
  }
  // 配列のあとの余り（ふつうは無い）は、ブラウザで外す。サーバーは 0 の詰め物だけを受ける
  const tail = !allZero(c, p, c.length);
  if (tail && !clean) throw new VideoError("metadata", "hvcC trailing");
  if (keep.length === arrays && !tail) return { lengthSize, body: null };
  const out = new Uint8Array(23 + keep.reduce((s, [a, b]) => s + b - a, 0));
  out.set(c.subarray(0, 23), 0);
  out[22] = keep.length;
  let q = 23;
  for (const [a, b] of keep) {
    out.set(c.subarray(a, b), q);
    q += b - a;
  }
  return { lengthSize, body: out };
}

/** 映像の説明の項目（avc1 など）を読む。ブラウザ（clean）は、hvcC の SEI の配列を外し、作った道具の名前を 0 にした項目も返す
   （変える物が無ければ e のまま）。サーバーは、どちらかが残っていれば断る */
function videoEntry(e: Uint8Array, clean: boolean, nals: Budget): { desc: NonNullable<Desc>; entry: Uint8Array } {
  const r = readVideoEntry(e, clean, nals);
  const [from, to] = COMPRESSOR_NAME;
  if (allZero(r.entry, from, to)) return r;
  if (!clean) throw new VideoError("metadata", "compressor name");
  const entry = r.entry === e ? Uint8Array.from(e) : r.entry;
  entry.fill(0, from, to);
  return { desc: r.desc, entry };
}

function readVideoEntry(e: Uint8Array, clean: boolean, nals: Budget): { desc: NonNullable<Desc>; entry: Uint8Array } {
  if (e.length < VISUAL_HEADER) throw new VideoError("broken", "visual entry");
  const hevc = latin1(e, 4, 8).startsWith("h");
  const kids = boxesIn(e, VISUAL_HEADER, e.length, { left: 64 });
  const conf = kids.filter((k) => k.type === (hevc ? "hvcC" : "avcC"));
  if (conf.length !== 1) throw new VideoError("unsupported", "codec config");
  const c = conf[0]!;
  const body = e.subarray(c.start + c.header, c.end);
  const dv = kids.some((k) => DOLBY_VISION.has(k.type));
  if (!hevc) return { desc: { hevc, lengthSize: avcConfig(body, nals), dv }, entry: e };
  const h = hevcConfig(body, clean, nals);
  const desc = { hevc, lengthSize: h.lengthSize, dv };
  if (!h.body) return { desc, entry: e };
  // 縮んだ hvcC で項目を作り直す（hvcC と項目の大きさを直す）
  const conf2 = new Uint8Array(8 + h.body.length);
  putU32(conf2, 0, conf2.length);
  conf2.set(ascii("hvcC"), 4);
  conf2.set(h.body, 8);
  const out = new Uint8Array(e.length - (c.end - c.start) + conf2.length);
  out.set(e.subarray(0, c.start), 0);
  out.set(conf2, c.start);
  out.set(e.subarray(c.end), c.start + conf2.length);
  putU32(out, 0, out.length);
  return { desc, entry: out };
}

/** トラックの説明（stsd）を読む。項目の数・大きさ・形式を確かめ、映像は NAL の長さの桁数を求める（映像・音の形式が分からない動画は再生できない）。
   ブラウザ（removed あり）は、hvcC の SEI の配列を外した説明に書き換える（stsd の箱の大きさが変わる。上の箱は書き出しで直る） */
function describe(trak: Node, removed: string[] | null, nals: Budget): Desc[] {
  const stsd = path(trak, "mdia", "minf", "stbl", "stsd");
  if (!stsd || stsd.bytes.length < 16 || u32(stsd.bytes, 0) !== stsd.bytes.length) throw new VideoError("broken", "stsd");
  const b = stsd.bytes;
  const count = u32(b, 12);
  if (count < 1) throw new VideoError("broken", "stsd");
  if (count > MAX_DESCRIPTIONS) throw new VideoError("unsupported", "stsd count");
  const video = handlerOf(trak) === "vide";
  const descs: Desc[] = [];
  const entries: Uint8Array[] = [];
  let changed = false;
  let off = 16;
  for (let i = 0; i < count; i++) {
    if (off + 8 > b.length) throw new VideoError("broken", "stsd entry");
    const size = u32(b, off);
    if (size < 8 || off + size > b.length) throw new VideoError("broken", "stsd entry");
    const type = latin1(b, off + 4, off + 8);
    if (!(video ? VIDEO_CODECS : AUDIO_CODECS).has(type)) throw new VideoError("unsupported", `codec ${type}`);
    const e = b.subarray(off, off + size);
    if (video) {
      const r = videoEntry(e, removed !== null, nals);
      descs.push(r.desc);
      entries.push(r.entry);
      changed ||= r.entry !== e;
    } else {
      descs.push(null);
      entries.push(e);
    }
    off += size;
  }
  if (changed && removed) {
    const tail = b.subarray(off);
    const out = new Uint8Array(16 + entries.reduce((s, x) => s + x.length, 0) + tail.length);
    out.set(b.subarray(0, 16), 0);
    putU32(out, 0, out.length);
    let p = 16;
    for (const x of entries) {
      out.set(x, p);
      p += x.length;
    }
    out.set(tail, p);
    stsd.bytes = out;
    removed.push("stsd/info");
  }
  return descs;
}

/** 1つのサンプル [start, end) の NAL を順に読む。絵にならない NAL は、ブラウザ（patches あり）は書き換えを足し、
   サーバーは消した形（見出しが AVC_BLANK・HEVC_BLANK で中身が 0）でなければ断る。長さが 0・サンプルを越える NAL は壊れた動画 */
function walkNals(b: Uint8Array, start: number, end: number, d: NonNullable<Desc>, nals: Budget, patches: Patch[] | null) {
  const size = d.lengthSize;
  const blank = d.hevc ? HEVC_BLANK : AVC_BLANK;
  let p = start;
  while (p < end) {
    if (--nals.left < 0) throw new VideoError("unsupported", "nal count");
    if (p + size > end) throw new VideoError("broken", "nal length");
    let n = 0;
    for (let i = 0; i < size; i++) n = n * 256 + b[p + i]!;
    const at = p + size;
    if (n === 0 || n > end - at || n < blank.length) throw new VideoError("broken", "nal length");
    const type = d.hevc ? (b[at]! >> 1) & 0x3f : b[at]! & 0x1f;
    const picture = d.hevc ? HEVC_PICTURE.has(type) || (type === DV_RPU && d.dv) : AVC_PICTURE.has(type);
    if (!picture && !(sameBytes(b, at, blank) && allZero(b, at + blank.length, at + n))) {
      if (!patches) throw new VideoError("metadata", `nal ${type}`);
      patches.push({ at, head: blank, len: n });
    }
    p = at + n;
  }
}

/** 1つの動画のチャンクの数の上限（全部のトラックで）。ふつうの 60 秒の録画は数千 */
const MAX_CHUNKS = 250_000;

/** 映像と音のトラックの中身が、どれも mdat の中にあり、映像の中身が1つ以上あるかを確かめる。説明・NAL・編集リストも確かめる。
   seconds は中身の並びの長さ（秒）、used は中身のある所（[始まり, 終わり) を並べてつないだ物）、patches は NAL の書き換え（始まりの順）。
   removed があればブラウザ（NAL と説明の書き換えを作る）、無ければサーバー（残っていれば断る） */
function checkMedia(
  b: Uint8Array,
  top: Box[],
  traks: Node[],
  movieScale: number,
  removed: string[] | null,
): { seconds: number; used: [number, number][]; patches: Patch[] } {
  // 上の段の箱はファイルの順に並び、重ならない（始まりで二分探索できる）
  const mdats = top.filter((x) => x.type === "mdat");
  let videoBytes = 0;
  let longest = 0;
  let chunksLeft = MAX_CHUNKS;
  const nals: Budget = { left: MAX_NALS };
  const patches: Patch[] = [];
  const spans: [number, number][] = [];
  for (const t of traks) {
    const h = handlerOf(t);
    const descs = describe(t, removed, nals);
    const { chunks, samples, sizeAt } = chunkRanges(t, descs.length, chunksLeft);
    chunksLeft -= chunks.length;
    for (const { off, len } of chunks) {
      if (len === 0) continue;
      const m = mdats[lastAtOrBefore(mdats, off, (x) => x.start + x.header)];
      if (!m || off + len > m.end) throw new VideoError("broken", `${h} chunk outside mdat`);
      if (h === "vide") videoBytes += len;
      spans.push([off, off + len]);
    }
    if (h === "vide") {
      // 映像のサンプルを1つずつたどり、中の NAL を読む（サンプルの数は上限まで、NAL の数は MAX_NALS まで）
      let sample = 0;
      for (const ch of chunks) {
        const d = descs[ch.desc - 1]!;
        let pos = ch.off;
        for (let k = 0; k < ch.per; k++) {
          const size = sizeAt(sample++);
          walkNals(b, pos, pos + size, d, nals, removed ? patches : null);
          pos += size;
        }
      }
    }
    const seconds = sttsSeconds(t, samples);
    checkEdits(t, movieScale, seconds);
    longest = Math.max(longest, seconds);
  }
  if (videoBytes === 0) throw new VideoError("novideo", "no video samples");
  spans.sort((x, y) => x[0] - y[0]);
  const used: [number, number][] = [];
  for (const [s, e] of spans) {
    const last = used[used.length - 1];
    if (last && s <= last[1]) last[1] = Math.max(last[1], e);
    else used.push([s, e]);
  }
  patches.sort((x, y) => x.at - y.at);
  if (removed && patches.length > 0) removed.push("video/nal");
  return { seconds: longest, used, patches };
}

/** 編集リスト（elst）の余裕（秒） */
const EDIT_SLACK = 0.5;

/** 編集リスト（elst）は、ふつうの形だけを受ける（切り取りで隠した所は、再生されないまま動画に残るため）。
   ① 項目が1つで、始まり（media_time）が 0〜0.5 秒、区間の終わりが中身の終わりから 0.5 秒以内、速さが 1。
     AAC の頭の間（priming）・B フレームの遅れは、これに入る
   ② 頭に空き（media_time = -1）が 0.5 秒まで1つあり、そのあとに ①
   ほかの形（切り貼り・区間が中身より大きく短い・速さが 1 でない）は "edited"（書き出し直して）で断る。seconds はトラックの中身の長さ */
function checkEdits(trak: Node, movieScale: number, seconds: number) {
  const lists = (kid(trak, "edts")?.kids ?? []).filter((k) => k.type === "elst");
  if (lists.length === 0) return;
  if (lists.length > 1) throw new VideoError("edited", "elst count");
  const b = lists[0]!.bytes;
  if (b.length < 16) throw new VideoError("broken", "elst");
  const v1 = b[8] === 1;
  const width = v1 ? 20 : 12;
  const count = u32(b, 12);
  if (count === 0) return;
  if (count > 2) throw new VideoError("edited", "elst entries");
  if (16 + count * width > b.length) throw new VideoError("broken", "elst");
  const mdhd = path(trak, "mdia", "mdhd");
  const mediaScale = mdhd ? timescaleOf(mdhd) : 0;
  if (!movieScale || !mediaScale) throw new VideoError("broken", "timescale 0");
  const entry = (i: number) => {
    const o = 16 + i * width;
    const seg = v1 ? u64(b, o) : u32(b, o);
    const hi = u32(b, o + (v1 ? 8 : 4));
    const lo = v1 ? u32(b, o + 12) : 0;
    // -1 は空き。ほかの負の数は受けない（-2 にして下で断る）
    const time = hi === 0xffffffff && (!v1 || lo === 0xffffffff) ? -1 : hi >= 0x80000000 ? -2 : v1 ? hi * 2 ** 32 + lo : hi;
    return { seconds: seg / movieScale, time, rate: u32(b, o + (v1 ? 16 : 8)) };
  };
  let i = 0;
  if (count === 2) {
    const gap = entry(0);
    if (gap.time !== -1 || gap.seconds > EDIT_SLACK) throw new VideoError("edited", "elst gap");
    i = 1;
  }
  const e = entry(i);
  if (e.time < 0 || e.rate !== 0x10000) throw new VideoError("edited", "elst entry");
  const start = e.time / mediaScale;
  if (start > EDIT_SLACK || Math.abs(start + e.seconds - seconds) > EDIT_SLACK) throw new VideoError("edited", "elst range");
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

/** トラックの中身の場所（chunks は元の位置・長さ・サンプルの数・説明の番号）と、サンプルの数・大きさ。stsc・stsz（stz2）・stco（co64）から求める。
   表はどれも要る。表の項目の数は、配列を作る前に見出しで照らす（チャンクは残りの許す数 chunksLeft まで、サンプルは上限まで、
   stsc の行はチャンクの数まで）。stsc の説明の番号は 1 から説明の数（descs）まで。表の食い違いは断る */
type Chunk = { off: number; len: number; per: number; desc: number };
function chunkRanges(trak: Node, descs: number, chunksLeft: number): { chunks: Chunk[]; samples: number; sizeAt: (i: number) => number } {
  const stbl = path(trak, "mdia", "minf", "stbl");
  if (!stbl) throw new VideoError("broken", "no stbl");
  const stco = kid(stbl, "stco") ?? kid(stbl, "co64");
  if (!stco) throw new VideoError("broken", "no stco");
  const wide = stco.type === "co64";
  const count = u32(stco.bytes, 12);
  if (count === 0) throw new VideoError("broken", "empty track");
  if (count > chunksLeft) throw new VideoError("unsupported", "chunk count");
  if (16 + count * (wide ? 8 : 4) > stco.bytes.length) throw new VideoError("broken", stco.type);
  const stsc = kid(stbl, "stsc");
  const table = sampleTable(kid(stbl, "stsz") ?? kid(stbl, "stz2"));
  if (!stsc || !table) throw new VideoError("unsupported", "track tables");
  const limit = handlerOf(trak) === "vide" ? MAX_VIDEO_SAMPLES : MAX_OTHER_SAMPLES;
  // どのチャンクにもサンプルが1つ以上あるので、チャンクの数はサンプルの数より多くならない
  if (table.count > limit || count > table.count) throw new VideoError("unsupported", "sample count");
  const bytesOf = table.fixed === 1 && handlerOf(trak) === "soun" ? legacyAudioBytes(stbl) : (samples: number) => samples * table.fixed;

  const s = stsc.bytes;
  const rows = u32(s, 12);
  if (rows === 0) throw new VideoError("broken", "stsc");
  // 行はそれぞれ違うチャンクから始まるので、チャンクの数より多くならない
  if (rows > count) throw new VideoError("unsupported", "stsc count");
  if (16 + rows * 12 > s.length) throw new VideoError("broken", "stsc");
  const runs: { first: number; per: number; desc: number }[] = [];
  for (let i = 0; i < rows; i++) {
    const first = u32(s, 16 + i * 12);
    // 並びは1番のチャンクから、番号の小さい順
    if (i === 0 ? first !== 1 : first <= runs[i - 1]!.first) throw new VideoError("unsupported", "stsc order");
    const desc = u32(s, 24 + i * 12);
    if (desc < 1 || desc > descs) throw new VideoError("broken", "stsc description");
    runs.push({ first, per: u32(s, 20 + i * 12), desc });
  }
  const out: Chunk[] = [];
  let sample = 0;
  let r = 0;
  for (let c = 0; c < count; c++) {
    const chunkNo = c + 1;
    while (r + 1 < runs.length && runs[r + 1]!.first <= chunkNo) r++;
    const { per, desc } = runs[r]!;
    // 1つのチャンクのサンプルの数は、残りのサンプルの数まで（4億などと書いた表で回り続けない）
    if (per === 0 || per > table.count - sample) throw new VideoError("unsupported", "stsc samples");
    let len: number;
    if (table.fixed) len = bytesOf(per);
    else {
      len = 0;
      for (let k = 0; k < per; k++) len += table.at(sample + k);
    }
    sample += per;
    out.push({ off: wide ? u64(stco.bytes, 16 + c * 8) : u32(stco.bytes, 16 + c * 4), len, per, desc });
  }
  // stsc で数えたサンプルの数は、stsz の数と同じ（足りない・余る表は再生できない）
  if (sample !== table.count) throw new VideoError("broken", "stsc samples");
  return { chunks: out, samples: table.count, sizeAt: table.fixed ? () => table.fixed : table.at };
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
/** トラックの説明（stsd）の項目の形式の名前（読めなければ null。読めない説明は、あとの describe が壊れた動画として断る） */
function codecsOf(trak: Node): string[] | null {
  const stsd = path(trak, "mdia", "minf", "stbl", "stsd");
  if (!stsd || stsd.bytes.length < 16) return null;
  const b = stsd.bytes;
  const count = u32(b, 12);
  if (count < 1 || count > MAX_DESCRIPTIONS) return null;
  const out: string[] = [];
  let off = 16;
  for (let i = 0; i < count; i++) {
    if (off + 8 > b.length) return null;
    const size = u32(b, off);
    if (size < 8 || off + size > b.length) return null;
    out.push(latin1(b, off + 4, off + 8));
    off += size;
  }
  return out;
}

/** トラックの番号（tkhd の v0 は 20 バイト目、v1 は 28 バイト目）。印（flags）の下の8ビットは 11 バイト目 */
const trackIdOf = (trak: Node): number => {
  const t = kid(trak, "tkhd");
  if (!t || t.bytes.length < 32) return 0;
  return t.bytes[8] === 1 ? u32(t.bytes, 28) : u32(t.bytes, 20);
};
const TRACK_ENABLED = 0x1;
const TRACK_IN_MOVIE = 0x2;

/** moov の木から、残す物だけの木を作る。消した箱の名前を removed に足す。
   トラックは映像（vide）と音（soun）だけ、そのうえ使える形式（映像は VIDEO_CODECS、音は AUDIO_CODECS）の物だけを残す。
   iPhone の空間オーディオ（apac）の音のように、使えない形式のトラックは外し、中身も 0 で埋める（dropTracks）。
   外して映像が無くなる・音が無くなる動画は断る。外した音の控えだった AAC は、有効の印を立てる（Safari で音が出ない形を残さない）。
   残すトラックの tref の、外したトラックを指す参照も外す */
function pruneMoov(moov: Node, removed: string[], dropTracks: Node[]): Node {
  const kids: Node[] = [];
  const dropped = { vide: 0, soun: 0 };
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
      const codecs = codecsOf(k);
      const allowed = h === "vide" ? VIDEO_CODECS : AUDIO_CODECS;
      if (codecs && codecs.some((c) => !allowed.has(c))) {
        removed.push(`trak(${h}:${codecs.join("+")})`);
        dropTracks.push(k);
        dropped[h as "vide" | "soun"]++;
        continue;
      }
      kids.push(pruneTrak(k, removed));
    } else kids.push(k);
  }
  const traks = kids.filter((k) => k.type === "trak");
  const sounds = traks.filter((t) => handlerOf(t) === "soun");
  if (dropped.vide > 0 && !traks.some((t) => handlerOf(t) === "vide")) throw new VideoError("unsupported", "video codec");
  if (dropped.soun > 0 && sounds.length === 0) throw new VideoError("unsupported", "audio codec");
  // 外した音の控えだった音（有効の印が無い）しか残らないときは、最初の音を有効にする
  const flagsOf = (t: Node) => kid(t, "tkhd")?.bytes[11] ?? 0;
  if (dropped.soun > 0 && !sounds.some((t) => (flagsOf(t) & TRACK_ENABLED) !== 0)) {
    const tkhd = kid(sounds[0]!, "tkhd");
    if (tkhd && tkhd.bytes.length >= 12) {
      // pruneTrak の tkhd は写し（zeroTimes）なので、元の動画は書き換えない
      tkhd.bytes[11] = tkhd.bytes[11]! | TRACK_ENABLED | TRACK_IN_MOVIE;
      removed.push("soun/enabled");
    }
  }
  if (dropTracks.length > 0) {
    const kept = new Set(traks.map(trackIdOf));
    for (const t of traks) fixRefs(t, kept, removed);
  }
  return { type: "moov", bytes: moov.bytes, kids };
}

/** トラックの tref から、残さないトラックを指す番号を外す（参照の種類ごと。指す物が無くなった種類と、空になった tref は外す） */
function fixRefs(trak: Node, kept: Set<number>, removed: string[]) {
  const i = trak.kids!.findIndex((k) => k.type === "tref");
  if (i < 0) return;
  const b = trak.kids![i]!.bytes;
  const refs: Uint8Array[] = [];
  let changed = false;
  for (const r of boxesIn(b, 8, b.length, { left: 64 })) {
    const ids: number[] = [];
    for (let o = r.start + r.header; o + 4 <= r.end; o += 4) ids.push(u32(b, o));
    const keep = ids.filter((id) => kept.has(id));
    if (keep.length !== ids.length) changed = true;
    if (keep.length === 0) continue;
    const out = new Uint8Array(8 + keep.length * 4);
    putU32(out, 0, out.length);
    out.set(b.subarray(r.start + 4, r.start + 8), 4);
    keep.forEach((id, j) => putU32(out, 8 + j * 4, id));
    refs.push(out);
  }
  if (!changed) return;
  removed.push("trak/tref");
  if (refs.length === 0) {
    trak.kids!.splice(i, 1);
    return;
  }
  const out = new Uint8Array(8 + refs.reduce((s, r) => s + r.length, 0));
  putU32(out, 0, out.length);
  out.set(ascii("tref"), 4);
  let p = 8;
  for (const r of refs) {
    out.set(r, p);
    p += r.length;
  }
  trak.kids![i] = { type: "tref", bytes: out };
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
    b,
    top,
    moov.kids!.filter((k) => k.type === "trak"),
    timescaleOf(mvhd),
    removed,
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
  let nextPatch = 0;
  for (const { box } of placed) {
    if (box.type === "moov") {
      parts.push({ bytes: moovBytes });
      continue;
    }
    if (box.type !== "mdat") {
      parts.push({ range: [box.start, box.end] });
      continue;
    }
    // mdat の中の、残すトラック（映像と音）が指さない所を 0 にする（消すトラックの中身と、どのトラックも指さない座標など。場所は動かさない）。
    // 映像の中の絵にならない NAL（SEI など）は、見出しを替えて中身を 0 にする（長さは変えない）
    const holes = unusedInMdat(box, media.used);
    const edits: { s: number; e: number; head: Uint8Array | null }[] = holes.map(([s, e]) => ({ s, e, head: null }));
    // patches は始まりの順、mdat はファイルの順なので、前から順に取る（どの書き換えも、どこかの mdat の中身の中にある）
    while (nextPatch < media.patches.length && media.patches[nextPatch]!.at < box.end) {
      const x = media.patches[nextPatch++]!;
      edits.push({ s: x.at, e: x.at + x.len, head: x.head });
    }
    edits.sort((x, y) => x.s - y.s);
    let p = box.start;
    for (const x of edits) {
      if (x.s > p) parts.push({ range: [p, x.s] });
      if (x.head) parts.push({ bytes: x.head });
      const fill = x.e - x.s - (x.head?.length ?? 0);
      if (fill > 0) parts.push({ zeros: fill });
      p = x.e;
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
    b,
    top,
    (moov.kids ?? []).filter((k) => k.type === "trak"),
    timescaleOf(mvhd),
    null,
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
    .map((t) => ({ handler: handlerOf(t), chunks: chunkRanges(t, MAX_DESCRIPTIONS, MAX_CHUNKS).chunks.map((c): [number, number] => [c.off, c.len]) }));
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
