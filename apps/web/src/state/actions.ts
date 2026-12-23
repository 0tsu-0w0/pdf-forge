/**
 * 画面から呼ぶ操作。文書の変更は core の純粋関数を commit() で履歴に積む。
 */
import {
  addOverlay,
  blankPage,
  cropPages,
  deletePages,
  duplicatePages,
  EMPTY_DOCUMENT,
  formatPageRange,
  createHistory,
  imagePage,
  insertPages,
  mmToPt,
  movePages,
  newId,
  orient,
  PAPER_SIZES,
  pageGeometry,
  pagesFromSource,
  pickPages,
  referencedResources,
  removeOverlay,
  replacePages,
  resizePages,
  rotateMargins,
  rotatePages,
  updateOverlay,
  type DocumentState,
  type ImageOverlay,
  type Margins,
  type PageRef,
  type ResizeSpec,
  type Rotation,
  type Size,
  type SourceInfo,
  type DocumentMetadata,
  type TextOverlay,
} from "@pdf-forge/core";
import { registerImageUrl } from "../lib/image-urls";
import { forgetSources, pdf } from "../lib/pdf-client";
import type { ImageExportOptions, OfficeExportKind, Packed, SignRequest } from "../worker/pdf.worker";
import type { CompressionLevel, SanitizeOptions } from "@pdf-forge/engine";
import * as Comlink from "comlink";
import { dirOf, isOfficeName, platform, type FileKind, type PickedFile } from "../platform";
import { readRecent, forgetRecent, rememberFile, type RecentEntry } from "./recent";
import { ensureRedactionsApplied } from "./redaction";
import {
  askImageLayout,
  askPassword,
  type ImageLayout,
  commit,
  confirmDialog,
  getDoc,
  requestScroll,
  toast,
  useEditor,
  withBusy,
  askFiles,
  decorationContext,
  type BusyTask,
  type FilesRequest,
  type FilesResult,
} from "./store";

const isPdf = (f: PickedFile) => f.mime === "application/pdf" || f.name.toLowerCase().endsWith(".pdf");
const isImage = (f: PickedFile) => f.mime.startsWith("image/");
const stripExt = (name: string) => name.replace(/\.[^.]+$/, "");

// ---------- 選択 ----------

/** 選択中のページを文書順で */
export function selectedPages(): PageRef[] {
  const sel = new Set(useEditor.getState().selection);
  return getDoc().pages.filter((p) => sel.has(p.id));
}

/** 操作対象：選択中のページ。なければ表示中のページ */
export function targetPageIds(): string[] {
  const s = useEditor.getState();
  if (s.selection.length) return selectedPages().map((p) => p.id);
  return s.activePageId ? [s.activePageId] : [];
}

/** 挿入位置：選択中の最後のページの直後。なければ表示中のページの直後、文書が空なら先頭 */
export function insertionIndex(): number {
  const doc = getDoc();
  const ids = targetPageIds();
  if (!ids.length) return doc.pages.length;
  const last = ids[ids.length - 1];
  return doc.pages.findIndex((p) => p.id === last) + 1;
}

export function selectPage(id: string, mode: "single" | "toggle" | "range") {
  useEditor.setState((s) => {
    if (mode === "toggle") {
      const has = s.selection.includes(id);
      return { selection: has ? s.selection.filter((x) => x !== id) : [...s.selection, id], anchor: id, activePageId: id };
    }
    if (mode === "range" && s.anchor) {
      const pages = s.history.present.pages;
      const a = pages.findIndex((p) => p.id === s.anchor);
      const b = pages.findIndex((p) => p.id === id);
      if (a >= 0 && b >= 0) {
        const [lo, hi] = a < b ? [a, b] : [b, a];
        return { selection: pages.slice(lo, hi + 1).map((p) => p.id), activePageId: id };
      }
    }
    return { selection: [id], anchor: id, activePageId: id };
  });
}

export function selectAll() {
  useEditor.setState((s) => ({ selection: s.history.present.pages.map((p) => p.id) }));
}

export function selectByIndices(indices: number[]) {
  const pages = getDoc().pages;
  const ids = indices.map((i) => pages[i]?.id).filter(Boolean) as string[];
  useEditor.setState({ selection: ids, anchor: ids[0] ?? null, activePageId: ids[0] ?? null });
  if (ids[0]) requestScroll(ids[0]);
}

export function clearSelection() {
  useEditor.setState({ selection: [], selectedOverlay: null, editingOverlay: null });
}

