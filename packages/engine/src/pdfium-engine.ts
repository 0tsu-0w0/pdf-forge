/**
 * PDFium (WASM) の薄いラッパー。
 *
 * - `@embedpdf/pdfium`（MIT）が提供する PDFium の WASM ビルドを使う。
 * - C API のポインタ・メモリ管理をここに閉じ込め、上位（core・UI）には出さない。
 * - 文書モデルから PDF を組み立てる処理は export.ts にある。
 */
import { init, type WrappedPdfiumModule } from "@embedpdf/pdfium";
import type { FormFieldType, FormWidget, OutlineItem } from "@pdf-forge/core";

const FIELD_TYPES: FormFieldType[] = ["unknown", "pushbutton", "checkbox", "radio", "combobox", "listbox", "text", "signature"];
/** FPDF_ANNOT_WIDGET */
const ANNOT_WIDGET = 20;


/** FPDF_FONT_TRUETYPE */
const FONT_TRUETYPE = 2;
/** FPDF_ANNOT | FPDF_REVERSE_BYTE_ORDER（RGBA 順で出力） */
const RENDER_FLAGS = 0x01 | 0x10;
/** FPDF_ERR_PASSWORD */
const ERR_PASSWORD = 4;
/** FLAT_PRINT（印刷用の見た目で注釈を焼き込む） */
const FLAT_PRINT = 1;

export type PageSize = { width: number; height: number };

/** PDF の行列 [a, b, c, d, e, f] */
export type PdfMatrix = readonly [number, number, number, number, number, number];

export type FitMode = "fit" | "stretch" | "none";

export interface PageInfo {
  /** 表示サイズ（/Rotate を反映済み） */
  width: number;
  height: number;
  /** /Rotate（時計回り、度） */
  rotation: 0 | 90 | 180 | 270;
  mediaBox: { left: number; bottom: number; right: number; top: number };
}


/** 元ページの表示座標（/Rotate を反映、左上原点・下向き +y、pt）の矩形 */
export interface TextRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** 日本語などを含むため、呼び出し側で描くフォームの文字（座標は回転なしのページ座標） */
export interface FormText {
  page: number;
  rect: { left: number; bottom: number; right: number; top: number };
  text: string;
  /** 0 は自動 */
  fontSize: number;
  multiline: boolean;
}

/** 注釈の種類（FPDF_ANNOT_*） */
const ANNOT_SUBTYPES = { text: 1, square: 5, circle: 6, highlight: 9, underline: 10, strikeout: 12, stamp: 13, ink: 15 } as const;
/** FPDF_ANNOT_FLAG_PRINT */
const ANNOT_FLAG_PRINT = 4;

/** 付ける注釈。座標は回転なしのページ座標（y上向き、pt） */
export interface AnnotSpec {
  subtype: keyof typeof ANNOT_SUBTYPES;
  rect: { left: number; bottom: number; right: number; top: number };
  /** 0〜255 */
  color: [number, number, number];
  opacity?: number;
  borderWidth?: number;
  /** 見た目のコンテンツストリーム（ページ座標で描く） */
  appearance: string;
  /** コメントの本文 */
  contents?: string;
  /** マークアップの範囲（x1 y1 x2 y2 x3 y3 x4 y4：左上・右上・左下・右下） */
  quads?: number[][];
  /** 手書きの線 */
  ink?: [number, number][][];
}

/** 新しく作る入力欄。座標は回転なしのページ座標（y上向き、pt） */
export interface FieldSpec {
  type: "text" | "checkbox" | "combobox" | "listbox";
  name: string;
  rect: { left: number; bottom: number; right: number; top: number };
  multiline?: boolean;
  required?: boolean;
  readOnly?: boolean;
  /** ドロップダウン・リストの選択肢 */
  options?: string[];
  /** 文字の大きさ（0 は自動） */
  fontSize?: number;
  /** チェックボックス：最初からチェックする */
  checked?: boolean;
}

/** FPDF_FORMFIELD_* */
const FIELD_TYPE_CODES: Record<FieldSpec["type"], number> = { checkbox: 2, combobox: 4, listbox: 5, text: 6 };

/** 回転なしのページ座標（y上向き）の矩形 */
/** ページの文字の行のまとまり（文字の直接編集の単位） */
export interface TextBlock {
  /** ページ直下のオブジェクトの番号（replaceTextBlock に渡す）。フォームXObject の中の行は空 */
  objects: number[];
  text: string;
  /** 表示座標（/Rotate を反映、左上原点） */
  rect: TextRect;
  /** 実際の大きさ（pt） */
  fontSize: number;
  color: [number, number, number];
  /** 元の書体の名前（サブセットの接頭辞は除く） */
  fontName: string;
  embedded: boolean;
}

export interface UserRect {
  left: number;
  bottom: number;
  right: number;
  top: number;
}

/** 墨消しで取り除いたものの数（文字は数えない） */
export interface RedactResult {
  images: number;
  objects: number;
  annotations: number;
}

type Matrix = [number, number, number, number, number, number];
const IDENTITY_M: Matrix = [1, 0, 0, 1, 0, 0];
/** m を適用したあとに n を適用する */
function compose(m: Matrix, n: Matrix): Matrix {
  const [a, b, c, d, e, f] = m;
  const [A, B, C, D, E, F] = n;
  return [a * A + b * C, a * B + b * D, c * A + d * C, c * B + d * D, e * A + f * C + E, e * B + f * D + F];
}
function invert(m: Matrix): Matrix {
  const [a, b, c, d, e, f] = m;
  const det = a * d - b * c || 1e-12;
  return [d / det, -b / det, -c / det, a / det, (c * f - d * e) / det, (b * e - a * f) / det];
}
const apply = (m: Matrix, x: number, y: number): [number, number] => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
function boundsOfPoints(pts: [number, number][]): UserRect {
  const xs = pts.map((p) => p[0]);
  const ys = pts.map((p) => p[1]);
  return { left: Math.min(...xs), bottom: Math.min(...ys), right: Math.max(...xs), top: Math.max(...ys) };
}
const overlaps = (a: UserRect, b: UserRect) => a.left < b.right && b.left < a.right && a.bottom < b.top && b.bottom < a.top;
/** b が a に収まる（少しのはみ出しは許す） */
const contains = (a: UserRect, b: UserRect) => b.left >= a.left - 0.5 && b.right <= a.right + 0.5 && b.bottom >= a.bottom - 0.5 && b.top <= a.top + 0.5;

/** FPDF_MATCHCASE */
const MATCH_CASE = 1;

/** パスワードが必要、または違う */
export class PasswordError extends Error {
  constructor() {
    super("このPDFはパスワードで保護されています");
    this.name = "PasswordError";
  }
}

export class PdfiumEngine {
  private constructor(private readonly m: WrappedPdfiumModule) {}

  static async create(wasmBinary: ArrayBuffer | Uint8Array): Promise<PdfiumEngine> {
    const m = await init({ wasmBinary } as never);
    m.PDFiumExt_Init();
    return new PdfiumEngine(m);
  }

  private get heap(): Uint8Array {
    return (this.m.pdfium as unknown as { HEAPU8: Uint8Array }).HEAPU8;
  }

  private copyIn(bytes: Uint8Array): number {
    const ptr = this.m.pdfium.wasmExports.malloc(Math.max(1, bytes.byteLength));
    this.heap.set(bytes, ptr);
    return ptr;
  }

  private free(ptr: number) {
    this.m.pdfium.wasmExports.free(ptr);
  }

  private utf16(text: string): number {
    const size = (text.length + 1) * 2;
    const ptr = this.m.pdfium.wasmExports.malloc(size);
    this.m.pdfium.stringToUTF16(text, ptr, size);
    return ptr;
  }

  /**
   * PDF を開く。パスワードが必要（または違う）ときは PasswordError を投げる。
   */
  open(bytes: Uint8Array, password = ""): PdfDocument {
    const ptr = this.copyIn(bytes);
    const doc = this.m.FPDF_LoadMemDocument(ptr, bytes.byteLength, password);
    if (!doc) {
      const err = this.m.FPDF_GetLastError();
      this.free(ptr);
      if (err === ERR_PASSWORD) throw new PasswordError();
      throw new Error(`PDFを読み込めませんでした（壊れているか、PDFではない可能性があります。コード ${err}）`);
    }
    return new PdfDocument(this, this.m, doc, ptr);
  }

  createEmpty(): PdfDocument {
    const doc = this.m.FPDF_CreateNewDocument();
    return new PdfDocument(this, this.m, doc, 0);
  }

  /** @internal */
  _alloc = {
    copyIn: (b: Uint8Array) => this.copyIn(b),
    free: (p: number) => this.free(p),
    utf16: (s: string) => this.utf16(s),
    heap: () => this.heap,
    heapF32: () => (this.m.pdfium as unknown as { HEAPF32: Float32Array }).HEAPF32,
    heapF64: () => (this.m.pdfium as unknown as { HEAPF64: Float64Array }).HEAPF64,
    malloc: (n: number) => this.m.pdfium.wasmExports.malloc(n),
  };
}

/** FPDF_PAGEOBJ_IMAGE / FPDF_PAGEOBJ_FORM */
const PAGEOBJ_TEXT = 1;
/** FPDF_ANNOT_FILEATTACHMENT */
const ANNOT_FILEATTACHMENT = 17;
/** FPDF_TEXTRENDERMODE_INVISIBLE */
const TEXT_RENDER_INVISIBLE = 3;

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}
const PAGEOBJ_IMAGE = 3;
const PAGEOBJ_FORM = 5;
/** FPDFBitmap_Gray / BGR / BGRx / BGRA */
const BITMAP_GRAY = 1;
const BITMAP_BGR = 2;
const BITMAP_BGRA = 4;

/** replaceImages で渡す画像の情報 */
export interface PdfImage {
  /** 画素数 */
  width: number;
  height: number;
  /** ページ上での解像度（dpi、縦横の大きいほう） */
  dpi: number;
  bitsPerPixel: number;
  /** 圧縮方式（例 "DCTDecode"、"FlateDecode"） */
  filters: string[];
  /** 埋め込まれている（圧縮済みの）バイト数 */
  rawSize: number;
  /** 透明（マスク・不透明度）があるか */
  transparent: boolean;
  /** 画素を取り出す（RGBA）。取り出せなければ null */
  pixels(): { width: number; height: number; rgba: Uint8Array } | null;
}

export type MetaKey ="Title" | "Author" | "Subject" | "Keywords" | "Creator" | "Producer";

const alpha = (opacity: number) => Math.round(Math.max(0, Math.min(1, opacity)) * 255);

