import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { beforeAll, describe, expect, it } from "vitest";
import { FontSubsetter, PdfiumEngine } from "../src";

const require = createRequire(import.meta.url);
let engine: PdfiumEngine;
let subsetter: FontSubsetter;
let fontBytes: Uint8Array;

beforeAll(async () => {
  engine = await PdfiumEngine.create(readFileSync(require.resolve("@embedpdf/pdfium/pdfium.wasm")));
  subsetter = await FontSubsetter.create(readFileSync(require.resolve("harfbuzzjs/dist/harfbuzz-subset.wasm")));
  fontBytes = new Uint8Array(readFileSync(require.resolve("@expo-google-fonts/noto-sans-jp/400Regular/NotoSansJP_400Regular.ttf")));
});

describe("見えない文字の層（OCR）", () => {
  it.each([0, 1, 2, 3] as const)("範囲に合わせて置き、検索・抽出できて見た目は変わらない（/Rotate %i×90°）", (rot) => {
    const doc = engine.createEmpty();
    doc.insertBlankPage(0, { width: 400, height: 300 });
    doc.setRotation(0, rot);
    const lines = [
      { text: "Hello OCR", rect: { left: 40, top: 30, right: 200, bottom: 50 } },
      { text: "見積書 第3号", rect: { left: 40, top: 80, right: 260, bottom: 104 } },
      { text: "   ", rect: { left: 0, top: 0, right: 10, bottom: 10 } },
    ];
    const font = doc.loadFont(subsetter.subset(fontBytes, lines.map((l) => l.text).join("")));
    expect(doc.addTextLayer(0, font, lines)).toBe(2);
    const saved = doc.save();
    doc.close();

    const out = engine.open(saved);
    const { rgba } = out.render(0, 1);
    expect(rgba.every((v) => v === 255)).toBe(true);
    const text = out.extractText(0);
    expect(text).toContain("Hello OCR");
    expect(text.replace(/\s/g, "")).toContain("見積書第3号");
    for (const l of lines.slice(0, 2)) {
      const hit = out.findText(0, l.text.split(" ")[0])[0];
      expect(hit?.length).toBeGreaterThan(0);
      const r = hit[0];
      expect(Math.abs(r.left - l.rect.left)).toBeLessThan(4);
      expect(r.top).toBeGreaterThan(l.rect.top - 6);
      expect(r.bottom).toBeLessThan(l.rect.bottom + 6);
    }
    // 行の右端まで伸ばしてある
    const last = out.findText(0, "OCR")[0][0];
    expect(Math.abs(last.right - 200)).toBeLessThan(4);
    out.close();
  });
});
