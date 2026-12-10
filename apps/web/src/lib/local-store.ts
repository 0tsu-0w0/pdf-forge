/**
 * ブラウザ内（IndexedDB）の保存場所。作業の自動退避と最近使ったファイルで使う。
 * 値は構造化複製できるもの（Uint8Array・FileSystemFileHandle など）をそのまま入れる。
 * IndexedDB が使えない環境（プライベートモードの一部など）では、読み書きは何もしない。
 */
const DB_NAME = "pdf-forge";
const STORE = "kv";

let dbPromise: Promise<IDBDatabase | null> | null = null;

function db(): Promise<IDBDatabase | null> {
  return (dbPromise ??= new Promise((resolve) => {
    if (typeof indexedDB === "undefined") return resolve(null);
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => resolve(null);
    req.onblocked = () => resolve(null);
  }));
}

function run<T>(mode: IDBTransactionMode, fn: (store: IDBObjectStore) => IDBRequest<T> | void): Promise<T | undefined> {
  return db().then(
    (d) =>
      new Promise<T | undefined>((resolve, reject) => {
        if (!d) return resolve(undefined);
        const tx = d.transaction(STORE, mode);
        const req = fn(tx.objectStore(STORE));
        tx.oncomplete = () => resolve(req ? req.result : undefined);
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error);
      }),
  );
}

export const localStore = {
  get<T>(key: string): Promise<T | undefined> {
    return run<T>("readonly", (s) => s.get(key) as IDBRequest<T>);
  },
  async set(key: string, value: unknown): Promise<void> {
    await run("readwrite", (s) => void s.put(value, key));
  },
  async delete(...keys: string[]): Promise<void> {
    if (!keys.length) return;
    await run("readwrite", (s) => {
      for (const k of keys) s.delete(k);
    });
  },
  /** prefix で始まるキー */
  async keys(prefix: string): Promise<string[]> {
    const all = (await run<IDBValidKey[]>("readonly", (s) => s.getAllKeys(IDBKeyRange.bound(prefix, `${prefix}￿`)))) ?? [];
    return all.map(String);
  },
};