/** 矢印キーで表示中のページを前後に動かす */
export function moveActive(delta: number, extend: boolean) {
  const s = useEditor.getState();
  const pages = s.history.present.pages;
  if (!pages.length) return;
  const cur = Math.max(0, pages.findIndex((p) => p.id === s.activePageId));
  const next = pages[Math.max(0, Math.min(pages.length - 1, cur + delta))];
  selectPage(next.id, extend ? "range" : "single");
  if (extend && !s.anchor) useEditor.setState({ anchor: pages[cur].id });
  requestScroll(next.id);
}

// ---------- ファイルを開く ----------

async function openPdf(file: PickedFile) {
  let password: string | undefined;
  for (let attempt = 0; ; attempt++) {
    const r = await pdf.openSource(file.bytes, file.name, password);
    if (r.ok) {
      useEditor.setState((s) => ({ sources: { ...s.sources, [r.source.id]: r.source } }));
      if (r.signed) toast(`「${file.name}」には電子署名があります。「文書のツール」の「電子署名を確かめる」で確認できます（編集して保存したファイルでは署名は無効になります）`);
      return { source: r.source, encrypted: r.encrypted, metadata: r.metadata, password: password ?? "" };
    }
    if (r.reason !== "password") throw new Error(`${file.name}：${r.message}`);
    const pw = await askPassword(file.name, attempt > 0);
    if (pw === null) return null;
    password = pw;
  }
}

/** 画像を開く・挿入するときの既定の用紙（A4、画像の向きに合わせる、余白なし） */
const DEFAULT_IMAGE_LAYOUT: ImageLayout = { paper: "A4", orientation: "auto", marginMm: 0 };

async function imageToPage(file: PickedFile, layout: ImageLayout = DEFAULT_IMAGE_LAYOUT): Promise<PageRef> {
  const info = await registerImage(file);
  const margin = mmToPt(Math.max(0, layout.marginMm));
  if (layout.paper === "image") {
    // 画像と同じ大きさ（96dpi として px → pt）に余白を足す
    const paper = { width: info.width * 0.75 + margin * 2, height: info.height * 0.75 + margin * 2 };
    return imagePage(info.id, info, paper, margin);
  }
  const auto = info.width > info.height ? "landscape" : "portrait";
  const paper = orient(PAPER_SIZES[layout.paper], layout.orientation === "auto" ? auto : layout.orientation);
  // 余白は用紙の短い辺の半分より小さくする（画像を置く場所がなくならないように）
  return imagePage(info.id, info, paper, Math.min(margin, Math.min(paper.width, paper.height) / 2 - 10));
}

/** 読み込んだファイル（PDF は元ファイルとして Worker に登録済み、画像は1ページ分） */
type Loaded = { key: string; file: PickedFile } & (
  | { kind: "pdf"; source: SourceInfo; encrypted: boolean; metadata: DocumentMetadata; password: string }
  | { kind: "image"; page: PageRef }
);

/** ファイルを順に読み込む。途中で中止・失敗したら、読み込んだ元ファイルを解放する */
async function loadFiles(files: PickedFile[], task: BusyTask, layout?: ImageLayout): Promise<Loaded[]> {
  const loaded: Loaded[] = [];
  const skipped: string[] = [];
  try {
    for (const [i, f] of files.entries()) {
      task.check();
      if (files.length > 1) task.message(`ファイルを開いています…（${i + 1}/${files.length}）`);
      task.progress(i, files.length);
      const key = `f${i}`;
      if (isPdf(f)) {
        const opened = await openPdf(f);
        if (opened) loaded.push({ key, file: f, kind: "pdf", ...opened });
      } else if (isOfficeName(f.name) && platform.convertOffice) {
        task.message(`「${f.name}」を PDF に変換しています…（Office か LibreOffice を使います）`);
        let bytes: Uint8Array;
        try {
          bytes = await platform.convertOffice(f);
        } catch (e) {
          toast(String((e as Error)?.message ?? e), "error");
          continue;
        }
        task.check();
        // 変換した PDF は元の文書に上書きしない（保存先は決めず、保存ダイアログを元の文書のフォルダーで開く）
        const saveDir = (f.target?.kind === "path" && dirOf(f.target.path)) || undefined;
        const pdfFile: PickedFile = { name: `${stripExt(f.name)}.pdf`, bytes, mime: "application/pdf", target: null, saveDir };
        const opened = await openPdf(pdfFile);
        if (opened) loaded.push({ key, file: pdfFile, kind: "pdf", ...opened });
      } else if (isImage(f)) {
        loaded.push({ key, file: f, kind: "image", page: await imageToPage(f, layout) });
      } else skipped.push(f.name);
    }
    task.progress(files.length, files.length);
    task.check();
  } catch (e) {
    await releaseLoaded(loaded);
    throw e;
  }
  if (skipped.length) {
    const office = skipped.some(isOfficeName);
    toast(
      office && !platform.convertOffice
        ? `Word・Excel・PowerPoint などの文書は、デスクトップ版で PDF に変換して開けます（Microsoft Office か LibreOffice が必要）。ブラウザー版では、Office の「PDF として保存」で PDF にしてから開いてください：${skipped.join("、")}`
        : `PDF・画像以外のファイルは開けません：${skipped.join("、")}`,
      "error",
    );
  }
  return loaded;
}

