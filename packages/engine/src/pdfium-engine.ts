/**
 * PDFium (WASM) の薄いラッパー（技術検証用）。
 *
 * - `@embedpdf/pdfium`（MIT）が提供する PDFium の WASM ビルドを使う。
 * - ここでは C API をほぼそのまま包むだけにして、どの操作が実現できるかを確認する。
 *   本実装では文書モデル（packages/core）からこのエンジンを呼ぶ形に整理し直す。
 */
import { init, type WrappedPdfiumModule } from "@embedpdf/pdfium";

/** FPDF_FONT_TRUETYPE */
const FONT_TRUETYPE = 2;
/** FPDF_ANNOT | FPDF_REVERSE_BYTE_ORDER（RGBA 順で出力） */
const RENDER_FLAGS = 0x01 | 0x10;

export type PageSize = { width: number; height: number };

export type FitMode =
  /** 縦横比を保って収める（余白は中央寄せ） */
  | "fit"
  /** 縦横比を無視して引き伸ばす */
  | "stretch"
  /** 拡大縮小せずに中央へ置く */
  | "none";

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
    const ptr = this.m.pdfium.wasmExports.malloc(bytes.byteLength);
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

  open(bytes: Uint8Array, password = ""): PdfDocument {
    const ptr = this.copyIn(bytes);
    const doc = this.m.FPDF_LoadMemDocument(ptr, bytes.byteLength, password);
    if (!doc) {
      const err = this.m.FPDF_GetLastError();
      this.free(ptr);
      throw new Error(`PDFの読み込みに失敗しました (FPDF_GetLastError=${err})`);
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
  };
}

export class PdfDocument {
  /** 埋め込んだフォントのバイト列は保存まで解放できないので保持する */
  private readonly retained: number[] = [];

  constructor(
    private readonly engine: PdfiumEngine,
    private readonly m: WrappedPdfiumModule,
    readonly ptr: number,
    private readonly bufferPtr: number,
  ) {}

  get pageCount(): number {
    return this.m.FPDF_GetPageCount(this.ptr);
  }

  pageSize(index: number): PageSize {
    const page = this.m.FPDF_LoadPage(this.ptr, index);
    try {
      return { width: this.m.FPDF_GetPageWidthF(page), height: this.m.FPDF_GetPageHeightF(page) };
    } finally {
      this.m.FPDF_ClosePage(page);
    }
  }

  private withPage<T>(index: number, fn: (page: number) => T): T {
    const page = this.m.FPDF_LoadPage(this.ptr, index);
    if (!page) throw new Error(`ページ ${index} を読み込めません`);
    try {
      return fn(page);
    } finally {
      this.m.FPDF_ClosePage(page);
    }
  }

  /** ページを RGBA ビットマップに描画する */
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

  /** ページのテキストを取り出す */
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
   * 別の文書のページを取り込む（結合・挿入）。
   * @param pages 取り込むページ番号（0始まり）。省略時は全ページ
   * @param at 挿入位置（0始まり）。省略時は末尾
   */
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

  /** ページを並べ替える（`pages` を `dest` の位置へ移動） */
  movePages(pages: number[], dest: number): void {
    const arr = new Int32Array(pages);
    const ptr = this.engine._alloc.copyIn(new Uint8Array(arr.buffer));
    const ok = this.m.FPDF_MovePages(this.ptr, ptr, pages.length, dest);
    this.engine._alloc.free(ptr);
    if (!ok) throw new Error("ページの移動に失敗しました");
  }

  /** 回転（0〜3 = 0°, 90°, 180°, 270°） */
  setRotation(index: number, quarterTurns: 0 | 1 | 2 | 3): void {
    this.withPage(index, (page) => {
      this.m.FPDFPage_SetRotation(page, quarterTurns);
    });
  }

  insertBlankPage(at: number, size: PageSize): void {
    const page = this.m.FPDFPage_New(this.ptr, at, size.width, size.height);
    this.m.FPDF_ClosePage(page);
  }

  /**
   * ページサイズ変更：元ページをフォームXObject化して、新しいサイズのページに拡大縮小して描く。
   * 新しい文書を返す（元の文書は変更しない）。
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
      const tx = (target.width - src.width * sx) / 2;
      const ty = (target.height - src.height * sy) / 2;

      const page = this.m.FPDFPage_New(out.ptr, i, target.width, target.height);
      const xobj = this.m.FPDF_NewXObjectFromPage(out.ptr, this.ptr, i);
      const form = this.m.FPDF_NewFormObjectFromXObject(xobj);
      this.m.FPDFPageObj_Transform(form, sx, 0, 0, sy, tx, ty);
      this.m.FPDFPage_InsertObject(page, form);
      this.m.FPDFPage_GenerateContent(page);
      this.m.FPDF_CloseXObject(xobj);
      this.m.FPDF_ClosePage(page);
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

  /** テキストを追加する（座標は PDF の単位 pt、原点は左下） */
  addText(index: number, font: number, text: string, x: number, y: number, size: number): void {
    this.withPage(index, (page) => {
      const obj = this.m.FPDFPageObj_CreateTextObj(this.ptr, font, size);
      const wptr = this.engine._alloc.utf16(text);
      this.m.FPDFText_SetText(obj, wptr);
      this.engine._alloc.free(wptr);
      this.m.FPDFPageObj_Transform(obj, 1, 0, 0, 1, x, y);
      this.m.FPDFPage_InsertObject(page, obj);
      this.m.FPDFPage_GenerateContent(page);
    });
  }

  /**
   * 墨消し：矩形内のテキストを削除して黒塗りする（座標は pt、原点は左下）。
   * 戻り値は変更があったかどうか。
   */
  redactRect(index: number, rect: { left: number; bottom: number; right: number; top: number }): boolean {
    return this.withPage(index, (page) => {
      // FS_RECTF: left, top, right, bottom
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
    this.m.FPDF_CloseDocument(this.ptr);
    if (this.bufferPtr) this.engine._alloc.free(this.bufferPtr);
    for (const p of this.retained) this.engine._alloc.free(p);
    this.retained.length = 0;
  }
}
