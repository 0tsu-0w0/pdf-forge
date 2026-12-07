/**
 * Worker との窓口。描画結果は解像度の段階ごとにキャッシュする。
 */
import * as Comlink from "comlink";
import type { WorkerApi } from "../worker/pdf.worker";

export const pdf = Comlink.wrap<WorkerApi>(
  new Worker(new URL("../worker/pdf.worker.ts", import.meta.url), { type: "module" }),
);

const CACHE_LIMIT = 400;
const cache = new Map<string, Promise<ImageBitmap>>();

/** 描画の解像度を段階に丸める（拡大縮小のたびに描き直さないため） */
export function scaleBucket(scale: number): number {
  const steps = [0.25, 0.5, 0.75, 1, 1.5, 2, 3, 4, 6];
  return steps.find((s) => s >= scale) ?? steps[steps.length - 1];
}

export function renderPage(sourceId: string, index: number, scale: number): Promise<ImageBitmap> {
  const bucket = scaleBucket(scale);
  const key = `${sourceId}:${index}:${bucket}`;
  const hit = cache.get(key);
  if (hit) {
    // 最近使ったものを末尾へ
    cache.delete(key);
    cache.set(key, hit);
    return hit;
  }
  const p = pdf.render(sourceId, index, bucket);
  p.catch(() => cache.delete(key));
  cache.set(key, p);
  if (cache.size > CACHE_LIMIT) {
    const oldest = cache.keys().next().value!;
    cache.get(oldest)?.then((b) => b.close()).catch(() => {});
    cache.delete(oldest);
  }
  return p;
}

export function forgetSources(ids: string[]) {
  for (const key of [...cache.keys()]) {
    if (ids.some((id) => key.startsWith(`${id}:`))) {
      cache.get(key)?.then((b) => b.close()).catch(() => {});
      cache.delete(key);
    }
  }
}