/** 1ページへの書き込み（終わったら GenerateContent してから閉じる） */
export interface PageEditor {
  /** テキストを1行置く。matrix はテキストの原点（ベースライン左端）→ページ座標 */
  addText(font: number, text: string, fontSize: number, matrix: PdfMatrix, rgb: [number, number, number], opacity?: number): void;
  /** 画像を置く。matrix は単位正方形（0〜1）→ページ座標 */
  addImage(bytes: Uint8Array, kind: "png" | "jpeg", matrix: PdfMatrix, opacity?: number): void;
  /** 別文書のページをフォームXObjectとして描く。matrix は元ページの座標→このページの座標 */
  drawPage(src: PdfDocument, srcIndex: number, matrix: PdfMatrix): void;
  /** 線・塗りの図形を置く（座標はページ座標） */
  addPath(path: VectorPath): void;
}

export type PathSeg = ["M", number, number] | ["L", number, number] | ["C", number, number, number, number, number, number] | ["Z"];

/** 線・塗りの図形。色は 0〜255 */
export interface VectorPath {
  segs: PathSeg[];
  stroke?: { rgb: [number, number, number]; width: number };
  fill?: [number, number, number];
  opacity?: number;
}

const fmt = (n: number) => (Math.round(n * 1000) / 1000).toString();

/** 注釈の見た目（/AP のコンテンツストリーム）。線は丸い端・丸い角 */
export function appearanceStream(paths: VectorPath[]): string {
  const ops: string[] = ["1 J 1 j"];
  for (const p of paths) {
    ops.push("q");
    if (p.stroke) ops.push(`${p.stroke.rgb.map((c) => fmt(c / 255)).join(" ")} RG ${fmt(p.stroke.width)} w`);
    if (p.fill) ops.push(`${p.fill.map((c) => fmt(c / 255)).join(" ")} rg`);
    for (const seg of p.segs) {
      const [op, ...n] = seg;
      ops.push(`${n.map(fmt).join(" ")}${n.length ? " " : ""}${op === "M" ? "m" : op === "L" ? "l" : op === "C" ? "c" : "h"}`);
    }
    ops.push(p.fill && p.stroke ? "B" : p.fill ? "f" : "S", "Q");
  }
  return ops.join("\n");
}

export class PdfDocument {
  /** 埋め込んだフォントのバイト列は保存まで解放できないので保持する */
  private readonly retained: number[] = [];
  private closed = false;

  constructor(
    private readonly engine: PdfiumEngine,
    private readonly m: WrappedPdfiumModule,
    readonly ptr: number,
    private readonly bufferPtr: number,
  ) {}

  get pageCount(): number {
    return this.m.FPDF_GetPageCount(this.ptr);
  }

  private withPage<T>(index: number, fn: (page: number) => T): T {
    const page = this.m.FPDF_LoadPage(this.ptr, index);
    if (!page) throw new Error(`ページ ${index + 1} を読み込めません`);
    try {
      return fn(page);
    } finally {
      this.m.FPDF_ClosePage(page);
    }
  }

  pageSize(index: number): PageSize {
    const { width, height } = this.pageInfo(index);
    return { width, height };
  }

  pageInfo(index: number): PageInfo {
    return this.withPage(index, (page) => {
      const p = this.engine._alloc.malloc(16);
      const f = () => new Float32Array(this.engine._alloc.heapF32().buffer, p, 4);
      let mediaBox: PageInfo["mediaBox"];
      if (this.m.FPDFPage_GetMediaBox(page, p, p + 4, p + 8, p + 12)) {
        const [left, bottom, right, top] = f();
        mediaBox = { left, bottom, right, top };
      } else {
        mediaBox = { left: 0, bottom: 0, right: this.m.FPDF_GetPageWidthF(page), top: this.m.FPDF_GetPageHeightF(page) };
      }
      this.engine._alloc.free(p);
      return {
        width: this.m.FPDF_GetPageWidthF(page),
        height: this.m.FPDF_GetPageHeightF(page),
        rotation: ((this.m.FPDFPage_GetRotation(page) & 3) * 90) as PageInfo["rotation"],
        mediaBox,
      };
    });
  }

  /** ページを RGBA ビットマップに描画する（/Rotate を反映した向き）。transparent なら地を白で塗らない */
  render(index: number, scale = 1, { transparent = false }: { transparent?: boolean } = {}): { width: number; height: number; rgba: Uint8Array } {
    return this.withPage(index, (page) => {
      const w = Math.max(1, Math.round(this.m.FPDF_GetPageWidthF(page) * scale));
      const h = Math.max(1, Math.round(this.m.FPDF_GetPageHeightF(page) * scale));
      return { width: w, height: h, rgba: this.renderLoaded(page, scale, transparent) };
    });
  }


  extractText(index: number): string {
    return this.withPage(index, (page) => {
      const tp = this.m.FPDFText_LoadPage(page);
      const n = this.m.FPDFText_CountChars(tp);
      const ptr = this.engine._alloc.copyIn(new Uint8Array((n + 1) * 2));
      this.m.FPDFText_GetText(tp, 0, n, ptr);
      const text = this.m.pdfium.UTF16ToString(ptr);
      this.engine._alloc.free(ptr);
      this.m.FPDFText_ClosePage(tp);
      return text;
    });
  }

  /**
   * from の文字から to の文字まで（読む順）の範囲。座標は findText と同じ元ページの表示座標。
   * どちらかの点の近くに文字がなければ空。
   */
  textRange(index: number, from: [number, number], to: [number, number]): { rects: TextRect[]; text: string } {
    const info = this.pageInfo(index);
    const toDisplay = userToDisplay(info);
    // userToDisplay はアフィン変換なので、3点から逆変換を作る
    const [ex, ey] = toDisplay(0, 0);
    const [ax, ay] = toDisplay(1, 0);
    const [cx, cy] = toDisplay(0, 1);
    const [a, b, c, d] = [ax - ex, ay - ey, cx - ex, cy - ey];
    const det = a * d - b * c;
    const toUser = (x: number, y: number): [number, number] => [(d * (x - ex) - c * (y - ey)) / det, (-b * (x - ex) + a * (y - ey)) / det];
    return this.withPage(index, (page) => {
      const tp = this.m.FPDFText_LoadPage(page);
      const buf = this.engine._alloc.malloc(32);
      try {
        const charAt = ([x, y]: [number, number]) => {
          const [ux, uy] = toUser(x, y);
          for (const tol of [4, 12, 24]) {
            const i = this.m.FPDFText_GetCharIndexAtPos(tp, ux, uy, tol, tol);
            if (i >= 0) return i;
          }
          return -1;
        };
        let i = charAt(from);
        let j = charAt(to);
        if (i < 0 || j < 0) return { rects: [], text: "" };
        if (i > j) [i, j] = [j, i];
        const count = j - i + 1;
        const n = this.m.FPDFText_CountRects(tp, i, count);
        const rects: TextRect[] = [];
        for (let k = 0; k < n; k++) {
          if (!this.m.FPDFText_GetRect(tp, k, buf, buf + 8, buf + 16, buf + 24)) continue;
          const [l, t, r, bt] = new Float64Array(this.engine._alloc.heapF64().buffer, buf, 4);
          const [x0, y0] = toDisplay(l, t);
          const [x1, y1] = toDisplay(r, bt);
          rects.push({ left: Math.min(x0, x1), top: Math.min(y0, y1), right: Math.max(x0, x1), bottom: Math.max(y0, y1) });
        }
        const tptr = this.engine._alloc.copyIn(new Uint8Array((count + 1) * 2));
        this.m.FPDFText_GetText(tp, i, count, tptr);
        const text = this.m.pdfium.UTF16ToString(tptr);
        this.engine._alloc.free(tptr);
        return { rects, text };
      } finally {
        this.engine._alloc.free(buf);
        this.m.FPDFText_ClosePage(tp);
      }
    });
  }

  /**
   * 文字列を探す。結果は見つかった箇所ごとの矩形（行をまたぐと複数）で、
   * 元ページの表示座標（/Rotate を反映、左上原点）。
   */
  findText(index: number, query: string, { matchCase = false } = {}): TextRect[][] {
    if (!query) return [];
    const info = this.pageInfo(index);
    const toDisplay = userToDisplay(info);
    return this.withPage(index, (page) => {
      const tp = this.m.FPDFText_LoadPage(page);
      const q = this.engine._alloc.utf16(query);
      const sch = this.m.FPDFText_FindStart(tp, q, matchCase ? MATCH_CASE : 0, 0);
      const buf = this.engine._alloc.malloc(32);
      const hits: TextRect[][] = [];
      try {
        while (this.m.FPDFText_FindNext(sch)) {
          const start = this.m.FPDFText_GetSchResultIndex(sch);
          const count = this.m.FPDFText_GetSchCount(sch);
          const n = this.m.FPDFText_CountRects(tp, start, count);
          const rects: TextRect[] = [];
          for (let i = 0; i < n; i++) {
            if (!this.m.FPDFText_GetRect(tp, i, buf, buf + 8, buf + 16, buf + 24)) continue;
            const [l, t, r, b] = new Float64Array(this.engine._alloc.heapF64().buffer, buf, 4);
            const [x0, y0] = toDisplay(l, t);
            const [x1, y1] = toDisplay(r, b);
            rects.push({ left: Math.min(x0, x1), top: Math.min(y0, y1), right: Math.max(x0, x1), bottom: Math.max(y0, y1) });
          }
          if (rects.length) hits.push(rects);
        }
      } finally {
        this.engine._alloc.free(buf);
        this.engine._alloc.free(q);
        this.m.FPDFText_FindClose(sch);
        this.m.FPDFText_ClosePage(tp);
      }
      return hits;
    });
  }

  /** しおりをすべて消す */
  clearOutline(): void {
    this.m.EPDFBookmark_Clear(this.ptr);
  }

  /** しおりを読む */
  outline(): OutlineItem[] {
    const walk = (parent: number, depth: number): OutlineItem[] => {
      const items: OutlineItem[] = [];
      // 壊れた（循環した）しおりで止まらないよう、深さと数を制限する
      if (depth > 32) return items;
      for (let bm = this.m.FPDFBookmark_GetFirstChild(this.ptr, parent); bm && items.length < 10000; bm = this.m.FPDFBookmark_GetNextSibling(this.ptr, bm)) {
        const len = this.m.FPDFBookmark_GetTitle(bm, 0, 0);
        let title = "";
        if (len > 2) {
          const p = this.engine._alloc.malloc(len);
          this.m.FPDFBookmark_GetTitle(bm, p, len);
          title = this.m.pdfium.UTF16ToString(p);
          this.engine._alloc.free(p);
        }
        let dest = this.m.FPDFBookmark_GetDest(this.ptr, bm);
        if (!dest) {
          const action = this.m.FPDFBookmark_GetAction(bm);
          if (action) dest = this.m.FPDFAction_GetDest(this.ptr, action);
        }
        const page = dest ? this.m.FPDFDest_GetDestPageIndex(this.ptr, dest) : -1;
        items.push({ title, page: page >= 0 ? page : null, children: walk(bm, depth + 1) });
      }
      return items;
    };
    return walk(0, 0);
  }

