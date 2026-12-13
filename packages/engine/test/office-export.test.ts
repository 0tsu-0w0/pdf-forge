import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { strFromU8, unzipSync } from "fflate";
import { beforeAll, describe, expect, it } from "vitest";
import { blocksToTable, buildXlsx, columnName, FontSubsetter, PdfiumEngine, pdfToPptx, pdfToXlsx } from "../src";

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

const cell = (text: string, left: number, top: number, right = left + text.length * 6) => ({ text, rect: { left, top, right, bottom: top + 10 }, fontSize: 10, fontName: "" });

/** 見積書のような表の PDF（数字は右寄せ） */
function tablePdf() {
  const doc = engine.createEmpty();
  doc.insertBlankPage(0, { width: 595, height: 842 });
  const rows = [
    ["品名", "数量", "金額"],
    ["りんご", "3", "360"],
    ["みかん", "10", "1,200"],
  ];
  const font = doc.loadFont(subsetter.subset(fontBytes, `見積書${rows.flat().join("")}`));
  doc.editPage(0, (e) => {
    e.addText(font, "見積書", 18, [1, 0, 0, 1, 50, 780], [0, 0, 0]);
    rows.forEach((r, i) => {
      const y = 740 - i * 22;
      e.addText(font, r[0], 10, [1, 0, 0, 1, 50, y], [0, 0, 0]);
      r.slice(1).forEach((v, k) => {
        const right = 300 + k * 100;
        e.addText(font, v, 10, [1, 0, 0, 1, right - doc.measureText(font, v, 10), y], [200, 0, 0]);
      });
    });
  });
  const bytes = doc.save();
  doc.close();
  return bytes;
}

describe("PDF → Excel", () => {
  it("右寄せの数字も同じ列に入れ、見出し・空いた行を残す", () => {
    const t = blocksToTable([
      cell("見積書", 50, 40),
      cell("品名", 50, 80),
      cell("数量", 250, 80),
      cell("3", 290, 100, 296),
      cell("りんご", 50, 100),
      cell("10", 284, 120, 296),
      cell("みかん", 50, 120),
      cell("合計", 50, 140),
      cell("13", 284, 140, 296),
    ]);
    expect(t.rows.map((r) => r.map((c) => c?.text ?? null))).toEqual([["見積書"], [], ["品名", "数量"], ["りんご", "3"], ["みかん", "10"], ["合計", "13"]]);
    expect(t.widths).toHaveLength(2);
  });

  it("ページごとのシートにし、数字は数値のセルにする", () => {
    const doc = engine.open(tablePdf());
    const files = unzipSync(pdfToXlsx(doc, { title: "見積" }));
    doc.close();
    const sheet = strFromU8(files["xl/worksheets/sheet1.xml"]);
    expect(strFromU8(files["xl/workbook.xml"])).toContain('name="1ページ"');
    expect(sheet).toContain("<t xml:space=\"preserve\">見積書</t>");
    expect(sheet).toMatch(/<c r="C5"><v>1200<\/v><\/c>/);
    expect(sheet).toMatch(/<c r="B4"><v>3<\/v><\/c>/);
    expect(sheet).toContain('<c r="A5" t="inlineStr"><is><t xml:space="preserve">みかん</t>');
  });

  it("列の名前・シート名", () => {
    expect([0, 25, 26, 701, 702].map(columnName)).toEqual(["A", "Z", "AA", "ZZ", "AAA"]);
    const wb = strFromU8(unzipSync(buildXlsx([{ name: "a/b", rows: [], widths: [] }, { name: "ab", rows: [], widths: [] }]))["xl/workbook.xml"]);
    expect(wb).toContain('name="ab"');
    expect(wb).toContain('name="ab(2)"');
  });
});

describe("PDF → PowerPoint", () => {
  it("ページごとのスライドに、文字を除いた背景の画像と、編集できる文字を置く", () => {
    const bytes = new Uint8Array(readFileSync(join(fixtures, "landscape-2.pdf")));
    const doc = engine.open(bytes);
    const bg = engine.open(bytes);
    const files = unzipSync(pdfToPptx(doc, bg, { title: "横" }));
    doc.close();
    bg.close();
    const pres = strFromU8(files["ppt/presentation.xml"]);
    expect(pres.match(/<p:sldId /g)).toHaveLength(2);
    const [, cx, cy] = /<p:sldSz cx="(\d+)" cy="(\d+)"/.exec(pres)!.map(Number);
    expect(Math.abs(cx / 12700 - 842)).toBeLessThan(1); // 横向き A4
    expect(Math.abs(cy / 12700 - 595)).toBeLessThan(1);
    const slide = strFromU8(files["ppt/slides/slide1.xml"]);
    expect(slide).toContain("横向きA4 1ページ目");
    expect(slide).toContain('sz="2800"');
    expect(files["ppt/media/page1.png"].length).toBeGreaterThan(100);
    expect(strFromU8(files["ppt/slides/_rels/slide1.xml.rels"])).toContain("../media/page1.png");
    expect(files["ppt/theme/theme1.xml"]).toBeTruthy();
  });

  it("文字を取り除いた背景には文字が残らない", () => {
    const doc = engine.open(tablePdf());
    expect(doc.removeAllText(0)).toBe(10);
    expect(doc.extractText(0).trim()).toBe("");
    doc.close();
  });
});
