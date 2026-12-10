/**
 * スタンプ（「承認」「社外秘」など）。形（枠）と文字の配置を決める。
 * 画面（SVG）と書き出し（packages/engine）は同じ配置を使う。座標は元ページの座標（左上原点・下向き +y）。
 */
import type { AnnotPath, PathSeg } from "./annotations";
import { newId } from "./operations";
import type { AnnotRect, StampAnnotation, StampShape } from "./types";

export interface StampPreset {
  label: string;
  color: string;
  shape: StampShape;
  /** 2行目に今日の日付を入れる */
  date?: boolean;
}

export const STAMP_RED = "#d32f2f";
export const STAMP_BLUE = "#1565c0";
export const STAMP_GREEN = "#2e7d32";

/** 既定のスタンプ */
export const STAMP_PRESETS: StampPreset[] = [
  { label: "承認", color: STAMP_RED, shape: "box", date: true },
  { label: "確認済", color: STAMP_BLUE, shape: "box", date: true },
  { label: "社外秘", color: STAMP_RED, shape: "box" },
  { label: "至急", color: STAMP_RED, shape: "box" },
  { label: "済", color: STAMP_RED, shape: "round" },
  { label: "却下", color: STAMP_RED, shape: "box" },
  { label: "下書き", color: STAMP_BLUE, shape: "box" },
  { label: "完了", color: STAMP_GREEN, shape: "box", date: true },
];

/** 2行目の日付（例：2026.12.10） */
export function stampDate(d = new Date()): string {
  return `${d.getFullYear()}.${String(d.getMonth() + 1).padStart(2, "0")}.${String(d.getDate()).padStart(2, "0")}`;
}

/** 文字の幅の見積もり（em）。全角は 1、半角は 0.6 */
export function estimateTextWidth(text: string): number {
  let w = 0;
  for (const ch of text) w += /[\u0000-ÿ｡-ﾟ]/.test(ch) ? 0.6 : 1;
  return w;
}

/** スタンプの大きさ（pt）。文字の長さに合わせる */
export function stampSize(label: string, sub: string | undefined, shape: StampShape): { width: number; height: number } {
  if (shape === "round") {
    const d = Math.max(44, 22 * Math.max(estimateTextWidth(label), sub ? estimateTextWidth(sub) * 0.45 : 0) + 18);
    return { width: d, height: d };
  }
  const main = 20 * estimateTextWidth(label);
  const second = sub ? 9 * estimateTextWidth(sub) : 0;
  return { width: Math.max(main, second) + 20, height: sub ? 44 : 32 };
}

/** スタンプを作る（中心が (cx, cy)） */
export function createStamp(p: { label: string; sub?: string; color: string; shape: StampShape }, cx: number, cy: number): StampAnnotation {
  const { width, height } = stampSize(p.label, p.sub, p.shape);
  return {
    id: newId("a"),
    type: "stamp",
    color: p.color,
    label: p.label,
    ...(p.sub ? { sub: p.sub } : {}),
    shape: p.shape,
    rect: { left: cx - width / 2, top: cy - height / 2, right: cx + width / 2, bottom: cy + height / 2 },
  };
}

/** 画像のスタンプを作る（中心が (cx, cy)、幅 width） */
export function createImageStamp(imageId: string, name: string, aspect: number, cx: number, cy: number, width = 120): StampAnnotation {
  const height = width / aspect;
  return {
    id: newId("a"),
    type: "stamp",
    color: "#000000",
    label: name,
    shape: "box",
    imageId,
    rect: { left: cx - width / 2, top: cy - height / 2, right: cx + width / 2, bottom: cy + height / 2 },
  };
}

/** 枠の太さ */
export function stampBorderWidth(r: AnnotRect): number {
  return Math.max(1, Math.min(r.right - r.left, r.bottom - r.top) * 0.06);
}