async function releaseLoaded(items: Loaded[]) {
  await releaseSources(items.flatMap((l) => (l.kind === "pdf" ? [l.source.id] : [])));
}

/**
 * 読み込んだファイルの順番・使うページ（・挿入位置）を選んでもらい、ページにする。
 * キャンセルなら null（読み込んだ元ファイルは解放する）
 */
async function arrange(
  loaded: Loaded[],
  mode: "open" | "insert" | "replace",
  at: number,
  extra: Pick<FilesRequest, "replace" | "defaultRange"> = {},
): Promise<{ pages: PageRef[]; at: number; used: Loaded[] } | null> {
  const ask = mode === "open" ? loaded.length > 1 : loaded.length > 1 || loaded.some((l) => l.kind === "pdf");
  let result: FilesResult | null = { items: loaded.map((l) => ({ key: l.key, pages: null })), at };
  if (ask) {
    result = await askFiles({
      mode,
      items: loaded.map((l) => ({
        key: l.key,
        name: l.file.name,
        kind: l.kind,
        pageCount: l.kind === "pdf" ? l.source.pageCount : 1,
      })),
      docPages: getDoc().pages.length,
      defaultAt: at,
      ...extra,
    });
  }
  const used = result ? result.items.map((r) => loaded.find((l) => l.key === r.key)!) : [];
  await releaseLoaded(loaded.filter((l) => !used.includes(l)));
  if (!result || !used.length) return null;
  const pages = result.items.flatMap((r, i) => {
    const l = used[i];
    return l.kind === "pdf" ? pagesFromSource(l.source, r.pages ?? undefined) : [l.page];
  });
  return { pages, at: result.at, used };
}

/** 今の文書を閉じてよいか（未保存なら確認） */
async function confirmDiscard(): Promise<boolean> {
  const s = useEditor.getState();
  const dirty = s.history.present !== s.savedState && s.history.present.pages.length > 0;
  if (!dirty) return true;
  return confirmDialog("保存していない変更があります", "変更を破棄して続けますか？", "破棄して続ける");
}

/** 新しく開く（今の文書を置き換える）。複数なら順番と使うページを選んでから結合する */
export async function openAsNew(files: PickedFile[], layout?: ImageLayout) {
  if (!files.length || !(await confirmDiscard())) return;
  await withBusy(
    "ファイルを開いています…",
    async (task) => {
      const before = Object.keys(useEditor.getState().sources);
      const loaded = await loadFiles(files, task, layout);
      if (!loaded.length) return;
      const r = await arrange(loaded, "open", 0);
      if (!r) return;
      const { pages, used } = r;
      const doc: DocumentState = { pages };
      // 1つの PDF を開いたときは、文書情報とパスワード保護を引き継ぐ（保存しても保護が外れないように）
      const first = used[0];
      if (used.length === 1 && first.kind === "pdf") {
        doc.metadata = first.metadata;
        if (first.encrypted) doc.security = { userPassword: first.password, ownerPassword: "", allowPrint: true, allowCopy: true };
      }
      // 1つのPDFをそのまま開いた状態は「保存済み」で、上書き保存できる。結合・画像から作った場合は未保存
      const single = used.length === 1 && used[0].kind === "pdf" && pages.length === used[0].source.pageCount;
      await releaseSources(before);
      useEditor.setState((s) => ({
        history: createHistory(doc),
        savedState: single ? doc : null,
        saveTarget: single ? used[0].file.target : null,
        saveDir: used.length === 1 ? (used[0].file.saveDir ?? null) : null,
        fileName: used.length === 1 ? stripExt(used[0].file.name) : "結合",
        selection: [],
        anchor: null,
        activePageId: pages[0]?.id ?? null,
        selectedOverlay: null,
        editingOverlay: null,
        session: s.session + 1,
      }));
      if (pages[0]) requestScroll(pages[0].id);
      // 最近使ったファイルに覚える（開いた PDF のみ）
      for (const l of used) if (l.kind === "pdf") void rememberFile(l.file);
    },
    { cancellable: true },
  );
}

