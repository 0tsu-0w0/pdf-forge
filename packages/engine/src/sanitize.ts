/**
 * 情報の削除（X-04）：メタデータ・非表示レイヤー・添付ファイル・JavaScript を取り除く。
 *
 * PDFium には辞書のキーを消す API がないので、PDFium が保存した PDF（オブジェクトを
 * そのまま並べた形）を読んで、消したいキーと値を同じ長さの空白で塗りつぶす（xref の位置は変わらない）。
 * そのあと開き直して保存すると、どこからも参照されなくなったオブジェクトは書き出されない。
 */
import type { PdfDocument, PdfiumEngine } from "./pdfium-engine";

export interface ScrubOptions {
  /** JavaScript（文書・ページ・注釈・入力欄の動作） */
  javascript?: boolean;
  /** 文書情報（/Info）と XMP メタデータ、アプリ固有のデータ（/PieceInfo） */
  metadata?: boolean;
  /** 文書に添付されたファイル（/EmbeddedFiles） */
  attachments?: boolean;
}

export interface ScrubResult {
  bytes: Uint8Array;
  /** 取り除いたスクリプトの数 */
  scripts: number;
  /** 取り除いたメタデータの数（文書情報・XMP など） */
  metadata: number;
  /** 添付ファイルの一覧を取り除いたか */
  attachments: number;
}

const WS = new Set([0, 9, 10, 12, 13, 32]);
const DELIM = new Set([..."()<>[]{}/%"].map((c) => c.charCodeAt(0)));

interface Entry {
  key: string;
  start: number;
  end: number;
}

/** PDF の値を読む小さな読み取り器。辞書を読むたびに onDict を呼ぶ */
class Reader {
  constructor(
    readonly b: Uint8Array,
    private readonly onDict: (entries: Entry[], trailer: boolean) => void,
  ) {}

  ws(i: number): number {
    const b = this.b;
    for (;;) {
      while (i < b.length && WS.has(b[i])) i++;
      if (b[i] !== 0x25) return i; // %
      while (i < b.length && b[i] !== 10 && b[i] !== 13) i++;
    }
  }

  /** i から始まる値の終わり */
  value(i: number, trailer = false): number {
    const b = this.b;
    i = this.ws(i);
    const c = b[i];
    if (c === 0x3c && b[i + 1] === 0x3c) return this.dict(i + 2, trailer);
    if (c === 0x3c) {
      while (i < b.length && b[i] !== 0x3e) i++;
      return i + 1;
    }
    if (c === 0x28) return this.string(i + 1);
    if (c === 0x5b) {
      i++;
      for (;;) {
        i = this.ws(i);
        if (i >= b.length) return i;
        if (b[i] === 0x5d) return i + 1;
        i = this.value(i);
      }
    }
    if (c === 0x2f) return this.token(i + 1);
    // 数（参照 "n g R" もここで読む）・キーワード
    const end = this.token(i);
    if (end === i) return i + 1;
    const j = this.ws(end);
    if (isInt(b, i, end) && isDigit(b[j])) {
      const k = this.token(j);
      const r = this.ws(k);
      if (isInt(b, j, k) && b[r] === 0x52 && (r + 1 >= b.length || WS.has(b[r + 1]) || DELIM.has(b[r + 1]))) return r + 1;
    }
    return end;
  }

  token(i: number): number {
    const b = this.b;
    while (i < b.length && !WS.has(b[i]) && !DELIM.has(b[i])) i++;
    return i;
  }

  string(i: number): number {
    const b = this.b;
    let depth = 1;
    while (i < b.length && depth) {
      if (b[i] === 0x5c) i++;
      else if (b[i] === 0x28) depth++;
      else if (b[i] === 0x29) depth--;
      i++;
    }
    return i;
  }

  dict(i: number, trailer: boolean): number {
    const b = this.b;
    const entries: Entry[] = [];
    for (;;) {
      i = this.ws(i);
      if (i >= b.length) break;
      if (b[i] === 0x3e && b[i + 1] === 0x3e) {
        i += 2;
        break;
      }
      if (b[i] !== 0x2f) {
        i = this.value(i);
        continue;
      }
      const start = i;
      const keyEnd = this.token(i + 1);
      const key = latin1(b, i + 1, keyEnd);
      const end = this.value(keyEnd);
      entries.push({ key, start, end });
      i = end;
    }
    this.onDict(entries, trailer);
    return i;
  }

  /** 辞書の /Length（直接の数のとき） */
  static length(b: Uint8Array, entries: Entry[]): number | null {
    const e = entries.find((x) => x.key === "Length");
    if (!e) return null;
    const v = latin1(b, e.start + 7, e.end).trim();
    return /^\d+$/.test(v) ? Number(v) : null;
  }
}