function roundRect(l: number, t: number, r: number, b: number, rad: number): PathSeg[] {
  const k = 0.5523 * rad;
  return [
    ["M", l + rad, t],
    ["L", r - rad, t],
    ["C", r - rad + k, t, r, t + rad - k, r, t + rad],
    ["L", r, b - rad],
    ["C", r, b - rad + k, r - rad + k, b, r - rad, b],
    ["L", l + rad, b],
    ["C", l + rad - k, b, l, b - rad + k, l, b - rad],
    ["L", l, t + rad],
    ["C", l, t + rad - k, l + rad - k, t, l + rad, t],
    ["Z"],
  ];
}

/** 枠の形（画像のスタンプは枠なし） */
export function stampPaths(a: StampAnnotation): AnnotPath[] {
  if (a.imageId) return [];
  const r = a.rect;
  const w = stampBorderWidth(r);
  const l = r.left + w / 2;
  const t = r.top + w / 2;
  const rr = r.right - w / 2;
  const b = r.bottom - w / 2;
  const stroke = { color: a.color, width: w };
  if (a.shape === "round") {
    const rad = Math.min(rr - l, b - t) / 2;
    const paths: AnnotPath[] = [{ segs: roundRect(l, t, rr, b, rad), stroke }];
    if (a.sub) {
      // 上下を分ける線
      const cy = t + (b - t) * 0.56;
      const dx = Math.sqrt(Math.max(0, rad * rad - (cy - (t + b) / 2) ** 2));
      paths.push({ segs: [["M", (l + rr) / 2 - dx, cy], ["L", (l + rr) / 2 + dx, cy]], stroke: { color: a.color, width: w * 0.6 } });
    }
    return paths;
  }
  return [{ segs: roundRect(l, t, rr, b, Math.min(rr - l, b - t) * 0.12), stroke }];
}

/** スタンプの文字1行。x は中心、y はベースライン（元ページの座標）、size は文字の大きさ（pt） */
export interface StampLine {
  text: string;
  x: number;
  y: number;
  size: number;
}

/** 文字の配置。幅は見積もりで収める（書き出しでは実際の幅で中央に寄せる） */
export function stampLines(a: StampAnnotation): StampLine[] {
  if (a.imageId) return [];
  const r = a.rect;
  const w = r.right - r.left;
  const h = r.bottom - r.top;
  const cx = (r.left + r.right) / 2;
  const fit = (text: string, size: number, room: number) => Math.min(size, room / Math.max(0.6, estimateTextWidth(text)));
  if (a.shape === "round") {
    if (!a.sub) {
      const size = fit(a.label, h * 0.5, w * 0.68);
      return [{ text: a.label, x: cx, y: r.top + h / 2 + size * 0.36, size }];
    }
    // 線の上に1行目、下に2行目
    const top = fit(a.label, h * 0.3, w * 0.62);
    const bottom = fit(a.sub, h * 0.14, w * 0.66);
    return [
      { text: a.label, x: cx, y: r.top + h * 0.5, size: top },
      { text: a.sub, x: cx, y: r.top + h * 0.56 + h * 0.06 + bottom * 0.8, size: bottom },
    ];
  }
  if (!a.sub) {
    const size = fit(a.label, h * 0.62, w * 0.86);
    return [{ text: a.label, x: cx, y: r.top + h / 2 + size * 0.36, size }];
  }
  const main = fit(a.label, h * 0.46, w * 0.86);
  const second = fit(a.sub, h * 0.22, w * 0.86);
  return [
    { text: a.label, x: cx, y: r.top + h * 0.12 + main * 0.88, size: main },
    { text: a.sub, x: cx, y: r.bottom - h * 0.12 - second * 0.12, size: second },
  ];
}

/** スタンプの文字すべて（フォントの字の抜き出し用） */
export function stampChars(a: StampAnnotation): string {
  return a.imageId ? "" : a.label + (a.sub ?? "");
}
