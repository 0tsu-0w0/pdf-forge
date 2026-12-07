/// <reference lib="webworker" />
/**
 * PDF処理はすべてこの Worker 内で行い、画面スレッドを固めない。
 */
import * as Comlink from "comlink";
import { PdfiumEngine, type PdfDocument } from "@pdf-forge/engine";
import pdfiumWasmUrl from "@embedpdf/pdfium/pdfium.wasm?url";

const A4 = { width: 595.28, height: 841.89 };

let enginePromise: Promise<PdfiumEngine> | null = null;
function engine() {
  enginePromise ??= fetch(pdfiumWasmUrl)
    .then((r) => r.arrayBuffer())
    .then((b) => PdfiumEngine.create(b));
  return enginePromise;
}

/** 作業中の文書（開いたファイルを結合したもの） */
let current: PdfDocument | null = null;

export type Thumb = { index: number; width: number; height: number; bitmap: ImageBitmap };

const api = {
  async init(): Promise<number> {
    const t = performance.now();
    await engine();
    return performance.now() - t;
  },

  /** ファイルを開いて末尾に結合し、総ページ数を返す */
  async append(files: ArrayBuffer[]): Promise<number> {
    const e = await engine();
    current ??= e.createEmpty();
    for (const f of files) {
      const src = e.open(new Uint8Array(f));
      current.importPages(src);
      src.close();
    }
    return current.pageCount;
  },

  async thumbnails(scale: number): Promise<Thumb[]> {
    if (!current) return [];
    const thumbs: Thumb[] = [];
    for (let i = 0; i < current.pageCount; i++) {
      const { width, height, rgba } = current.render(i, scale);
      const img = new ImageData(new Uint8ClampedArray(rgba.buffer as ArrayBuffer), width, height);
      thumbs.push({ index: i, width, height, bitmap: await createImageBitmap(img) });
    }
    return Comlink.transfer(thumbs, thumbs.map((t) => t.bitmap));
  },

  async deletePage(index: number): Promise<number> {
    current!.deletePage(index);
    return current!.pageCount;
  },

  async resizeAllToA4(): Promise<number> {
    const next = current!.resized(A4, "fit");
    current!.close();
    current = next;
    return current.pageCount;
  },

  async save(): Promise<Uint8Array> {
    const bytes = current!.save();
    return Comlink.transfer(bytes, [bytes.buffer as ArrayBuffer]);
  },

  async reset(): Promise<void> {
    current?.close();
    current = null;
  },
};

export type WorkerApi = typeof api;
Comlink.expose(api);
