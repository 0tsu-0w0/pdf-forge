/**
 * しおり（目次）。元ファイルのしおりを、編集中の文書のページに対応づける。
 * 画面の一覧と、保存する PDF のしおりの両方がこの計算を使う。
 */
import type { DocumentState } from "./types";

export interface OutlineItem {
  title: string;
  /** ページ番号（0始まり）。行き先がなければ null */
  page: number | null;
  children: OutlineItem[];
}

/**
 * しおりのページ番号を map で付け替える。行き先がなくなり、子も残らないものは外す
 * （行き先がなくても子が残れば、見出しとして残す）。
 */
export function remapOutline(items: readonly OutlineItem[], map: (page: number) => number | null): OutlineItem[] {
  const out: OutlineItem[] = [];
  for (const it of items) {
    const children = remapOutline(it.children, map);
    const page = it.page === null ? null : map(it.page);
    if (page === null && !children.length) continue;
    out.push({ title: it.title, page, children });
  }
  return out;
}

/**
 * 文書のしおり：使っている元ファイルのしおりを、文書に最初に出てくる順につなげる。
 * 元ページが文書に複数あるときは最初のページを指す。消したページを指すしおりは外す。
 */
export function documentOutline(state: DocumentState, outlines: ReadonlyMap<string, readonly OutlineItem[]> | Record<string, readonly OutlineItem[] | undefined>): OutlineItem[] {
  const get = (id: string) => (outlines instanceof Map ? outlines.get(id) : (outlines as Record<string, readonly OutlineItem[] | undefined>)[id]);
  const first = new Map<string, number>();
  const order: string[] = [];
  state.pages.forEach((p, i) => {
    if (p.content.kind !== "pdf") return;
    const key = `${p.content.sourceId}:${p.content.index}`;
    if (!first.has(key)) first.set(key, i);
    if (!order.includes(p.content.sourceId)) order.push(p.content.sourceId);
  });
  return order.flatMap((id) => remapOutline(get(id) ?? [], (page) => first.get(`${id}:${page}`) ?? null));
}

/** 一番上の階層のしおりの位置で区切ったときの、新しいファイルの最初のページ（0始まり、昇順・重複なし、0 は除く） */
export function outlineSplitStarts(outline: readonly OutlineItem[]): number[] {
  const starts = new Set<number>();
  for (const it of outline) {
    const p = it.page ?? firstPage(it.children);
    if (p !== null && p > 0) starts.add(p);
  }
  return [...starts].sort((a, b) => a - b);
}

function firstPage(items: readonly OutlineItem[]): number | null {
  for (const it of items) {
    const p = it.page ?? firstPage(it.children);
    if (p !== null) return p;
  }
  return null;
}
