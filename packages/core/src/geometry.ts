import type { Margins, PageRef, Rotation, Size } from "./types";

export const MM = 72 / 25.4;
export const mmToPt = (mm: number) => mm * MM;
export const ptToMm = (pt: number) => pt / MM;

/** 用紙サイズ（縦向き、pt） */
export const PAPER_SIZES = {
  A3: { width: 841.89, height: 1190.55 },
  A4: { width: 595.28, height: 841.89 },
  A5: { width: 419.53, height: 595.28 },
  B4: { width: 728.5, height: 1031.81 },
  B5: { width: 515.91, height: 728.5 },
  Letter: { width: 612, height: 792 },
  Legal: { width: 612, height: 1008 },
  はがき: { width: 283.46, height: 419.53 },
} as const satisfies Record<string, Size>;

export type PaperName = keyof typeof PAPER_SIZES;

export const ZERO_MARGINS: Margins = { top: 0, right: 0, bottom: 0, left: 0 };

export function rotateSize(size: Size, rotation: Rotation): Size {
  return rotation === 90 || rotation === 270 ? { width: size.height, height: size.width } : { ...size };
}

export function addRotation(a: Rotation, b: number): Rotation {
  return ((((a + b) % 360) + 360) % 360) as Rotation;
}

/** 余白を、箱ごと時計回りに delta 度回したあとの余白にする */
export function rotateMargins(m: Margins, delta: Rotation): Margins {
  const { top, right, bottom, left } = m;
  switch (delta) {
    case 90:
      return { top: left, right: top, bottom: right, left: bottom };
    case 180:
      return { top: bottom, right: left, bottom: top, left: right };
    case 270:
      return { top: right, right: bottom, bottom: left, left: top };
    default:
      return { ...m };
  }
}

/** 切り抜いたあとの元ページの大きさ（content.size の向き） */
export function croppedSize(page: Pick<PageRef, "content" | "crop">): Size {
  const c = page.crop;
  const s = page.content.size;
  if (!c) return { ...s };
  return { width: Math.max(1, s.width - c.left - c.right), height: Math.max(1, s.height - c.top - c.bottom) };
}

/** 切り抜きの量を、表示の向き（追加の回転を反映）で */
export function cropInDisplay(page: Pick<PageRef, "crop" | "rotation">): Margins {
  return rotateMargins(page.crop ?? ZERO_MARGINS, page.rotation);
}

export function orient(size: Size, orientation: "portrait" | "landscape"): Size {
  const long = Math.max(size.width, size.height);
  const short = Math.min(size.width, size.height);
  return orientation === "portrait" ? { width: short, height: long } : { width: long, height: short };
}

/**
 * ページの見た目の配置。画面表示と書き出しの両方がこの値を使うので、見た目と出力が一致する。
 */
export interface PageGeometry {
  /** 最終的なページサイズ（表示の向き） */
  size: Size;
  /** 中身（元ページを切り抜き・追加の回転まで反映したもの）の表示サイズ（拡大縮小前） */
  content: Size;
  /** 中身の拡大率 */
  scaleX: number;
  scaleY: number;
  /** 中身の左上の位置 */
  offsetX: number;
  offsetY: number;
}

export function pageGeometry(page: Pick<PageRef, "content" | "rotation" | "resize" | "crop">): PageGeometry {
  const content = rotateSize(croppedSize(page), page.rotation);
  const r = page.resize;
  if (!r) return { size: content, content, scaleX: 1, scaleY: 1, offsetX: 0, offsetY: 0 };

  const m = r.margins;
  const availW = Math.max(1, r.width - m.left - m.right);
  const availH = Math.max(1, r.height - m.top - m.bottom);
  let sx = availW / content.width;
  let sy = availH / content.height;
  if (r.mode === "fit") sx = sy = Math.min(sx, sy);
  if (r.mode === "none") sx = sy = 1;
  return {
    size: { width: r.width, height: r.height },
    content,
    scaleX: sx,
    scaleY: sy,
    offsetX: m.left + (availW - content.width * sx) * (r.align?.x ?? 0.5),
    offsetY: m.top + (availH - content.height * sy) * (r.align?.y ?? 0.5),
  };
}

// ---- 2次元のアフィン変換 ----

/** PDF と同じ並び [a, b, c, d, e, f]：(x, y) → (a·x + c·y + e, b·x + d·y + f) */
export type Matrix = readonly [number, number, number, number, number, number];

