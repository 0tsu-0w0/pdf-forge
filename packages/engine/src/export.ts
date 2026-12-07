/**
 * 文書モデル（DocumentState）から PDF を組み立てる。
 *
 * - 元PDFのページは、サイズ変更がなければそのまま取り込み（文字・ベクター・注釈を保つ）、/Rotate で回転する。
 * - サイズ変更があれば、注釈を焼き込んだ元ページをフォームXObjectとして新しい用紙に拡大縮小して描く。
 * - 追加したテキスト・画像は、画面と同じ配置計算（core の pageGeometry / textBaselines）で置く。
 */
import {
  addRotation,
  chain,
  compose,
  displayRotation,
  invert,
  IDENTITY,
  pageGeometry,
  parseHexColor,
  scale,
  textBaselines,
  translate,
  type DocumentState,
  type Matrix,
  type PageRef,
} from "@pdf-forge/core";
import type { FontSubsetter } from "./font-subset";
import type { PdfDocument, PdfiumEngine } from "./pdfium-engine";

export interface ExportSource {
  bytes: Uint8Array;
  password?: string;
}

export interface ExportImage {
  bytes: Uint8Array;
  kind: "png" | "jpeg";
}

export interface ExportOptions {
  /** 追加テキスト用のフォント（テキストがあるときは必須） */
  font?: { bytes: Uint8Array; subsetter: FontSubsetter };
  title?: string;
  /** 進み具合（書き出したページ数 / 全ページ数）。ときどき呼ばれる */
  onProgress?: (done: number, total: number) => void;
  /** 中止の合図。中止されたら AbortError を投げる */
  signal?: AbortSignal;
}

/** 長い書き出しの途中で、ほかの処理（中止の合図など）を受け付けるための間隔（ミリ秒） */
const YIELD_INTERVAL = 50;

export class ExportAbortedError extends Error {
  override name = "AbortError";
  constructor() {
    super("書き出しを中止しました");
  }
}

export async function exportDocument(
  engine: PdfiumEngine,
  state: DocumentState,
  sources: ReadonlyMap<string, ExportSource>,
  images: ReadonlyMap<string, ExportImage>,
  options: ExportOptions = {},
): Promise<Uint8Array> {
  const opened = new Map<string, PdfDocument>();
  const flattened = new Map<string, PdfDocument>();
  const out = engine.createEmpty();

  const openSource = (id: string, cache: Map<string, PdfDocument>) => {
    let doc = cache.get(id);
    if (!doc) {
      const src = sources.get(id);
      if (!src) throw new Error(`元ファイル ${id} が見つかりません`);
      doc = engine.open(src.bytes, src.password ?? "");
      cache.set(id, doc);
    }
    return doc;
  };

  const pageCount = state.pages.length;
  let lastYield = performance.now();
  const checkpoint = async (done: number, force = false) => {
    if (!force && performance.now() - lastYield < YIELD_INTERVAL) return;
    options.onProgress?.(done, pageCount);
    await new Promise((r) => setTimeout(r, 0));
    lastYield = performance.now();
    if (options.signal?.aborted) throw new ExportAbortedError();
  };

  try {
    if (options.signal?.aborted) throw new ExportAbortedError();
    const font = loadFontIfNeeded(out, state, options);

    for (let i = 0; i < pageCount; i++) {
      await checkpoint(i);
      const page = state.pages[i];
      const g = pageGeometry(page);
      // ページの「表示座標（y上向き、原点は表示の左下）」→ PDF のページ座標
      let userFromDisplay: Matrix = IDENTITY;

      if (page.content.kind === "pdf" && !page.resize) {
        const src = openSource(page.content.sourceId, opened);
        const info = src.pageInfo(page.content.index);
        out.importPages(src, [page.content.index], i);
        const total = addRotation(info.rotation, page.rotation);
        out.setRotation(i, (total / 90) as 0 | 1 | 2 | 3);
        userFromDisplay = invert(displayFromUser(info.mediaBox, total));
      } else if (page.content.kind === "pdf") {
        const content = page.content;
        const src = openSource(content.sourceId, opened);
        const info = src.pageInfo(content.index);
        // 注釈・フォームは XObject に入らないので、別に開いた写しで焼き込んでから使う
        const flat = flattened.get(content.sourceId) ?? openSource(content.sourceId, flattened);
        flat.flattenPage(content.index);
        const total = addRotation(info.rotation, page.rotation);
        const m = chain(
          displayFromUser(info.mediaBox, total),
          scale(g.scaleX, g.scaleY),
          translate(g.offsetX, g.size.height - g.offsetY - g.content.height * g.scaleY),
        );
        out.insertBlankPage(i, g.size);
        out.editPage(i, (e) => e.drawPage(flat, content.index, m));
      } else {
        out.insertBlankPage(i, g.size);
      }

      if (page.overlays.length) placeOverlays(out, i, page, g.size.height, userFromDisplay, images, font);
    }

    await checkpoint(pageCount, true);
    if (options.title) out.setTitle(options.title);
    return out.save();
  } finally {
    out.close();
    for (const d of opened.values()) d.close();
    for (const d of flattened.values()) d.close();
  }
}

/** 回転なしのページ座標 → 表示座標（y上向き） */
function displayFromUser(box: { left: number; bottom: number; right: number; top: number }, rotation: 0 | 90 | 180 | 270): Matrix {
  return compose(translate(-box.left, -box.bottom), displayRotation(rotation, box.right - box.left, box.top - box.bottom));
}

function loadFontIfNeeded(out: PdfDocument, state: DocumentState, options: ExportOptions): number | null {
  let chars = "";
  for (const p of state.pages) for (const o of p.overlays) if (o.type === "text") chars += o.text;
  chars = chars.replace(/\s/g, "");
  if (!chars) return null;
  if (!options.font) throw new Error("テキストを書き出すためのフォントがありません");
  const subset = options.font.subsetter.subset(options.font.bytes, chars + " ");
  return out.loadFont(subset);
}

function placeOverlays(
  out: PdfDocument,
  index: number,
  page: PageRef,
  pageHeight: number,
  userFromDisplay: Matrix,
  images: ReadonlyMap<string, ExportImage>,
  font: number | null,
) {
  out.editPage(index, (e) => {
    for (const o of page.overlays) {
      if (o.type === "text") {
        if (font === null) continue;
        const rgb = parseHexColor(o.color);
        for (const { line, dy } of textBaselines(o.text, o.fontSize)) {
          if (!line.trim()) continue;
          e.addText(font, line, o.fontSize, compose(translate(o.x, pageHeight - o.y - dy), userFromDisplay), rgb);
        }
      } else {
        const img = images.get(o.imageId);
        if (!img) throw new Error(`画像 ${o.imageId} が見つかりません`);
        e.addImage(
          img.bytes,
          img.kind,
          chain(scale(o.width, o.height), translate(o.x, pageHeight - o.y - o.height), userFromDisplay),
        );
      }
    }
  });
}
