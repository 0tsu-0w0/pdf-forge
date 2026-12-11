/**
 * 墨消し（X-03）。範囲はまず「印」として文書に持ち（元ページの座標）、適用すると元ファイルから中身を取り除く。
 * 適用は Worker が元ファイルの墨消し済みの写しを作り、ページをその写しに付け替える（元に戻すで取り消せる）。
 */
import { annotationBounds, contentToDisplayMatrix } from "./annotations";
import { apply, type Matrix } from "./geometry";
import type { AnnotRect, DocumentState, PageRef } from "./types";

const overlaps = (a: AnnotRect, b: AnnotRect) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;

function mapPage(state: DocumentState, pageId: string, fn: (p: PageRef) => PageRef): DocumentState {
  return { ...state, pages: state.pages.map((p) => (p.id === pageId ? fn(p) : p)) };
}

/** 墨消しの印を付ける（小さすぎる範囲は無視） */
export function addRedactions(state: DocumentState, pageId: string, rects: AnnotRect[]): DocumentState {
  const ok = rects.filter((r) => r.right - r.left >= 1 && r.bottom - r.top >= 1);
  if (!ok.length) return state;
  return mapPage(state, pageId, (p) => ({ ...p, redactions: [...(p.redactions ?? []), ...ok] }));
}

export function removeRedaction(state: DocumentState, pageId: string, index: number): DocumentState {
  return mapPage(state, pageId, (p) => {
    const list = (p.redactions ?? []).filter((_, i) => i !== index);
    const { redactions: _, ...rest } = p;
    return list.length ? { ...p, redactions: list } : rest;
  });
}

/** すべての印を外す */
export function clearRedactions(state: DocumentState): DocumentState {
  if (!state.pages.some((p) => p.redactions)) return state;
  return {
    ...state,
    pages: state.pages.map((p) => {
      if (!p.redactions) return p;
      const { redactions: _, ...rest } = p;
      return rest;
    }),
  };
}

/** まだ適用していない印の数 */
export function redactionCount(state: DocumentState): number {
  return state.pages.reduce((n, p) => n + (p.redactions?.length ?? 0), 0);
}

/** 適用する範囲を元ファイル・元ページごとにまとめる（同じ元ページを使うページの印は合わせる） */
export function redactionTargets(state: DocumentState): Map<string, Map<number, AnnotRect[]>> {
  const out = new Map<string, Map<number, AnnotRect[]>>();
  for (const p of state.pages) {
    if (!p.redactions?.length || p.content.kind !== "pdf") continue;
    const bySource = out.get(p.content.sourceId) ?? new Map<number, AnnotRect[]>();
    out.set(p.content.sourceId, bySource);
    bySource.set(p.content.index, [...(bySource.get(p.content.index) ?? []), ...p.redactions]);
  }
  return out;
}

function boxOf(m: Matrix, r: AnnotRect): AnnotRect {
  const pts = [apply(m, r.left, r.top), apply(m, r.right, r.bottom)];
  return { left: Math.min(pts[0][0], pts[1][0]), top: Math.min(pts[0][1], pts[1][1]), right: Math.max(pts[0][0], pts[1][0]), bottom: Math.max(pts[0][1], pts[1][1]) };
}

/**
 * 適用したあとの文書。replacements は元ファイルの id → 墨消し済みの写しの id。
 * ページを写しに付け替え、印の範囲に重なる書き込み（テキスト・画像）・注釈・作った入力欄も取り除いて、印を外す。
 */
export function applyRedactionState(state: DocumentState, replacements: ReadonlyMap<string, string>): DocumentState {
  const pages = state.pages.map((p): PageRef => {
    let next = p;
    const marks = p.redactions ?? [];
    if (marks.length) {
      const m = contentToDisplayMatrix(p);
      const shown = marks.map((r) => boxOf(m, r));
      next = {
        ...next,
        overlays: p.overlays.filter((o) => !shown.some((r) => overlaps({ left: o.x, top: o.y, right: o.x + o.width, bottom: o.y + o.height }, r))),
        ...(p.annotations ? { annotations: p.annotations.filter((a) => !marks.some((r) => overlaps(annotationBounds(a), r))) } : {}),
        ...(p.fields ? { fields: p.fields.filter((f) => !marks.some((r) => overlaps(f.rect, r))) } : {}),
      };
      delete next.redactions;
    }
    return next;
  });
  return replaceSources({ ...state, pages }, replacements);
}

/**
 * 元ファイルを差し替える（墨消し・OCR で作った写しへ）。replacements は元の id → 写しの id。
 * そのファイルを使うページすべてと、フォームの入力値の付け替え先を変える
 */
export function replaceSources(state: DocumentState, replacements: ReadonlyMap<string, string>): DocumentState {
  if (!replacements.size) return state;
  const pages = state.pages.map((p): PageRef =>
    p.content.kind === "pdf" && replacements.has(p.content.sourceId) ? { ...p, content: { ...p.content, sourceId: replacements.get(p.content.sourceId)! } } : p,
  );
  const formValues = state.formValues && Object.fromEntries(Object.entries(state.formValues).map(([id, v]) => [replacements.get(id) ?? id, v]));
  return { ...state, pages, ...(formValues ? { formValues } : {}) };
}
