/**
 * 白紙ページの判定（P-14）。ページを小さく描いた画素から、紙の色と違う「インク」の割合を数える。
 * スキャンの汚れ・端の影で白紙を見逃さないよう、紙の色は画素の明るさの最頻値とし、
 * 端の一定幅は数えない。
 */

export type BlankSensitivity = "strict" | "normal" | "loose";

/** 白紙とみなすインクの割合の上限（感度ごと） */
export const BLANK_THRESHOLDS: Record<BlankSensitivity, number> = {
  strict: 0.0005,
  normal: 0.002,
  loose: 0.008,
};

export interface InkOptions {
  /** 数えない端の幅（短い辺に対する割合） */
  margin?: number;
  /** 紙の明るさとの差がこれ以上ならインク（0〜255） */
  contrast?: number;
}

/** RGBA の画素のうち、インクの割合（0〜1） */
export function inkRatio(rgba: Uint8Array | Uint8ClampedArray, width: number, height: number, options: InkOptions = {}): number {
  const margin = Math.round(Math.min(width, height) * (options.margin ?? 0.05));
  const contrast = options.contrast ?? 64;
  const x0 = margin;
  const y0 = margin;
  const x1 = width - margin;
  const y1 = height - margin;
  if (x1 <= x0 || y1 <= y0) return 0;
  const lum = (i: number) => (rgba[i] * 299 + rgba[i + 1] * 587 + rgba[i + 2] * 114) / 1000;
  // 紙の明るさ：明るさの最頻値
  const hist = new Uint32Array(256);
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) hist[Math.round(lum((y * width + x) * 4))]++;
  let paper = 255;
  for (let v = 0, best = -1; v < 256; v++) if (hist[v] > best) [best, paper] = [hist[v], v];
  let ink = 0;
  for (let v = 0; v < 256; v++) if (Math.abs(v - paper) >= contrast) ink += hist[v];
  return ink / ((x1 - x0) * (y1 - y0));
}

export function isBlankRatio(ratio: number, sensitivity: BlankSensitivity = "normal"): boolean {
  return ratio <= BLANK_THRESHOLDS[sensitivity];
}
