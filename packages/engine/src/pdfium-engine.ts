/**
 * PDFium (WASM) の薄いラッパー。
 *
 * - `@embedpdf/pdfium`（MIT）が提供する PDFium の WASM ビルドを使う。
 * - C API のポインタ・メモリ管理をここに閉じ込め、上位（core・UI）には出さない。
 * - 文書モデルから PDF を組み立てる処理は export.ts にある。
 */
import { init, type WrappedPdfiumModule } from "@embedpdf/pdfium";
import type { OutlineItem } from "@pdf-forge/core";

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

export type MetaKey = "Title" | "Author" | "Subject" | "Keywords" | "Creator" | "Producer";

const alpha = (opacity: number) => Math.round(Math.max(0, Math.min(1, opacity)) * 255);

/** 1ページへの書き込み（終わったら GenerateContent してから閉じる） */
export interface PageEditor {
  /** テキストを1行置く。matrix はテキストの原点（ベースライン左端）→ページ座標 */
  addText(font: number, text: string, fontSize: number, matrix: PdfMatrix, rgb: [number, number, number], opacity?: number): void;
  /** 画像を置く。matrix は単位正方形（0〜1）→ページ座標 */
  addImage(bytes: Uint8Array, kind: "png" | "jpeg", matrix: PdfMatrix, opacity?: number): void;
  /** 別文書のページをフォームXObjectとして描く。matrix は元ページの座標→このページの座標 */
  drawPage(src: PdfDocument, srcIndex: number, matrix: PdfMatrix): void;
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

  /** ページを RGBA ビットマップに描画する（/Rotate を反映した向き） */
  render(index: number, scale = 1): { width: number; height: number; rgba: Uint8Array } {
    return this.withPage(index, (page) => {
      const w = Math.max(1, Math.round(this.m.FPDF_GetPageWidthF(page) * scale));
      const h = Math.max(1, Math.round(this.m.FPDF_GetPageHeightF(page) * scale));
      const bitmap = this.m.FPDFBitmap_Create(w, h, 1);
      this.m.FPDFBitmap_FillRect(bitmap, 0, 0, w, h, 0xffffffff);
      this.m.FPDF_RenderPageBitmap(bitmap, page, 0, 0, w, h, 0, RENDER_FLAGS);
      const buf = this.m.FPDFBitmap_GetBuffer(bitmap);
      const stride = this.m.FPDFBitmap_GetStride(bitmap);
      const rgba = new Uint8Array(w * h * 4);
      const heap = this.engine._alloc.heap();
      for (let y = 0; y < h; y++) {
        rgba.set(heap.subarray(buf + y * stride, buf + y * stride + w * 4), y * w * 4);
      }
      this.m.FPDFBitmap_Destroy(bitmap);
      return { width: w, height: h, rgba };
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

  /** ページに書き込む。fn の中で PageEditor を使う */
  editPage(index: number, fn: (editor: PageEditor) => void): void {
    this.withPage(index, (page) => {
      const xobjects: number[] = [];
      const editor: PageEditor = {
        addText: (font, text, fontSize, matrix, [r, g, b], opacity = 1) => {
          if (!text) return;
          const obj = this.m.FPDFPageObj_CreateTextObj(this.ptr, font, fontSize);
          const wptr = this.engine._alloc.utf16(text);
          this.m.FPDFText_SetText(obj, wptr);
          this.engine._alloc.free(wptr);
          this.m.FPDFPageObj_SetFillColor(obj, r, g, b, alpha(opacity));
          this.m.FPDFPageObj_Transform(obj, ...matrix);
          this.m.FPDFPage_InsertObject(page, obj);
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
          this.m.FPDFPage_InsertObject(page, obj);
        },
        drawPage: (src, srcIndex, matrix) => {
          const xobj = this.m.FPDF_NewXObjectFromPage(this.ptr, src.ptr, srcIndex);
          if (!xobj) throw new Error("ページを取り込めませんでした");
          xobjects.push(xobj);
          const form = this.m.FPDF_NewFormObjectFromXObject(xobj);
          this.m.FPDFPageObj_Transform(form, ...matrix);
          this.m.FPDFPage_InsertObject(page, form);
        },
      };
      fn(editor);
      this.m.FPDFPage_GenerateContent(page);
      for (const x of xobjects) this.m.FPDF_CloseXObject(x);
    });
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
   * 保存時に暗号化する（PDFium の拡張 API）。
   * @param permissions PDF の権限ビット（P値）。既定の -4 はすべて許可
   */
  setEncryption(userPassword: string, ownerPassword: string, permissions = -4): boolean {
    return this.m.EPDF_SetEncryption(this.ptr, userPassword, ownerPassword, permissions);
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
