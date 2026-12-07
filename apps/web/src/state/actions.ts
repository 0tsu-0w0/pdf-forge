/**
 * 画面から呼ぶ操作。文書の変更は core の純粋関数を commit() で履歴に積む。
 */
import {
  addOverlay,
  blankPage,
  deletePages,
  duplicatePages,
  EMPTY_DOCUMENT,
  createHistory,
  imagePage,
  insertPages,
  movePages,
  newId,
  orient,
  PAPER_SIZES,
  pageGeometry,
  pagesFromSource,
  pickPages,
  referencedResources,
  removeOverlay,
  resizePages,
  rotatePages,
  updateOverlay,
  type DocumentState,
  type ImageOverlay,
  type PageRef,
  type ResizeSpec,
  type Size,
  type TextOverlay,
} from "@pdf-forge/core";
import { registerImageUrl } from "../lib/image-urls";
import { forgetSources, pdf } from "../lib/pdf-client";
import { platform, type PickedFile } from "../platform";
import {
  askPassword,
  commit,
  confirmDialog,
  getDoc,
  requestScroll,
  toast,
  useEditor,
  withBusy,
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
      return r.source;
    }
    if (r.reason !== "password") throw new Error(`${file.name}：${r.message}`);
    const pw = await askPassword(file.name, attempt > 0);
    if (pw === null) return null;
    password = pw;
  }
}

async function imageToPage(file: PickedFile): Promise<PageRef> {
  const info = await pdf.addImage(file.bytes, file.mime);
  registerImageUrl(info.id, file.bytes, file.mime);
  useEditor.setState((s) => ({ images: { ...s.images, [info.id]: info } }));
  const paper = orient(PAPER_SIZES.A4, info.width > info.height ? "landscape" : "portrait");
  return imagePage(info.id, info, paper, 0);
}

/** ファイル（PDF・画像）をページにする。PDF は 1ファイル目の保存先を返す */
async function filesToPages(files: PickedFile[]): Promise<{ pages: PageRef[]; opened: number }> {
  const pages: PageRef[] = [];
  let opened = 0;
  const skipped: string[] = [];
  for (const f of files) {
    if (isPdf(f)) {
      const src = await openPdf(f);
      if (src) {
        pages.push(...pagesFromSource(src));
        opened++;
      }
    } else if (isImage(f)) {
      pages.push(await imageToPage(f));
      opened++;
    } else skipped.push(f.name);
  }
  if (skipped.length) toast(`PDF・画像以外のファイルは開けません：${skipped.join("、")}`, "error");
  return { pages, opened };
}

/** 今の文書を閉じてよいか（未保存なら確認） */
async function confirmDiscard(): Promise<boolean> {
  const s = useEditor.getState();
  const dirty = s.history.present !== s.savedState && s.history.present.pages.length > 0;
  if (!dirty) return true;
  return confirmDialog("保存していない変更があります", "変更を破棄して続けますか？", "破棄して続ける");
}

/** 新しく開く（今の文書を置き換える） */
export async function openAsNew(files: PickedFile[]) {
  if (!files.length || !(await confirmDiscard())) return;
  await withBusy("ファイルを開いています…", async () => {
    const before = Object.keys(useEditor.getState().sources);
    const { pages, opened } = await filesToPages(files);
    if (!opened) return;
    const doc: DocumentState = { pages };
    const single = files.length === 1 && isPdf(files[0]);
    await releaseSources(before);
    useEditor.setState((s) => ({
      history: createHistory(doc),
      // 1つのPDFをそのまま開いた状態は「保存済み」。結合・画像から作った場合は未保存
      savedState: single ? doc : null,
      saveTarget: single ? files[0].target : null,
      fileName: single ? stripExt(files[0].name) : files.length === 1 ? stripExt(files[0].name) : "結合",
      selection: [],
      anchor: null,
      activePageId: pages[0]?.id ?? null,
      selectedOverlay: null,
      editingOverlay: null,
      session: s.session + 1,
    }));
    if (pages[0]) requestScroll(pages[0].id);
  });
}

