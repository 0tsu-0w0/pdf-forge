/**
 * 画面の状態。文書そのもの（DocumentState）は取り消し可能な履歴で持ち、
 * 選択・表示倍率などの画面の状態は履歴の外に置く。
 */
import { create } from "zustand";
import {
  amend as amendHistory,
  discard as discardHistory,
  canRedo,
  canUndo,
  commit as commitHistory,
  createHistory,
  EMPTY_DOCUMENT,
  redo as redoHistory,
  undo as undoHistory,
  type DocumentState,
  type History,
  type ImageInfo,
  type SourceInfo,
} from "@pdf-forge/core";
import type { SaveTarget } from "../platform";

export type Tool = "select" | "text";

export type Dialog =
  | { kind: "resize" }
  | { kind: "blank" }
  | { kind: "password"; fileName: string; retry: boolean; resolve: (pw: string | null) => void }
  | { kind: "confirm"; title: string; message: string; okLabel: string; resolve: (ok: boolean) => void };

export interface Toast {
  id: number;
  kind: "info" | "error";
  text: string;
}

export interface OverlayRef {
  pageId: string;
  overlayId: string;
}

export interface EditorState {
  history: History;
  sources: Record<string, SourceInfo>;
  images: Record<string, ImageInfo>;

  /** 選択中のページ（文書順とは限らない） */
  selection: string[];
  /** Shift で範囲選択するときの起点 */
  anchor: string | null;
  /** 表示中（直近に操作した）ページ */
  activePageId: string | null;
  selectedOverlay: OverlayRef | null;
  editingOverlay: OverlayRef | null;
  tool: Tool;
  /** 表示倍率（1 = 100%） */
  zoom: number;

  fileName: string;
  saveTarget: SaveTarget | null;
  /** 最後に保存（または開いた）時点の文書。現在と違えば未保存 */
  savedState: DocumentState | null;

  busy: string | null;
  toasts: Toast[];
  dialog: Dialog | null;
  /** 画面のどこかから特定ページへスクロールさせる合図 */
  scrollRequest: { pageId: string; seq: number } | null;
  /** 文書を開き直すたびに増える（開いた直後の表示調整に使う） */
  session: number;
}

export const useEditor = create<EditorState>(() => ({
  history: createHistory(EMPTY_DOCUMENT),
  sources: {},
  images: {},
  selection: [],
  anchor: null,
  activePageId: null,
  selectedOverlay: null,
  editingOverlay: null,
  tool: "select",
  zoom: 1,
  fileName: "",
  saveTarget: null,
  savedState: EMPTY_DOCUMENT,
  busy: null,
  toasts: [],
  dialog: null,
  scrollRequest: null,
  session: 0,
}));

export const getDoc = () => useEditor.getState().history.present;
export const useDoc = () => useEditor((s) => s.history.present);
export const useIsDirty = () => useEditor((s) => s.history.present !== s.savedState && s.history.present.pages.length > 0);
export const useCanUndo = () => useEditor((s) => canUndo(s.history));
export const useCanRedo = () => useEditor((s) => canRedo(s.history));

/** 選択などを今の文書に合わせて整える（消えたページを外す） */
function reconcile(s: EditorState, doc: DocumentState): Partial<EditorState> {
  const ids = new Set(doc.pages.map((p) => p.id));
  const selection = s.selection.filter((id) => ids.has(id));
  const activePageId = s.activePageId && ids.has(s.activePageId) ? s.activePageId : (selection[0] ?? doc.pages[0]?.id ?? null);
  const page = s.selectedOverlay && doc.pages.find((p) => p.id === s.selectedOverlay!.pageId);
  const overlayAlive = page && page.overlays.some((o) => o.id === s.selectedOverlay!.overlayId);
  return {
    selection,
    activePageId,
    anchor: s.anchor && ids.has(s.anchor) ? s.anchor : null,
    selectedOverlay: overlayAlive ? s.selectedOverlay : null,
    editingOverlay: overlayAlive ? s.editingOverlay : null,
  };
}

/** 文書を変更して履歴に積む */
export function commit(fn: (doc: DocumentState) => DocumentState, extra?: Partial<EditorState>) {
  useEditor.setState((s) => {
    const next = fn(s.history.present);
    if (next === s.history.present) return {};
    const merged = { ...s, ...extra };
    return { history: commitHistory(s.history, next), ...extra, ...reconcile(merged, next) };
  });
}

/** 文書を変更するが、履歴は増やさず直前の変更に含める */
export function amend(fn: (doc: DocumentState) => DocumentState) {
  useEditor.setState((s) => {
    const next = fn(s.history.present);
    if (next === s.history.present) return {};
    return { history: amendHistory(s.history, next), ...reconcile(s, next) };
  });
}

/** 直前の変更を取り消し、やり直しの対象にも残さない */
export function discardLast() {
  useEditor.setState((s) => {
    const history = discardHistory(s.history);
    return { history, ...reconcile(s, history.present) };
  });
}

export function undo() {
  useEditor.setState((s) => {
    const history = undoHistory(s.history);
    return { history, ...reconcile(s, history.present), editingOverlay: null };
  });
}

export function redo() {
  useEditor.setState((s) => {
    const history = redoHistory(s.history);
    return { history, ...reconcile(s, history.present), editingOverlay: null };
  });
}

let toastSeq = 0;
export function toast(text: string, kind: Toast["kind"] = "info") {
  const id = ++toastSeq;
  useEditor.setState((s) => ({ toasts: [...s.toasts, { id, kind, text }] }));
  setTimeout(() => useEditor.setState((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })), kind === "error" ? 8000 : 4000);
}

export function dismissToast(id: number) {
  useEditor.setState((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) }));
}

/** 時間のかかる処理の間「処理中」を出す。失敗したらエラーを表示 */
export async function withBusy<T>(message: string, fn: () => Promise<T>): Promise<T | undefined> {
  useEditor.setState({ busy: message });
  try {
    return await fn();
  } catch (e) {
    console.error(e);
    toast((e as Error).message || String(e), "error");
    return undefined;
  } finally {
    useEditor.setState({ busy: null });
  }
}

export function requestScroll(pageId: string) {
  useEditor.setState((s) => ({ scrollRequest: { pageId, seq: (s.scrollRequest?.seq ?? 0) + 1 } }));
}

export function askPassword(fileName: string, retry: boolean): Promise<string | null> {
  return new Promise((resolve) =>
    useEditor.setState({
      dialog: {
        kind: "password",
        fileName,
        retry,
        resolve: (pw) => {
          useEditor.setState({ dialog: null });
          resolve(pw);
        },
      },
    }),
  );
}

export function confirmDialog(title: string, message: string, okLabel = "OK"): Promise<boolean> {
  return new Promise((resolve) =>
    useEditor.setState({
      dialog: {
        kind: "confirm",
        title,
        message,
        okLabel,
        resolve: (ok) => {
          useEditor.setState({ dialog: null });
          resolve(ok);
        },
      },
    }),
  );
}