  /** しおりを付ける（今あるしおりの後ろに足す）。page はこの文書のページ番号 */
  addOutline(items: OutlineItem[], parent = 0): void {
    for (const it of items) {
      const title = this.engine._alloc.utf16(it.title);
      const bm = this.m.EPDFBookmark_AppendChild(this.ptr, parent, title);
      this.engine._alloc.free(title);
      if (!bm) throw new Error("しおりを付けられませんでした");
      if (it.page !== null && it.page < this.pageCount) {
        this.withPage(it.page, (page) => {
          const dest = this.m.EPDFDest_CreateXYZ(page, false, 0, false, 0, false, 0);
          if (dest) this.m.EPDFBookmark_SetDest(this.ptr, bm, dest);
        });
      }
      if (it.children.length) this.addOutline(it.children, bm);
    }
  }

  /** 別の文書のページを取り込む。pages 省略時は全ページ、at 省略時は末尾 */
  importPages(src: PdfDocument, pages?: number[], at = this.pageCount): void {
    const indices = pages ?? Array.from({ length: src.pageCount }, (_, i) => i);
    const arr = new Int32Array(indices);
    const ptr = this.engine._alloc.copyIn(new Uint8Array(arr.buffer));
    const ok = this.m.FPDF_ImportPagesByIndex(this.ptr, src.ptr, ptr, indices.length, at);
    this.engine._alloc.free(ptr);
    if (!ok) throw new Error("ページの取り込みに失敗しました");
  }

  deletePage(index: number): void {
    this.m.FPDFPage_Delete(this.ptr, index);
  }

  movePages(pages: number[], dest: number): void {
    const arr = new Int32Array(pages);
    const ptr = this.engine._alloc.copyIn(new Uint8Array(arr.buffer));
    const ok = this.m.FPDF_MovePages(this.ptr, ptr, pages.length, dest);
    this.engine._alloc.free(ptr);
    if (!ok) throw new Error("ページの移動に失敗しました");
  }

  /** /Rotate を設定（0〜3 = 0°, 90°, 180°, 270°） */
  setRotation(index: number, quarterTurns: 0 | 1 | 2 | 3): void {
    this.withPage(index, (page) => {
      this.m.FPDFPage_SetRotation(page, quarterTurns);
    });
  }

  /** 表示範囲（CropBox）を設定する。media も true なら MediaBox も同じにする（範囲外を本当に捨てる） */
  setPageBox(index: number, box: PageInfo["mediaBox"], media = false): void {
    this.withPage(index, (page) => {
      this.m.FPDFPage_SetCropBox(page, box.left, box.bottom, box.right, box.top);
      if (media) this.m.FPDFPage_SetMediaBox(page, box.left, box.bottom, box.right, box.top);
    });
  }

  insertBlankPage(at: number, size: PageSize): void {
    const page = this.m.FPDFPage_New(this.ptr, at, size.width, size.height);
    this.m.FPDF_ClosePage(page);
  }

  /** 注釈・フォームの見た目をページの中身に焼き込む */
  flattenPage(index: number): void {
    this.withPage(index, (page) => {
      this.m.FPDFPage_Flatten(page, FLAT_PRINT);
    });
  }

  /**
   * 注釈を付ける。座標はすべて回転なしのページ座標（y上向き）。
   * 見た目（appearance、/AP の N）は呼び出し側で作る。不透明度は /CA になり、
   * PDFium が見た目に ExtGState を足すので、焼き込んでも透け方が残る。
   */
  addAnnotations(index: number, annots: AnnotSpec[]): void {
    if (!annots.length) return;
    const a = this.engine._alloc;
    this.withPage(index, (page) => {
      for (const s of annots) {
        const annot = this.m.FPDFPage_CreateAnnot(page, ANNOT_SUBTYPES[s.subtype]);
        if (!annot) throw new Error("注釈を作れませんでした");
        try {
          const rect = a.malloc(16);
          new Float32Array(a.heapF32().buffer, rect, 4).set([s.rect.left, s.rect.top, s.rect.right, s.rect.bottom]);
          this.m.FPDFAnnot_SetRect(annot, rect);
          a.free(rect);
          const [r, g, b] = s.color;
          this.m.FPDFAnnot_SetColor(annot, 0, r, g, b, alpha(s.opacity ?? 1));
          if (s.borderWidth !== undefined) this.m.FPDFAnnot_SetBorder(annot, 0, 0, s.borderWidth);
          for (const q of s.quads ?? []) {
            const p = a.malloc(32);
            new Float32Array(a.heapF32().buffer, p, 8).set(q);
            this.m.FPDFAnnot_AppendAttachmentPoints(annot, p);
            a.free(p);
          }
          for (const stroke of s.ink ?? []) {
            if (!stroke.length) continue;
            const p = a.malloc(stroke.length * 8);
            new Float32Array(a.heapF32().buffer, p, stroke.length * 2).set(stroke.flat());
            this.m.FPDFAnnot_AddInkStroke(annot, p, stroke.length);
            a.free(p);
          }
          if (s.contents !== undefined) {
            const w = a.utf16(s.contents);
            this.m.FPDFAnnot_SetStringValue(annot, "Contents", w);
            a.free(w);
          }
          this.m.FPDFAnnot_SetFlags(annot, ANNOT_FLAG_PRINT);
          // 不透明度が 1 未満なら、PDFium が見た目のリソースに /GS（/CA と同じ値）を足すので、それを使う
          const ap = a.utf16((s.opacity ?? 1) < 1 ? `/GS gs\n${s.appearance}` : s.appearance);
          const ok = this.m.FPDFAnnot_SetAP(annot, 0, ap);
          a.free(ap);
          if (!ok) throw new Error("注釈の見た目を設定できませんでした");
        } finally {
          this.m.FPDFPage_CloseAnnot(annot);
        }
      }
    });
  }

  /**
   * 入力欄を新しく作る（AcroForm に足す）。値は作ったあと fillForm で入れる。
   * 見た目は PDFium が作る（枠・背景・チェックの印）。
   */
  addFormFields(index: number, fields: FieldSpec[]): void {
    if (!fields.length) return;
    const a = this.engine._alloc;
    this.withPage(index, (page) => {
      const info = this.m.PDFiumExt_OpenFormFillInfo();
      const form = this.m.PDFiumExt_InitFormFillEnvironment(this.ptr, info);
      this.m.FORM_OnAfterLoadPage(page, form);
      try {
        for (const f of fields) {
          const name = a.utf16(f.name);
          const annot = this.m.EPDFPage_CreateFormField(page, form, FIELD_TYPE_CODES[f.type], name);
          a.free(name);
          if (!annot) throw new Error("入力欄を作れませんでした");
          try {
            const rect = a.malloc(16);
            new Float32Array(a.heapF32().buffer, rect, 4).set([f.rect.left, f.rect.top, f.rect.right, f.rect.bottom]);
            this.m.FPDFAnnot_SetRect(annot, rect);
            a.free(rect);
            this.m.FPDFAnnot_SetFlags(annot, ANNOT_FLAG_PRINT);
            // 文字は Helvetica（4）・黒。枠は灰色の実線、背景は白
            const da = a.utf16(`/Helv ${f.fontSize ?? 0} Tf 0 g`);
            this.m.FPDFAnnot_SetStringValue(annot, "DA", da);
            a.free(da);
            this.m.EPDFAnnot_SetBorderStyle(annot, 1, 1);
            this.m.EPDFAnnot_SetMKColor(annot, 0, 128, 128, 128);
            this.m.EPDFAnnot_SetMKColor(annot, 1, 255, 255, 255);
            let flags = 0;
            if (f.readOnly) flags |= 1;
            if (f.required) flags |= 2;
            if (f.type === "text" && f.multiline) flags |= 1 << 12;
            if (f.type === "combobox") flags |= 1 << 17;
            this.m.FPDFAnnot_SetFormFieldFlags(form, annot, flags);
            const options = f.options ?? [];
            if ((f.type === "combobox" || f.type === "listbox") && options.length) {
              const arr = a.malloc(options.length * 4);
              const ptrs = options.map((o) => a.utf16(o));
              ptrs.forEach((p, i) => this.m.pdfium.setValue(arr + i * 4, p, "*"));
              this.m.EPDFAnnot_SetFormFieldOptions(form, annot, arr, options.length);
              for (const p of ptrs) a.free(p);
              a.free(arr);
            }
            this.m.EPDFAnnot_GenerateFormFieldAP(annot);
            if (f.type === "checkbox") {
              const w = a.utf16(f.checked ? "Yes" : "Off");
              this.m.EPDFAnnot_SetFormFieldValue(form, annot, w);
              a.free(w);
            }
          } finally {
            this.m.FPDFPage_CloseAnnot(annot);
          }
        }
      } finally {
        this.m.FORM_OnBeforeClosePage(page, form);
        this.m.PDFiumExt_ExitFormFillEnvironment(form);
        this.m.PDFiumExt_CloseFormFillInfo(info);
      }
    });
  }

  /** フォームを扱う環境を用意して fn を呼ぶ（ページごとに読み込み・後始末する道具付き） */
  private withForm<T>(fn: (form: number, eachWidget: (cb: (page: number, pageIndex: number, annot: number) => void) => void) => T): T {
    const info = this.m.PDFiumExt_OpenFormFillInfo();
    const form = this.m.PDFiumExt_InitFormFillEnvironment(this.ptr, info);
    try {
      const eachWidget = (cb: (page: number, pageIndex: number, annot: number) => void) => {
        for (let i = 0; i < this.pageCount; i++) {
          const page = this.m.FPDF_LoadPage(this.ptr, i);
          if (!page) continue;
          this.m.FORM_OnAfterLoadPage(page, form);
          try {
            const n = this.m.FPDFPage_GetAnnotCount(page);
            for (let j = 0; j < n; j++) {
              const annot = this.m.FPDFPage_GetAnnot(page, j);
              if (!annot) continue;
              try {
                if (this.m.FPDFAnnot_GetSubtype(annot) === ANNOT_WIDGET) cb(page, i, annot);
              } finally {
                this.m.FPDFPage_CloseAnnot(annot);
              }
            }
          } finally {
            this.m.FORM_OnBeforeClosePage(page, form);
            this.m.FPDF_ClosePage(page);
          }
        }
      };
      return fn(form, eachWidget);
    } finally {
      this.m.PDFiumExt_ExitFormFillEnvironment(form);
      this.m.PDFiumExt_CloseFormFillInfo(info);
    }
  }

