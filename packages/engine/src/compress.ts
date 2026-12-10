/**
 * PDF を小さくする（C-03）。
 *
 * - 画像：ページ上の解像度が目安より高ければ縮小し、JPEG で埋め込み直す（強・中は JPEG 以外の写真も JPEG にする）
 * - 未使用オブジェクト：書き出しのときに元文書から使うページだけを取り込めば、参照されないものは残らない
 *   （exportDocument の inPlace: false。ここでは扱わない）
 *
 * JPEG の符号化は環境ごとに違う（ブラウザは OffscreenCanvas）ので、呼び出し側から渡す。
 */
import type { PdfDocument, PdfiumEngine, PdfImage } from "./pdfium-engine";
import { ExportAbortedError } from "./export";

export type CompressionLevel = "high" | "medium" | "low";

export interface CompressionPreset {
  /** これより高い解像度（dpi）の画像を、この解像度まで縮める */
  dpi: number;
  /** JPEG の画質（0〜1） */
  quality: number;
  /** 縮める必要がなくても、JPEG 以外の写真を JPEG にするか */
  recode: boolean;
  /** 縮める必要がなくても、JPEG をこの画質で付け直すか（小さくなるときだけ差し替わる） */
  recodeJpeg: boolean;
}

export const COMPRESSION_PRESETS: Record<CompressionLevel, CompressionPreset> = {
  high: { dpi: 100, quality: 0.6, recode: true, recodeJpeg: true },
  medium: { dpi: 150, quality: 0.75, recode: true, recodeJpeg: false },
  low: { dpi: 220, quality: 0.85, recode: false, recodeJpeg: false },
};

/** RGBA の画素を JPEG にする */
export type JpegEncoder = (rgba: Uint8Array, width: number, height: number, quality: number) => Promise<Uint8Array> | Uint8Array;

export interface CompressOptions {
  password?: string;
  signal?: AbortSignal;
  onProgress?: (done: number, total: number) => void;
}

export interface CompressResult {
  bytes: Uint8Array;
  /** 縮めた・埋め込み直した画像の数 */
  images: number;
}

/** 小さすぎる画像（アイコンなど）は触らない */
const MIN_PIXELS = 64 * 64;
/** これだけ小さくならなければ差し替えない */
const MIN_GAIN = 0.9;

/** 画像をどう扱うか。null なら触らない */
export function imagePlan(img: Pick<PdfImage, "width" | "height" | "dpi" | "bitsPerPixel" | "filters" | "transparent">, preset: CompressionPreset): { width: number; height: number } | null {
  if (img.transparent) return null;
  // 白黒（1bit）の画像は JPEG にすると大きくなる
  if (img.bitsPerPixel < 8) return null;
  if (img.width * img.height < MIN_PIXELS) return null;
  const isJpeg = img.filters.includes("DCTDecode") || img.filters.includes("JPXDecode");
  const factor = img.dpi > preset.dpi * 1.05 ? preset.dpi / img.dpi : 1;
  if (factor === 1 && (isJpeg ? !preset.recodeJpeg : !preset.recode)) return null;
  return { width: Math.max(1, Math.round(img.width * factor)), height: Math.max(1, Math.round(img.height * factor)) };
}

/** 面積平均で縮小する（RGBA） */
export function downscale(src: { width: number; height: number; rgba: Uint8Array }, width: number, height: number): Uint8Array {
  if (width === src.width && height === src.height) return src.rgba;
  const out = new Uint8Array(width * height * 4);
  const sx = src.width / width;
  const sy = src.height / height;
  for (let y = 0; y < height; y++) {
    const y0 = Math.floor(y * sy);
    const y1 = Math.max(y0 + 1, Math.min(src.height, Math.floor((y + 1) * sy)));
    for (let x = 0; x < width; x++) {
      const x0 = Math.floor(x * sx);
      const x1 = Math.max(x0 + 1, Math.min(src.width, Math.floor((x + 1) * sx)));
      let r = 0;
      let g = 0;
      let b = 0;
      for (let yy = y0; yy < y1; yy++) {
        let i = (yy * src.width + x0) * 4;
        for (let xx = x0; xx < x1; xx++, i += 4) {
          r += src.rgba[i];
          g += src.rgba[i + 1];
          b += src.rgba[i + 2];
        }
      }
      const n = (y1 - y0) * (x1 - x0);
      const o = (y * width + x) * 4;
      out[o] = Math.round(r / n);
      out[o + 1] = Math.round(g / n);
      out[o + 2] = Math.round(b / n);
      out[o + 3] = 255;
    }
  }
  return out;
}

/**
 * 書き出し済みの PDF の画像を縮めて保存し直す。
 * 保存の前に finish で文書情報・パスワード保護などを付け直せる（入力は保護なしで書き出しておく）。
 */
export async function compressPdf(
  engine: PdfiumEngine,
  pdf: Uint8Array,
  level: CompressionLevel,
  encodeJpeg: JpegEncoder,
  options: CompressOptions & { finish?: (doc: PdfDocument) => void } = {},
): Promise<CompressResult> {
  const preset = COMPRESSION_PRESETS[level];
  const doc = engine.open(pdf, options.password ?? "");
  try {
    let images = 0;
    const n = doc.pageCount;
    for (let i = 0; i < n; i++) {
      if (options.signal?.aborted) throw new ExportAbortedError();
      images += await doc.replaceImages(i, async (img) => {
        const plan = imagePlan(img, preset);
        if (!plan) return null;
        const px = img.pixels();
        if (!px) return null;
        const rgba = downscale(px, plan.width, plan.height);
        const jpeg = await encodeJpeg(rgba, plan.width, plan.height, preset.quality);
        return jpeg.byteLength < img.rawSize * MIN_GAIN ? jpeg : null;
      });
      options.onProgress?.(i + 1, n);
    }
    // 何も縮められず、付け直すものもなければ元のまま（保存し直すと大きくなることもある）
    if (!images && !options.finish) return { bytes: pdf, images };
    options.finish?.(doc);
    const bytes = doc.save();
    return bytes.byteLength < pdf.byteLength || options.finish ? { bytes, images } : { bytes: pdf, images: 0 };
  } finally {
    doc.close();
  }
}