function isDigit(c: number) {
  return c >= 0x30 && c <= 0x39;
}
function isInt(b: Uint8Array, s: number, e: number) {
  for (let i = s; i < e; i++) if (!isDigit(b[i])) return false;
  return e > s;
}
function latin1(b: Uint8Array, s: number, e: number): string {
  let t = "";
  for (let i = s; i < e; i++) t += String.fromCharCode(b[i]);
  return t;
}

const OBJ = /(\d+)\s+(\d+)\s+obj\b|\btrailer\b/g;

/** 保存した PDF から、指定したものを指すキーを空白で消す */
export function scrubPdf(bytes: Uint8Array, opts: ScrubOptions): ScrubResult {
  const out = bytes.slice();
  const result: ScrubResult = { bytes: out, scripts: 0, metadata: 0, attachments: 0 };
  const blank = (e: Entry) => out.fill(0x20, e.start, e.end);
  let lastDict: Entry[] = [];
  const reader = new Reader(bytes, (entries, trailer) => {
    lastDict = entries;
    for (const e of entries) {
      if (opts.javascript && (e.key === "JS" || e.key === "JavaScript")) {
        blank(e);
        if (e.key === "JS") result.scripts++;
      } else if (opts.metadata && (e.key === "Metadata" || e.key === "PieceInfo" || (trailer && e.key === "Info"))) {
        blank(e);
        result.metadata++;
      } else if (opts.attachments && e.key === "EmbeddedFiles") {
        blank(e);
        result.attachments++;
      }
    }
  });
  // 文字列として探すと、バイナリのストリームの中まで見てしまうので、オブジェクトを順に読み飛ばす
  const text = latin1(bytes, 0, bytes.length);
  let pos = 0;
  for (;;) {
    OBJ.lastIndex = pos;
    const m = OBJ.exec(text);
    if (!m) break;
    const isTrailer = m[0] === "trailer";
    lastDict = [];
    let i = reader.value(m.index + m[0].length, isTrailer);
    const dict = lastDict;
    i = reader.ws(i);
    if (!isTrailer && text.startsWith("stream", i)) {
      i += 6;
      if (bytes[i] === 13) i++;
      if (bytes[i] === 10) i++;
      const len = Reader.length(bytes, dict);
      const end = text.indexOf("endstream", len !== null ? i + len : i);
      i = end < 0 ? bytes.length : end + 9;
    }
    pos = Math.max(i, m.index + 1);
  }
  return result;
}

export interface SanitizeOptions extends ScrubOptions {
  /** 非表示のレイヤー（書き出し前に元ファイルごとに取り除く：removeHiddenLayersFromPdf） */
  hiddenLayers?: boolean;
}

export interface SanitizeReport {
  scripts: number;
  metadata: number;
  attachments: number;
  hiddenObjects: number;
}

/**
 * 書き出した PDF（パスワードなし）から情報を取り除く。finish は保存の直前に呼ぶ（パスワードの設定など）
 */
export function sanitizePdf(
  engine: PdfiumEngine,
  pdf: Uint8Array,
  opts: SanitizeOptions,
  finish?: (doc: PdfDocument) => void,
): { bytes: Uint8Array; report: Omit<SanitizeReport, "hiddenObjects"> } {
  let attachments = 0;
  let saved = pdf;
  if (opts.attachments) {
    const doc = engine.open(pdf);
    try {
      attachments = doc.attachmentCount() + doc.removeFileAttachmentAnnots();
      saved = doc.save();
    } finally {
      doc.close();
    }
  }
  const scrubbed = scrubPdf(saved, opts);
  const doc = engine.open(scrubbed.bytes);
  try {
    finish?.(doc);
    return { bytes: doc.save(), report: { scripts: scrubbed.scripts, metadata: scrubbed.metadata, attachments } };
  } finally {
    doc.close();
  }
}

/** 元ファイルから非表示のレイヤーの中身を取り除く。取り除いた数と、新しいバイト列を返す */
export function removeHiddenLayersFromPdf(engine: PdfiumEngine, pdf: Uint8Array, password = ""): { bytes: Uint8Array; removed: number } {
  const doc = engine.open(pdf, password);
  const probe = engine.open(pdf, password);
  try {
    const removed = doc.removeHiddenLayers(probe);
    if (!removed) return { bytes: pdf, removed };
    doc.removeEncryption();
    return { bytes: doc.save(), removed };
  } finally {
    probe.close();
    doc.close();
  }
}
