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
  formatDate,
  type DecorationContext,
  redo as redoHistory,
  undo as undoHistory,
  type DocumentState,
  type History,
  type ImageInfo,
  type SourceInfo,
  type StampShape,
  type PaperName,
} from "@pdf-forge/core";
import type { SaveTarget } from "../platform";

/** 注釈を描く道具 */
export type AnnotTool = "highlight" | "underline" | "strikeout" | "rect" | "ellipse" | "line" | "arrow" | "ink" | "note" | "stamp";
/** 入力欄を置く道具 */
export type FieldTool = "field-text" | "field-multiline" | "field-checkbox" | "field-combobox" | "field-listbox";
export type Tool = "select" | "text" | "redact" | "edit-text" | AnnotTool | FieldTool;
export const isFieldTool = (t: Tool): t is FieldTool => t.startsWith("field-");
export const isAnnotTool = (t: Tool): t is AnnotTool => t !== "select" && t !== "text" && t !== "redact" && t !== "edit-text" && !isFieldTool(t);

/** 置くスタンプ（文字、または画像） */
export type StampChoice = { label: string; sub?: string; color: string; shape: StampShape } | { imageId: string; name: string; aspect: number };

/** 本文の並べ方：連続・単ページ・見開き・見開き（表紙は1ページ） */
export type ViewMode = "continuous" | "single" | "spread" | "spread-cover";

const VIEW_KEY = "pdf-forge.view";
function loadView(): { viewMode: ViewMode; dark: boolean } {
  try {
    const v = JSON.parse(localStorage.getItem(VIEW_KEY) ?? "{}");
    const modes: ViewMode[] = ["continuous", "single", "spread", "spread-cover"];
    return { viewMode: modes.includes(v.viewMode) ? v.viewMode : "continuous", dark: v.dark === true };
  } catch {
    return { viewMode: "continuous", dark: false };
  }
}

/** 表示モードを変えて覚える */
export function setViewOptions(patch: Partial<{ viewMode: ViewMode; dark: boolean }>) {
  useEditor.setState(patch);
  const { viewMode, dark } = useEditor.getState();
  try {
    localStorage.setItem(VIEW_KEY, JSON.stringify({ viewMode, dark }));
  } catch {
    // 覚えられなくても表示は変わる
  }
}

export interface FieldRef {
  pageId: string;
  id: string;
}

export interface AnnotationRef {
  pageId: string;
  id: string;
}

export type Dialog =
  | { kind: "resize" }
  | { kind: "blank" }
  | { kind: "pageNumbers" }
  | { kind: "headerFooter" }
  | { kind: "watermark" }
  | { kind: "docProps" }
  | { kind: "exportImages" }
  | { kind: "split" }
  | { kind: "crop" }
  | { kind: "signature" }
  | { kind: "compress" }
  | { kind: "background" }
  | { kind: "blankPages" }
  | { kind: "stamp" }
  | { kind: "redactSearch" }
  | { kind: "sanitize" }
  | { kind: "ocr" }
  | { kind: "certSign" }
  | { kind: "verifySignatures" }
  | { kind: "password"; fileName: string; retry: boolean; resolve: (pw: string | null) => void }
  | { kind: "imageLayout"; count: number; resolve: (layout: ImageLayout | null) => void }
  | { kind: "confirm"; title: string; message: string; okLabel: string; resolve: (ok: boolean) => void }
  | ({ kind: "files"; resolve: (r: FilesResult | null) => void } & FilesRequest);

/** 開く・挿入するファイルの一覧（順番・ページ範囲・挿入位置を選んでもらう） */
export interface FileItem {
  key: string;
  name: string;
  kind: "pdf" | "image";
  pageCount: number;
}
export interface FilesRequest {
  mode: "open" | "insert" | "replace";
  /** 置き換えのとき：置き換えるページの数と、その番号（表示用、例「3-4」） */
  replace?: { count: number; label: string };
  /** ページ範囲の初期値（ファイルが1つのとき） */
  defaultRange?: string;
  items: FileItem[];
  /** 挿入のとき：今の文書のページ数と、既定の挿入位置（0始まり、この位置の前に入る） */
  docPages: number;
  defaultAt: number;
}
export interface FilesResult {
  /** 使うファイル（順番どおり）。pages は 0始まりのページ番号、null なら全ページ */
  items: { key: string; pages: number[] | null }[];
  at: number;
}

export interface Toast {
  id: number;
  kind: "info" | "error";
  text: string;
}

/** 時間のかかる処理の表示 */
export interface Busy {
  message: string;
  /** 0〜1。分からなければ null（くるくる回る表示） */
  progress: number | null;
  /** 中止できる処理なら中止の関数 */
  cancel: (() => void) | null;
}

/** 時間のかかる処理に渡す道具 */
export interface BusyTask {
  signal: AbortSignal;
  /** 進み具合を知らせる */
  progress(done: number, total: number): void;
  /** 表示する文言を変える */
  message(text: string): void;
  /** 中止されていたら止める */
  check(): void;
  /** ここから先は中止できない（「中止」ボタンを消す） */
  lock(): void;
}

