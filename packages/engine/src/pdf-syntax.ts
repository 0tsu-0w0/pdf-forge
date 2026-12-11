/**
 * PDF の構文を読む小さな道具（情報の削除・電子署名で使う）。
 * オブジェクトを先頭から順に読み、ストリームの中身は /Length で読み飛ばす。
 */
const WS = new Set([0, 9, 10, 12, 13, 32]);
const DELIM = new Set([..."()<>[]{}/%"].map((c) => c.charCodeAt(0)));

export interface Entry {
  key: string;
  start: number;
  end: number;
}

/** PDF の値を読む小さな読み取り器。辞書を読むたびに onDict を呼ぶ */
export class Reader {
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

export function isDigit(c: number) {
  return c >= 0x30 && c <= 0x39;
}
export function isInt(b: Uint8Array, s: number, e: number) {
  for (let i = s; i < e; i++) if (!isDigit(b[i])) return false;
  return e > s;
}
export function latin1(b: Uint8Array, s: number, e: number): string {
  let t = "";
  for (let i = s; i < e; i++) t += String.fromCharCode(b[i]);
  return t;
}

export interface PdfObjectSpan {
  num: number;
  gen: number;
  /** "n g obj" の始まり */
  start: number;
  /** 値（辞書など）の範囲 */
  valueStart: number;
  valueEnd: number;
  /** 値がいちばん外側の辞書なら、そのキー */
  entries: Entry[];
}

const OBJ_RE = /(\d+)\s+(\d+)\s+obj\b|\btrailer\b/g;

/**
 * ファイルのオブジェクトを順に読む。onDict はすべての辞書（入れ子も）で呼ばれる。
 * 同じ番号のオブジェクトが複数あれば（追記）、あとのものを残す。trailer はいちばん後ろのもの
 */
export function scanObjects(
  bytes: Uint8Array,
  onDict?: (entries: Entry[], ctx: { trailer: boolean; num: number | null }) => void,
): { objects: Map<number, PdfObjectSpan>; trailer: Entry[] | null } {
  const objects = new Map<number, PdfObjectSpan>();
  let trailer: Entry[] | null = null;
  let current: { trailer: boolean; num: number | null } = { trailer: false, num: null };
  let lastDict: Entry[] = [];
  const reader = new Reader(bytes, (entries, isTrailer) => {
    lastDict = entries;
    onDict?.(entries, { ...current, trailer: isTrailer });
  });
  const text = latin1(bytes, 0, bytes.length);
  let pos = 0;
  for (;;) {
    OBJ_RE.lastIndex = pos;
    const m = OBJ_RE.exec(text);
    if (!m) break;
    const isTrailer = m[0] === "trailer";
    current = { trailer: isTrailer, num: isTrailer ? null : Number(m[1]) };
    lastDict = [];
    const valueStart = reader.ws(m.index + m[0].length);
    let i = reader.value(valueStart, isTrailer);
    // いちばん外側の辞書は最後に閉じる（onDict は内側から呼ばれる）
    const outer = bytes[valueStart] === 0x3c && bytes[valueStart + 1] === 0x3c ? lastDict : [];
    const valueEnd = i;
    if (isTrailer) trailer = outer;
    else objects.set(Number(m[1]), { num: Number(m[1]), gen: Number(m[2]), start: m.index, valueStart, valueEnd, entries: outer });
    i = reader.ws(i);
    if (!isTrailer && text.startsWith("stream", i)) {
      i += 6;
      if (bytes[i] === 13) i++;
      if (bytes[i] === 10) i++;
      const len = Reader.length(bytes, outer);
      const end = text.indexOf("endstream", len !== null ? i + len : i);
      i = end < 0 ? bytes.length : end + 9;
    }
    pos = Math.max(i, m.index + 1);
  }
  return { objects, trailer };
}

/** 値の文字（latin1） */
export function entryValue(bytes: Uint8Array, e: Entry): string {
  return latin1(bytes, e.start + 1 + e.key.length, e.end).trim();
}

/** "n g R" の n。参照でなければ null */
export function refNum(value: string): number | null {
  const m = /^(\d+)\s+\d+\s+R$/.exec(value.trim());
  return m ? Number(m[1]) : null;
}
