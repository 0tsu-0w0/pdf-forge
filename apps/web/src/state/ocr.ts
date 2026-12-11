/**
 * OCR（C-06）。ページを描いて文字を読み取り、見えない文字の層を付けた元ファイルの写しにページを付け替える。
 * 付けたあとは検索・文字の選択とコピーができ、保存した PDF にも残る（元に戻すで取り消せる）。
 */
import { replaceSources } from "@pdf-forge/core";
import type { TextRect } from "@pdf-forge/engine";
import { pdf } from "../lib/pdf-client";
import { recognize, releaseOcr, type OcrLanguage } from "../lib/ocr";
import { commit, getDoc, toast, useEditor, withBusy } from "./store";

/** 読み取りに使う解像度（1pt あたりの画素。4 で約 288dpi） */
const OCR_SCALE = 4;

export interface OcrOptions {
  lang: OcrLanguage;
  /** 文字がすでにあるページは飛ばす */
  skipText: boolean;
}

/** 指定したページ（id）の文字を読み取る。文字の層を付けたページの数を返す */
export async function runOcr(pageIds: string[], opts: OcrOptions): Promise<number> {
  const ids = new Set(pageIds);
  // 同じ元ページを使うページは1回だけ読む
  const targets = new Map<string, { sourceId: string; index: number }>();
  for (const p of getDoc().pages) {
    if (!ids.has(p.id) || p.content.kind !== "pdf") continue;
    targets.set(`${p.content.sourceId}:${p.content.index}`, { sourceId: p.content.sourceId, index: p.content.index });
  }
  if (!targets.size) {
    toast("文字を読み取れるページがありません（空白のページは対象外）", "error");
    return 0;
  }
  const sources = useEditor.getState().sources;
  const result = await withBusy(
    "文字を読み取る準備をしています…",
    async (task) => {
      task.signal.addEventListener("abort", releaseOcr);
      const bySource = new Map<string, { index: number; lines: { text: string; rect: TextRect }[] }[]>();
      const list = [...targets.values()];
      let skipped = 0;
      for (const [k, t] of list.entries()) {
        task.check();
        if (opts.skipText && (await pdf.pageHasText(t.sourceId, t.index))) {
          skipped++;
          continue;
        }
        task.message(`文字を読み取っています…（${k + 1} / ${list.length}ページ）`);
        const png = await pdf.renderPng(t.sourceId, t.index, OCR_SCALE);
        const lines = await recognize(png, opts.lang, (p) => task.progress(k + p, list.length));
        task.progress(k + 1, list.length);
        if (!lines.length) continue;
        const rects = lines.map((l) => ({
          text: l.text,
          rect: { left: l.bbox.x0 / OCR_SCALE, top: l.bbox.y0 / OCR_SCALE, right: l.bbox.x1 / OCR_SCALE, bottom: l.bbox.y1 / OCR_SCALE },
        }));
        bySource.set(t.sourceId, [...(bySource.get(t.sourceId) ?? []), { index: t.index, lines: rects }]);
      }
      task.check();
      task.lock();
      task.message("文字の層を付けています…");
      const replacements = new Map<string, string>();
      let pages = 0;
      for (const [sourceId, list2] of bySource) {
        const r = await pdf.applyOcr(sourceId, list2, sources[sourceId]?.name ?? "document");
        useEditor.setState((s) => ({ sources: { ...s.sources, [r.source.id]: r.source } }));
        replacements.set(sourceId, r.source.id);
        pages += list2.length;
      }
      if (replacements.size) commit((d) => replaceSources(d, replacements));
      return { pages, skipped };
    },
    { cancellable: true },
  );
  releaseOcr();
  if (!result) return 0;
  const { pages, skipped } = result;
  const note = skipped ? `（文字のある${skipped}ページは飛ばしました）` : "";
  toast(pages ? `${pages}ページの文字を読み取りました。検索・コピーができます${note}` : `読み取れる文字がありませんでした${note}`, pages ? "info" : "error");
  return pages;
}