export class CancelledError extends Error {
  override name = "AbortError";
  constructor() {
    super("中止しました");
  }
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
  selectedAnnotation: AnnotationRef | null;
  /** 本文を編集中のコメント */
  editingNote: AnnotationRef | null;
  /** 選択中の作った入力欄 */
  selectedField: FieldRef | null;
  /** スタンプの道具で置くもの */
  stamp: StampChoice | null;
  /** 左の一覧のタブ */
  sidebarTab: "pages" | "outline" | "annotations";
  tool: Tool;
  /** 表示倍率（1 = 100%） */
  zoom: number;
  viewMode: ViewMode;
  /** ダークモード（画面とページの色を反転して表示する。保存する PDF は変わらない） */
  dark: boolean;

  fileName: string;
  saveTarget: SaveTarget | null;
  /** 保存ダイアログで最初に開くフォルダー（Office 文書から変換して開いたときは元の文書のフォルダー） */
  saveDir: string | null;
  /** 最後に保存（または開いた）時点の文書。現在と違えば未保存 */
  savedState: DocumentState | null;

  busy: Busy | null;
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
  selectedAnnotation: null,
  editingNote: null,
  selectedField: null,
  stamp: null,
  sidebarTab: "pages",
  tool: "select",
  zoom: 1,
  ...loadView(),
  fileName: "",
  saveTarget: null,
  saveDir: null,
  savedState: EMPTY_DOCUMENT,
  busy: null,
  toasts: [],
  dialog: null,
  scrollRequest: null,
  session: 0,
}));

export const getDoc = () => useEditor.getState().history.present;

/** ページ番号・ヘッダーの {date} {file}（画面のプレビューと書き出しで同じ値を使う） */
export function decorationContext(fileName = useEditor.getState().fileName): DecorationContext {
  return { date: formatDate(new Date()), fileName };
}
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
  const annPage = s.selectedAnnotation && doc.pages.find((p) => p.id === s.selectedAnnotation!.pageId);
  const annAlive = !!annPage?.annotations?.some((a) => a.id === s.selectedAnnotation!.id && !a.flattened);
  const fieldPage = s.selectedField && doc.pages.find((p) => p.id === s.selectedField!.pageId);
  const fieldAlive = !!fieldPage?.fields?.some((f) => f.id === s.selectedField!.id);
  const notePage = s.editingNote && doc.pages.find((p) => p.id === s.editingNote!.pageId);
  const noteAlive = !!notePage?.annotations?.some((a) => a.id === s.editingNote!.id && !a.flattened);
  return {
    selection,
    activePageId,
    selectedAnnotation: annAlive ? s.selectedAnnotation : null,
    editingNote: noteAlive ? s.editingNote : null,
    selectedField: fieldAlive ? s.selectedField : null,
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

/**
 * 時間のかかる処理の間「処理中」を出す。失敗したらエラーを表示する。
 * cancellable なら「中止」ボタンを出し、押されたら task.signal に伝える（処理側で task.check() などで止める）。
 */
export async function withBusy<T>(
  message: string,
  fn: (task: BusyTask) => Promise<T>,
  { cancellable = false }: { cancellable?: boolean } = {},
): Promise<T | undefined> {
  const ac = new AbortController();
  const patch = (p: Partial<Busy>) => useEditor.setState((s) => (s.busy ? { busy: { ...s.busy, ...p } } : {}));
  useEditor.setState({ busy: { message, progress: null, cancel: cancellable ? () => ac.abort() : null } });
  const task: BusyTask = {
    signal: ac.signal,
    progress: (done, total) => patch({ progress: total > 0 ? Math.min(1, done / total) : null }),
    message: (text) => patch({ message: text }),
    lock: () => patch({ cancel: null, progress: null }),
    check: () => {
      if (ac.signal.aborted) throw new CancelledError();
    },
  };
  try {
    return await fn(task);
  } catch (e) {
    if (ac.signal.aborted) {
      toast("中止しました");
      return undefined;
    }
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

/** 画像から PDF を作るときの用紙（C-01） */
export interface ImageLayout {
  /** 用紙サイズ。image は画像と同じ大きさ（96dpi として）に余白を足した大きさ */
  paper: PaperName | "image";
  /** auto は画像ごとに、横長なら横・縦長なら縦 */
  orientation: "auto" | "portrait" | "landscape";
  /** 上下左右の余白（mm） */
  marginMm: number;
}

export function askImageLayout(count: number): Promise<ImageLayout | null> {
  return new Promise((resolve) =>
    useEditor.setState({
      dialog: {
        kind: "imageLayout",
        count,
        resolve: (layout) => {
          useEditor.setState({ dialog: null });
          resolve(layout);
        },
      },
    }),
  );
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

export function askFiles(req: FilesRequest): Promise<FilesResult | null> {
  return new Promise((resolve) =>
    useEditor.setState({
      dialog: {
        kind: "files",
        ...req,
        resolve: (r) => {
          useEditor.setState({ dialog: null });
          resolve(r);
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
