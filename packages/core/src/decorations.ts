/**
 * ページ全体への付加（ページ番号・ヘッダー／フッター・透かし）。
 *
 * 文書全体の設定として持ち、ページごとの配置（decorationItems）は画面表示と書き出しで同じ計算を使う。
 * 対象ページは範囲の文字列（例「2-」）で持ち、その時点のページ数で解釈する（ページを消しても設定は残る）。
 */
import { pageGeometry } from "./geometry";
import { parsePageRange } from "./range";
import type { Align, DocumentState } from "./types";

/** ページの上下・左中右の6か所 */
export type Slot = "top-left" | "top-center" | "top-right" | "bottom-left" | "bottom-center" | "bottom-right";
export const SLOTS: Slot[] = ["top-left", "top-center", "top-right", "bottom-left", "bottom-center", "bottom-right"];

export type PageNumberFormat = "n" | "n/total" | "-n-";

export interface PageNumberSpec {
  position: Slot;
  format: PageNumberFormat;
  /** 最初のページに付ける番号 */
  start: number;
  /** 付けるページ（空欄なら全ページ）。番号は範囲内で数える */
  range: string;
  fontSize: number;
  /** 用紙の端からの距離（pt） */
  margin: number;
  color: string;
}

export interface HeaderFooterSpec {
  /** 置く文字。{page} {total} {date} {file} を置き換える */
  texts: Partial<Record<Slot, string>>;
  range: string;
  fontSize: number;
  margin: number;
  color: string;
}

export interface WatermarkSpec {
  content: { kind: "text"; text: string; fontSize: number; color: string } | { kind: "image"; imageId: string; width: number; height: number };
  /** 0〜1 */
  opacity: number;
  /** 反時計回りの角度（度） */
  angle: number;
  align: Align;
  margin: number;
  range: string;
}

/** 背景：ページの内容の下に敷く色または画像 */
export interface BackgroundSpec {
  content: { kind: "color"; color: string } | { kind: "image"; imageId: string; width: number; height: number; fit: "stretch" | "fit" | "cover" };
  /** 0〜1 */
  opacity: number;
  range: string;
}

export interface Decorations {
  background?: BackgroundSpec;
  pageNumbers?: PageNumberSpec;
  headerFooter?: HeaderFooterSpec;
  watermark?: WatermarkSpec;
}

/**
 * ページに置くもの1つ。座標は表示されている向きのページ（左上原点、下向き +y、pt）。
 * (x, y) を中心に angle だけ反時計回りに回して置く。
 */
export type DecorationItem =
  | {
      kind: "text";
      text: string;
      x: number;
      y: number;
      /** 文字列のどこを (x, y) に合わせるか（0 = 左端、0.5 = 中央、1 = 右端） */
      align: 0 | 0.5 | 1;
      /** (x, y) からベースラインまでの距離（下向き +） */
      baselineShift: number;
      angle: number;
      fontSize: number;
      color: string;
      opacity: number;
    }
  | {
      kind: "image";
      imageId: string;
      x: number;
      y: number;
      width: number;
      height: number;
      angle: number;
      opacity: number;
    }
  | { kind: "rect"; x: number; y: number; width: number; height: number; color: string; opacity: number };

export interface DecorationContext {
  /** 例「2026/12/09」 */
  date: string;
  fileName: string;
}

/** 文字の上端からベースラインまで・ベースラインから下端までのおよその比（Noto Sans JP） */
const CAP_TOP = 0.88;
const BELOW = 0.12;
const MIDDLE = 0.35;

export function formatDate(d: Date): string {
  return `${d.getFullYear()}/${String(d.getMonth() + 1).padStart(2, "0")}/${String(d.getDate()).padStart(2, "0")}`;
}

/** 範囲の文字列 → 対象ページの番号（0始まり、文書順）。空欄は全ページ、読めなければ対象なし */
export function rangeIndices(range: string, pageCount: number): number[] {
  if (!range.trim()) return Array.from({ length: pageCount }, (_, i) => i);
  try {
    return [...new Set(parsePageRange(range, pageCount))].sort((a, b) => a - b);
  } catch {
    return [];
  }
}

export function formatPageNumber(format: PageNumberFormat, n: number, total: number): string {
  switch (format) {
    case "n":
      return String(n);
    case "n/total":
      return `${n} / ${total}`;
    case "-n-":
      return `- ${n} -`;
  }
}

export function fillTokens(text: string, v: { page: number; total: number; date: string; file: string }): string {
  return text.replace(/\{(page|total|date|file)\}/g, (_, k: keyof typeof v) => String(v[k]));
}

