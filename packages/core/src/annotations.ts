/**
 * 注釈（図形・手書き・マークアップ・コメント）の操作と、描くための形。
 *
 * 注釈は元ページの座標（content.size の向き、切り抜き前、左上原点・下向き +y）で持つ。
 * 画面の SVG と書き出し（packages/engine）はどちらも annotationPaths の形を使うので、見た目が一致する。
 */
import { contentToDisplay, pageGeometry, type Matrix } from "./geometry";
import { newId } from "./operations";
import { stampPaths } from "./stamps";
import type { Annotation, AnnotRect, DocumentState, MarkupKind, PageRef, Point } from "./types";

/** コメントのアイコンの大きさ（pt、元ページの座標で） */
export const NOTE_SIZE = 20;

export const ANNOTATION_COLORS = {
  highlight: "#ffd400",
  underline: "#1565c0",
  strikeout: "#d32f2f",
  shape: "#d32f2f",
  ink: "#1565c0",
  note: "#ffd400",
} as const;

/** ハイライトの不透明度（下の文字が読めるように透かす） */
export const HIGHLIGHT_OPACITY = 0.4;

export type PathSeg = ["M", number, number] | ["L", number, number] | ["C", number, number, number, number, number, number] | ["Z"];

/** 描くための形（元ページの座標）。stroke の太さも元ページの座標の pt */
export interface AnnotPath {
  segs: PathSeg[];
  stroke?: { color: string; width: number };
  fill?: string;
}

/** 楕円を4本のベジェ曲線で */
function ellipseSegs(l: number, t: number, r: number, b: number): PathSeg[] {
  const cx = (l + r) / 2;
  const cy = (t + b) / 2;
  const rx = (r - l) / 2;
  const ry = (b - t) / 2;
  const k = 0.5523;
  return [
    ["M", cx + rx, cy],
    ["C", cx + rx, cy + ry * k, cx + rx * k, cy + ry, cx, cy + ry],
    ["C", cx - rx * k, cy + ry, cx - rx, cy + ry * k, cx - rx, cy],
    ["C", cx - rx, cy - ry * k, cx - rx * k, cy - ry, cx, cy - ry],
    ["C", cx + rx * k, cy - ry, cx + rx, cy - ry * k, cx + rx, cy],
    ["Z"],
  ];
}

const polyline = (pts: Point[]): PathSeg[] => pts.map(([x, y], i) => [i ? "L" : "M", x, y] as PathSeg);

function rectSegs(r: AnnotRect): PathSeg[] {
  return [["M", r.left, r.top], ["L", r.right, r.top], ["L", r.right, r.bottom], ["L", r.left, r.bottom], ["Z"]];
}

/** 矢印の頭（先端から左右へ2本） */
export function arrowHead(from: Point, to: Point, width: number): [Point, Point] {
  const len = Math.max(8, width * 4);
  const a = Math.atan2(to[1] - from[1], to[0] - from[0]);
  const spread = Math.PI / 7;
  return [
    [to[0] - len * Math.cos(a - spread), to[1] - len * Math.sin(a - spread)],
    [to[0] - len * Math.cos(a + spread), to[1] - len * Math.sin(a + spread)],
  ];
}

/** 下線・取り消し線の太さ */
const markupLineWidth = (r: AnnotRect) => Math.max(0.75, (r.bottom - r.top) * 0.07);

