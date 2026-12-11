/**
 * 墨消し（X-03）の操作（画面から呼ぶもの）。
 * 範囲の印を付け、適用すると Worker が元ファイルから中身を取り除いた写しを作り、ページをその写しに付け替える。
 */
import { addRedactions, applyRedactionState, clearRedactions, redactionCount, redactionTargets, removeRedaction, type AnnotRect } from "@pdf-forge/core";
import { pdf } from "../lib/pdf-client";
import { commit, confirmDialog, getDoc, toast, useEditor, withBusy } from "./store";

export function setRedactTool() {
  useEditor.setState((s) => ({
    tool: s.tool === "redact" ? "select" : "redact",
    selectedAnnotation: null,
    selectedOverlay: null,
    editingOverlay: null,
    selectedField: null,
    editingNote: null,
  }));
}

export function addRedactionMarks(pageId: string, rects: AnnotRect[]) {
  commit((d) => addRedactions(d, pageId, rects), { activePageId: pageId });
}

export function deleteRedactionMark(pageId: string, index: number) {
  commit((d) => removeRedaction(d, pageId, index));
}

export function clearAllRedactionMarks() {
  commit((d) => clearRedactions(d));
}

/** 文字列を探して、見つかった箇所すべてに印を付ける。付けた数を返す */
export async function markSearchMatches(query: string, matchCase: boolean): Promise<number> {
  const q = query.trim();
  if (!q) return 0;
  const pages = getDoc().pages.filter((p) => p.content.kind === "pdf");
  const items = pages.map((p) => (p.content.kind === "pdf" ? { sourceId: p.content.sourceId, index: p.content.index } : { sourceId: "", index: 0 }));
  const found = await withBusy("探しています…", () => pdf.search(items, q, matchCase));
  if (!found) return 0;
  let n = 0;
  commit((d) => {
    let next = d;
    pages.forEach((p, i) => {
      // 1つの箇所が複数行にまたがれば、行ごとの矩形になる。少し広げて文字の端まで覆う
      const rects = found[i].flat().map((r) => ({ left: r.left - 1, top: r.top - 1, right: r.right + 1, bottom: r.bottom + 1 }));
      n += found[i].length;
      if (rects.length) next = addRedactions(next, p.id, rects);
    });
    return next;
  });
  return n;
}

/** 印をすべて適用する（ask なら確かめる）。適用したら true */
export async function applyAllRedactions(ask = true): Promise<boolean> {
  const doc = getDoc();
  const n = redactionCount(doc);
  if (!n) {
    toast("墨消しの範囲がありません。「範囲を指定して墨消し」か「検索して墨消し」で範囲を選んでください");
    return false;
  }
  if (
    ask &&
    !(await confirmDialog(
      "墨消しを適用",
      `${n}か所の範囲にある文字・画像・図形・注釈を取り除き、黒で塗ります。保存した PDF には取り除いたものが残りません（この画面では「元に戻す」で取り消せます）。`,
      "適用",
    ))
  ) {
    return false;
  }
  const targets = redactionTargets(doc);
  const sources = useEditor.getState().sources;
  try {
    const replacements = new Map<string, string>();
    let removed = 0;
    await withBusy("墨消しを適用しています…", async () => {
      for (const [sourceId, byIndex] of targets) {
        const pages = [...byIndex].map(([index, rects]) => ({ index, rects }));
        const r = await pdf.redactSource(sourceId, pages, sources[sourceId]?.name ?? "document");
        useEditor.setState((s) => ({ sources: { ...s.sources, [r.source.id]: r.source } }));
        replacements.set(sourceId, r.source.id);
        removed += r.result.images + r.result.objects + r.result.annotations;
      }
    });
    commit((d) => applyRedactionState(d, replacements), { tool: "select" });
    toast(`${n}か所を墨消ししました${removed ? `（画像・図形・注釈 ${removed}個を処理）` : ""}`);
    return true;
  } catch (e) {
    toast(`墨消しを適用できませんでした：${(e as Error).message}`, "error");
    return false;
  }
}

/** 保存・書き出しの前に、適用していない印があれば適用するか確かめる。続けてよければ true */
export async function ensureRedactionsApplied(): Promise<boolean> {
  const n = redactionCount(getDoc());
  if (!n) return true;
  const ok = await confirmDialog(
    "適用していない墨消し",
    `${n}か所の墨消しがまだ適用されていません。このまま保存すると、範囲の中身が PDF に残ります。適用してから保存しますか？`,
    "適用して保存",
  );
  if (!ok) return false;
  return applyAllRedactions(false);
}