function slotItem(slot: Slot, text: string, size: { width: number; height: number }, spec: { fontSize: number; margin: number; color: string }): DecorationItem {
  const [v, h] = slot.split("-") as ["top" | "bottom", "left" | "center" | "right"];
  const align = h === "left" ? 0 : h === "center" ? 0.5 : 1;
  return {
    kind: "text",
    text,
    x: h === "left" ? spec.margin : h === "center" ? size.width / 2 : size.width - spec.margin,
    y: v === "top" ? spec.margin : size.height - spec.margin,
    align,
    baselineShift: v === "top" ? spec.fontSize * CAP_TOP : -spec.fontSize * BELOW,
    angle: 0,
    fontSize: spec.fontSize,
    color: spec.color,
    opacity: 1,
  };
}

/** ページ index（0始まり）に置くもの。描く順（後ろほど上） */
export function decorationItems(state: DocumentState, index: number, ctx: DecorationContext): DecorationItem[] {
  const d = state.decorations;
  const page = state.pages[index];
  if (!d || !page) return [];
  const n = state.pages.length;
  const size = pageGeometry(page).size;
  const items: DecorationItem[] = [];

  if (d.watermark) {
    const w = d.watermark;
    if (rangeIndices(w.range, n).includes(index)) {
      const px = (iw: number) => w.margin + iw / 2 + (size.width - 2 * w.margin - iw) * w.align.x;
      const py = (ih: number) => w.margin + ih / 2 + (size.height - 2 * w.margin - ih) * w.align.y;
      if (w.content.kind === "text" && w.content.text.trim()) {
        const c = w.content;
        items.push({
          kind: "text",
          text: c.text,
          x: px(0),
          y: py(0),
          align: w.align.x,
          baselineShift: w.align.y === 0 ? c.fontSize * CAP_TOP : w.align.y === 1 ? -c.fontSize * BELOW : c.fontSize * MIDDLE,
          angle: w.angle,
          fontSize: c.fontSize,
          color: c.color,
          opacity: w.opacity,
        });
      } else if (w.content.kind === "image") {
        const c = w.content;
        items.push({ kind: "image", imageId: c.imageId, x: px(c.width), y: py(c.height), width: c.width, height: c.height, angle: w.angle, opacity: w.opacity });
      }
    }
  }

  if (d.headerFooter) {
    const hf = d.headerFooter;
    if (rangeIndices(hf.range, n).includes(index)) {
      for (const slot of SLOTS) {
        const t = hf.texts[slot];
        if (!t?.trim()) continue;
        const text = fillTokens(t, { page: index + 1, total: n, date: ctx.date, file: ctx.fileName });
        items.push(slotItem(slot, text, size, hf));
      }
    }
  }

  if (d.pageNumbers) {
    const pn = d.pageNumbers;
    const list = rangeIndices(pn.range, n);
    const k = list.indexOf(index);
    if (k >= 0) {
      const text = formatPageNumber(pn.format, pn.start + k, pn.start + list.length - 1);
      items.push(slotItem(pn.position, text, size, pn));
    }
  }

  return items;
}

/**
 * ページ index に敷く背景（ページの内容より下に描く）。座標は decorationItems と同じ（(x, y) は中心）。
 */
export function backgroundItems(state: DocumentState, index: number): DecorationItem[] {
  const b = state.decorations?.background;
  const page = state.pages[index];
  if (!b || !page || !rangeIndices(b.range, state.pages.length).includes(index)) return [];
  const { width, height } = pageGeometry(page).size;
  if (b.content.kind === "color") return [{ kind: "rect", x: width / 2, y: height / 2, width, height, color: b.content.color, opacity: b.opacity }];
  const c = b.content;
  let w = width;
  let h = height;
  if (c.fit !== "stretch" && c.width > 0 && c.height > 0) {
    const s = c.fit === "fit" ? Math.min(width / c.width, height / c.height) : Math.max(width / c.width, height / c.height);
    w = c.width * s;
    h = c.height * s;
  }
  // 「全体を覆う」でページの外にはみ出す分は、ページの範囲外なので見えない
  return [{ kind: "image", imageId: c.imageId, x: width / 2, y: height / 2, width: w, height: h, angle: 0, opacity: b.opacity }];
}

/** 文書全体で付加に使う文字（フォントのサブセット化用） */
export function decorationChars(state: DocumentState, ctx: DecorationContext): string {
  let chars = "";
  for (let i = 0; i < state.pages.length; i++) {
    for (const it of decorationItems(state, i, ctx)) if (it.kind === "text") chars += it.text;
  }
  return chars;
}

/** 付加で使っている画像 */
export function decorationImages(state: DocumentState): string[] {
  const w = state.decorations?.watermark;
  const b = state.decorations?.background;
  return [...(w?.content.kind === "image" ? [w.content.imageId] : []), ...(b?.content.kind === "image" ? [b.content.imageId] : [])];
}
