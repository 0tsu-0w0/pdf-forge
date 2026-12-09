/**
 * 文字列の検索（V-04）。
 *
 * 元ファイルのページは Worker で探し、結果は「元ページの表示座標」で持つ。
 * 画面に出すときに contentToDisplay で今の配置（回転・切り抜き・サイズ変更）に直すので、
 * 検索したあとにページを回したり並べ替えたりしても、ハイライトの位置は合ったまま。
 * 書き込んだテキストも探す（枠全体をハイライト）。
 */
import { create } from "zustand";
import { contentToDisplay, type DocumentState, type PageRef } from "@pdf-forge/core";
import type { TextRect } from "@pdf-forge/engine";
import { pdf } from "../lib/pdf-client";
import { getDoc, requestScroll, useEditor } from "./store";

/** 表示中のページの座標（左上原点、pt） */
export interface HitRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface HitRef {
  pageId: string;
  /** ページ内で何番目か */
  n: number;
}

interface SearchState {
  open: boolean;
  query: string;
  matchCase: boolean;
  /** 探した語（入力中の query とは別） */
  searched: string;
  /** 元ページ（"sourceId:index"）ごとの結果 */
  results: Map<string, TextRect[][]>;
  running: boolean;
  done: number;
  total: number;
  current: HitRef | null;
}

export const useSearch = create<SearchState>(() => ({
  open: false,
  query: "",
  matchCase: false,
  searched: "",
  results: new Map(),
  running: false,
  done: 0,
  total: 0,
  current: null,
}));

const keyOf = (p: PageRef) => (p.content.kind === "pdf" ? `${p.content.sourceId}:${p.content.index}` : null);

function rectOf(page: PageRef, r: TextRect): HitRect {
  const pts = [
    contentToDisplay(page, r.left, r.top),
    contentToDisplay(page, r.right, r.bottom),
    contentToDisplay(page, r.left, r.bottom),
    contentToDisplay(page, r.right, r.top),
  ];
  const xs = pts.map((p) => p[0]);
  const ys = pts.map((p) => p[1]);
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  return { x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y };
}

const cache = new WeakMap<PageRef, { results: Map<string, TextRect[][]>; searched: string; matchCase: boolean; hits: HitRect[][] }>();

/** ページの中の見つかった箇所（箇所ごとの矩形） */
export function pageHits(page: PageRef, s: Pick<SearchState, "results" | "searched" | "matchCase"> = useSearch.getState()): HitRect[][] {
  if (!s.searched) return [];
  const c = cache.get(page);
  if (c && c.results === s.results && c.searched === s.searched && c.matchCase === s.matchCase) return c.hits;
  const hits: HitRect[][] = [];
  const key = keyOf(page);
  for (const hit of (key && s.results.get(key)) || []) hits.push(hit.map((r) => rectOf(page, r)));
  const norm = (t: string) => (s.matchCase ? t : t.toLowerCase());
  const q = norm(s.searched);
  for (const o of page.overlays) {
    if (o.type !== "text") continue;
    const text = norm(o.text);
    for (let i = text.indexOf(q); i >= 0; i = text.indexOf(q, i + q.length)) {
      hits.push([{ x: o.x, y: o.y, width: o.width, height: o.height }]);
    }
  }
  cache.set(page, { results: s.results, searched: s.searched, matchCase: s.matchCase, hits });
  return hits;
}

/** 文書全体の見つかった箇所（文書の順） */
export function allHits(doc: DocumentState = getDoc()): HitRef[] {
  const s = useSearch.getState();
  return doc.pages.flatMap((p) => pageHits(p, s).map((_, n) => ({ pageId: p.id, n })));
}

let generation = 0;
const CHUNK = 25;

export async function runSearch() {
  const { query, matchCase } = useSearch.getState();
  const gen = ++generation;
  const q = query.trim();
  if (!q) return clearSearch(false);
  const doc = getDoc();
  // まだ探していない元ページを、今見ているページから順に
  const active = Math.max(0, doc.pages.findIndex((p) => p.id === useEditor.getState().activePageId));
  const ordered = [...doc.pages.slice(active), ...doc.pages.slice(0, active)];
  const items: { sourceId: string; index: number }[] = [];
  const seen = new Set<string>();
  for (const p of ordered) {
    const key = keyOf(p);
    if (!key || seen.has(key) || p.content.kind !== "pdf") continue;
    seen.add(key);
    items.push({ sourceId: p.content.sourceId, index: p.content.index });
  }
  const results = new Map<string, TextRect[][]>();
  useSearch.setState({ searched: q, results, running: true, done: 0, total: items.length, current: null });
  // 書き込んだテキストだけで見つかる場合もある
  goToFirst();
  for (let i = 0; i < items.length; i += CHUNK) {
    const chunk = items.slice(i, i + CHUNK);
    const found = await pdf.search(chunk, q, matchCase);
    if (gen !== generation) return;
    const next = new Map(useSearch.getState().results);
    chunk.forEach((it, k) => found[k].length && next.set(`${it.sourceId}:${it.index}`, found[k]));
    useSearch.setState({ results: next, done: Math.min(items.length, i + CHUNK) });
    if (!useSearch.getState().current) goToFirst();
  }
  useSearch.setState({ running: false });
}

/** 今見ているページ以降で最初に見つかった箇所へ */
function goToFirst() {
  const doc = getDoc();
  const hits = allHits(doc);
  if (!hits.length) return;
  const active = Math.max(0, doc.pages.findIndex((p) => p.id === useEditor.getState().activePageId));
  const order = new Map(doc.pages.map((p, i) => [p.id, i]));
  const hit = hits.find((h) => order.get(h.pageId)! >= active) ?? hits[0];
  select(hit);
}

function select(hit: HitRef) {
  useSearch.setState({ current: hit });
  requestScroll(hit.pageId);
}

export function stepHit(dir: 1 | -1) {
  const hits = allHits();
  if (!hits.length) return;
  const cur = useSearch.getState().current;
  const i = cur ? hits.findIndex((h) => h.pageId === cur.pageId && h.n === cur.n) : -1;
  select(hits[i < 0 ? (dir > 0 ? 0 : hits.length - 1) : (i + dir + hits.length) % hits.length]);
}

export function openSearch() {
  useSearch.setState({ open: true });
  requestAnimationFrame(() => {
    const input = document.querySelector<HTMLInputElement>("[data-testid=search-input]");
    input?.focus();
    input?.select();
  });
}

export function clearSearch(close = true) {
  generation++;
  useSearch.setState({ searched: "", results: new Map(), running: false, done: 0, total: 0, current: null, ...(close && { open: false }) });
}