/** 最近使ったファイルを開く */
export async function openRecent(entry: RecentEntry) {
  const file = await readRecent(entry);
  if (!file) {
    await forgetRecent(entry.id);
    return toast(`${entry.name} を開けません（ブラウザに残っていません）`, "error");
  }
  await openAsNew([file]);
}

/** 今の文書に追加する。PDF なら使うページと挿入位置を選んでもらう（at は既定の挿入位置） */
export async function insertFiles(files: PickedFile[], at = insertionIndex()) {
  if (!files.length) return;
  if (!getDoc().pages.length) return openAsNew(files);
  await withBusy(
    "ファイルを読み込んでいます…",
    async (task) => {
      const loaded = await loadFiles(files, task);
      if (!loaded.length) return;
      const r = await arrange(loaded, "insert", at);
      if (!r) return;
      const { pages } = r;
      commit((d) => insertPages(d, r.at, pages), {
        selection: pages.map((p) => p.id),
        anchor: pages[0].id,
        activePageId: pages[0].id,
      });
      requestScroll(pages[0].id);
      toast(`${pages.length}ページを追加しました`);
    },
    { cancellable: true },
  );
}

/** 選択中のページを、別の PDF（や画像）のページと入れ替える */
export async function replaceSelectedWithDialog() {
  const ids = targetPageIds();
  if (!ids.length) return toast("置き換えるページを選んでください", "error");
  const files = await platform.pickPdfs(true);
  if (!files.length) return;
  const doc = getDoc();
  const indices = ids.map((id) => doc.pages.findIndex((p) => p.id === id)).filter((i) => i >= 0);
  const label = formatPageRange(indices);
  await withBusy(
    "ファイルを読み込んでいます…",
    async (task) => {
      const loaded = await loadFiles(files, task);
      if (!loaded.length) return;
      // 1つの PDF で同じページ番号があれば、それを既定にする（改訂版との差し替えによくある使い方）
      const fits = loaded.length === 1 && loaded[0].kind === "pdf" && Math.max(...indices) < loaded[0].source.pageCount;
      const r = await arrange(loaded, "replace", 0, { replace: { count: ids.length, label }, defaultRange: fits ? label : undefined });
      if (!r) return;
      const { pages } = r;
      commit((d) => replacePages(d, ids, pages), {
        selection: pages.map((p) => p.id),
        anchor: pages[0].id,
        activePageId: pages[0].id,
      });
      requestScroll(pages[0].id);
      toast(`${ids.length}ページを${pages.length}ページに置き換えました（Ctrl+Z で元に戻せます）`);
    },
    { cancellable: true },
  );
}

export async function openWithDialog() {
  const files = await platform.pickPdfs(true);
  if (files.length) await openAsNew(files);
}

export async function insertPdfWithDialog() {
  const files = await platform.pickPdfs(true);
  if (files.length) await insertFiles(files);
}

export async function insertImagesWithDialog() {
  const files = await platform.pickImages();
  if (files.length) await insertFiles(files);
}

/** 画像から PDF を作る：画像を選び、用紙サイズ・向き・余白を決めてから開く（C-01） */
export async function imagesToPdfWithDialog() {
  const files = await platform.pickImages();
  if (!files.length) return;
  const layout = await askImageLayout(files.length);
  if (layout) await openAsNew(files, layout);
}

/** 文書から参照されなくなった元ファイルを Worker から解放する（取り消し履歴が空になったときだけ） */
async function releaseSources(ids: string[]) {
  if (!ids.length) return;
  forgetSources(ids);
  await pdf.closeSources(ids);
  useEditor.setState((s) => {
    const sources = { ...s.sources };
    for (const id of ids) delete sources[id];
    return { sources };
  });
}