  /** UTF-16 の文字列を返す PDFium の関数（バッファ・長さを最後に受け取る形）を呼ぶ */
  private wstr(call: (buf: number, len: number) => number): string {
    const len = call(0, 0);
    if (len <= 2) return "";
    const a = this.engine._alloc;
    const buf = a.malloc(len);
    try {
      call(buf, len);
      return this.m.pdfium.UTF16ToString(buf);
    } finally {
      a.free(buf);
    }
  }

  private annotRect(annot: number): { left: number; top: number; right: number; bottom: number } {
    const a = this.engine._alloc;
    const p = a.malloc(16);
    try {
      this.m.FPDFAnnot_GetRect(annot, p);
      const [left, top, right, bottom] = new Float32Array(a.heapF32().buffer, p, 4);
      return { left, top, right, bottom };
    } finally {
      a.free(p);
    }
  }

  /** フォームの入力欄の一覧。座標は元ページの表示座標（findText と同じ） */
  formFields(): FormWidget[] {
    const toDisplay = new Map<number, (x: number, y: number) => [number, number]>();
    const out: FormWidget[] = [];
    this.withForm((form, eachWidget) =>
      eachWidget((_page, pageIndex, annot) => {
        const type = FIELD_TYPES[this.m.FPDFAnnot_GetFormFieldType(form, annot)] ?? "unknown";
        const name = this.wstr((b, n) => this.m.FPDFAnnot_GetFormFieldName(form, annot, b, n));
        if (!name || type === "unknown") return;
        let td = toDisplay.get(pageIndex);
        if (!td) toDisplay.set(pageIndex, (td = userToDisplay(this.pageInfo(pageIndex))));
        const r = this.annotRect(annot);
        const [x0, y0] = td(r.left, r.top);
        const [x1, y1] = td(r.right, r.bottom);
        const flags = this.m.FPDFAnnot_GetFormFieldFlags(form, annot);
        const w: FormWidget = {
          page: pageIndex,
          name,
          type,
          rect: { left: Math.min(x0, x1), top: Math.min(y0, y1), right: Math.max(x0, x1), bottom: Math.max(y0, y1) },
          value: this.wstr((b, n) => this.m.FPDFAnnot_GetFormFieldValue(form, annot, b, n)),
        };
        if (flags & 1) w.readOnly = true;
        if (type === "text") {
          if (flags & (1 << 12)) w.multiline = true;
          if (flags & (1 << 13)) w.password = true;
        }
        if (type === "checkbox" || type === "radio") {
          w.checked = this.m.FPDFAnnot_IsChecked(form, annot);
          w.exportValue = this.wstr((b, n) => this.m.FPDFAnnot_GetFormFieldExportValue(form, annot, b, n));
        }
        if (type === "combobox" || type === "listbox") {
          const n = this.m.FPDFAnnot_GetOptionCount(form, annot);
          w.options = Array.from({ length: Math.max(0, n) }, (_, i) => this.wstr((b, len) => this.m.FPDFAnnot_GetOptionLabel(form, annot, i, b, len)));
        }
        out.push(w);
      }),
    );
    return out;
  }

  /**
   * フォームに値を入れる（見た目も作り直す）。values は欄の名前 → 値。
   * チェックボックスは true/false、ラジオは選ぶ欄の値、ドロップダウン・リストは選択肢の文字。
   */
  fillForm(values: Record<string, string | boolean>): FormText[] {
    const texts: FormText[] = [];
    if (!Object.keys(values).length) return texts;
    const a = this.engine._alloc;
    this.withForm((form, eachWidget) =>
      eachWidget((page, _i, annot) => {
        const name = this.wstr((b, n) => this.m.FPDFAnnot_GetFormFieldName(form, annot, b, n));
        if (!(name in values)) return;
        const v = values[name];
        const type = FIELD_TYPES[this.m.FPDFAnnot_GetFormFieldType(form, annot)];
        if (this.m.FPDFAnnot_GetFormFieldFlags(form, annot) & 1) return;
        if (type === "text" && typeof v === "string") {
          this.m.FORM_SetFocusedAnnot(form, annot);
          this.m.FORM_SelectAllText(form, page);
          const w = a.utf16(v);
          this.m.FORM_ReplaceSelection(form, page, w);
          a.free(w);
          this.m.FORM_ForceToKillFocus(form);
          // PDFium が作る見た目は日本語のフォントを埋め込まない（環境によって字形が出ない・中国語の字形になる）ので、
          // 見た目からは文字を外し（枠は残す）、呼び出し側が日本語フォントでページに描く
          if (/[^\u0000-\u00ff]/.test(v)) {
            const r = this.annotRect(annot);
            const ap = this.wstr((b, n) => this.m.FPDFAnnot_GetAP(annot, 0, b, n));
            // 文字より前（背景・枠）だけを残し、欄全体を塗る背景を外す（下に描く日本語の文字が隠れないように）。
            // 文字の部分は日本語の符号のため正しく読み出せないことがあるので、文字より前で切る
            const cut = [ap.indexOf("/Tx"), ap.indexOf("BT")].filter((i) => i >= 0);
            const bare = (cut.length ? ap.slice(0, Math.min(...cut)) : "").replace(/q\s+[\d.\s]+rg\s+0 0 [\d.]+ [\d.]+ re\s+f\s+Q/, "");
            const box = `q 1 0 0 1 ${fmt(Math.min(r.left, r.right))} ${fmt(Math.min(r.top, r.bottom))} cm\n${bare}\nQ`;
            const wap = a.utf16(box);
            this.m.FPDFAnnot_SetAP(annot, 0, wap);
            a.free(wap);
            const da = this.wstr((b, n) => this.m.FPDFAnnot_GetStringValue(annot, "DA", b, n));
            const size = Number(/([\d.]+)\s+Tf/.exec(da)?.[1] ?? 0);
            const flags = this.m.FPDFAnnot_GetFormFieldFlags(form, annot);
            texts.push({ page: _i, rect: { left: Math.min(r.left, r.right), right: Math.max(r.left, r.right), bottom: Math.min(r.top, r.bottom), top: Math.max(r.top, r.bottom) }, text: v, fontSize: size, multiline: !!(flags & (1 << 12)) });
          }
        } else if (type === "checkbox" || type === "radio") {
          const exportValue = this.wstr((b, n) => this.m.FPDFAnnot_GetFormFieldExportValue(form, annot, b, n));
          const want = type === "checkbox" ? v === true || v === exportValue : v === exportValue;
          const checked = this.m.FPDFAnnot_IsChecked(form, annot);
          // ラジオはクリックで外せないので、選ぶ欄だけクリックする
          if (want !== checked && (want || type === "checkbox")) {
            const r = this.annotRect(annot);
            const x = (r.left + r.right) / 2;
            const y = (r.top + r.bottom) / 2;
            this.m.FORM_OnLButtonDown(form, page, 0, x, y);
            this.m.FORM_OnLButtonUp(form, page, 0, x, y);
            this.m.FORM_ForceToKillFocus(form);
          }
        } else if ((type === "combobox" || type === "listbox") && typeof v === "string") {
          const n = this.m.FPDFAnnot_GetOptionCount(form, annot);
          for (let i = 0; i < n; i++) {
            if (this.wstr((b, len) => this.m.FPDFAnnot_GetOptionLabel(form, annot, i, b, len)) !== v) continue;
            this.m.FORM_SetFocusedAnnot(form, annot);
            this.m.FORM_SetIndexSelected(form, page, i, true);
            this.m.FORM_ForceToKillFocus(form);
            break;
          }
        }
      }),
    );
    return texts;
  }

  /** ページの注釈の種類（テスト・確認用） */
  annotationSubtypes(index: number): string[] {
    return this.withPage(index, (page) => {
      const n = this.m.FPDFPage_GetAnnotCount(page);
      const names = Object.fromEntries(Object.entries(ANNOT_SUBTYPES).map(([k, v]) => [v, k]));
      const out: string[] = [];
      for (let i = 0; i < n; i++) {
        const annot = this.m.FPDFPage_GetAnnot(page, i);
        out.push(names[this.m.FPDFAnnot_GetSubtype(annot)] ?? `other:${this.m.FPDFAnnot_GetSubtype(annot)}`);
        this.m.FPDFPage_CloseAnnot(annot);
      }
      return out;
    });
  }

  /** ページに書き込む。fn の中で PageEditor を使う */
  /** ページに書き込む。under なら、置くものをページの今の内容より下（背景）に入れる */
  editPage(index: number, fn: (editor: PageEditor) => void, { under = false }: { under?: boolean } = {}): void {
    this.withPage(index, (page) => {
      const xobjects: number[] = [];
      let at = 0;
      const insert = (obj: number) => {
        if (under) this.m.FPDFPage_InsertObjectAtIndex(page, obj, at++);
        else this.m.FPDFPage_InsertObject(page, obj);
      };
      fn(this.makeEditor(insert, xobjects));
      this.m.FPDFPage_GenerateContent(page);
      for (const x of xobjects) this.m.FPDF_CloseXObject(x);
    });
  }

  /**
   * スタンプの注釈を付ける。見た目は draw で置いたもの（文字・画像・図形）から PDFium が作る。
   * 座標は回転なしのページ座標（y上向き）。
   */
  addStamp(index: number, s: { rect: AnnotSpec["rect"]; color: [number, number, number]; contents?: string }, draw: (editor: PageEditor) => void): void {
    const a = this.engine._alloc;
    this.withPage(index, (page) => {
      const annot = this.m.FPDFPage_CreateAnnot(page, ANNOT_SUBTYPES.stamp);
      if (!annot) throw new Error("スタンプを作れませんでした");
      const xobjects: number[] = [];
      try {
        const rect = a.malloc(16);
        new Float32Array(a.heapF32().buffer, rect, 4).set([s.rect.left, s.rect.top, s.rect.right, s.rect.bottom]);
        this.m.FPDFAnnot_SetRect(annot, rect);
        a.free(rect);
        this.m.FPDFAnnot_SetColor(annot, 0, ...s.color, 255);
        this.m.FPDFAnnot_SetFlags(annot, ANNOT_FLAG_PRINT);
        if (s.contents) {
          const w = a.utf16(s.contents);
          this.m.FPDFAnnot_SetStringValue(annot, "Contents", w);
          a.free(w);
        }
        draw(
          this.makeEditor((obj) => {
            if (!this.m.FPDFAnnot_AppendObject(annot, obj)) throw new Error("スタンプの見た目を作れませんでした");
          }, xobjects),
        );
      } finally {
        this.m.FPDFPage_CloseAnnot(annot);
        for (const x of xobjects) this.m.FPDF_CloseXObject(x);
      }
    });
  }

