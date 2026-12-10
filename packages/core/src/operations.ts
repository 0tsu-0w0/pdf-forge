/**
 * 文書の編集操作。すべて純粋関数で、新しい DocumentState を返す（元の state は変更しない）。
 */
import { decorationImages } from "./decorations";
import {
  addRotation,
  contentToDisplay,
  displayToContent,
  mapPointBetweenGeometries,
  pageGeometry,
  rotateMargins,
  rotatePoint,
  ZERO_MARGINS,
} from "./geometry";
import type { Decorations } from "./decorations";
import type {
  Align,
  AlignValue,
  DocumentState,
  ImageOverlay,
  Margins,
  Overlay,
  PageRef,
  ResizeSpec,
  Rotation,
  Size,
  SourceInfo,
  TextOverlay,
} from "./types";

let counter = 0;
/** 文書内で一意な id */
export function newId(prefix = "p"): string {
  counter += 1;
  return `${prefix}${Date.now().toString(36)}${counter.toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

export const EMPTY_DOCUMENT: DocumentState = { pages: [] };

export function pagesFromSource(source: SourceInfo, indices?: number[]): PageRef[] {
  const list = indices ?? source.pages.map((_, i) => i);
  return list.map((index) => ({
    id: newId(),
    content: { kind: "pdf", sourceId: source.id, index, size: source.pages[index].size },
    rotation: 0,
    resize: null,
    overlays: [],
  }));
}

export function blankPage(size: Size): PageRef {
  return { id: newId(), content: { kind: "blank", size: { ...size } }, rotation: 0, resize: null, overlays: [] };
}

/** 画像を1枚載せたページ（画像の挿入・画像→PDF 用）。画像は余白を残して中央に収める */
export function imagePage(
  imageId: string,
  imageSize: Size,
  paper: Size,
  margin = 0,
): PageRef {
  const page = blankPage(paper);
  const availW = paper.width - margin * 2;
  const availH = paper.height - margin * 2;
  const s = Math.min(availW / imageSize.width, availH / imageSize.height);
  const w = imageSize.width * s;
  const h = imageSize.height * s;
  page.overlays.push({
    id: newId("o"),
    type: "image",
    imageId,
    x: (paper.width - w) / 2,
    y: (paper.height - h) / 2,
    width: w,
    height: h,
  });
  return page;
}

export function insertPages(state: DocumentState, at: number, pages: PageRef[]): DocumentState {
  const i = Math.max(0, Math.min(at, state.pages.length));
  return { ...state, pages: [...state.pages.slice(0, i), ...pages, ...state.pages.slice(i)] };
}

/** ids のページを newPages で置き換える（最初の対象ページの位置に入れる）。対象がなければそのまま */
export function replacePages(state: DocumentState, ids: Iterable<string>, newPages: PageRef[]): DocumentState {
  const set = new Set(ids);
  const first = state.pages.findIndex((p) => set.has(p.id));
  if (first < 0) return state;
  const kept = state.pages.filter((p) => !set.has(p.id));
  const at = state.pages.slice(0, first).filter((p) => !set.has(p.id)).length;
  return { ...state, pages: [...kept.slice(0, at), ...newPages, ...kept.slice(at)] };
}

export function deletePages(state: DocumentState, ids: Iterable<string>): DocumentState {
  const set = new Set(ids);
  return { ...state, pages: state.pages.filter((p) => !set.has(p.id)) };
}

/**
 * ページを移動する。`beforeId` のページの直前へ（null なら末尾へ）まとめて移す。
 * 移動するページどうしの順番は保つ。
 */
export function movePages(state: DocumentState, ids: Iterable<string>, beforeId: string | null): DocumentState {
  const set = new Set(ids);
  if (beforeId && set.has(beforeId)) return state;
  const moving = state.pages.filter((p) => set.has(p.id));
  const rest = state.pages.filter((p) => !set.has(p.id));
  const at = beforeId === null ? rest.length : rest.findIndex((p) => p.id === beforeId);
  if (at < 0) return state;
  return { ...state, pages: [...rest.slice(0, at), ...moving, ...rest.slice(at)] };
}

function mapPages(state: DocumentState, ids: Iterable<string>, fn: (p: PageRef) => PageRef): DocumentState {
  const set = new Set(ids);
  return { ...state, pages: state.pages.map((p) => (set.has(p.id) ? fn(p) : p)) };
}

/** 回転。追加したテキスト・画像は、ページと一緒に位置だけ回す（向きは正立のまま） */
export function rotatePages(state: DocumentState, ids: Iterable<string>, delta: 90 | 180 | 270): DocumentState {
  return mapPages(state, ids, (p) => {
    const before = pageGeometry(p);
    const next: PageRef = { ...p, rotation: addRotation(p.rotation, delta) };
    if (p.resize) {
      // サイズ変更済みのページは用紙ごと回す
      const swap = delta !== 180;
      next.resize = {
        ...p.resize,
        width: swap ? p.resize.height : p.resize.width,
        height: swap ? p.resize.width : p.resize.height,
        margins: rotateMargins(p.resize.margins, delta),
        ...(p.resize.align && { align: rotateAlign(p.resize.align, delta) }),
      };
    }
    next.overlays = p.overlays.map((o) => {
      const [cx, cy] = rotatePoint(o.x + o.width / 2, o.y + o.height / 2, delta, before.size.width, before.size.height);
      return { ...o, x: cx - o.width / 2, y: cy - o.height / 2 };
    });
    return next;
  });
}

/** 寄せ方も用紙と一緒に回す（例：右回転で「左上」は「右上」になる） */
function rotateAlign(a: Align, delta: Rotation): Align {
  const flip = (v: AlignValue) => (1 - v) as AlignValue;
  switch (delta) {
    case 90:
      return { x: flip(a.y), y: a.x };
    case 180:
      return { x: flip(a.x), y: flip(a.y) };
    case 270:
      return { x: a.y, y: flip(a.x) };
    default:
      return a;
  }
}

/** ページ全体への付加（ページ番号・ヘッダー／フッター・透かし）を変える。undefined で外す */
/**
 * 切り抜きを設定する（null で外す）。crop は元ページの向きの量。
 * 書き込みは中身の同じ場所に残るように動かす（サイズ変更済みのページでは配置が変わるため）。
 */
export function cropPages(state: DocumentState, ids: Iterable<string>, crop: Margins | null): DocumentState {
  return mapPages(state, ids, (p) => {
    const c = crop && clampCrop(crop, p.content.size);
    const next: PageRef = { ...p, crop: c && (c.top || c.right || c.bottom || c.left) ? c : null };
    next.overlays = p.overlays.map((o) => {
      const [u, v] = displayToContent(p, o.x + o.width / 2, o.y + o.height / 2);
      const [cx, cy] = contentToDisplay(next, u, v);
      return { ...o, x: cx - o.width / 2, y: cy - o.height / 2 };
    });
    return next;
  });
}

/** 削りすぎ（残りが 1pt 未満）にならないようにする */
function clampCrop(c: Margins, size: Size): Margins {
  const fit = (a: number, b: number, total: number): [number, number] => {
    a = Math.max(0, a);
    b = Math.max(0, b);
    const over = a + b - (total - 1);
    if (over <= 0) return [a, b];
    const k = (total - 1) / (a + b);
    return [a * k, b * k];
  };
  const [left, right] = fit(c.left, c.right, size.width);
  const [top, bottom] = fit(c.top, c.bottom, size.height);
  return { top, right, bottom, left };
}

export function setDecoration<K extends keyof Decorations>(state: DocumentState, key: K, spec: Decorations[K] | undefined): DocumentState {
  const decorations = { ...state.decorations };
  if (spec === undefined) delete decorations[key];
  else decorations[key] = spec;
  return { ...state, decorations };
}

/** 複製。それぞれのページの直後に入れる */
export function duplicatePages(state: DocumentState, ids: Iterable<string>): { state: DocumentState; newIds: string[] } {
  const set = new Set(ids);
  const newIds: string[] = [];
  const pages: PageRef[] = [];
  for (const p of state.pages) {
    pages.push(p);
    if (set.has(p.id)) {
      const copy: PageRef = {
        ...structuredClone(p),
        id: newId(),
      };
      copy.overlays = copy.overlays.map((o) => ({ ...o, id: newId("o") }));
      if (copy.annotations) copy.annotations = copy.annotations.map((a) => ({ ...a, id: newId("a") }));
      newIds.push(copy.id);
      pages.push(copy);
    }
  }
  return { state: { ...state, pages }, newIds };
}

/** ページサイズ変更（spec が null なら元のサイズに戻す）。追加したテキスト・画像は中身に合わせて動かす */
export function resizePages(state: DocumentState, ids: Iterable<string>, spec: ResizeSpec | null): DocumentState {
  return mapPages(state, ids, (p) => {
    const before = pageGeometry(p);
    const next: PageRef = { ...p, resize: spec ? { ...spec, margins: { ...ZERO_MARGINS, ...spec.margins } } : null };
    const after = pageGeometry(next);
    const ratio = Math.sqrt((after.scaleX * after.scaleY) / (before.scaleX * before.scaleY));
    next.overlays = p.overlays.map((o) => {
      const [cx, cy] = mapPointBetweenGeometries(o.x + o.width / 2, o.y + o.height / 2, before, after);
      const w = o.width * ratio;
      const h = o.height * ratio;
      const moved = { ...o, x: cx - w / 2, y: cy - h / 2, width: w, height: h };
      if (moved.type === "text") moved.fontSize = Math.max(1, moved.fontSize * ratio);
      return moved;
    });
    return next;
  });
}

export function addOverlay(state: DocumentState, pageId: string, overlay: Overlay): DocumentState {
  return mapPages(state, [pageId], (p) => ({ ...p, overlays: [...p.overlays, overlay] }));
}

export function updateOverlay(
  state: DocumentState,
  pageId: string,
  overlayId: string,
  patch: Partial<Omit<TextOverlay, "id" | "type">> | Partial<Omit<ImageOverlay, "id" | "type">>,
): DocumentState {
  return mapPages(state, [pageId], (p) => ({
    ...p,
    overlays: p.overlays.map((o) => (o.id === overlayId ? ({ ...o, ...patch } as Overlay) : o)),
  }));
}

export function removeOverlay(state: DocumentState, pageId: string, overlayId: string): DocumentState {
  return mapPages(state, [pageId], (p) => ({ ...p, overlays: p.overlays.filter((o) => o.id !== overlayId) }));
}

/** 指定したページだけの文書（抽出用） */
export function pickPages(state: DocumentState, ids: Iterable<string>): DocumentState {
  const set = new Set(ids);
  return { ...state, pages: state.pages.filter((p) => set.has(p.id)) };
}

/** 文書が参照している元ファイル・画像の id */
export function referencedResources(state: DocumentState): { sources: Set<string>; images: Set<string> } {
  const sources = new Set<string>();
  const images = new Set<string>();
  for (const p of state.pages) {
    if (p.content.kind === "pdf") sources.add(p.content.sourceId);
    for (const o of p.overlays) if (o.type === "image") images.add(o.imageId);
    for (const a of p.annotations ?? []) if (a.type === "stamp" && a.imageId) images.add(a.imageId);
  }
  for (const id of decorationImages(state)) images.add(id);
  return { sources, images };
}