export async function closeDocument() {
  if (!(await confirmDiscard())) return;
  const before = Object.keys(useEditor.getState().sources);
  await releaseSources(before);
  useEditor.setState({
    history: createHistory(EMPTY_DOCUMENT),
    savedState: EMPTY_DOCUMENT,
    saveTarget: null,
    saveDir: null,
    fileName: "",
    selection: [],
    anchor: null,
    activePageId: null,
    selectedOverlay: null,
    editingOverlay: null,
    images: {},
  });
}

// ---------- ページ操作 ----------

export function deleteSelected() {
  const ids = targetPageIds();
  if (!ids.length) return;
  const doc = getDoc();
  const firstIndex = doc.pages.findIndex((p) => p.id === ids[0]);
  commit((d) => deletePages(d, ids), { selection: [] });
  const after = getDoc().pages;
  const next = after[Math.min(firstIndex, after.length - 1)];
  if (next) useEditor.setState({ activePageId: next.id, selection: [next.id], anchor: next.id });
  toast(`${ids.length}ページを削除しました（Ctrl+Z で元に戻せます）`);
}

/**
 * 切り抜く（null で外す）。margins は見えている向きの量で、ページごとに元ページの向きに直して設定する。
 */
export function cropTargets(ids: string[], margins: Margins | null) {
  if (!ids.length) return;
  commit((d) => {
    let next = d;
    for (const id of ids) {
      const p = next.pages.find((x) => x.id === id);
      if (!p) continue;
      next = cropPages(next, [id], margins && rotateMargins(margins, ((360 - p.rotation) % 360) as Rotation));
    }
    return next;
  });
  toast(margins ? `${ids.length}ページを切り抜きました` : `${ids.length}ページの切り抜きを外しました`);
}

export function rotateSelected(delta: 90 | 180 | 270) {
  const ids = targetPageIds();
  if (ids.length) commit((d) => rotatePages(d, ids, delta));
}

export function duplicateSelected() {
  const ids = targetPageIds();
  if (!ids.length) return;
  let newIds: string[] = [];
  commit((d) => {
    const r = duplicatePages(d, ids);
    newIds = r.newIds;
    return r.state;
  });
  useEditor.setState({ selection: newIds, anchor: newIds[0] ?? null });
}

export function movePagesTo(ids: string[], beforeId: string | null) {
  commit((d) => movePages(d, ids, beforeId));
}

/** 選択中のページを1つ前／後ろへ */
export function shiftSelected(delta: -1 | 1) {
  const ids = targetPageIds();
  if (!ids.length) return;
  const pages = getDoc().pages;
  const set = new Set(ids);
  const idxs = pages.map((p, i) => (set.has(p.id) ? i : -1)).filter((i) => i >= 0);
  if (delta < 0) {
    if (idxs[0] === 0) return;
    commit((d) => movePages(d, ids, pages[idxs[0] - 1].id));
  } else {
    const last = idxs[idxs.length - 1];
    if (last === pages.length - 1) return;
    const rest = pages.filter((p) => !set.has(p.id));
    const afterIdx = rest.findIndex((p) => p.id === pages[last + 1].id);
    commit((d) => movePages(d, ids, rest[afterIdx + 1]?.id ?? null));
  }
}

export function insertBlank(size: Size, at = insertionIndex()) {
  const page = blankPage(size);
  commit((d) => insertPages(d, at, [page]), { selection: [page.id], anchor: page.id, activePageId: page.id });
  requestScroll(page.id);
}

/** 挿入位置の前のページと同じ表示サイズ */
export function neighborSize(): Size {
  const pages = getDoc().pages;
  const i = insertionIndex() - 1;
  const ref = pages[i] ?? pages[0];
  return ref ? pageGeometry(ref).size : PAPER_SIZES.A4;
}

export function resizeTargets(ids: string[], spec: ResizeSpec | null) {
  if (ids.length) commit((d) => resizePages(d, ids, spec));
}

/** 用紙の向きを各ページに合わせる場合は、ページごとに縦横を決める */
export function resizeEachOriented(ids: string[], paper: Size, spec: Omit<ResizeSpec, "width" | "height">) {
  const pages = getDoc().pages.filter((p) => ids.includes(p.id));
  commit((d) => {
    let next = d;
    for (const p of pages) {
      const g = pageGeometry({ ...p, resize: null });
      const o = orient(paper, g.size.width > g.size.height ? "landscape" : "portrait");
      next = resizePages(next, [p.id], { ...spec, ...o });
    }
    return next;
  });
}

// ---------- 書き込み（オーバーレイ） ----------