  /** 置いたものを insert に渡す PageEditor */
  private makeEditor(insert: (obj: number) => void, xobjects: number[]): PageEditor {
    return {
      addText: (font, text, fontSize, matrix, [r, g, b], opacity = 1) => {
        if (!text) return;
        const obj = this.m.FPDFPageObj_CreateTextObj(this.ptr, font, fontSize);
        const wptr = this.engine._alloc.utf16(text);
        this.m.FPDFText_SetText(obj, wptr);
        this.engine._alloc.free(wptr);
        this.m.FPDFPageObj_SetFillColor(obj, r, g, b, alpha(opacity));
        this.m.FPDFPageObj_Transform(obj, ...matrix);
        insert(obj);
      },
      addImage: (bytes, kind, matrix, opacity = 1) => {
        const obj = this.m.FPDFPageObj_NewImageObj(this.ptr);
        const ptr = this.engine._alloc.copyIn(bytes);
        const ok =
          kind === "jpeg"
            ? this.m.EPDFImageObj_SetJpeg(0, 0, obj, ptr, bytes.byteLength)
            : this.m.EPDFImageObj_SetPng(0, 0, obj, ptr, bytes.byteLength);
        this.engine._alloc.free(ptr);
        if (!ok) {
          this.m.FPDFPageObj_Destroy(obj);
          throw new Error("画像を埋め込めませんでした");
        }
        // 画像の不透明度は、塗りの不透明度（/ca）として効く
        if (opacity < 1) this.m.FPDFPageObj_SetFillColor(obj, 0, 0, 0, alpha(opacity));
        this.m.FPDFImageObj_SetMatrix(obj, ...matrix);
        insert(obj);
      },
      drawPage: (src, srcIndex, matrix) => {
        const xobj = this.m.FPDF_NewXObjectFromPage(this.ptr, src.ptr, srcIndex);
        if (!xobj) throw new Error("ページを取り込めませんでした");
        xobjects.push(xobj);
        const form = this.m.FPDF_NewFormObjectFromXObject(xobj);
        this.m.FPDFPageObj_Transform(form, ...matrix);
        insert(form);
      },
      addPath: (p) => {
        const first = p.segs[0];
        if (!first || first[0] !== "M") return;
        const obj = this.m.FPDFPageObj_CreateNewPath(first[1], first[2]);
        for (const seg of p.segs.slice(1)) {
          if (seg[0] === "M") this.m.FPDFPath_MoveTo(obj, seg[1], seg[2]);
          else if (seg[0] === "L") this.m.FPDFPath_LineTo(obj, seg[1], seg[2]);
          else if (seg[0] === "C") this.m.FPDFPath_BezierTo(obj, seg[1], seg[2], seg[3], seg[4], seg[5], seg[6]);
          else this.m.FPDFPath_Close(obj);
        }
        const a = alpha(p.opacity ?? 1);
        if (p.stroke) {
          this.m.FPDFPageObj_SetStrokeColor(obj, ...p.stroke.rgb, a);
          this.m.FPDFPageObj_SetStrokeWidth(obj, p.stroke.width);
          this.m.FPDFPageObj_SetLineCap(obj, 1);
          this.m.FPDFPageObj_SetLineJoin(obj, 1);
        }
        if (p.fill) this.m.FPDFPageObj_SetFillColor(obj, ...p.fill, a);
        this.m.FPDFPath_SetDrawMode(obj, p.fill ? 2 : 0, !!p.stroke);
        insert(obj);
      },
    };
  }

  /**
   * ページサイズ変更（技術検証で使った簡易版）。本実装は export.ts の exportDocument を使う。
   */
  resized(target: PageSize, mode: FitMode, pages?: number[]): PdfDocument {
    const out = this.engine.createEmpty();
    const targetSet = new Set(pages ?? Array.from({ length: this.pageCount }, (_, i) => i));
    for (let i = 0; i < this.pageCount; i++) {
      if (!targetSet.has(i)) {
        out.importPages(this, [i]);
        continue;
      }
      const src = this.pageSize(i);
      let sx = target.width / src.width;
      let sy = target.height / src.height;
      if (mode === "fit") sx = sy = Math.min(sx, sy);
      if (mode === "none") sx = sy = 1;
      out.insertBlankPage(i, target);
      out.editPage(i, (e) =>
        e.drawPage(this, i, [sx, 0, 0, sy, (target.width - src.width * sx) / 2, (target.height - src.height * sy) / 2]),
      );
    }
    return out;
  }

  /** フォント（TrueType/OpenType）を CID フォントとして埋め込み、ハンドルを返す */
  loadFont(fontBytes: Uint8Array): number {
    const ptr = this.engine._alloc.copyIn(fontBytes);
    this.retained.push(ptr);
    const font = this.m.FPDFText_LoadFont(this.ptr, ptr, fontBytes.byteLength, FONT_TRUETYPE, true);
    if (!font) throw new Error("フォントの読み込みに失敗しました");
    return font;
  }

  /** テキストを追加する（技術検証用の簡易版。座標は pt、原点は左下） */
  addText(index: number, font: number, text: string, x: number, y: number, size: number): void {
    this.editPage(index, (e) => e.addText(font, text, size, [1, 0, 0, 1, x, y], [0, 0, 0]));
  }

  /** 墨消し：矩形内のテキストを削除して黒塗りする（座標は pt、原点は左下） */
  redactRect(index: number, rect: { left: number; bottom: number; right: number; top: number }): boolean {
    return this.withPage(index, (page) => {
      const ptr = this.engine._alloc.copyIn(new Uint8Array(16));
      new Float32Array(this.engine._alloc.heapF32().buffer, ptr, 4).set([rect.left, rect.top, rect.right, rect.bottom]);
      const ok = this.m.EPDFText_RedactInRect(page, ptr, true, true);
      this.engine._alloc.free(ptr);
      if (ok) this.m.FPDFPage_GenerateContent(page);
      return ok;
    });
  }

  /**
   * 墨消し：矩形（回転なしのページ座標、y上向き）に重なるものを PDF から取り除き、黒で塗る。
   * - 文字：重なる文字を削除（フォームXObject の中も）
   * - 画像：重なる部分の画素を黒で塗りつぶして埋め込み直す（範囲に収まる画像は削除）
   * - 図形・フォームXObject など：範囲に収まるものは削除（はみ出すものは黒い箱で覆う）
   * - 注釈・入力欄：範囲に重なるものを削除
   * 見た目を隠すだけではなく、取り除いたものは保存した PDF に残らない。
   */
  redact(index: number, rects: UserRect[]): RedactResult {
    const result: RedactResult = { images: 0, objects: 0, annotations: 0 };
    if (!rects.length) return result;
    const a = this.engine._alloc;
    this.withPage(index, (page) => {
      // 文字
      for (const r of rects) {
        const ptr = a.malloc(16);
        new Float32Array(a.heapF32().buffer, ptr, 4).set([r.left, r.top, r.right, r.bottom]);
        this.m.EPDFText_RedactInRect(page, ptr, true, false);
        a.free(ptr);
      }
      // 画像・図形など。m はこの並びの座標 → ページ座標
      const pagePtr = a.malloc(4);
      new Int32Array(a.heap().buffer, pagePtr, 1)[0] = page;
      const visit = (count: number, get: (i: number) => number, remove: (obj: number) => boolean, m: Matrix) => {
        const inv = invert(m);
        // この並びの座標での墨消しの範囲（回転していれば囲む矩形）
        const local = rects.map((r) => boundsOfPoints([apply(inv, r.left, r.bottom), apply(inv, r.right, r.bottom), apply(inv, r.left, r.top), apply(inv, r.right, r.top)]));
        for (let i = count - 1; i >= 0; i--) {
          const obj = get(i);
          const type = this.m.FPDFPageObj_GetType(obj);
          if (type === PAGEOBJ_TEXT) continue;
          const b = this.objBounds(obj);
          if (!b) continue;
          const hits = local.filter((r) => overlaps(b, r));
          if (!hits.length) continue;
          const inside = hits.some((r) => contains(r, b));
          if (inside) {
            if (remove(obj)) {
              this.m.FPDFPageObj_Destroy(obj);
              if (type === PAGEOBJ_IMAGE) result.images++;
              else result.objects++;
            }
            continue;
          }
          if (type === PAGEOBJ_IMAGE) {
            if (this.paintImage(obj, hits, pagePtr)) result.images++;
          } else if (type === PAGEOBJ_FORM) {
            const fm = this.objMatrix(obj);
            visit(this.m.FPDFFormObj_CountObjects(obj), (k) => this.m.FPDFFormObj_GetObject(obj, k), (child) => this.m.FPDFFormObj_RemoveObject(obj, child), compose(fm, m));
          }
        }
      };
      try {
        visit(this.m.FPDFPage_CountObjects(page), (i) => this.m.FPDFPage_GetObject(page, i), (obj) => this.m.FPDFPage_RemoveObject(page, obj), IDENTITY_M);
      } finally {
        a.free(pagePtr);
      }
      // 注釈・入力欄
      for (let i = this.m.FPDFPage_GetAnnotCount(page) - 1; i >= 0; i--) {
        const annot = this.m.FPDFPage_GetAnnot(page, i);
        if (!annot) continue;
        const r = this.annotRect(annot);
        this.m.FPDFPage_CloseAnnot(annot);
        const b = { left: Math.min(r.left, r.right), right: Math.max(r.left, r.right), bottom: Math.min(r.top, r.bottom), top: Math.max(r.top, r.bottom) };
        if (rects.some((x) => overlaps(b, x)) && this.m.FPDFPage_RemoveAnnot(page, i)) result.annotations++;
      }
      // 黒い箱
      const editor = this.makeEditor((obj) => this.m.FPDFPage_InsertObject(page, obj), []);
      for (const r of rects) {
        editor.addPath({ segs: [["M", r.left, r.bottom], ["L", r.right, r.bottom], ["L", r.right, r.top], ["L", r.left, r.top], ["Z"]], fill: [0, 0, 0] });
      }
      this.m.FPDFPage_GenerateContent(page);
    });
    return result;
  }

  /** 墨消し（範囲は findText と同じ元ページの表示座標：/Rotate を反映、左上原点） */
  redactDisplay(index: number, rects: TextRect[]): RedactResult {
    const toUser = this.displayToUser(index);
    return this.redact(
      index,
      rects.map((r) => boundsOfPoints([apply(toUser, r.left, r.top), apply(toUser, r.right, r.bottom)])),
    );
  }

  /** 表示座標（/Rotate を反映、左上原点）→ ページ座標（y 上向き） */
  private displayToUser(index: number): Matrix {
    const toDisplay = userToDisplay(this.pageInfo(index));
    const [ex, ey] = toDisplay(0, 0);
    const [ax, ay] = toDisplay(1, 0);
    const [cx, cy] = toDisplay(0, 1);
    return invert([ax - ex, ay - ey, cx - ex, cy - ey, ex, ey]);
  }

