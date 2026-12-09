/**
 * ページ範囲の指定（例：「1-3, 5, 8-」）を 0 始まりのページ番号の配列にする。
 * 「8-」は 8 ページ目から最後まで、「-3」は最初から 3 ページ目まで。
 */
export function parsePageRange(input: string, pageCount: number): number[] {
  const text = input.replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0)).replace(/[－〜～ー]/g, "-").replace(/[、，]/g, ",");
  const result = new Set<number>();
  for (const raw of text.split(",")) {
    const part = raw.trim();
    if (!part) continue;
    const m = part.match(/^(\d*)\s*(-?)\s*(\d*)$/);
    if (!m || (!m[1] && !m[3])) throw new RangeError(`「${part}」はページ範囲として読めません`);
    const start = m[1] ? Number(m[1]) : 1;
    const end = m[2] ? (m[3] ? Number(m[3]) : pageCount) : start;
    if (start < 1 || end > pageCount || start > end) {
      throw new RangeError(`「${part}」は 1〜${pageCount} の範囲外です`);
    }
    for (let i = start; i <= end; i++) result.add(i - 1);
  }
  return [...result].sort((a, b) => a - b);
}

/** 0 始まりのページ番号の配列を「1-3, 5」の形にする */
export function formatPageRange(indices: number[]): string {
  const sorted = [...new Set(indices)].sort((a, b) => a - b);
  const parts: string[] = [];
  for (let i = 0; i < sorted.length; ) {
    let j = i;
    while (j + 1 < sorted.length && sorted[j + 1] === sorted[j] + 1) j++;
    parts.push(i === j ? `${sorted[i] + 1}` : `${sorted[i] + 1}-${sorted[j] + 1}`);
    i = j + 1;
  }
  return parts.join(", ");
}

export type SplitSpec = { mode: "every"; n: number } | { mode: "at"; at: string };

/**
 * 分割したときのページの組（0 始まり）。
 * every: n ページずつ。at: 指定したページの前で区切る（例「3, 7」→ 1-2 / 3-6 / 7-最後）。
 * 読めない指定は RangeError。
 */
export function splitParts(pageCount: number, spec: SplitSpec): number[][] {
  if (pageCount < 1) return [];
  let starts: number[];
  if (spec.mode === "every") {
    if (!Number.isInteger(spec.n) || spec.n < 1) throw new RangeError("ページ数は 1 以上の整数にしてください");
    starts = [];
    for (let i = 0; i < pageCount; i += spec.n) starts.push(i);
  } else {
    const at = parsePageRange(spec.at, pageCount).filter((i) => i > 0);
    if (!at.length) throw new RangeError("区切るページを 2 ページ目以降で指定してください");
    starts = [0, ...at];
  }
  return starts.map((s, k) => Array.from({ length: (starts[k + 1] ?? pageCount) - s }, (_, i) => s + i));
}
