import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { FontSubsetter, PdfiumEngine, type PdfDocument } from "../src";

const require = createRequire(import.meta.url);
const fixtures = join(__dirname, "../../../spike/fixtures");
let engine: PdfiumEngine;
let subsetter: FontSubsetter;
let fontBytes: Uint8Array;

beforeAll(async () => {
  engine = await PdfiumEngine.create(readFileSync(require.resolve("@embedpdf/pdfium/pdfium.wasm")));
  subsetter = await FontSubsetter.create(readFileSync(require.resolve("harfbuzzjs/dist/harfbuzz-subset.wasm")));
  fontBytes = new Uint8Array(readFileSync(require.resolve("@expo-google-fonts/noto-sans-jp/400Regular/NotoSansJP_400Regular.ttf")));
});

const reopen = (doc: PdfDocument) => {
  const bytes = doc.save();
  doc.close();
  return engine.open(bytes);
};

describe("文字の直接編集", () => {
  it("行のまとまりを取り出し、書き換えると同じ位置・大きさで置き換わる", () => {
    const doc = engine.open(new Uint8Array(readFileSync(join(fixtures, "form-1.pdf"))));
    const blocks = doc.textBlocks(0);
    const name = blocks.find((b) => b.text === "氏名")!;
    expect(name).toBeTruthy();
    expect(name.fontSize).toBe(12);
    const others = blocks.filter((b) => b !== name).map((b) => b.text);
    const font = doc.loadFont(subsetter.subset(fontBytes, "お名前"));
    doc.replaceTextBlock(0, name.objects, "お名前", font);
    const out = reopen(doc);
    const after = out.textBlocks(0);
    const edited = after.find((b) => b.text === "お名前")!;
    expect(edited).toBeTruthy();
    expect(edited.fontSize).toBeCloseTo(12, 1);
    expect(Math.abs(edited.rect.left - name.rect.left)).toBeLessThan(2);
    expect(Math.abs(edited.rect.bottom - name.rect.bottom)).toBeLessThan(3);
    // ほかの文字はそのまま
    expect(after.map((b) => b.text).filter((t) => t !== "お名前").sort()).toEqual(others.sort());
    expect(out.extractText(0)).not.toContain("氏名");
    out.close();
  });

  it("同じベースラインに続くオブジェクトを1行にまとめ、色と回転を保つ（/Rotate 90°）", () => {
    const doc = engine.createEmpty();
    doc.insertBlankPage(0, { width: 400, height: 300 });
    doc.setRotation(0, 1);
    const font = doc.loadFont(subsetter.subset(fontBytes, "Hello World 合計別の行変更後"));
    doc.editPage(0, (e) => {
      e.addText(font, "Hello", 14, [1, 0, 0, 1, 50, 200], [200, 0, 0]);
      e.addText(font, "World", 14, [1, 0, 0, 1, 95, 200], [200, 0, 0]);
      e.addText(font, "別の行", 14, [1, 0, 0, 1, 50, 150], [0, 0, 0]);
    });
    const saved = reopen(doc);
    const blocks = saved.textBlocks(0);
    expect(blocks.map((b) => b.text)).toEqual(["Hello World", "別の行"]);
    expect(blocks[0].objects).toHaveLength(2);
    expect(blocks[0].color).toEqual([200, 0, 0]);
    // 90° 回した表示では縦長の範囲になる
    expect(blocks[0].rect.bottom - blocks[0].rect.top).toBeGreaterThan(blocks[0].rect.right - blocks[0].rect.left);
    const f2 = saved.loadFont(subsetter.subset(fontBytes, "変更後"));
    saved.replaceTextBlock(0, blocks[0].objects, "変更後", f2);
    const out = reopen(saved);
    const after = out.textBlocks(0);
    expect(after.map((b) => b.text).sort()).toEqual(["別の行", "変更後"]);
    const edited = after.find((b) => b.text === "変更後")!;
    expect(edited.color).toEqual([200, 0, 0]);
    // 書き出し（上端）と列の位置が同じ
    expect(Math.abs(edited.rect.top - blocks[0].rect.top)).toBeLessThan(2);
    expect(Math.abs(edited.rect.left - blocks[0].rect.left)).toBeLessThan(2);
    out.close();
  });

  it("空にすると取り除くだけ", () => {
    const doc = engine.open(new Uint8Array(readFileSync(join(fixtures, "letter-3.pdf"))));
    const [b] = doc.textBlocks(0);
    doc.replaceTextBlock(0, b.objects, "", 0);
    const out = reopen(doc);
    expect(out.textBlocks(0)).toHaveLength(0);
    out.close();
  });
});