  /**
   * ページにある文字を、行のまとまり（同じベースライン・大きさ・色で続くテキストオブジェクト）ごとに返す。
   * 範囲は表示座標（/Rotate を反映、左上原点）。見えない文字（OCR の層など）は対象外。
   * フォームXObject の中の文字は nested のときだけ含める（その行の objects は空で、書き換えには使えない）
   */
  textBlocks(index: number, { nested = false }: { nested?: boolean } = {}): TextBlock[] {
    const toDisplay = userToDisplay(this.pageInfo(index));
    const a = this.engine._alloc;
    return this.withPage(index, (page) => {
      const tp = this.m.FPDFText_LoadPage(page);
      const buf = a.malloc(32);
      type Run = { i: number; text: string; size: number; color: [number, number, number]; u: [number, number]; e: number; f: number; b: UserRect; font: string; embedded: boolean };
      const runs: Run[] = [];
      // fm はこの並びの座標 → ページ座標。nested ならフォームXObject の中も見る（その行は編集には使えない：objects は空）
      const visit = (count: number, get: (i: number) => number, fm: Matrix, top: boolean) => {
        for (let i = 0; i < count; i++) {
          const obj = get(i);
          const type = this.m.FPDFPageObj_GetType(obj);
          if (type === PAGEOBJ_FORM && nested) {
            visit(this.m.FPDFFormObj_CountObjects(obj), (k) => this.m.FPDFFormObj_GetObject(obj, k), compose(this.objMatrix(obj), fm), false);
            continue;
          }
          if (type !== PAGEOBJ_TEXT || this.m.FPDFTextObj_GetTextRenderMode(obj) === TEXT_RENDER_INVISIBLE) continue;
          const len = this.m.FPDFTextObj_GetText(obj, tp, 0, 0);
          if (len <= 2) continue;
          const tptr = a.malloc(len);
          this.m.FPDFTextObj_GetText(obj, tp, tptr, len);
          const text = this.m.pdfium.UTF16ToString(tptr);
          a.free(tptr);
          if (!text.trim()) continue;
          const lb = this.objBounds(obj);
          if (!lb || !this.m.FPDFTextObj_GetFontSize(obj, buf)) continue;
          const b = top ? lb : boundsOfPoints([apply(fm, lb.left, lb.bottom), apply(fm, lb.right, lb.bottom), apply(fm, lb.left, lb.top), apply(fm, lb.right, lb.top)]);
          const fs = new Float32Array(a.heapF32().buffer, buf, 1)[0];
          const [ma, mb, mc, md, me, mf] = top ? this.objMatrix(obj) : compose(this.objMatrix(obj), fm);
          const sx = Math.hypot(ma, mb);
          const sy = Math.hypot(mc, md);
          if (!sx || !sy || ma * md - mb * mc <= 0) continue; // 鏡像は対象外
          const rgba = new Uint32Array(a.heap().buffer, buf + 4, 4);
          this.m.FPDFPageObj_GetFillColor(obj, buf + 4, buf + 8, buf + 12, buf + 16);
          const font = this.m.FPDFTextObj_GetFont(obj);
          let name = "";
          if (font) {
            const n = this.m.FPDFFont_GetBaseFontName(font, 0, 0);
            if (n > 1) {
              const p = a.malloc(n);
              this.m.FPDFFont_GetBaseFontName(font, p, n);
              name = String.fromCharCode(...a.heap().subarray(p, p + n - 1));
              a.free(p);
            }
          }
          runs.push({
            i: top ? i : -1,
            text,
            size: fs * sy,
            color: [rgba[0], rgba[1], rgba[2]],
            u: [ma / sx, mb / sx],
            e: me,
            f: mf,
            b,
            font: name.replace(/^[A-Z]{6}\+/, ""),
            embedded: !!font && !!this.m.FPDFFont_GetIsEmbedded(font),
          });
        }
      };
      try {
        visit(this.m.FPDFPage_CountObjects(page), (i) => this.m.FPDFPage_GetObject(page, i), IDENTITY_M, true);
      } finally {
        a.free(buf);
        this.m.FPDFText_ClosePage(tp);
      }
      // 続くオブジェクトを行にまとめる
      const blocks: { runs: Run[]; end: number }[] = [];
      const along = (r: Run, x: number, y: number) => (x - r.e) * r.u[0] + (y - r.f) * r.u[1];
      const across = (r: Run, x: number, y: number) => -(x - r.e) * r.u[1] + (y - r.f) * r.u[0];
      const extent = (r: Run) => {
        const pts: [number, number][] = [[r.b.left, r.b.bottom], [r.b.right, r.b.bottom], [r.b.left, r.b.top], [r.b.right, r.b.top]];
        return Math.max(...pts.map(([x, y]) => along(r, x, y)));
      };
      for (const r of runs) {
        const last = blocks[blocks.length - 1];
        const head = last?.runs[0];
        const prev = last?.runs[last.runs.length - 1];
        if (
          head &&
          prev &&
          Math.abs(head.u[0] - r.u[0]) < 0.01 &&
          Math.abs(head.u[1] - r.u[1]) < 0.01 &&
          Math.abs(head.size - r.size) < 0.5 &&
          head.color.every((c, k) => Math.abs(c - r.color[k]) < 8) &&
          Math.abs(across(head, r.e, r.f)) < head.size * 0.2
        ) {
          const gap = along(head, r.e, r.f) - last.end;
          if (gap > -head.size * 0.5 && gap < head.size * 1.5) {
            if (gap > head.size * 0.2 && !/\s$/.test(prev.text) && !/^\s/.test(r.text)) r.text = ` ${r.text}`;
            last.runs.push(r);
            last.end = Math.max(last.end, along(head, r.e, r.f) + (extent(r) - along(r, r.e, r.f)));
            continue;
          }
        }
        blocks.push({ runs: [r], end: extent(r) });
      }
      return blocks.map(({ runs: rs }) => {
        const pts = rs.flatMap((r) => [toDisplay(r.b.left, r.b.bottom), toDisplay(r.b.right, r.b.top), toDisplay(r.b.left, r.b.top), toDisplay(r.b.right, r.b.bottom)]);
        const h = rs[0];
        return {
          objects: rs.some((r) => r.i < 0) ? [] : rs.map((r) => r.i),
          text: rs.map((r) => r.text).join("").trim(),
          rect: { left: Math.min(...pts.map((p) => p[0])), top: Math.min(...pts.map((p) => p[1])), right: Math.max(...pts.map((p) => p[0])), bottom: Math.max(...pts.map((p) => p[1])) },
          fontSize: Math.round(h.size * 10) / 10,
          color: h.color,
          fontName: h.font,
          embedded: h.embedded,
        };
      });
    });
  }

  /** ページの文字をすべて取り除く（フォームXObject の中も）。PowerPoint の背景画像を作るのに使う。取り除いた数を返す */
  removeAllText(index: number): number {
    let n = 0;
    this.withPage(index, (page) => {
      const visit = (count: number, get: (i: number) => number, remove: (obj: number) => boolean) => {
        for (let i = count - 1; i >= 0; i--) {
          const obj = get(i);
          const type = this.m.FPDFPageObj_GetType(obj);
          if (type === PAGEOBJ_FORM) visit(this.m.FPDFFormObj_CountObjects(obj), (k) => this.m.FPDFFormObj_GetObject(obj, k), (child) => this.m.FPDFFormObj_RemoveObject(obj, child));
          else if (type === PAGEOBJ_TEXT && remove(obj)) {
            this.m.FPDFPageObj_Destroy(obj);
            n++;
          }
        }
      };
      visit(this.m.FPDFPage_CountObjects(page), (i) => this.m.FPDFPage_GetObject(page, i), (obj) => this.m.FPDFPage_RemoveObject(page, obj));
      if (n) this.m.FPDFPage_GenerateContent(page);
    });
    return n;
  }

  /** ページの画像（フォームXObject の中も）。範囲は表示座標。小さすぎるもの（4pt 未満）は除く */
  pageImages(index: number): { rect: TextRect; width: number; height: number; rgba: Uint8Array }[] {
    const toDisplay = userToDisplay(this.pageInfo(index));
    const out: { rect: TextRect; width: number; height: number; rgba: Uint8Array }[] = [];
    this.withPage(index, (page) => {
      const visit = (count: number, get: (i: number) => number, fm: Matrix) => {
        for (let i = 0; i < count; i++) {
          const obj = get(i);
          const type = this.m.FPDFPageObj_GetType(obj);
          if (type === PAGEOBJ_FORM) visit(this.m.FPDFFormObj_CountObjects(obj), (k) => this.m.FPDFFormObj_GetObject(obj, k), compose(this.objMatrix(obj), fm));
          if (type !== PAGEOBJ_IMAGE) continue;
          const b = this.objBounds(obj);
          if (!b) continue;
          const pts = [apply(fm, b.left, b.bottom), apply(fm, b.right, b.bottom), apply(fm, b.left, b.top), apply(fm, b.right, b.top)].map(([x, y]) => toDisplay(x, y));
          const rect = { left: Math.min(...pts.map((p) => p[0])), top: Math.min(...pts.map((p) => p[1])), right: Math.max(...pts.map((p) => p[0])), bottom: Math.max(...pts.map((p) => p[1])) };
          if (rect.right - rect.left < 4 || rect.bottom - rect.top < 4) continue;
          const px = this.imagePixels(obj);
          if (px) out.push({ rect, ...px });
        }
      };
      visit(this.m.FPDFPage_CountObjects(page), (i) => this.m.FPDFPage_GetObject(page, i), IDENTITY_M);
    });
    return out;
  }

  /**
   * 文字の直接編集：textBlocks で得た行（objects）を取り除き、同じ位置・大きさ・色で新しい文字を置く。
   * 書体は font（同梱の Noto Sans JP など）。text が空なら取り除くだけ
   */
  replaceTextBlock(index: number, objects: number[], text: string, font: number, opts: { fontSize?: number; color?: [number, number, number] } = {}): void {
    this.withPage(index, (page) => {
      const objs = objects.map((i) => this.m.FPDFPage_GetObject(page, i));
      if (!objs.length || objs.some((o) => !o || this.m.FPDFPageObj_GetType(o) !== PAGEOBJ_TEXT)) throw new Error("編集する文字が見つかりません");
      const first = objs[0];
      const a = this.engine._alloc;
      const buf = a.malloc(20);
      let size = 12;
      let color: [number, number, number] = [0, 0, 0];
      try {
        if (this.m.FPDFTextObj_GetFontSize(first, buf)) size = new Float32Array(a.heapF32().buffer, buf, 1)[0];
        if (this.m.FPDFPageObj_GetFillColor(first, buf + 4, buf + 8, buf + 12, buf + 16)) {
          const c = new Uint32Array(a.heap().buffer, buf + 4, 3);
          color = [c[0], c[1], c[2]];
        }
      } finally {
        a.free(buf);
      }
      const [ma, mb, mc, md, me, mf] = this.objMatrix(first);
      const sx = Math.hypot(ma, mb) || 1;
      size *= Math.hypot(mc, md) || 1;
      const [ux, uy] = [ma / sx, mb / sx];
      for (const i of [...objects].sort((x, y) => y - x)) {
        const o = this.m.FPDFPage_GetObject(page, i);
        if (this.m.FPDFPage_RemoveObject(page, o)) this.m.FPDFPageObj_Destroy(o);
      }
      const line = text.replace(/\s*\r?\n\s*/g, " ");
      if (line) {
        const editor = this.makeEditor((obj) => this.m.FPDFPage_InsertObject(page, obj), []);
        editor.addText(font, line, opts.fontSize ?? size, [ux, uy, -uy, ux, me, mf], opts.color ?? color);
      }
      this.m.FPDFPage_GenerateContent(page);
    });
  }

