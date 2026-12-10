/**
 * 作った署名（画像）をブラウザ内（localStorage）に保存して再利用する。外部には送らない。
 */
export interface SavedSignature {
  id: string;
  /** PNG の data URL */
  dataUrl: string;
  created: string;
}

const KEY = "pdf-forge.signatures";
const LIMIT = 12;

export function loadSignatures(): SavedSignature[] {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    return Array.isArray(v) ? v.filter((s) => typeof s?.dataUrl === "string" && typeof s?.id === "string") : [];
  } catch {
    return [];
  }
}

function store(list: SavedSignature[]) {
  try {
    localStorage.setItem(KEY, JSON.stringify(list.slice(0, LIMIT)));
  } catch {
    // 容量が足りないなどで保存できなくても、今回の配置はできる
  }
}

export function saveSignature(dataUrl: string): SavedSignature {
  const sig = { id: `s${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, dataUrl, created: new Date().toISOString() };
  store([sig, ...loadSignatures().filter((s) => s.dataUrl !== dataUrl)]);
  return sig;
}

export function deleteSignature(id: string) {
  store(loadSignatures().filter((s) => s.id !== id));
}

export function dataUrlToBytes(dataUrl: string): Uint8Array {
  const b64 = dataUrl.slice(dataUrl.indexOf(",") + 1);
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** 透明でない部分だけを余白付きで切り出した PNG（data URL）。何も描かれていなければ null */
export function trimCanvas(src: HTMLCanvasElement, pad = 8): string | null {
  const ctx = src.getContext("2d");
  if (!ctx) return null;
  const { width, height } = src;
  const data = ctx.getImageData(0, 0, width, height).data;
  let l = width;
  let t = height;
  let r = -1;
  let b = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (data[(y * width + x) * 4 + 3] > 8) {
        if (x < l) l = x;
        if (x > r) r = x;
        if (y < t) t = y;
        if (y > b) b = y;
      }
    }
  }
  if (r < 0) return null;
  l = Math.max(0, l - pad);
  t = Math.max(0, t - pad);
  r = Math.min(width - 1, r + pad);
  b = Math.min(height - 1, b + pad);
  const out = document.createElement("canvas");
  out.width = r - l + 1;
  out.height = b - t + 1;
  out.getContext("2d")!.drawImage(src, l, t, out.width, out.height, 0, 0, out.width, out.height);
  return out.toDataURL("image/png");
}
