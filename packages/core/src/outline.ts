/**
 * しおり（目次）。元ファイルのしおりを、編集中の文書のページに対応づける。
 * 画面の一覧と、保存する PDF のしおりの両方がこの計算を使う。
 */
import type { DocumentState } from "./types";
import { newId } from "./operations";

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
 * 編集したしおり。行き先はページの id で持つので、ページを並べ替えても付いていく。
 * 文書（DocumentState.outline）にあれば、元ファイルのしおりの代わりに使う。
 */
export interface OutlineNode {
  id: string;
  title: string;
  /** 行き先のページ。null なら見出しだけ */
  pageId: string | null;
  children: OutlineNode[];
}

/** 編集したしおり → ページ番号のしおり（消したページを指すものは、子がなければ外す） */
function nodesToItems(state: DocumentState, nodes: readonly OutlineNode[]): OutlineItem[] {
  const index = new Map(state.pages.map((p, i) => [p.id, i]));
  const walk = (list: readonly OutlineNode[]): OutlineItem[] =>
    list.flatMap((n) => {
      const children = walk(n.children);
      const page = n.pageId === null ? null : (index.get(n.pageId) ?? null);
      if (page === null && n.pageId !== null && !children.length) return [];
      return [{ title: n.title, page, children }];
    });
  return walk(nodes);
}

/** 今のしおりを編集できる形にする（まだ編集していなければ、元ファイルのしおりから作る） */
export function editableOutline(state: DocumentState, outlines: Parameters<typeof documentOutline>[1]): OutlineNode[] {
  if (state.outline) return state.outline;
  const walk = (items: readonly OutlineItem[]): OutlineNode[] =>
    items.map((it) => ({ id: newId("b"), title: it.title, pageId: it.page === null ? null : (state.pages[it.page]?.id ?? null), children: walk(it.children) }));
  return walk(documentOutline(state, outlines));
}

/** しおりの中で id のものを探す（親の一覧と位置も） */
export function findOutlineNode(nodes: readonly OutlineNode[], id: string): { node: OutlineNode; parent: OutlineNode | null; list: readonly OutlineNode[]; index: number } | null {
  const walk = (list: readonly OutlineNode[], parent: OutlineNode | null): ReturnType<typeof findOutlineNode> => {
    for (let i = 0; i < list.length; i++) {
      if (list[i].id === id) return { node: list[i], parent, list, index: i };
      const r = walk(list[i].children, list[i]);
      if (r) return r;
    }
    return null;
  };
  return walk(nodes, null);
}

/** 木を作り直しながら、id の親の子の一覧（一番上なら parentId は null）を fn で書き換える */
function mapList(nodes: readonly OutlineNode[], parentId: string | null, fn: (list: OutlineNode[]) => OutlineNode[]): OutlineNode[] {
  if (parentId === null) return fn([...nodes]);
  return nodes.map((n) => (n.id === parentId ? { ...n, children: fn([...n.children]) } : { ...n, children: mapList(n.children, parentId, fn) }));
}

/** しおりを足す。after があればその直後（同じ階層）、なければ一番上の階層の末尾 */
export function addOutlineNode(nodes: readonly OutlineNode[], node: OutlineNode, after?: string | null): OutlineNode[] {
  const at = after ? findOutlineNode(nodes, after) : null;
  if (!at) return [...nodes, node];
  return mapList(nodes, at.parent?.id ?? null, (list) => {
    list.splice(at.index + 1, 0, node);
    return list;
  });
}

export function updateOutlineNode(nodes: readonly OutlineNode[], id: string, patch: Partial<Pick<OutlineNode, "title" | "pageId">>): OutlineNode[] {
  return nodes.map((n) => (n.id === id ? { ...n, ...patch } : { ...n, children: updateOutlineNode(n.children, id, patch) }));
}

/** しおりを消す（子も一緒に） */
export function removeOutlineNode(nodes: readonly OutlineNode[], id: string): OutlineNode[] {
  return nodes.filter((n) => n.id !== id).map((n) => ({ ...n, children: removeOutlineNode(n.children, id) }));
}

/**
 * しおりを動かす。up / down は同じ階層の中で1つずつ、
 * indent は直前のしおりの子の末尾へ、outdent は親の直後へ。動かせなければそのまま
 */
export function moveOutlineNode(nodes: readonly OutlineNode[], id: string, dir: "up" | "down" | "indent" | "outdent"): OutlineNode[] {
  const at = findOutlineNode(nodes, id);
  if (!at) return [...nodes];
  const parentId = at.parent?.id ?? null;
  if (dir === "up" || dir === "down") {
    const to = at.index + (dir === "up" ? -1 : 1);
    if (to < 0 || to >= at.list.length) return [...nodes];
    return mapList(nodes, parentId, (list) => {
      [list[at.index], list[to]] = [list[to], list[at.index]];
      return list;
    });
  }
  if (dir === "indent") {
    if (at.index === 0) return [...nodes];
    const prev = at.list[at.index - 1];
    const removed = removeOutlineNode(nodes, id);
    return mapList(removed, prev.id, (list) => [...list, at.node]);
  }
  if (!at.parent) return [...nodes];
  const parent = at.parent;
  const removed = removeOutlineNode(nodes, id);
  return addOutlineNode(removed, at.node, parent.id);
}

/**
 * 文書のしおり：使っている元ファイルのしおりを、文書に最初に出てくる順につなげる。
 * 元ページが文書に複数あるときは最初のページを指す。消したページを指すしおりは外す。
 */
export function documentOutline(state: DocumentState, outlines: ReadonlyMap<string, readonly OutlineItem[]> | Record<string, readonly OutlineItem[] | undefined>): OutlineItem[] {
  if (state.outline) return nodesToItems(state, state.outline);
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