  /** ページのオブジェクト番号（保存したファイルでの番号。電子署名の追記で使う） */
  pageObjectNumber(index: number): number {
    return this.m.EPDFDoc_GetPageObjectNumberByIndex(this.ptr, index);
  }

  /**
   * 見える電子署名の見た目（枠と文字）をページに描く。rect は表示座標（/Rotate を反映、左上原点）。
   * 文字は枠の幅に収まる大きさにする
   */
  drawSignatureAppearance(index: number, rect: TextRect, lines: string[], font: number): void {
    const toUser = this.displayToUser(index);
    const pt = (x: number, y: number) => apply(toUser, x, y);
    const w = rect.right - rect.left;
    const h = rect.bottom - rect.top;
    const pad = 6;
    const size = Math.min(
      (h - pad * 2) / (lines.length * 1.3),
      ...lines.map((l) => {
        const m = this.measureText(font, l, 10);
        return m > 0 ? ((w - pad * 2) / m) * 10 : 99;
      }),
      12,
    );
    this.editPage(index, (e) => {
      const [a, b, c, d] = [pt(rect.left, rect.top), pt(rect.right, rect.top), pt(rect.right, rect.bottom), pt(rect.left, rect.bottom)];
      e.addPath({ segs: [["M", ...a], ["L", ...b], ["L", ...c], ["L", ...d], ["Z"]], stroke: { rgb: [30, 64, 175], width: 1 }, fill: [239, 246, 255] });
      lines.forEach((l, i) => {
        const baseline = rect.top + pad + size * (1.3 * i + 1);
        e.addText(font, l, size, compose([1, 0, 0, -1, rect.left + pad, baseline], toUser) as PdfMatrix, i === 0 ? [30, 64, 175] : [55, 65, 81]);
      });
    });
  }

  /** 表示座標（/Rotate を反映、左上原点）の矩形 → ページ座標（y 上向き）の矩形 */
  displayRectToUser(index: number, r: TextRect): UserRect {
    const m = this.displayToUser(index);
    return boundsOfPoints([apply(m, r.left, r.top), apply(m, r.right, r.bottom)]);
  }

  /**
   * 見えない文字の層を付ける（OCR の結果）。行ごとに、範囲（表示座標）の幅に合わせて横に伸縮した透明な文字を置く。
   * 置いた行の数を返す
   */
  addTextLayer(index: number, font: number, lines: { text: string; rect: TextRect }[]): number {
    const toUser = this.displayToUser(index);
    let n = 0;
    this.withPage(index, (page) => {
      for (const l of lines) {
        const text = l.text.replace(/\s+/g, " ").trim();
        const w = l.rect.right - l.rect.left;
        const h = l.rect.bottom - l.rect.top;
        if (!text || w <= 0 || h <= 0) continue;
        const size = h;
        const measured = this.measureText(font, text, size);
        if (measured <= 0) continue;
        // 文字の空間（y 上向き）→ 表示座標：左端に合わせ、ベースラインは下端から少し上
        const local: Matrix = [w / measured, 0, 0, -1, l.rect.left, l.rect.bottom - h * 0.12];
        const obj = this.m.FPDFPageObj_CreateTextObj(this.ptr, font, size);
        const wptr = this.engine._alloc.utf16(text);
        this.m.FPDFText_SetText(obj, wptr);
        this.engine._alloc.free(wptr);
        this.m.FPDFTextObj_SetTextRenderMode(obj, TEXT_RENDER_INVISIBLE);
        this.m.FPDFPageObj_Transform(obj, ...compose(local, toUser));
        this.m.FPDFPage_InsertObject(page, obj);
        n++;
      }
      if (n) this.m.FPDFPage_GenerateContent(page);
    });
    return n;
  }

  /** 文書に添付されたファイルの数 */
  attachmentCount(): number {
    return this.m.FPDFDoc_GetAttachmentCount(this.ptr);
  }

  /** 添付ファイルの注釈を取り除く。取り除いた数を返す */
  removeFileAttachmentAnnots(): number {
    let n = 0;
    for (let i = 0; i < this.pageCount; i++) {
      this.withPage(i, (page) => {
        for (let k = this.m.FPDFPage_GetAnnotCount(page) - 1; k >= 0; k--) {
          const annot = this.m.FPDFPage_GetAnnot(page, k);
          if (!annot) continue;
          const type = this.m.FPDFAnnot_GetSubtype(annot);
          this.m.FPDFPage_CloseAnnot(annot);
          if (type === ANNOT_FILEATTACHMENT && this.m.FPDFPage_RemoveAnnot(page, k)) n++;
        }
      });
    }
    return n;
  }

  /**
   * 非表示のレイヤー（オプショナルコンテンツ）にあるページ上のオブジェクトを取り除き、取り除いた数を返す。
   * probe は同じ中身を別に開いたもの。レイヤーごとにオブジェクトをページの外へ動かして描画が変わらなければ、
   * 見えていない（非表示の）レイヤーとみなす。フォーム XObject の中の印は見ない。
   */
  removeHiddenLayers(probe: PdfDocument): number {
    let removed = 0;
    for (let i = 0; i < this.pageCount; i++) {
      const groups = probe.withPage(i, (page) => probe.layerGroups(page));
      if (!groups.size) continue;
      const hidden: number[] = [];
      const base = probe.render(i, 1).rgba;
      probe.withPage(i, (page) => {
        const shift = (this.m.FPDF_GetPageWidthF(page) + this.m.FPDF_GetPageHeightF(page)) * 4;
        for (const indices of groups.values()) {
          const move = (d: number) => {
            for (const k of indices) this.m.FPDFPageObj_Transform(this.m.FPDFPage_GetObject(page, k), 1, 0, 0, 1, d, d);
          };
          move(shift);
          const after = probe.renderLoaded(page, 1);
          move(-shift);
          if (sameBytes(base, after)) hidden.push(...indices);
        }
      });
      if (!hidden.length) continue;
      this.withPage(i, (page) => {
        for (const k of [...hidden].sort((x, y) => y - x)) {
          const obj = this.m.FPDFPage_GetObject(page, k);
          if (obj && this.m.FPDFPage_RemoveObject(page, obj)) {
            this.m.FPDFPageObj_Destroy(obj);
            removed++;
          }
        }
        this.m.FPDFPage_GenerateContent(page);
      });
    }
    return removed;
  }

  /** ページ上のオブジェクトを、属するレイヤー（OC の印の名前）ごとに分ける */
  private layerGroups(page: number): Map<string, number[]> {
    const groups = new Map<string, number[]>();
    const a = this.engine._alloc;
    const buf = a.malloc(512);
    const len = a.malloc(4);
    const text = (ok: boolean) => (ok ? this.m.pdfium.UTF16ToString(buf) : "");
    try {
      const n = this.m.FPDFPage_CountObjects(page);
      for (let i = 0; i < n; i++) {
        const obj = this.m.FPDFPage_GetObject(page, i);
        const names: string[] = [];
        for (let k = 0; k < this.m.FPDFPageObj_CountMarks(obj); k++) {
          const mark = this.m.FPDFPageObj_GetMark(obj, k);
          if (text(this.m.FPDFPageObjMark_GetName(mark, buf, 512, len)) !== "OC") continue;
          names.push(text(this.m.FPDFPageObjMark_GetParamStringValue(mark, "Name", buf, 512, len)) || `#${k}`);
        }
        if (!names.length) continue;
        const key = names.join("/");
        const list = groups.get(key);
        if (list) list.push(i);
        else groups.set(key, [i]);
      }
    } finally {
      a.free(buf);
      a.free(len);
    }
    return groups;
  }

  /** 読み込んだページを描く（render の中身） */
  private renderLoaded(page: number, scale: number, transparent = false): Uint8Array {
    const w = Math.max(1, Math.round(this.m.FPDF_GetPageWidthF(page) * scale));
    const h = Math.max(1, Math.round(this.m.FPDF_GetPageHeightF(page) * scale));
    const bitmap = this.m.FPDFBitmap_Create(w, h, 1);
    this.m.FPDFBitmap_FillRect(bitmap, 0, 0, w, h, transparent ? 0 : 0xffffffff);
    this.m.FPDF_RenderPageBitmap(bitmap, page, 0, 0, w, h, 0, RENDER_FLAGS);
    const buf = this.m.FPDFBitmap_GetBuffer(bitmap);
    const stride = this.m.FPDFBitmap_GetStride(bitmap);
    const rgba = new Uint8Array(w * h * 4);
    const heap = this.engine._alloc.heap();
    for (let y = 0; y < h; y++) rgba.set(heap.subarray(buf + y * stride, buf + y * stride + w * 4), y * w * 4);
    this.m.FPDFBitmap_Destroy(bitmap);
    return rgba;
  }

  /** ページオブジェクトの範囲（その並びの座標） */
  private objBounds(obj: number): UserRect | null {
    const a = this.engine._alloc;
    const p = a.malloc(16);
    try {
      if (!this.m.FPDFPageObj_GetBounds(obj, p, p + 4, p + 8, p + 12)) return null;
      const [left, bottom, right, top] = new Float32Array(a.heapF32().buffer, p, 4);
      return { left, bottom, right, top };
    } finally {
      a.free(p);
    }
  }

  private objMatrix(obj: number): Matrix {
    const a = this.engine._alloc;
    const p = a.malloc(24);
    try {
      if (!this.m.FPDFPageObj_GetMatrix(obj, p)) return IDENTITY_M;
      const f = new Float32Array(a.heapF32().buffer, p, 6);
      return [f[0], f[1], f[2], f[3], f[4], f[5]];
    } finally {
      a.free(p);
    }
  }

