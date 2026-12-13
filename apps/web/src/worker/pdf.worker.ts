/// <reference lib="webworker" />
/**
 * PDF処理はすべてこの Worker 内で行い、画面スレッドを固めない。
 *
 * - 開いた元ファイルのバイト列・追加した画像はここで保持する（画面側は id だけ持つ）
 * - 描画は元ファイルのページを「元の向き」で描く。追加の回転・サイズ変更・オーバーレイは画面側で重ねる
 * - 書き出しは packages/engine の exportDocument
 */
import * as Comlink from "comlink";
import { zipSync } from "fflate";
import { inkRatio, decorationChars, type DecorationContext, type DocumentMetadata, type DocumentState, type FormWidget, type ImageInfo, type OutlineItem, type SourceInfo } from "@pdf-forge/core";
import {
  applyDocInfo,
  compressPdf,
  type CompressionLevel,
  exportDocument,
  ExportAbortedError,
  FontSubsetter,
  splitDocument,
  PasswordError,
  PdfiumEngine,
  type ExportImage,
  type ExportSource,
  type PdfDocument,
  type RedactResult,
  removeHiddenLayersFromPdf,
  sanitizePdf,
  type SanitizeOptions,
  type SanitizeReport,
  loadPkcs12,
  signPdf,
  verifyPdfSignatures,
  type SignatureInfo,
  type TextBlock,
  pdfToDocx,
  pdfToPptx,
  pdfToXlsx,
  type TextRect,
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
/** 入力欄（フォーム）のある元ファイル */
const formSources = new Set<string>();
let seq = 0;

/** 渡された id（s12・i3 など）より後の番号を使うようにする */
function reserveId(id: string) {
  const n = Number(id.slice(1));
  if (Number.isFinite(n) && n > seq) seq = n;
}
let exporting: AbortController | null = null;

export interface OpenedSource {
  source: SourceInfo;
  /** パスワードで保護されていたか */
  encrypted: boolean;
  metadata: DocumentMetadata;
  /** 電子署名がありそうか */
  signed?: boolean;
}

export type OpenResult = ({ ok: true } & OpenedSource) | { ok: false; reason: "password" | "invalid"; message: string };

export interface ExportRequest {
  title?: string;
  decorationContext: DecorationContext;
}

export interface SanitizeResult {
  bytes: Uint8Array;
  report: SanitizeReport;
}

/** Office 文書に書き出す種類 */
export type OfficeExportKind = "docx" | "xlsx" | "pptx";

export type SignatureCorner = "bottom-right" | "bottom-left" | "top-right" | "top-left";

export interface SignRequest {
  /** 見える署名を置くページ（文書の何ページ目か、0 始まり）と位置。null なら見えない署名 */
  visible: { page: number; corner: SignatureCorner } | null;
  reason?: string;
  location?: string;
}

/** バイト列に "/ByteRange" があるか（電子署名がありそうか） */
function hasByteRange(b: Uint8Array): boolean {
  const pat = [47, 66, 121, 116, 101, 82, 97, 110, 103, 101];
  outer: for (let i = 0; i + pat.length <= b.length; i++) {
    if (b[i] !== 47) continue;
    for (let k = 1; k < pat.length; k++) if (b[i + k] !== pat[k]) continue outer;
    return true;
  }
  return false;
}

export interface CompressResult {
  bytes: Uint8Array;
  /** 圧縮しないで保存したときの大きさ */
  before: number;
  /** 縮めた画像の数 */
  images: number;
}

/** RGBA → JPEG（ブラウザの符号化を使う） */
async function encodeJpeg(rgba: Uint8Array, width: number, height: number, quality: number): Promise<Uint8Array> {
  const canvas = new OffscreenCanvas(width, height);
  canvas.getContext("2d")!.putImageData(new ImageData(new Uint8ClampedArray(rgba.buffer as ArrayBuffer, rgba.byteOffset, rgba.byteLength), width, height), 0, 0);
  const blob = await canvas.convertToBlob({ type: "image/jpeg", quality });
  return new Uint8Array(await blob.arrayBuffer());
}

export interface ImageExportOptions {
  format: "png" | "jpeg";
  /** 解像度（dpi） */
  dpi: number;
  /** JPEG の画質（0〜1） */
  quality: number;
  /** 書き出すページ（0 始まり） */
  pages: number[];
  /** ファイル名のもと（拡張子なし） */
  baseName: string;
}

/** 書き出した結果。複数のファイルは ZIP にまとめる */
export interface Packed {
  bytes: Uint8Array;
  kind: "pdf" | "png" | "jpeg" | "zip";
  name: string;
  /** 中のファイルの数 */
  count: number;
}

type Progress = (done: number, total: number) => void;

const releaseProxy = (p: unknown) => (p as { [Comlink.releaseProxy]?: () => void } | undefined)?.[Comlink.releaseProxy]?.();

/** 書き出し中の処理を1つだけ走らせ、cancelExport で中止できるようにする */
async function exclusive<T>(onProgress: Progress | undefined, fn: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const ac = new AbortController();
  exporting = ac;
  try {
    return await fn(ac.signal);
  } finally {
    if (exporting === ac) exporting = null;
    releaseProxy(onProgress);
  }
}

async function exportPdf(
  state: DocumentState,
  req: ExportRequest,
  signal: AbortSignal,
  onProgress?: Progress,
  extra: { security?: null; inPlace?: boolean } = {},
  srcs: ReadonlyMap<string, ExportSource> = sources,
) {
  const e = await engine();
  const hasText =
    state.pages.some((p) => p.overlays.some((o) => o.type === "text" && o.text.trim())) ||
    state.pages.some((p) => p.annotations?.some((a) => a.type === "stamp" && !a.imageId)) ||
    state.pages.some((p) => p.fields?.some((f) => typeof f.value === "string" && /[^\u0000-\u00ff]/.test(f.value))) ||
    decorationChars(state, req.decorationContext).trim().length > 0 ||
    // 日本語などのフォームの値は、日本語フォントで描く
    Object.values(state.formValues ?? {}).some((v) => Object.values(v).some((x) => typeof x === "string" && /[^\u0000-\u00ff]/.test(x)));
  const f = hasText ? await font() : undefined;
  return exportDocument(e, state, srcs, images, {
    font: f,
    title: req.title,
    decorationContext: req.decorationContext,
    signal,
    onProgress,
    ...extra,
  });
}

const pad = (n: number, total: number) => String(n).padStart(String(total).length, "0");

function pack(files: { name: string; bytes: Uint8Array }[], kind: Packed["kind"], baseName: string): Packed {
  if (files.length === 1) return { bytes: files[0].bytes, kind, name: files[0].name, count: 1 };
  // 画像も PDF も圧縮済みなので、ZIP は無圧縮で速くまとめる
  const bytes = zipSync(Object.fromEntries(files.map((f) => [f.name, [f.bytes, { level: 0 }]])));
  return { bytes, kind: "zip", name: `${baseName}.zip`, count: files.length };
}

const transferPacked = (p: Packed) => Comlink.transfer(p, [p.bytes.buffer as ArrayBuffer]);

const api = {
  async init(): Promise<void> {
    await engine();
  },

  /** 元ファイルを開く。id を渡せばその id で登録する（自動退避からの復元で、文書の参照を保つため） */
  async openSource(bytes: Uint8Array, name: string, password?: string, requestedId?: string): Promise<OpenResult> {
    const e = await engine();
    let doc: PdfDocument;
    try {
      doc = e.open(bytes, password ?? "");
    } catch (err) {
      if (err instanceof PasswordError) return { ok: false, reason: "password", message: err.message };
      return { ok: false, reason: "invalid", message: (err as Error).message };
    }
    const id = requestedId ?? `s${++seq}`;
    reserveId(id);
    sources.set(id, { bytes, password, doc });
    const pages = Array.from({ length: doc.pageCount }, (_, i) => ({ size: doc.pageSize(i) }));
    const metadata: DocumentMetadata = {
      title: doc.getMeta("Title"),
      author: doc.getMeta("Author"),
      subject: doc.getMeta("Subject"),
      keywords: doc.getMeta("Keywords"),
    };
    let outline: OutlineItem[] = [];
    try {
      outline = doc.outline();
    } catch {
      // 壊れたしおりは無視する
    }
    let fields: FormWidget[] = [];
    try {
      fields = doc.formFields();
    } catch {
      // 壊れたフォームは無視する（入力できないだけ）
    }
    if (fields.length) formSources.add(id);
    return {
      ok: true,
      source: { id, name, pageCount: pages.length, pages, outline, ...(fields.length ? { fields } : {}) },
      encrypted: doc.isEncrypted,
      metadata,
      signed: hasByteRange(bytes),
    };
  },

  /**
   * 元ファイルの墨消し済みの写しを作り、新しい元ファイルとして登録する（元のファイルは残す：元に戻すため）。
   * 範囲は元ページの表示座標。パスワードは外れる（写しは暗号化しない）。
   */
  async redactSource(sourceId: string, pages: { index: number; rects: TextRect[] }[], name: string): Promise<{ source: SourceInfo; result: RedactResult }> {
    const src = sources.get(sourceId);
    if (!src) throw new Error("元ファイルが見つかりません");
    const e = await engine();
    const doc = e.open(src.bytes, src.password ?? "");
    const result: RedactResult = { images: 0, objects: 0, annotations: 0 };
    let bytes: Uint8Array;
    try {
      if (doc.isEncrypted) doc.removeEncryption();
      for (const p of pages) {
        const r = doc.redactDisplay(p.index, p.rects);
        result.images += r.images;
        result.objects += r.objects;
        result.annotations += r.annotations;
      }
      bytes = doc.save();
    } finally {
      doc.close();
    }
    const opened = await api.openSource(bytes, name);
    if (!opened.ok) throw new Error(opened.message);
    return { source: opened.source, result };
  },

  /** 元ページの文字の行のまとまり（文字の直接編集の対象。範囲は元ページの表示座標） */
  async textBlocks(sourceId: string, index: number): Promise<TextBlock[]> {
    const src = sources.get(sourceId);
    if (!src) return [];
    try {
      return src.doc.textBlocks(index);
    } catch {
      return [];
    }
  },

  /**
   * 文字の直接編集：元ページの行（objects）を新しい文字に置き換えた写しを作って開く。
   * 元ファイルは変えない（元に戻すで、元のページに戻せる）
   */
  async editText(sourceId: string, index: number, objects: number[], text: string, name: string): Promise<SourceInfo> {
    const src = sources.get(sourceId);
    if (!src) throw new Error("元ファイルが見つかりません");
    const e = await engine();
    const f = await font();
    const doc = e.open(src.bytes, src.password ?? "");
    let bytes: Uint8Array;
    try {
      if (doc.isEncrypted) doc.removeEncryption();
      const fontHandle = text.trim() ? doc.loadFont(f.subsetter.subset(f.bytes, text)) : 0;
      doc.replaceTextBlock(index, objects, text, fontHandle);
      bytes = doc.save();
    } finally {
      doc.close();
    }
    const opened = await api.openSource(bytes, name);
    if (!opened.ok) throw new Error(opened.message);
    return opened.source;
  },

  /** OCR 用にページを描いた PNG（元ページの表示の向き。scale は 1pt あたりの画素） */
  async renderPng(sourceId: string, index: number, scale: number): Promise<Uint8Array> {
    const src = sources.get(sourceId);
    if (!src) throw new Error("元ファイルが見つかりません");
    const { width, height, rgba } = src.doc.render(index, scale);
    const canvas = new OffscreenCanvas(width, height);
    canvas.getContext("2d")!.putImageData(new ImageData(new Uint8ClampedArray(rgba.buffer as ArrayBuffer), width, height), 0, 0);
    const bytes = new Uint8Array(await (await canvas.convertToBlob({ type: "image/png" })).arrayBuffer());
    return Comlink.transfer(bytes, [bytes.buffer as ArrayBuffer]);
  },

  /** 元ページに文字（テキスト）があるか */
  async pageHasText(sourceId: string, index: number): Promise<boolean> {
    const src = sources.get(sourceId);
    if (!src) return false;
    try {
      return src.doc.extractText(index).trim().length > 0;
    } catch {
      return false;
    }
  },

  /**
   * OCR で読み取った文字を見えない層として付けた写しを作って開く（範囲は元ページの表示座標）。
   * 元ファイルは変えない（元に戻すで、元のページに戻せる）
   */
  async applyOcr(sourceId: string, pages: { index: number; lines: { text: string; rect: TextRect }[] }[], name: string): Promise<{ source: SourceInfo; lines: number }> {
    const src = sources.get(sourceId);
    if (!src) throw new Error("元ファイルが見つかりません");
    const e = await engine();
    const f = await font();
    const doc = e.open(src.bytes, src.password ?? "");
    let lines = 0;
    let bytes: Uint8Array;
    try {
      if (doc.isEncrypted) doc.removeEncryption();
      const chars = [...new Set(pages.flatMap((p) => p.lines.map((l) => l.text)).join(""))].join("");
      const fontHandle = doc.loadFont(f.subsetter.subset(f.bytes, chars));
      for (const p of pages) lines += doc.addTextLayer(p.index, fontHandle, p.lines);
      bytes = doc.save();
    } finally {
      doc.close();
    }
    const opened = await api.openSource(bytes, name);
    if (!opened.ok) throw new Error(opened.message);
    return { source: opened.source, lines };
  },

  /** 元ファイルのページから文字列を探す。結果は items と同じ順（元ページの表示座標の矩形） */
  async search(items: { sourceId: string; index: number }[], query: string, matchCase: boolean): Promise<TextRect[][][]> {
    return items.map(({ sourceId, index }) => {
      const src = sources.get(sourceId);
      if (!src) return [];
      try {
        return src.doc.findText(index, query, { matchCase });
      } catch {
        return [];
      }
    });
  },

  /** from の文字から to の文字までの範囲（元ページの表示座標）。文字がなければ空 */
  async textRange(sourceId: string, index: number, from: [number, number], to: [number, number]): Promise<{ rects: TextRect[]; text: string }> {
    const src = sources.get(sourceId);
    if (!src) return { rects: [], text: "" };
    try {
      return src.doc.textRange(index, from, to);
    } catch {
      return { rects: [], text: "" };
    }
  },

  /** 元ファイルのページのインクの割合（白紙ページの判定用）。小さく描いて数える。読めなければ 1（白紙でない） */
  async inkRatios(items: { sourceId: string; index: number }[], onProgress?: Progress): Promise<number[]> {
    const out: number[] = [];
    try {
      for (const [k, { sourceId, index }] of items.entries()) {
        const src = sources.get(sourceId);
        let r = 1;
        if (src) {
          try {
            const size = src.doc.pageSize(index);
            const { width, height, rgba } = src.doc.render(index, 400 / Math.max(size.width, size.height));
            r = inkRatio(rgba, width, height);
          } catch {
            // 描けないページは白紙とみなさない
          }
        }
        out.push(r);
        if (k % 10 === 9) void onProgress?.(k + 1, items.length);
      }
      return out;
    } finally {
      releaseProxy(onProgress);
    }
  },

  /** 元ファイルのページを描く（元の向き）。scale は pt あたりの画素数 */
  async render(sourceId: string, index: number, scale: number): Promise<ImageBitmap> {
    const src = sources.get(sourceId);
    if (!src) throw new Error("元ファイルが閉じられています");
    // 地は透明にする（背景を敷いたとき、画面で下に見えるように。ページの白は画面側で塗る）
    const { width, height, rgba } = src.doc.render(index, scale, { transparent: true });
    const img = new ImageData(new Uint8ClampedArray(rgba.buffer as ArrayBuffer), width, height);
    const bitmap = await createImageBitmap(img);
    return Comlink.transfer(bitmap, [bitmap]);
  },

  /** 画像を登録する。PNG/JPEG 以外は PNG に変換する */
  async addImage(bytes: Uint8Array, mime: string, requestedId?: string): Promise<ImageInfo> {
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
    const info: ImageInfo = { id: requestedId ?? `i${++seq}`, width: bitmap.width, height: bitmap.height };
    reserveId(info.id);
    bitmap.close();
    images.set(info.id, { ...info, bytes: data, kind });
    return info;
  },

  /** 書き出す。onProgress は画面側の関数（Comlink.proxy）。cancelExport で中止できる */
  async export(state: DocumentState, req: ExportRequest, onProgress?: Progress): Promise<Uint8Array> {
    return exclusive(onProgress, async (signal) => {
      const bytes = await exportPdf(state, req, signal, onProgress && ((d, t) => void onProgress(d, t)));
      return Comlink.transfer(bytes, [bytes.buffer as ArrayBuffer]);
    });
  },

  /**
   * 圧縮して書き出す。画像を縮め、フォームがなければページを取り込み直して使っていないオブジェクトを落とす。
   * パスワード保護は最後に付け直す。
   */
  async compress(state: DocumentState, req: ExportRequest, level: CompressionLevel, onProgress?: Progress): Promise<CompressResult> {
    return exclusive(onProgress, async (signal) => {
      const n = state.pages.length;
      const hasForms = state.pages.some((p) => p.content.kind === "pdf" && formSources.has(p.content.sourceId));
      const total = n * 3;
      const report = (base: number) => onProgress && ((d: number) => void onProgress(base + d, total));
      const normal = await exportPdf(state, req, signal, report(0));
      // フォームの入力欄は、元文書に直接書き込む保存でないと崩れることがあるので、そのときは取り込み直さない
      const pruned = hasForms ? normal : await exportPdf(state, req, signal, report(n), { security: null, inPlace: false });
      const plain = hasForms ? await exportPdf(state, req, signal, report(n), { security: null }) : pruned;
      const e = await engine();
      const r = await compressPdf(e, plain, level, encodeJpeg, {
        signal,
        onProgress: report(2 * n),
        finish: (doc) => applyDocInfo(doc, state, { title: req.title }),
      });
      // 小さくならなければ、ふつうに保存したものを使う
      const bytes = r.bytes.byteLength < normal.byteLength ? r.bytes : normal;
      const result: CompressResult = { bytes, before: normal.byteLength, images: bytes === normal ? 0 : r.images };
      return Comlink.transfer(result, [bytes.buffer as ArrayBuffer]);
    });
  },

  /**
   * 情報を取り除いて書き出す（X-04）。非表示のレイヤーは書き出す前に元ファイルごとに取り除き、
   * そのほかは書き出した PDF から取り除いてからパスワード保護を付ける。
   */
  async sanitize(state: DocumentState, req: ExportRequest, opts: SanitizeOptions, onProgress?: Progress): Promise<SanitizeResult> {
    return exclusive(onProgress, async (signal) => {
      const e = await engine();
      let hiddenObjects = 0;
      let srcs: ReadonlyMap<string, ExportSource> = sources;
      if (opts.hiddenLayers) {
        const ids = new Set(state.pages.flatMap((p) => (p.content.kind === "pdf" ? [p.content.sourceId] : [])));
        const replaced = new Map<string, ExportSource>(sources);
        for (const id of ids) {
          if (signal.aborted) throw new ExportAbortedError();
          const s = sources.get(id);
          if (!s) continue;
          const r = removeHiddenLayersFromPdf(e, s.bytes, s.password ?? "");
          if (!r.removed) continue;
          hiddenObjects += r.removed;
          replaced.set(id, { bytes: r.bytes });
        }
        srcs = replaced;
      }
      const plain = await exportPdf(state, req, signal, onProgress, { security: null }, srcs);
      const r = sanitizePdf(e, plain, opts, (doc) =>
        opts.metadata ? applyDocInfo(doc, { ...state, metadata: undefined }) : applyDocInfo(doc, state, { title: req.title }),
      );
      const result: SanitizeResult = { bytes: r.bytes, report: { ...r.report, hiddenObjects } };
      return Comlink.transfer(result, [r.bytes.buffer as ArrayBuffer]);
    });
  },

  /**
   * 証明書（PKCS#12）で署名して書き出す（S-04）。書き出した PDF の後ろに署名を追記する。
   * パスワード保護とは一緒に使えない（画面側で止める）
   */
  async sign(state: DocumentState, req: ExportRequest, p12: Uint8Array, password: string, opts: SignRequest, onProgress?: Progress): Promise<Uint8Array> {
    const id = loadPkcs12(p12, password);
    return exclusive(onProgress, async (signal) => {
      const e = await engine();
      const plain = await exportPdf(state, req, signal, onProgress, { security: null });
      const doc = e.open(plain);
      let base: Uint8Array;
      let rect: { left: number; bottom: number; right: number; top: number } | null = null;
      const pageIndex = opts.visible?.page ?? 0;
      try {
        if (opts.visible) {
          const { width, height } = doc.pageSize(pageIndex);
          const w = Math.min(220, width - 48);
          const h = 64;
          const left = opts.visible.corner.endsWith("left") ? 24 : width - 24 - w;
          const top = opts.visible.corner.startsWith("top") ? 24 : height - 24 - h;
          const display = { left, top, right: left + w, bottom: top + h };
          const when = new Date().toLocaleString("ja-JP", { dateStyle: "medium", timeStyle: "short" });
          const lines = [`電子署名：${id.name}`, `日時：${when}`, ...(opts.reason ? [`理由：${opts.reason}`] : [])];
          const f = await font();
          const fontHandle = doc.loadFont(f.subsetter.subset(f.bytes, lines.join("")));
          doc.drawSignatureAppearance(pageIndex, display, lines, fontHandle);
          rect = doc.displayRectToUser(pageIndex, display);
        }
        base = doc.save();
      } finally {
        doc.close();
      }
      // 保存したファイルでのページのオブジェクト番号
      const saved = e.open(base);
      let pageObject: number;
      try {
        pageObject = saved.pageObjectNumber(pageIndex);
      } finally {
        saved.close();
      }
      const bytes = signPdf(base, id, { pageObject, rect, reason: opts.reason, location: opts.location });
      return Comlink.transfer(bytes, [bytes.buffer as ArrayBuffer]);
    });
  },

  /** 証明書のファイルを読んで、署名者の名前と有効期間を返す（パスワード違いなどはエラー） */
  async inspectPkcs12(p12: Uint8Array, password: string): Promise<{ name: string; notBefore: Date; notAfter: Date }> {
    const id = loadPkcs12(p12, password);
    return { name: id.name, notBefore: id.notBefore, notAfter: id.notAfter };
  },

  /** 元ファイルの電子署名を確かめる */
  async verifySignatures(sourceIds: string[]): Promise<{ sourceId: string; signatures: SignatureInfo[] }[]> {
    return sourceIds.map((sourceId) => {
      const src = sources.get(sourceId);
      return { sourceId, signatures: src && hasByteRange(src.bytes) ? verifyPdfSignatures(src.bytes) : [] };
    });
  },

  /** ページを画像にする（付加・書き込みも含めた見た目のまま） */
  async exportImages(state: DocumentState, req: ExportRequest, opts: ImageExportOptions, onProgress?: Progress): Promise<Packed> {
    return exclusive(onProgress, async (signal) => {
      const n = state.pages.length;
      const total = n + opts.pages.length;
      const pdf = await exportPdf(state, req, signal, onProgress && ((d) => void onProgress(d, total)), { security: null });
      const doc = (await engine()).open(pdf);
      try {
        const files: { name: string; bytes: Uint8Array }[] = [];
        const ext = opts.format === "png" ? "png" : "jpg";
        for (const [k, index] of opts.pages.entries()) {
          if (signal.aborted) throw new ExportAbortedError();
          const { width, height, rgba } = doc.render(index, opts.dpi / 72);
          const canvas = new OffscreenCanvas(width, height);
          canvas.getContext("2d")!.putImageData(new ImageData(new Uint8ClampedArray(rgba.buffer as ArrayBuffer), width, height), 0, 0);
          const blob = await canvas.convertToBlob({ type: `image/${opts.format}`, quality: opts.quality });
          files.push({ name: `${opts.baseName}_${pad(index + 1, n)}.${ext}`, bytes: new Uint8Array(await blob.arrayBuffer()) });
          void onProgress?.(n + k + 1, total);
        }
        return transferPacked(pack(files, opts.format, opts.baseName));
      } finally {
        doc.close();
      }
    });
  },

  /**
   * Office 文書に書き出す（付加・書き込みも含めた PDF から作る）。
   * Word：文字・画像を段落に、Excel：文字を表に、PowerPoint：ページを背景の画像と編集できる文字のスライドに
   */
  async exportOffice(kind: OfficeExportKind, state: DocumentState, req: ExportRequest, onProgress?: Progress): Promise<Uint8Array> {
    return exclusive(onProgress, async (signal) => {
      const n = state.pages.length;
      const pdf = await exportPdf(state, req, signal, onProgress && ((d) => void onProgress(d, n * 2)), { security: null });
      const e = await engine();
      const doc = e.open(pdf);
      const bg = kind === "pptx" ? e.open(pdf) : null;
      try {
        const opts = {
          title: req.title,
          onPage: (d: number) => {
            if (signal.aborted) throw new ExportAbortedError();
            void onProgress?.(n + d, n * 2);
          },
        };
        const bytes = kind === "docx" ? pdfToDocx(doc, opts) : kind === "xlsx" ? pdfToXlsx(doc, opts) : pdfToPptx(doc, bg!, opts);
        return Comlink.transfer(bytes, [bytes.buffer as ArrayBuffer]);
      } finally {
        doc.close();
        bg?.close();
      }
    });
  },

  /** ページの組ごとの PDF に分ける（文書情報・パスワードはそれぞれに付ける） */
  async split(state: DocumentState, req: ExportRequest, parts: number[][], baseName: string, onProgress?: Progress): Promise<Packed> {
    return exclusive(onProgress, async (signal) => {
      const n = state.pages.length;
      const total = n + parts.length;
      const pdf = await exportPdf(state, req, signal, onProgress && ((d) => void onProgress(d, total)), { security: null });
      const outs = await splitDocument(await engine(), pdf, parts, state, {
        title: req.title,
        signal,
        onProgress: onProgress && ((d) => void onProgress(n + d, total)),
      });
      const files = outs.map((bytes, k) => {
        const p = parts[k];
        const label = p.length === 1 ? pad(p[0] + 1, n) : `${pad(p[0] + 1, n)}-${pad(p[p.length - 1] + 1, n)}`;
        return { name: `${baseName}_${label}.pdf`, bytes };
      });
      return transferPacked(pack(files, "pdf", baseName));
    });
  },

  /** 書き出しを中止する（書き出し中の export は AbortError で失敗する） */
  async cancelExport(): Promise<void> {
    exporting?.abort();
  },

  /** 元ファイル・画像のバイト列（作業の自動退避用）。パスワード付きの元ファイルは encrypted に id を入れ、中身は返さない */
  async resourceBytes(sourceIds: string[], imageIds: string[]): Promise<{
    sources: { id: string; bytes: Uint8Array }[];
    images: { id: string; bytes: Uint8Array; mime: string }[];
    encrypted: string[];
  }> {
    const encrypted = sourceIds.filter((id) => sources.get(id)?.password);
    return {
      sources: sourceIds.flatMap((id) => {
        const s = sources.get(id);
        return s && !s.password ? [{ id, bytes: s.bytes }] : [];
      }),
      images: imageIds.flatMap((id) => {
        const img = images.get(id);
        return img ? [{ id, bytes: img.bytes, mime: `image/${img.kind}` }] : [];
      }),
      encrypted,
    };
  },

  /** パスワード付きの元ファイル */
  async encryptedSources(ids: string[]): Promise<string[]> {
    return ids.filter((id) => sources.get(id)?.password);
  },

  async closeSources(ids: string[]): Promise<void> {
    for (const id of ids) {
      sources.get(id)?.doc.close();
      sources.delete(id);
      formSources.delete(id);
    }
  },
};

export type WorkerApi = typeof api;
Comlink.expose(api);