export const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0];

/** m を適用したあとに n を適用する変換 */
export function compose(m: Matrix, n: Matrix): Matrix {
  const [a, b, c, d, e, f] = m;
  const [A, B, C, D, E, F] = n;
  return [a * A + b * C, a * B + b * D, c * A + d * C, c * B + d * D, e * A + f * C + E, e * B + f * D + F];
}

export function chain(...ms: Matrix[]): Matrix {
  return ms.reduce(compose, IDENTITY);
}

/** 反時計回りに deg 度回す（y 上向きの座標で） */
export function rotate(deg: number): Matrix {
  const r = (deg * Math.PI) / 180;
  const c = Math.cos(r);
  const s = Math.sin(r);
  return [c, s, -s, c, 0, 0];
}

export function invert(m: Matrix): Matrix {
  const [a, b, c, d, e, f] = m;
  const det = a * d - b * c;
  if (Math.abs(det) < 1e-12) throw new Error("逆行列がありません");
  return [d / det, -b / det, -c / det, a / det, (c * f - d * e) / det, (b * e - a * f) / det];
}

export function apply(m: Matrix, x: number, y: number): [number, number] {
  return [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
}

export const translate = (x: number, y: number): Matrix => [1, 0, 0, 1, x, y];
export const scale = (sx: number, sy = sx): Matrix => [sx, 0, 0, sy, 0, 0];

/**
 * 回転なしのページ座標（y上向き、原点はページ左下）を、
 * 時計回りに rotation 回した「表示」座標（y上向き、原点は表示の左下）へ移す変換。
 * w, h は回転なしのページの幅・高さ。
 */
export function displayRotation(rotation: Rotation, w: number, h: number): Matrix {
  switch (rotation) {
    case 0:
      return IDENTITY;
    case 90:
      return [0, -1, 1, 0, 0, w];
    case 180:
      return [-1, 0, 0, -1, w, h];
    case 270:
      return [0, 1, -1, 0, h, 0];
  }
}

/** ページ上の点を、回転・サイズ変更の前後で対応づける（オーバーレイの位置合わせに使う） */
export function mapPointBetweenGeometries(
  x: number,
  y: number,
  from: PageGeometry,
  to: PageGeometry,
): [number, number] {
  // 中身の座標（0〜1）に正規化してから新しい配置に戻す
  const u = (x - from.offsetX) / (from.content.width * from.scaleX);
  const v = (y - from.offsetY) / (from.content.height * from.scaleY);
  return [to.offsetX + u * to.content.width * to.scaleX, to.offsetY + v * to.content.height * to.scaleY];
}

/** 表示中のページ上の点を、時計回り delta 度回したあとの位置へ移す（W, H は回す前のページサイズ） */
export function rotatePoint(x: number, y: number, delta: Rotation, W: number, H: number): [number, number] {
  switch (delta) {
    case 0:
      return [x, y];
    case 90:
      return [H - y, x];
    case 180:
      return [W - x, H - y];
    case 270:
      return [y, W - x];
  }
}

/**
 * 元ページの座標（content.size の向き、切り抜き前、左上原点・下向き +y）→ 表示中のページの座標。
 * 検索結果の位置や、切り抜きを変えたときの書き込みの位置合わせに使う。
 */
export function contentToDisplay(page: Pick<PageRef, "content" | "rotation" | "resize" | "crop">, u: number, v: number): [number, number] {
  const c = page.crop ?? ZERO_MARGINS;
  const s = croppedSize(page);
  const [x, y] = rotatePoint(u - c.left, v - c.top, page.rotation, s.width, s.height);
  const g = pageGeometry(page);
  return [g.offsetX + x * g.scaleX, g.offsetY + y * g.scaleY];
}

/** contentToDisplay の逆 */
export function displayToContent(page: Pick<PageRef, "content" | "rotation" | "resize" | "crop">, x: number, y: number): [number, number] {
  const g = pageGeometry(page);
  const c = page.crop ?? ZERO_MARGINS;
  const s = croppedSize(page);
  const back = ((360 - page.rotation) % 360) as Rotation;
  const shown = rotateSize(s, page.rotation);
  const [u, v] = rotatePoint((x - g.offsetX) / g.scaleX, (y - g.offsetY) / g.scaleY, back, shown.width, shown.height);
  return [u + c.left, v + c.top];
}