export function addTextAt(pageId: string, x: number, y: number) {
  const overlay: TextOverlay = {
    id: newId("o"),
    type: "text",
    x,
    y,
    width: 120,
    height: 20,
    text: "",
    fontSize: 14,
    color: "#000000",
  };
  commit((d) => addOverlay(d, pageId, overlay), {
    selectedOverlay: { pageId, overlayId: overlay.id },
    editingOverlay: { pageId, overlayId: overlay.id },
    tool: "select",
  });
}

async function registerImage(file: PickedFile) {
  const info = await pdf.addImage(file.bytes, file.mime);
  registerImageUrl(info.id, file.bytes, file.mime);
  useEditor.setState((s) => ({ images: { ...s.images, [info.id]: info } }));
  return info;
}

/** 画像を1つ選んで読み込む（透かしなど、ページに直接置かない用途） */
export async function loadImageResource() {
  const files = await platform.pickImages();
  if (!files.length) return null;
  return withBusy("画像を読み込んでいます…", () => registerImage(files[0]));
}

export async function addImageToActivePage() {
  const pageId = useEditor.getState().activePageId;
  if (!pageId) return toast("画像を置くページを選んでください", "error");
  const files = await platform.pickImages();
  if (!files.length) return;
  await withBusy("画像を読み込んでいます…", async () => {
    const page = getDoc().pages.find((p) => p.id === pageId);
    if (!page) return;
    const { size } = pageGeometry(page);
    const info = await registerImage(files[0]);
    // ページの半分の幅に収まる大きさで中央に置く
    const s = Math.min((size.width * 0.5) / info.width, (size.height * 0.5) / info.height, 1);
    const w = info.width * s;
    const h = info.height * s;
    const overlay: ImageOverlay = { id: newId("o"), type: "image", imageId: info.id, x: (size.width - w) / 2, y: (size.height - h) / 2, width: w, height: h };
    commit((d) => addOverlay(d, pageId, overlay), { selectedOverlay: { pageId, overlayId: overlay.id } });
  });
}

/** 署名の画像を表示中のページの中央に置く（幅 150pt まで）。そのあとドラッグで動かせる */
export async function placeSignature(bytes: Uint8Array) {
  const pageId = useEditor.getState().activePageId;
  if (!pageId) return toast("署名を置くページを選んでください", "error");
  await withBusy("署名を置いています…", async () => {
    const page = getDoc().pages.find((p) => p.id === pageId);
    if (!page) return;
    const { size } = pageGeometry(page);
    const info = await registerImage({ name: "signature.png", bytes, mime: "image/png", target: null });
    // 画面で描いた大きさ（CSS px）を pt とみなし、大きすぎれば縮める
    const s = Math.min(150 / info.width, 60 / info.height, (size.width * 0.5) / info.width, 1);
    const w = info.width * s;
    const h = info.height * s;
    const overlay: ImageOverlay = { id: newId("o"), type: "image", imageId: info.id, x: (size.width - w) / 2, y: (size.height - h) / 2, width: w, height: h };
    commit((d) => addOverlay(d, pageId, overlay), { selectedOverlay: { pageId, overlayId: overlay.id }, tool: "select" });
    requestScroll(pageId);
  });
}

export function patchOverlay(pageId: string, overlayId: string, patch: Parameters<typeof updateOverlay>[3]) {
  commit((d) => updateOverlay(d, pageId, overlayId, patch));
}

export function deleteOverlay(pageId: string, overlayId: string) {
  commit((d) => removeOverlay(d, pageId, overlayId), { selectedOverlay: null, editingOverlay: null });
}

// ---------- 保存 ----------

/** 書き出しの処理を、Busy の中止ボタンと進み具合につなぐ */
async function cancellableExport<T>(task: BusyTask, fn: (onProgress: (done: number, total: number) => void) => Promise<T>): Promise<T> {
  const onAbort = () => void pdf.cancelExport();
  task.signal.addEventListener("abort", onAbort);
  try {
    const r = await fn(Comlink.proxy((done: number, total: number) => task.progress(done, total)));
    task.check();
    return r;
  } finally {
    task.signal.removeEventListener("abort", onAbort);
  }
}

async function exportDoc(doc: DocumentState, title: string, task: BusyTask) {
  if (!doc.pages.length) throw new Error("ページがありません");
  return cancellableExport(task, (p) => pdf.export(doc, { title, decorationContext: decorationContext() }, p));
}

