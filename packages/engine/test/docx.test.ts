import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { strFromU8, unzipSync } from "fflate";
import { beforeAll, describe, expect, it } from "vitest";
import { buildDocx, encodePng, paragraphs, PdfiumEngine, pdfToDocx, type DocxText } from "../src";

const require = createRequire(import.meta.url);
const fixtures = join(__dirname, "../../../spike/fixtures");
let engine: PdfiumEngine;

beforeAll(async () => {
  engine = await PdfiumEngine.create(readFileSync(require.resolve("@embedpdf/pdfium/pdfium.wasm")));
});

const line = (text: string, top: number, left = 50, right = 500, fontSize = 10): DocxText => ({
  kind: "text",
  text,
  rect: { left, top, right, bottom: top + fontSize },
  fontSize,
  color: [0, 0, 0],
});

describe("PDF → Word", () => {
  it("折り返しで続く行は1つの段落にし、同じ高さに並ぶ行はタブでつなぐ", () => {
    const ps = paragraphs([
      line("見出し", 40, 50, 150, 20),
      line("This is a long para-", 80),
      line("graph 続きの行", 92, 50, 300),
      line("次の段落", 130, 50, 200),
      line("B", 160, 200, 210),
      line("A", 159.5, 100, 110),
    ]);
    expect(ps.map((p) => p.text)).toEqual(["見出し", "This is a long paragraph 続きの行", "次の段落", "A\tB"]);
    expect(ps[3].tabs).toEqual([200]);
  });

  it("ページの文字・画像・大きさから .docx を作る（文字のないページはページの画像）", () => {
    const doc = engine.open(new Uint8Array(readFileSync(join(fixtures, "form-1.pdf"))));
    const scan = engine.open(new Uint8Array(readFileSync(join(fixtures, "scan-2.pdf"))));
    doc.importPages(scan, [0]);
    scan.close();
    const pages: number[] = [];
    const bytes = pdfToDocx(doc, { title: "テスト", onPage: (n) => pages.push(n) });
    doc.close();
    expect(pages).toEqual([1, 2]);
    const files = unzipSync(bytes);
    const xml = strFromU8(files["word/document.xml"]);
    for (const t of ["申込書（フォームのテスト）", "氏名", "同意する"]) expect(xml).toContain(t);
    expect(xml.match(/<w:sectPr>/g)).toHaveLength(2);
    expect(xml).toContain('w:w="11906"'); // A4 の幅（twip）
    expect(Object.keys(files).filter((f) => f.startsWith("word/media/"))).toHaveLength(1);
    expect(strFromU8(files["docProps/core.xml"])).toContain("テスト");
    expect(strFromU8(files["word/_rels/document.xml.rels"])).toContain("media/image1.png");
  });

  it("文字の大きさ・色・太字を写し、XML で使えない文字は除く", () => {
    const bytes = buildDocx([
      { width: 300, height: 400, items: [{ ...line("赤い<太字>&\u0001", 40, 40, 200, 14), color: [255, 0, 0], bold: true }] },
    ]);
    const xml = strFromU8(unzipSync(bytes)["word/document.xml"]);
    expect(xml).toContain('<w:sz w:val="28"/>');
    expect(xml).toContain('<w:color w:val="FF0000"/>');
    expect(xml).toContain("<w:b/>");
    expect(xml).toContain("赤い&lt;太字&gt;&amp;</w:t>");
  });

  it("PNG を作る", () => {
    const png = encodePng(2, 1, new Uint8Array([255, 0, 0, 255, 0, 0, 255, 255]));
    expect([...png.subarray(0, 8)]).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
    const doc = engine.createEmpty();
    doc.insertBlankPage(0, { width: 100, height: 100 });
    doc.editPage(0, (e) => e.addImage(png, "png", [20, 0, 0, 10, 10, 10]));
    const img = doc.pageImages(0);
    expect(img).toHaveLength(1);
    expect([img[0].width, img[0].height]).toEqual([2, 1]);
    expect([...img[0].rgba.subarray(0, 8)]).toEqual([255, 0, 0, 255, 0, 0, 255, 255]);
    doc.close();
  });
});
