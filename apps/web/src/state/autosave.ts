/**
 * 作業の自動退避（F-04）。保存していない変更があれば、文書の状態と使っている元ファイル・画像を
 * ブラウザ内（IndexedDB）に書いておき、タブを閉じても次に開いたときに復元できるようにする。
 *
 * - 退避は変更が落ち着いてから（少し待って）行う。元ファイル・画像は一度書いたら書き直さない
 * - 保存した・閉じた・変更がなくなったら消す
 * - パスワードが関わる文書（保護付きの元ファイル・パスワードの設定）は、パスワードを残さないよう退避しない
 * - 退避する場所は1つ（最後に編集したタブの作業が残る）
 */
import { create } from "zustand";
import { createHistory, referencedResources, type DocumentState } from "@pdf-forge/core";
import { localStore } from "../lib/local-store";
import { registerImageUrl } from "../lib/image-urls";
import { pdf } from "../lib/pdf-client";
import type { SaveTarget } from "../platform";
import { requestScroll, toast, useEditor, withBusy } from "./store";

interface SessionRecord {
  version: 1;
  savedAt: number;
  fileName: string;
  saveTarget: SaveTarget | null;
  saveDir?: string | null;
  doc: DocumentState;
  sources: { id: string; name: string }[];
  images: { id: string }[];
}

/** 復元できる退避（ホーム画面に出す） */
export interface PendingSession {
  savedAt: number;
  fileName: string;
  pageCount: number;
}

const SESSION_KEY = "session";
const PREFIX = "session:";
const srcKey = (id: string) => `${PREFIX}src:${id}`;
const imgKey = (id: string) => `${PREFIX}img:${id}`;
/** 変更が止まってから退避するまでの時間 */
export const AUTOSAVE_DELAY = 800;

export const useAutosave = create<{ pending: PendingSession | null }>(() => ({ pending: null }));

/** この画面で書いた（書いてある）元ファイル・画像のキー。null ならまだ何も書いていない */
let stored: Set<string> | null = null;
let timer: ReturnType<typeof setTimeout> | null = null;
let running: Promise<void> = Promise.resolve();

const isDirty = () => {
  const s = useEditor.getState();
  return s.history.present !== s.savedState && s.history.present.pages.length > 0;
};

/** 退避をすべて消す */
async function clearAll() {
  const keys = await localStore.keys(PREFIX);
  await localStore.delete(SESSION_KEY, ...keys);
  stored = new Set();
}

async function writeSession() {
  const s = useEditor.getState();
  const doc = s.history.present;
  if (!isDirty()) {
    if (stored === null || stored.size || (await localStore.get(SESSION_KEY))) await clearAll();
    return;
  }
  const hasPassword = !!(doc.security && (doc.security.userPassword || doc.security.ownerPassword));
  const { sources, images } = referencedResources(doc);
  const sourceIds = [...sources];
  const imageIds = [...images];
  if (hasPassword || (await pdf.encryptedSources(sourceIds)).length) {
    await clearAll();
    return;
  }
  // 別の作業の退避が残っていれば、新しい作業で置き換える
  if (stored === null) await clearAll();
  const known = stored!;
  const r = await pdf.resourceBytes(
    sourceIds.filter((id) => !known.has(srcKey(id))),
    imageIds.filter((id) => !known.has(imgKey(id))),
  );
  for (const x of r.sources) {
    await localStore.set(srcKey(x.id), x.bytes);
    known.add(srcKey(x.id));
  }
  for (const x of r.images) {
    await localStore.set(imgKey(x.id), { bytes: x.bytes, mime: x.mime });
    known.add(imgKey(x.id));
  }
  const record: SessionRecord = {
    version: 1,
    savedAt: Date.now(),
    fileName: s.fileName,
    saveTarget: s.saveTarget,
    saveDir: s.saveDir,
    doc,
    sources: sourceIds.map((id) => ({ id, name: s.sources[id]?.name ?? `${id}.pdf` })),
    images: imageIds.map((id) => ({ id })),
  };
  try {
    await localStore.set(SESSION_KEY, record);
  } catch {
    // 上書き保存先（ファイルのハンドル）を複製できない環境では、保存先なしで残す
    await localStore.set(SESSION_KEY, { ...record, saveTarget: null });
  }
  // 使わなくなった元ファイル・画像を消す
  const keep = new Set([...sourceIds.map(srcKey), ...imageIds.map(imgKey)]);
  const drop = [...known].filter((k) => !keep.has(k));
  await localStore.delete(...drop);
  for (const k of drop) known.delete(k);
}