  /** 画像の、範囲（画像と同じ並びの座標）に重なる画素を黒にして埋め込み直す */
  private paintImage(obj: number, rects: UserRect[], pagePtr: number): boolean {
    const px = this.imagePixels(obj);
    if (!px) return false;
    const { width: w, height: h, rgba } = px;
    // 画像の行列は単位正方形（0〜1、y上向き）→ 並びの座標
    const inv = invert(this.objMatrix(obj));
    let painted = false;
    for (const r of rects) {
      const u = boundsOfPoints([apply(inv, r.left, r.bottom), apply(inv, r.right, r.bottom), apply(inv, r.left, r.top), apply(inv, r.right, r.top)]);
      const x0 = Math.max(0, Math.floor(u.left * w));
      const x1 = Math.min(w, Math.ceil(u.right * w));
      const y0 = Math.max(0, Math.floor((1 - u.top) * h));
      const y1 = Math.min(h, Math.ceil((1 - u.bottom) * h));
      for (let y = y0; y < y1; y++) {
        for (let x = x0; x < x1; x++) {
          const i = (y * w + x) * 4;
          rgba[i] = rgba[i + 1] = rgba[i + 2] = 0;
          painted = true;
        }
      }
    }
    if (!painted) return false;
    const bmp = this.m.FPDFBitmap_CreateEx(w, h, BITMAP_BGR, 0, 0);
    if (!bmp) return false;
    try {
      const buf = this.m.FPDFBitmap_GetBuffer(bmp);
      const stride = this.m.FPDFBitmap_GetStride(bmp);
      const heap = this.engine._alloc.heap();
      for (let y = 0; y < h; y++) {
        let d = buf + y * stride;
        for (let x = 0; x < w; x++, d += 3) {
          const i = (y * w + x) * 4;
          heap[d] = rgba[i + 2];
          heap[d + 1] = rgba[i + 1];
          heap[d + 2] = rgba[i];
        }
      }
      return !!this.m.FPDFImageObj_SetBitmap(pagePtr, 1, obj, bmp);
    } finally {
      this.m.FPDFBitmap_Destroy(bmp);
    }
  }

  /**
   * 保存時に暗号化する（PDFium の拡張 API）。
   * @param permissions PDF の権限ビット（P値）。既定の -4 はすべて許可
   */
  setEncryption(userPassword: string, ownerPassword: string, permissions = -4): boolean {
    return this.m.EPDF_SetEncryption(this.ptr, userPassword, ownerPassword, permissions);
  }

  /** 保存時に暗号化しない（パスワードで開いた文書から保護を外す） */
  removeEncryption(): boolean {
    return this.m.EPDF_RemoveEncryption(this.ptr);
  }

  setTitle(title: string): void {
    this.setMeta("Title", title);
  }

  /** パスワードで保護されているか */
  get isEncrypted(): boolean {
    return this.m.FPDF_GetSecurityHandlerRevision(this.ptr) !== -1;
  }

  /** 権限ビット（P 値）。保護されていなければ -1（すべて許可） */
  get permissions(): number {
    return this.m.FPDF_GetDocPermissions(this.ptr) | 0;
  }

  /** 文書情報（Title, Author, Subject, Keywords など）を書く */
  setMeta(key: MetaKey, value: string): void {
    const ptr = this.engine._alloc.utf16(value);
    this.m.EPDF_SetMetaText(this.ptr, key, ptr);
    this.engine._alloc.free(ptr);
  }

  /** 文書情報を読む（なければ空文字） */
  getMeta(key: MetaKey): string {
    const len = this.m.FPDF_GetMetaText(this.ptr, key, 0, 0);
    if (len <= 2) return "";
    const p = this.engine._alloc.malloc(len);
    this.m.FPDF_GetMetaText(this.ptr, key, p, len);
    const bytes = this.engine._alloc.heap().slice(p, p + len - 2);
    this.engine._alloc.free(p);
    return new TextDecoder("utf-16le").decode(bytes);
  }

  /**
   * ページ上の画像（フォームXObjectの中も含む）を順に fn に渡し、fn が JPEG のバイト列を返したら差し替える。
   * 差し替えたらページの内容を作り直す（配置はそのまま）。
   * 戻り値は差し替えた数。
   */
  async replaceImages(index: number, fn: (image: PdfImage) => Promise<Uint8Array | null>): Promise<number> {
    const page = this.m.FPDF_LoadPage(this.ptr, index);
    if (!page) throw new Error(`ページ ${index + 1} を読み込めません`);
    const a = this.engine._alloc;
    const objs: number[] = [];
    const collect = (count: number, get: (i: number) => number) => {
      for (let i = 0; i < count; i++) {
        const obj = get(i);
        const type = this.m.FPDFPageObj_GetType(obj);
        if (type === PAGEOBJ_IMAGE) objs.push(obj);
        else if (type === PAGEOBJ_FORM) collect(this.m.FPDFFormObj_CountObjects(obj), (k) => this.m.FPDFFormObj_GetObject(obj, k));
      }
    };
    const pagePtr = a.malloc(4);
    let replaced = 0;
    try {
      collect(this.m.FPDFPage_CountObjects(page), (i) => this.m.FPDFPage_GetObject(page, i));
      new Int32Array(a.heap().buffer, pagePtr, 1)[0] = page;
      for (const obj of objs) {
        const meta = a.malloc(28);
        const ok = this.m.FPDFImageObj_GetImageMetadata(obj, page, meta);
        const u32 = new Uint32Array(a.heap().buffer, meta, 7);
        const f32 = new Float32Array(a.heap().buffer, meta, 7);
        const info = { width: u32[0], height: u32[1], dpi: Math.max(f32[2], f32[3]), bitsPerPixel: u32[4] };
        a.free(meta);
        if (!ok || !info.width || !info.height) continue;
        const filters: string[] = [];
        for (let k = 0, n = this.m.FPDFImageObj_GetImageFilterCount(obj); k < n; k++) {
          const len = this.m.FPDFImageObj_GetImageFilter(obj, k, 0, 0);
          const buf = a.malloc(len);
          this.m.FPDFImageObj_GetImageFilter(obj, k, buf, len);
          filters.push(new TextDecoder().decode(a.heap().subarray(buf, buf + len - 1)));
          a.free(buf);
        }
        const image: PdfImage = {
          ...info,
          filters,
          rawSize: this.m.FPDFImageObj_GetImageDataRaw(obj, 0, 0),
          transparent: this.m.FPDFPageObj_HasTransparency(obj),
          pixels: () => this.imagePixels(obj),
        };
        const jpeg = await fn(image);
        if (!jpeg) continue;
        const ptr = a.copyIn(jpeg);
        const set = this.m.EPDFImageObj_SetJpeg(pagePtr, 1, obj, ptr, jpeg.byteLength);
        // 埋め込みは保存時に読むので、保存まで解放しない
        this.retained.push(ptr);
        if (set) replaced++;
      }
      // 差し替えた画像は新しいストリームになるので、ページの内容を書き直して参照させる
      if (replaced) this.m.FPDFPage_GenerateContent(page);
      return replaced;
    } finally {
      a.free(pagePtr);
      this.m.FPDF_ClosePage(page);
    }
  }

  /** 画像の画素（マスクは含まない）を RGBA で */
  private imagePixels(obj: number): { width: number; height: number; rgba: Uint8Array } | null {
    const bmp = this.m.FPDFImageObj_GetBitmap(obj);
    if (!bmp) return null;
    try {
      const width = this.m.FPDFBitmap_GetWidth(bmp);
      const height = this.m.FPDFBitmap_GetHeight(bmp);
      const stride = this.m.FPDFBitmap_GetStride(bmp);
      const format = this.m.FPDFBitmap_GetFormat(bmp);
      const bpp = format === BITMAP_GRAY ? 1 : format === BITMAP_BGR ? 3 : 4;
      if (format < BITMAP_GRAY || format > BITMAP_BGRA) return null;
      const buf = this.m.FPDFBitmap_GetBuffer(bmp);
      const heap = this.engine._alloc.heap();
      const rgba = new Uint8Array(width * height * 4);
      for (let y = 0; y < height; y++) {
        let s = buf + y * stride;
        let d = y * width * 4;
        for (let x = 0; x < width; x++, s += bpp, d += 4) {
          if (bpp === 1) rgba[d] = rgba[d + 1] = rgba[d + 2] = heap[s];
          else {
            rgba[d] = heap[s + 2];
            rgba[d + 1] = heap[s + 1];
            rgba[d + 2] = heap[s];
          }
          rgba[d + 3] = 255;
        }
      }
      return { width, height, rgba };
    } finally {
      this.m.FPDFBitmap_Destroy(bmp);
    }
  }

  /** 文字列の幅（pt）。フォントは loadFont の戻り値 */
  measureText(font: number, text: string, fontSize: number): number {
    if (!text) return 0;
    const obj = this.m.FPDFPageObj_CreateTextObj(this.ptr, font, fontSize);
    const w = this.engine._alloc.utf16(text);
    this.m.FPDFText_SetText(obj, w);
    this.engine._alloc.free(w);
    const p = this.engine._alloc.malloc(16);
    let width = 0;
    if (this.m.FPDFPageObj_GetBounds(obj, p, p + 4, p + 8, p + 12)) {
      const [left, , right] = new Float32Array(this.engine._alloc.heapF32().buffer, p, 4);
      width = right - left;
    }
    this.engine._alloc.free(p);
    this.m.FPDFPageObj_Destroy(obj);
    return width;
  }

  save(): Uint8Array {
    const writer = this.m.PDFiumExt_OpenFileWriter();
    this.m.PDFiumExt_SaveAsCopy(this.ptr, writer);
    const size = this.m.PDFiumExt_GetFileWriterSize(writer);
    const ptr = this.m.pdfium.wasmExports.malloc(size);
    this.m.PDFiumExt_GetFileWriterData(writer, ptr, size);
    const out = this.engine._alloc.heap().slice(ptr, ptr + size);
    this.engine._alloc.free(ptr);
    this.m.PDFiumExt_CloseFileWriter(writer);
    return out;
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.m.FPDF_CloseDocument(this.ptr);
    if (this.bufferPtr) this.engine._alloc.free(this.bufferPtr);
    for (const p of this.retained) this.engine._alloc.free(p);
    this.retained.length = 0;
  }
}

/** ページ座標（y上向き）→ 元ページの表示座標（/Rotate を反映、左上原点・下向き +y） */
function userToDisplay(info: PageInfo): (x: number, y: number) => [number, number] {
  const { left, bottom, right, top } = info.mediaBox;
  const w = right - left;
  const h = top - bottom;
  const quarter = info.rotation === 90 || info.rotation === 270;
  const H = quarter ? w : h;
  return (x, y) => {
    const X = x - left;
    const Y = y - bottom;
    let dx: number;
    let dy: number;
    switch (info.rotation) {
      case 0:
        [dx, dy] = [X, Y];
        break;
      case 90:
        [dx, dy] = [Y, w - X];
        break;
      case 180:
        [dx, dy] = [w - X, h - Y];
        break;
      case 270:
        [dx, dy] = [h - Y, X];
        break;
    }
    return [dx, H - dy];
  };
}
