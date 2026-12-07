/**
 * 追加テキストの組み方。画面表示（CSS）と書き出し（PDF）で同じ値を使い、位置を一致させる。
 *
 * 書体は Noto Sans JP（同梱）。縦方向の寸法は hhea / OS/2 win の値（ascender 1160, descender 288, unitsPerEm 1000）。
 * 画面では `line-height: TEXT_LINE_HEIGHT` で表示する。
 */
export const TEXT_FONT_FAMILY = "PdfForgeNotoSansJP";
export const TEXT_LINE_HEIGHT = 1.2;
const ASCENT = 1.16;
const DESCENT = 0.288;

/** 文字枠の上端から 1 行目のベースラインまでの距離（文字サイズに対する比） */
export const TEXT_FIRST_BASELINE = (TEXT_LINE_HEIGHT - (ASCENT + DESCENT)) / 2 + ASCENT;

/** 文字枠の左上を基準にした、各行のベースラインの位置 */
export function textBaselines(text: string, fontSize: number): { line: string; dy: number }[] {
  return text.split(/\r?\n/).map((line, i) => ({
    line,
    dy: fontSize * (TEXT_FIRST_BASELINE + TEXT_LINE_HEIGHT * i),
  }));
}

export function parseHexColor(hex: string): [number, number, number] {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return [0, 0, 0];
  const n = parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
