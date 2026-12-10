import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { beforeAll, describe, expect, it } from "vitest";
import { PNG } from "pngjs";
import jpeg from "jpeg-js";
import { compressPdf, downscale, imagePlan, COMPRESSION_PRESETS, PdfiumEngine, type JpegEncoder } from "../src";

const require = createRequire(import.meta.url);
let engine: PdfiumEngine;

const encode: JpegEncoder = (rgba, width, height, quality) =>
  new Uint8Array(jpeg.encode({ data: rgba, width, height }, Math.round(quality * 100)).data);

/** 写真のようななめらかな画像（左が赤、右が青のグラデーション＋模様） */
function photoPng(w: number, h: number): Uint8Array {
  const png = new PNG({ width: w, height: h });
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      const t = x / w;
      png.data[i] = Math.round(255 * (1 - t));
      png.data[i + 1] = Math.round(128 + 100 * Math.sin(x / 13) * Math.cos(y / 17));
      png.data[i + 2] = Math.round(255 * t);
      png.data[i + 3] = 255;
    }
  return new Uint8Array(PNG.sync.write(png));
}

/** 400×300pt のページ2枚に、大きな画像を 200×150pt で置いた PDF（約 400dpi） */
function imagePdf(): Uint8Array {
  const doc = engine.createEmpty();
  const png = photoPng(1100, 825);
  for (let i = 0; i < 2; i++) {
    doc.insertBlankPage(i, { width: 400, height: 300 });
    doc.editPage(i, (e) => e.addImage(png, "png", [200, 0, 0, 150, 100, 75]));
  }
  const bytes = doc.save();
  doc.close();
  return bytes;
}

function pixelAt(bytes: Uint8Array, x: number, y: number) {
  const doc = engine.open(bytes);
  const { width, rgba } = doc.render(0, 1);
  doc.close();
  const i = (y * width + x) * 4;
  return [rgba[i], rgba[i + 1], rgba[i + 2]];
}

beforeAll(async () => {
  engine = await PdfiumEngine.create(readFileSync(require.resolve("@embedpdf/pdfium/pdfium.wasm")));
});

describe("compress", () => {
  it("画像の扱い：高解像度は縮める・JPEG はそのまま・透明や白黒は触らない", () => {
    const base = { width: 2000, height: 1500, dpi: 400, bitsPerPixel: 24, filters: ["FlateDecode"], transparent: false };
    expect(imagePlan(base, COMPRESSION_PRESETS.medium)).toEqual({ width: 750, height: 563 });
    expect(imagePlan({ ...base, dpi: 120 }, COMPRESSION_PRESETS.medium)).toEqual({ width: 2000, height: 1500 });
    expect(imagePlan({ ...base, dpi: 120 }, COMPRESSION_PRESETS.low)).toBeNull();
    expect(imagePlan({ ...base, dpi: 120, filters: ["DCTDecode"] }, COMPRESSION_PRESETS.medium)).toBeNull();
    expect(imagePlan({ ...base, dpi: 120, filters: ["DCTDecode"] }, COMPRESSION_PRESETS.high)).toEqual({ width: 1667, height: 1250 });
    // 強は、縮めなくても JPEG を低い画質で付け直す
    expect(imagePlan({ ...base, dpi: 90, filters: ["DCTDecode"] }, COMPRESSION_PRESETS.high)).toEqual({ width: 2000, height: 1500 });
    expect(imagePlan({ ...base, transparent: true }, COMPRESSION_PRESETS.high)).toBeNull();
    expect(imagePlan({ ...base, bitsPerPixel: 1 }, COMPRESSION_PRESETS.high)).toBeNull();
    expect(imagePlan({ ...base, width: 40, height: 40 }, COMPRESSION_PRESETS.high)).toBeNull();
  });

  it("縮小は面積平均", () => {
    const rgba = new Uint8Array([0, 0, 0, 255, 255, 255, 255, 255, 100, 100, 100, 255, 100, 100, 100, 255]);
    expect(Array.from(downscale({ width: 4, height: 1, rgba }, 2, 1))).toEqual([128, 128, 128, 255, 100, 100, 100, 255]);
  });

  it("強・中・弱の順に小さくなり、見た目（配置・色）は保たれる", async () => {
    const src = imagePdf();
    const sizes: number[] = [];
    for (const level of ["low", "medium", "high"] as const) {
      const r = await compressPdf(engine, src, level, encode);
      expect(r.images).toBe(2);
      expect(r.bytes.byteLength).toBeLessThan(src.byteLength * 0.5);
      sizes.push(r.bytes.byteLength);
      // 画像の左端は赤、右端は青、外側は白のまま
      const [lr, , lb] = pixelAt(r.bytes, 110, 150);
      const [rr, , rb] = pixelAt(r.bytes, 290, 150);
      expect(lr).toBeGreaterThan(200);
      expect(lb).toBeLessThan(60);
      expect(rb).toBeGreaterThan(200);
      expect(rr).toBeLessThan(60);
      expect(pixelAt(r.bytes, 50, 50)).toEqual([255, 255, 255]);
      const doc = engine.open(r.bytes);
      expect(doc.pageCount).toBe(2);
      doc.close();
    }
    expect(sizes[1]).toBeLessThan(sizes[0]);
    expect(sizes[2]).toBeLessThan(sizes[1]);
  });

  it("2回目は縮めるものがない。小さくならなければ元のまま", async () => {
    const once = await compressPdf(engine, imagePdf(), "medium", encode);
    const twice = await compressPdf(engine, once.bytes, "medium", encode);
    expect(twice.images).toBe(0);
    expect(twice.bytes).toBe(once.bytes);
  });

  it("文字だけの PDF は画像の差し替えなし、finish で保護を付けられる", async () => {
    const doc = engine.createEmpty();
    doc.insertBlankPage(0, { width: 200, height: 200 });
    const plain = doc.save();
    doc.close();
    const r = await compressPdf(engine, plain, "high", encode, { finish: (d) => d.setEncryption("pw", "pw", -4) });
    expect(r.images).toBe(0);
    expect(() => engine.open(r.bytes)).toThrow();
    const out = engine.open(r.bytes, "pw");
    expect(out.isEncrypted).toBe(true);
    out.close();
  });
});
