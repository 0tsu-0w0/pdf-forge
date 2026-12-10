/**
 * 最近使ったファイル（F-05）。一覧と中身はブラウザ内（IndexedDB）にだけ置き、外へは送らない。
 * 上書き保存先（ファイルのハンドル・パス）も一緒に覚え、開き直しても上書き保存できるようにする。
 */
import { create } from "zustand";
import { localStore } from "../lib/local-store";
import type { PickedFile, SaveTarget } from "../platform";

export interface RecentEntry {
  id: string;
  name: string;
  size: number;
  /** 開いた日時（ms） */
  openedAt: number;
  mime: string;
  target: SaveTarget | null;
}

/** 覚えておく数 */
export const RECENT_LIMIT = 8;
/** これより大きいファイルは覚えない（ブラウザの保存容量を使いすぎないため） */
export const RECENT_MAX_BYTES = 64 * 1024 * 1024;

const LIST_KEY = "recent";
const bytesKey = (id: string) => `recent:${id}`;

export const useRecent = create<{ entries: RecentEntry[]; loaded: boolean }>(() => ({ entries: [], loaded: false }));

/** 一覧の書き換えを順番に行う（同時に開いた複数のファイルで取り合わないように） */
let queue: Promise<void> = Promise.resolve();
const serial = (fn: () => Promise<void>): Promise<void> => (queue = queue.then(fn, fn));

export function loadRecent(): Promise<void> {
  return serial(async () => {
    try {
      const entries = (await localStore.get<RecentEntry[]>(LIST_KEY)) ?? [];
      useRecent.setState({ entries, loaded: true });
    } catch {
      useRecent.setState({ loaded: true });
    }
  });
}

/** 構造化複製できない保存先（環境によってはファイルのハンドル）は覚えない */
async function putList(entries: RecentEntry[]) {
  try {
    await localStore.set(LIST_KEY, entries);
  } catch {
    await localStore.set(
      LIST_KEY,
      entries.map((e) => ({ ...e, target: null })),
    );
  }
  useRecent.setState({ entries });
}

/** 開いたファイルを一覧の先頭に入れる */
export function rememberFile(file: PickedFile): Promise<void> {
  if (file.bytes.byteLength > RECENT_MAX_BYTES) return Promise.resolve();
  return serial(() => remember(file));
}

async function remember(file: PickedFile): Promise<void> {
  try {
    const id = `${file.name}:${file.bytes.byteLength}`;
    const entry: RecentEntry = { id, name: file.name, size: file.bytes.byteLength, openedAt: Date.now(), mime: file.mime, target: file.target };
    const before = useRecent.getState().entries;
    const next = [entry, ...before.filter((e) => e.id !== id)];
    const dropped = next.slice(RECENT_LIMIT);
    await localStore.set(bytesKey(id), file.bytes);
    await putList(next.slice(0, RECENT_LIMIT));
    await localStore.delete(...dropped.map((e) => bytesKey(e.id)));
  } catch {
    // 保存できなくても、開く操作は続ける
  }
}

export function forgetRecent(id: string): Promise<void> {
  return serial(async () => {
    await putList(useRecent.getState().entries.filter((e) => e.id !== id));
    await localStore.delete(bytesKey(id));
  });
}

export function clearRecent(): Promise<void> {
  return serial(async () => {
    const ids = useRecent.getState().entries.map((e) => e.id);
    await putList([]);
    await localStore.delete(...ids.map(bytesKey));
  });
}

/**
 * 覚えているファイルを読み出す。ファイルのハンドルがあり読み取りが許可済みなら、今のファイルを読み直す
 * （ほかで書き換えられていても最新を開く）。なければ覚えておいた中身。
 */
export async function readRecent(entry: RecentEntry): Promise<PickedFile | null> {
  const t = entry.target;
  if (t?.kind === "handle") {
    try {
      const h = t.handle as FileSystemFileHandle & { queryPermission?: (o: { mode: string }) => Promise<string> };
      if ((await h.queryPermission?.({ mode: "read" })) === "granted") {
        const f = await h.getFile();
        return { name: entry.name, bytes: new Uint8Array(await f.arrayBuffer()), mime: entry.mime, target: t };
      }
    } catch {
      // 移動・削除されていれば、覚えておいた中身を使う
    }
  }
  const bytes = await localStore.get<Uint8Array>(bytesKey(entry.id));
  if (!bytes) return null;
  return { name: entry.name, bytes, mime: entry.mime, target: t };
}
