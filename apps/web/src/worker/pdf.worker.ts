/// <reference lib="webworker" />
/**
 * PDF処理はすべてこの Worker 内で行い、画面スレッドを固めない。
 *
 * - 開いた元ファイルのバイト列・追加した画像はここで保持する（画面側は id だけ持つ）
 * - 描画は元ファイルのページを「元の向き」で描く。追加の回転・サイズ変更・オーバーレイは画面側で重ねる
 * - 書き出しは packages/engine の exportDocument
 */
import * as Comlink from "comlink";
import type { DocumentState, ImageInfo, SourceInfo } from "@pdf-forge/core";
import {
  exportDocument,
  FontSubsetter,
  PasswordError,
  PdfiumEngine,
  type ExportImage,
  type ExportSource,
  type PdfDocument,
} from "@pdf-forge/engine";
import pdfiumWasmUrl from "@embedpdf/pdfium/pdfium.wasm?url";
import subsetWasmUrl from "harfbuzzjs/dist/harfbuzz-subset.wasm?url";
import fontUrl from "@expo-google-fonts/noto-sans-jp/400Regular/NotoSansJP_400Regular.ttf?url";

const fetchBytes = (url: string) =>
  fetch(url).then((r) => {
    if (!r.ok) throw new Error(`${url} を読み込めません (${r.status})`);
    return r.arrayBuffer();
  });

let enginePromise: Promise<PdfiumEngine> | null = null;
const engine = () => (enginePromise ??= fetchBytes(pdfiumWasmUrl).then((b) => PdfiumEngine.create(b)));

let fontPromise: Promise<{ bytes: Uint8Array; subsetter: FontSubsetter }> | null = null;
const font = () =>
  (fontPromise ??= Promise.all([fetchBytes(fontUrl), fetchBytes(subsetWasmUrl)]).then(async ([f, w]) => ({
    bytes: new Uint8Array(f),
    subsetter: await FontSubsetter.create(w),
  })));

const sources = new Map<string, ExportSource & { doc: PdfDocument }>();
const images = new Map<string, ExportImage & ImageInfo>();
let seq = 0;
let exporting: AbortController | null = null;

export type OpenResult = { ok: true; source: SourceInfo } | { ok: false; reason: "password" | "invalid"; message: string };

const api = {
  async init(): Promise<void> {
    await engine();
  },

  async openSource(bytes: Uint8Array, name: string, password?: string): Promise<OpenResult> {
    const e = await engine();
    let doc: PdfDocument;
    try {
      doc = e.open(bytes, password ?? "");
    } catch (err) {
      if (err instanceof PasswordError) return { ok: false, reason: "password", message: err.message };
      return { ok: false, reason: "invalid", message: (err as Error).message };
    }
    const id = `s${++seq}`;
    sources.set(id, { bytes, password, doc });
    const pages = Array.from({ length: doc.pageCount }, (_, i) => ({ size: doc.pageSize(i) }));
    return { ok: true, source: { id, name, pageCount: pages.length, pages } };
  },

  /** 元ファイルのページを描く（元の向き）。scale は pt あたりの画素数 */
  async render(sourceId: string, index: number, scale: number): Promise<ImageBitmap> {
    const src = sources.get(sourceId);
    if (!src) throw new Error("元ファイルが閉じられています");
    const { width, height, rgba } = src.doc.render(index, scale);
    const img = new ImageData(new Uint8ClampedArray(rgba.buffer as ArrayBuffer), width, height);
    const bitmap = await createImageBitmap(img);
    return Comlink.transfer(bitmap, [bitmap]);
  },

  /** 画像を登録する。PNG/JPEG 以外は PNG に変換する */
  async addImage(bytes: Uint8Array, mime: string): Promise<ImageInfo> {
    const blob = new Blob([bytes as BlobPart], { type: mime });
    const bitmap = await createImageBitmap(blob);
    let kind: ExportImage["kind"];
    let data = bytes;
    if (mime === "image/jpeg") kind = "jpeg";
    else if (mime === "image/png") kind = "png";
    else {
      const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
      canvas.getContext("2d")!.drawImage(bitmap, 0, 0);
      data = new Uint8Array(await (await canvas.convertToBlob({ type: "image/png" })).arrayBuffer());
      kind = "png";
    }
    const info: ImageInfo = { id: `i${++seq}`, width: bitmap.width, height: bitmap.height };
    bitmap.close();
    images.set(info.id, { ...info, bytes: data, kind });
    return info;
  },

  /** 書き出す。onProgress は画面側の関数（Comlink.proxy）。cancelExport で中止できる */
  async export(state: DocumentState, title?: string, onProgress?: (done: number, total: number) => void): Promise<Uint8Array> {
    const ac = new AbortController();
    exporting = ac;
    try {
      const e = await engine();
      const hasText = state.pages.some((p) => p.overlays.some((o) => o.type === "text" && o.text.trim()));
      const f = hasText ? await font() : undefined;
      const bytes = await exportDocument(e, state, sources, images, {
        font: f,
        title,
        signal: ac.signal,
        onProgress: onProgress && ((done, total) => void onProgress(done, total)),
      });
      return Comlink.transfer(bytes, [bytes.buffer as ArrayBuffer]);
    } finally {
      if (exporting === ac) exporting = null;
      (onProgress as unknown as { [Comlink.releaseProxy]?: () => void } | undefined)?.[Comlink.releaseProxy]?.();
    }
  },

  /** 書き出しを中止する（書き出し中の export は AbortError で失敗する） */
  async cancelExport(): Promise<void> {
    exporting?.abort();
  },

  async closeSources(ids: string[]): Promise<void> {
    for (const id of ids) {
      sources.get(id)?.doc.close();
      sources.delete(id);
    }
  },
};

export type WorkerApi = typeof api;
Comlink.expose(api);