/** 名前を付けて保存（Office 文書から変換した文書は、元の文書のフォルダーでダイアログを開く） */
const saveFile = (bytes: Uint8Array, name: string, kind?: FileKind) =>
  platform.saveAs(bytes, name, kind, useEditor.getState().saveDir ?? undefined);
const baseFileName = () => useEditor.getState().fileName || "document";

async function savePacked(r: Packed, task: BusyTask, what: string) {
  task.lock();
  const saved = await saveFile(r.bytes, r.name, r.kind);
  if (saved) toast(r.kind === "zip" ? `${r.count}個の${what}を ZIP にまとめて書き出しました` : `${what}を書き出しました`);
}

/** ページを画像として書き出す（複数なら ZIP） */
export async function exportImages(opts: Omit<ImageExportOptions, "baseName">) {
  if (!(await ensureRedactionsApplied())) return;
  const s = useEditor.getState();
  await withBusy(
    "画像に書き出しています…",
    async (task) => {
      const r = await cancellableExport(task, (p) =>
        pdf.exportImages(s.history.present, { title: s.fileName, decorationContext: decorationContext() }, { ...opts, baseName: baseFileName() }, p),
      );
      await savePacked(r, task, "画像");
    },
    { cancellable: true },
  );
}

const OFFICE_EXPORT: Record<OfficeExportKind, { label: string; done: string }> = {
  docx: { label: "Word", done: "Word 文書に書き出しました。レイアウトは近いものになります（入力欄・注釈の操作は引き継ぎません）" },
  xlsx: { label: "Excel", done: "Excel に書き出しました。ページごとのシートに、文字を表の形で入れています（罫線・書式は引き継ぎません）" },
  pptx: { label: "PowerPoint", done: "PowerPoint に書き出しました。ページの画像の上に、編集できる文字を置いています" },
};

/** Word・Excel・PowerPoint に書き出す */
export async function exportOffice(kind: OfficeExportKind) {
  if (!(await ensureRedactionsApplied())) return;
  const s = useEditor.getState();
  if (!s.history.present.pages.length) return;
  const { label, done } = OFFICE_EXPORT[kind];
  await withBusy(
    `${label} に書き出しています…`,
    async (task) => {
      const bytes = await cancellableExport(task, (p) => pdf.exportOffice(kind, s.history.present, { title: s.fileName, decorationContext: decorationContext() }, p));
      task.lock();
      const saved = await saveFile(bytes, `${baseFileName()}.${kind}`, kind);
      if (saved) toast(done);
    },
    { cancellable: true },
  );
}

/** ページの組ごとの PDF に分けて書き出す（ZIP） */
export async function splitDocumentToFiles(parts: number[][]) {
  if (!(await ensureRedactionsApplied())) return;
  const s = useEditor.getState();
  await withBusy(
    "分割しています…",
    async (task) => {
      const r = await cancellableExport(task, (p) => pdf.split(s.history.present, { title: s.fileName, decorationContext: decorationContext() }, parts, baseFileName(), p));
      await savePacked(r, task, "PDF");
    },
    { cancellable: true },
  );
}

export async function save() {
  if (!(await ensureRedactionsApplied())) return;
  const s = useEditor.getState();
  if (!s.history.present.pages.length) return;
  if (!s.saveTarget || !platform.canOverwrite) return saveAs();
  const doc = s.history.present;
  await withBusy(
    "保存しています…",
    async (task) => {
      const bytes = await exportDoc(doc, s.fileName, task);
      task.lock();
      await platform.overwrite(bytes, s.saveTarget!);
      useEditor.setState({ savedState: doc });
      toast(`${s.saveTarget!.name} に上書き保存しました`);
    },
    { cancellable: true },
  );
}

export async function saveAs() {
  if (!(await ensureRedactionsApplied())) return;
  const s = useEditor.getState();
  const doc = s.history.present;
  if (!doc.pages.length) return;
  await withBusy(
    "保存しています…",
    async (task) => {
    const bytes = await exportDoc(doc, s.fileName, task);
    task.lock();
    task.message("保存しています…");
    const result = await saveFile(bytes, `${s.fileName || "document"}.pdf`);
    if (result === null) return;
    if (result === "downloaded") {
      useEditor.setState({ savedState: doc });
      toast("PDFをダウンロードしました");
    } else {
      useEditor.setState({ savedState: doc, saveTarget: result, fileName: stripExt(result.name) });
      toast(`${result.name} に保存しました`);
    }
    },
    { cancellable: true },
  );
}