/** 今の文書に追加する（at 省略時は挿入位置） */
export async function insertFiles(files: PickedFile[], at = insertionIndex()) {
  if (!files.length) return;
  if (!getDoc().pages.length) return openAsNew(files);
  await withBusy("ファイルを読み込んでいます…", async () => {
    const { pages } = await filesToPages(files);
    if (!pages.length) return;
    commit((d) => insertPages(d, at, pages), {
      selection: pages.map((p) => p.id),
      anchor: pages[0].id,
      activePageId: pages[0].id,
    });
    requestScroll(pages[0].id);
    toast(`${pages.length}ページを追加しました`);
  });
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

export async function imagesToPdfWithDialog() {
  const files = await platform.pickImages();
  if (files.length) await openAsNew(files);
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

export async function addImageToActivePage() {
  const pageId = useEditor.getState().activePageId;
  if (!pageId) return toast("画像を置くページを選んでください", "error");
  const files = await platform.pickImages();
  if (!files.length) return;
  await withBusy("画像を読み込んでいます…", async () => {
    const page = getDoc().pages.find((p) => p.id === pageId);
    if (!page) return;
    const { size } = pageGeometry(page);
    const info = await pdf.addImage(files[0].bytes, files[0].mime);
    registerImageUrl(info.id, files[0].bytes, files[0].mime);
    useEditor.setState((s) => ({ images: { ...s.images, [info.id]: info } }));
    // ページの半分の幅に収まる大きさで中央に置く
    const s = Math.min((size.width * 0.5) / info.width, (size.height * 0.5) / info.height, 1);
    const w = info.width * s;
    const h = info.height * s;
    const overlay: ImageOverlay = { id: newId("o"), type: "image", imageId: info.id, x: (size.width - w) / 2, y: (size.height - h) / 2, width: w, height: h };
    commit((d) => addOverlay(d, pageId, overlay), { selectedOverlay: { pageId, overlayId: overlay.id } });
  });
}

export function patchOverlay(pageId: string, overlayId: string, patch: Parameters<typeof updateOverlay>[3]) {
  commit((d) => updateOverlay(d, pageId, overlayId, patch));
}

export function deleteOverlay(pageId: string, overlayId: string) {
  commit((d) => removeOverlay(d, pageId, overlayId), { selectedOverlay: null, editingOverlay: null });
}

// ---------- 保存 ----------

async function exportDoc(doc: DocumentState, title: string) {
  if (!doc.pages.length) throw new Error("ページがありません");
  return pdf.export(doc, title);
}

export async function save() {
  const s = useEditor.getState();
  if (!s.history.present.pages.length) return;
  if (!s.saveTarget || !platform.canOverwrite) return saveAs();
  const doc = s.history.present;
  await withBusy("保存しています…", async () => {
    const bytes = await exportDoc(doc, s.fileName);
    await platform.overwrite(bytes, s.saveTarget!);
    useEditor.setState({ savedState: doc });
    toast(`${s.saveTarget!.name} に上書き保存しました`);
  });
}

export async function saveAs() {
  const s = useEditor.getState();
  const doc = s.history.present;
  if (!doc.pages.length) return;
  await withBusy("保存しています…", async () => {
    const bytes = await exportDoc(doc, s.fileName);
    const result = await platform.saveAs(bytes, `${s.fileName || "document"}.pdf`);
    if (result === null) return;
    if (result === "downloaded") {
      useEditor.setState({ savedState: doc });
      toast("PDFをダウンロードしました");
    } else {
      useEditor.setState({ savedState: doc, saveTarget: result, fileName: stripExt(result.name) });
      toast(`${result.name} に保存しました`);
    }
  });
}

/** 選択中のページだけを新しいPDFとして保存 */
export async function extractSelected() {
  const ids = targetPageIds();
  if (!ids.length) return toast("抜き出すページを選んでください", "error");
  const s = useEditor.getState();
  await withBusy("書き出しています…", async () => {
    const bytes = await exportDoc(pickPages(s.history.present, ids), `${s.fileName}（抜粋）`);
    const r = await platform.saveAs(bytes, `${s.fileName || "document"}_抜粋.pdf`);
    if (r) toast(`${ids.length}ページを書き出しました`);
  });
}

/** 未使用の資源の数（デバッグ・表示用） */
export function resourceUsage() {
  const { sources, images } = referencedResources(getDoc());
  return { sources: sources.size, images: images.size };
}