/** 今の状態をすぐ退避する（順番に、重ならないように） */
export function flushAutosave(): Promise<void> {
  if (timer) clearTimeout(timer);
  timer = null;
  running = running.then(writeSession).catch(() => {
    // 容量不足などで退避できなくても、編集は続けられる
  });
  return running;
}

/** 文書の変化を見て退避を始める。戻り値で止める */
export function startAutosave(): () => void {
  const unsub = useEditor.subscribe((s, prev) => {
    if (s.history.present === prev.history.present && s.savedState === prev.savedState && s.fileName === prev.fileName) return;
    // 退避が残っている間（ホーム画面で復元を選んでもらう間）は、何も開いていなければ消さない
    if (useAutosave.getState().pending && !s.history.present.pages.length) return;
    if (s.history.present.pages.length) useAutosave.setState({ pending: null });
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => void flushAutosave(), AUTOSAVE_DELAY);
  });
  const onHide = () => {
    if (document.visibilityState === "hidden" && timer) void flushAutosave();
  };
  document.addEventListener("visibilitychange", onHide);
  window.addEventListener("pagehide", onHide);
  return () => {
    unsub();
    document.removeEventListener("visibilitychange", onHide);
    window.removeEventListener("pagehide", onHide);
  };
}

/** 起動時：退避が残っていれば、ホーム画面に復元の案内を出す */
export async function checkPendingSession(): Promise<void> {
  try {
    const r = await localStore.get<SessionRecord>(SESSION_KEY);
    if (r?.version === 1 && r.doc.pages.length && !useEditor.getState().history.present.pages.length) {
      useAutosave.setState({ pending: { savedAt: r.savedAt, fileName: r.fileName, pageCount: r.doc.pages.length } });
    }
  } catch {
    // 読めなければ案内しない
  }
}

/** 残っている退避を捨てる */
export async function discardPendingSession(): Promise<void> {
  useAutosave.setState({ pending: null });
  await clearAll();
}

/** 退避から作業を復元する（保存していない状態として開く） */
export async function restorePendingSession(): Promise<void> {
  await withBusy("前回の作業を復元しています…", async () => {
    const r = await localStore.get<SessionRecord>(SESSION_KEY);
    if (!r) {
      useAutosave.setState({ pending: null });
      return toast("前回の作業が見つかりませんでした", "error");
    }
    const opened: string[] = [];
    const sourceInfos: Record<string, import("@pdf-forge/core").SourceInfo> = {};
    const imageInfos: Record<string, import("@pdf-forge/core").ImageInfo> = {};
    const keys = new Set<string>();
    try {
      for (const src of r.sources) {
        const bytes = await localStore.get<Uint8Array>(srcKey(src.id));
        if (!bytes) throw new Error(`${src.name} の退避が見つかりません`);
        const o = await pdf.openSource(bytes, src.name, undefined, src.id);
        if (!o.ok) throw new Error(`${src.name}：${o.message}`);
        opened.push(src.id);
        sourceInfos[src.id] = o.source;
        keys.add(srcKey(src.id));
      }
      for (const img of r.images) {
        const v = await localStore.get<{ bytes: Uint8Array; mime: string }>(imgKey(img.id));
        if (!v) throw new Error("画像の退避が見つかりません");
        imageInfos[img.id] = await pdf.addImage(v.bytes, v.mime, img.id);
        registerImageUrl(img.id, v.bytes, v.mime);
        keys.add(imgKey(img.id));
      }
    } catch (e) {
      await pdf.closeSources(opened);
      throw e;
    }
    stored = keys;
    useAutosave.setState({ pending: null });
    const doc = r.doc;
    useEditor.setState((s) => ({
      history: createHistory(doc),
      // 保存していない変更として開く
      savedState: null,
      saveTarget: r.saveTarget,
      saveDir: r.saveDir ?? null,
      fileName: r.fileName,
      sources: { ...s.sources, ...sourceInfos },
      images: { ...s.images, ...imageInfos },
      selection: [],
      anchor: null,
      activePageId: doc.pages[0]?.id ?? null,
      selectedOverlay: null,
      editingOverlay: null,
      session: s.session + 1,
    }));
    if (doc.pages[0]) requestScroll(doc.pages[0].id);
    toast("前回の作業を復元しました");
  });
}