/** 大きさの表示（例 1.2 MB） */
export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 10 * 1024 ? 1 : 0)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

/** 圧縮して、別のファイルとして保存する（今の文書の保存先・保存状態は変えない） */
export async function compressAndSave(level: CompressionLevel) {
  if (!(await ensureRedactionsApplied())) return;
  const s = useEditor.getState();
  const doc = s.history.present;
  if (!doc.pages.length) return;
  await withBusy(
    "圧縮しています…",
    async (task) => {
      const r = await cancellableExport(task, (p) => pdf.compress(doc, { title: s.fileName, decorationContext: decorationContext() }, level, p));
      task.lock();
      const saved = await saveFile(r.bytes, `${s.fileName || "document"}_圧縮.pdf`);
      if (!saved) return;
      const after = r.bytes.byteLength;
      const rate = Math.round((1 - after / r.before) * 100);
      toast(
        rate > 0
          ? `圧縮して保存しました：${formatBytes(r.before)} → ${formatBytes(after)}（${rate}% 削減）`
          : `これ以上小さくできませんでした（${formatBytes(after)}）。そのまま保存しました`,
      );
    },
    { cancellable: true },
  );
}

/** 証明書で電子署名して、別のファイルとして保存する（今の文書は変えない） */
export async function signAndSave(p12: Uint8Array, password: string, opts: SignRequest) {
  if (!(await ensureRedactionsApplied())) return;
  const s = useEditor.getState();
  const doc = s.history.present;
  if (!doc.pages.length) return;
  if (doc.security && (doc.security.userPassword || doc.security.ownerPassword)) {
    return toast("パスワード保護を設定した文書には電子署名できません。「文書の設定」で保護を外してください", "error");
  }
  await withBusy(
    "電子署名しています…",
    async (task) => {
      const bytes = await cancellableExport(task, (p) => pdf.sign(doc, { title: s.fileName, decorationContext: decorationContext() }, p12, password, opts, p));
      task.lock();
      const saved = await saveFile(bytes, `${s.fileName || "document"}_署名.pdf`);
      if (saved) toast("電子署名して保存しました。署名したあとに編集すると署名は無効になるので、署名は最後に行ってください");
    },
    { cancellable: true },
  );
}

/** 情報を取り除いて、別のファイルとして保存する（今の文書の保存先・保存状態は変えない） */
export async function sanitizeAndSave(opts: SanitizeOptions) {
  if (!(await ensureRedactionsApplied())) return;
  const s = useEditor.getState();
  const doc = s.history.present;
  if (!doc.pages.length) return;
  await withBusy(
    "情報を削除しています…",
    async (task) => {
      const r = await cancellableExport(task, (p) => pdf.sanitize(doc, { title: s.fileName, decorationContext: decorationContext() }, opts, p));
      task.lock();
      const saved = await saveFile(r.bytes, `${s.fileName || "document"}_情報削除.pdf`);
      if (!saved) return;
      const { scripts, metadata, attachments, hiddenObjects } = r.report;
      const parts = [
        opts.metadata && (metadata ? "メタデータ" : ""),
        hiddenObjects && `非表示のレイヤー（${hiddenObjects}個）`,
        attachments && `添付ファイル（${attachments}個）`,
        scripts && `JavaScript（${scripts}個）`,
      ].filter(Boolean);
      toast(parts.length ? `${parts.join("・")}を削除して保存しました` : "削除するものはありませんでした。そのまま保存しました");
    },
    { cancellable: true },
  );
}

/** 選択中のページだけを新しいPDFとして保存 */
export async function extractSelected() {
  const ids = targetPageIds();
  if (!ids.length) return toast("抜き出すページを選んでください", "error");
  if (!(await ensureRedactionsApplied())) return;
  const s = useEditor.getState();
  await withBusy(
    "書き出しています…",
    async (task) => {
      const bytes = await exportDoc(pickPages(s.history.present, ids), `${s.fileName}（抜粋）`, task);
      task.lock();
      const r = await saveFile(bytes, `${s.fileName || "document"}_抜粋.pdf`);
      if (r) toast(`${ids.length}ページを書き出しました`);
    },
    { cancellable: true },
  );
}

/** 未使用の資源の数（デバッグ・表示用） */
export function resourceUsage() {
  const { sources, images } = referencedResources(getDoc());
  return { sources: sources.size, images: images.size };
}