/** 注釈の形 */
export function annotationPaths(a: Annotation): AnnotPath[] {
  switch (a.type) {
    case "shape": {
      const stroke = { color: a.color, width: a.width };
      const [x1, y1] = a.from;
      const [x2, y2] = a.to;
      if (a.shape === "rect") return [{ segs: rectSegs(normRect(a.from, a.to)), stroke }];
      if (a.shape === "ellipse") {
        const r = normRect(a.from, a.to);
        return [{ segs: ellipseSegs(r.left, r.top, r.right, r.bottom), stroke }];
      }
      const paths: AnnotPath[] = [{ segs: polyline([[x1, y1], [x2, y2]]), stroke }];
      if (a.shape === "arrow") {
        const [h1, h2] = arrowHead(a.from, a.to, a.width);
        paths.push({ segs: polyline([h1, a.to, h2]), stroke });
      }
      return paths;
    }
    case "ink":
      return a.strokes.filter((s) => s.length).map((s) => ({ segs: polyline(s.length === 1 ? [s[0], s[0]] : s), stroke: { color: a.color, width: a.width } }));
    case "markup":
      return a.rects.map((r) => {
        if (a.kind === "highlight") return { segs: rectSegs(r), fill: a.color };
        const w = markupLineWidth(r);
        const y = a.kind === "underline" ? r.bottom - w / 2 : (r.top + r.bottom) / 2;
        return { segs: polyline([[r.left, y], [r.right, y]]), stroke: { color: a.color, width: w } };
      });
    case "stamp":
      return stampPaths(a);
    case "note": {
      const [x, y] = a.at;
      const s = NOTE_SIZE;
      const body: AnnotPath = {
        segs: [["M", x, y], ["L", x + s, y], ["L", x + s, y + s * 0.7], ["L", x + s * 0.7, y + s], ["L", x, y + s], ["Z"]],
        fill: a.color,
        stroke: { color: "#6d5a00", width: 1 },
      };
      const lines: AnnotPath = {
        segs: [0.3, 0.5, 0.7].flatMap((f, i) => polyline([[x + s * 0.2, y + s * f], [x + s * (i === 2 ? 0.55 : 0.8), y + s * f]])),
        stroke: { color: "#6d5a00", width: 1 },
      };
      return [body, lines];
    }
  }
}

/** 注釈の不透明度 */
export function annotationOpacity(a: Annotation): number {
  return a.type === "markup" && a.kind === "highlight" ? HIGHLIGHT_OPACITY : 1;
}

export function normRect(p: Point, q: Point): AnnotRect {
  return { left: Math.min(p[0], q[0]), top: Math.min(p[1], q[1]), right: Math.max(p[0], q[0]), bottom: Math.max(p[1], q[1]) };
}

/** 注釈が占める範囲（線の太さ・矢印の頭を含む） */
export function annotationBounds(a: Annotation): AnnotRect {
  if (a.type === "stamp") return { ...a.rect };
  const pts: Point[] = [];
  let pad = 0;
  for (const p of annotationPaths(a)) {
    pad = Math.max(pad, (p.stroke?.width ?? 0) / 2);
    for (const seg of p.segs) {
      if (seg[0] === "Z") continue;
      for (let i = 1; i < seg.length; i += 2) pts.push([seg[i] as number, seg[i + 1] as number]);
    }
  }
  if (!pts.length) return { left: 0, top: 0, right: 0, bottom: 0 };
  const xs = pts.map((p) => p[0]);
  const ys = pts.map((p) => p[1]);
  return { left: Math.min(...xs) - pad, top: Math.min(...ys) - pad, right: Math.max(...xs) + pad, bottom: Math.max(...ys) + pad };
}

/** 注釈を (du, dv) だけ動かす（元ページの座標） */
export function translateAnnotation<T extends Annotation>(a: T, du: number, dv: number): T {
  const mv = (p: Point): Point => [p[0] + du, p[1] + dv];
  switch (a.type) {
    case "shape":
      return { ...a, from: mv(a.from), to: mv(a.to) };
    case "ink":
      return { ...a, strokes: a.strokes.map((s) => s.map(mv)) };
    case "markup":
      return { ...a, rects: a.rects.map((r) => ({ left: r.left + du, right: r.right + du, top: r.top + dv, bottom: r.bottom + dv })) };
    case "note":
      return { ...a, at: mv(a.at) };
    case "stamp":
      return { ...a, rect: { left: a.rect.left + du, right: a.rect.right + du, top: a.rect.top + dv, bottom: a.rect.bottom + dv } };
  }
}

/** 元ページの座標 → 表示中のページの座標（左上原点・下向き +y）の変換行列 */
export function contentToDisplayMatrix(page: Pick<PageRef, "content" | "rotation" | "resize" | "crop">): Matrix {
  const [ex, ey] = contentToDisplay(page, 0, 0);
  const [ax, ay] = contentToDisplay(page, 1, 0);
  const [cx, cy] = contentToDisplay(page, 0, 1);
  return [ax - ex, ay - ey, cx - ex, cy - ey, ex, ey];
}

/** 表示上の 1pt が元ページの何 pt か（ペンの太さなどを画面の見た目で決めるため） */
export function contentPtPerDisplayPt(page: Pick<PageRef, "content" | "rotation" | "resize" | "crop">): number {
  const g = pageGeometry(page);
  return 1 / Math.sqrt(g.scaleX * g.scaleY);
}

// ---- 文書の操作 ----

function mapPage(state: DocumentState, pageId: string, fn: (list: Annotation[]) => Annotation[]): DocumentState {
  return { ...state, pages: state.pages.map((p) => (p.id === pageId ? { ...p, annotations: fn(p.annotations ?? []) } : p)) };
}

export function addAnnotation(state: DocumentState, pageId: string, a: Annotation): DocumentState {
  return mapPage(state, pageId, (list) => [...list, a]);
}

export function updateAnnotation(state: DocumentState, pageId: string, id: string, fn: (a: Annotation) => Annotation): DocumentState {
  return mapPage(state, pageId, (list) => list.map((a) => (a.id === id ? fn(a) : a)));
}

export function removeAnnotation(state: DocumentState, pageId: string, id: string): DocumentState {
  return mapPage(state, pageId, (list) => list.filter((a) => a.id !== id));
}

/** すべての注釈を確定する（フラット化）。確定済みは画面で動かせず、保存時にページの中身になる */
export function flattenAnnotations(state: DocumentState, pageIds?: Iterable<string>): DocumentState {
  const set = pageIds ? new Set(pageIds) : null;
  return {
    ...state,
    pages: state.pages.map((p) =>
      p.annotations?.some((a) => !a.flattened) && (!set || set.has(p.id))
        ? { ...p, annotations: p.annotations.map((a) => (a.flattened ? a : { ...a, flattened: true })) }
        : p,
    ),
  };
}

/** マークアップの注釈を作る（rects は元ページの座標） */
export function markupAnnotation(kind: MarkupKind, rects: AnnotRect[], text?: string): Annotation {
  return { id: newId("a"), type: "markup", kind, color: ANNOTATION_COLORS[kind], rects, ...(text ? { text } : {}) };
}

export interface AnnotationEntry {
  pageId: string;
  /** 文書内のページ番号（0始まり） */
  pageIndex: number;
  annotation: Annotation;
}

/** 文書のすべての注釈（ページ順、ページ内では上から） */
export function documentAnnotations(state: DocumentState): AnnotationEntry[] {
  const out: AnnotationEntry[] = [];
  state.pages.forEach((p, pageIndex) => {
    const list = [...(p.annotations ?? [])].sort((a, b) => {
      const ra = annotationBounds(a);
      const rb = annotationBounds(b);
      const [, ay] = contentToDisplay(p, ra.left, ra.top);
      const [, by] = contentToDisplay(p, rb.left, rb.top);
      return ay - by;
    });
    for (const annotation of list) out.push({ pageId: p.id, pageIndex, annotation });
  });
  return out;
}

const TYPE_LABELS: Record<string, string> = {
  highlight: "ハイライト",
  underline: "下線",
  strikeout: "取り消し線",
  rect: "矩形",
  ellipse: "楕円",
  line: "直線",
  arrow: "矢印",
  ink: "手書き",
  note: "コメント",
  stamp: "スタンプ",
};

/** 一覧に出す種類の名前 */
export function annotationLabel(a: Annotation): string {
  return TYPE_LABELS[a.type === "markup" ? a.kind : a.type === "shape" ? a.shape : a.type];
}
