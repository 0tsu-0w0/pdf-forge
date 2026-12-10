import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { beforeAll, describe, expect, it } from "vitest";
import { PNG } from "pngjs";
import { FontSubsetter, PdfiumEngine, removeHiddenLayersFromPdf, sanitizePdf, scrubPdf } from "../src";

const require = createRequire(import.meta.url);
let engine: PdfiumEngine;
let subsetter: FontSubsetter;
let fontBytes: Uint8Array;

beforeAll(async () => {
  engine = await PdfiumEngine.create(readFileSync(require.resolve("@embedpdf/pdfium/pdfium.wasm")));
  subsetter = await FontSubsetter.create(readFileSync(require.resolve("harfbuzzjs/dist/harfbuzz-subset.wasm")));
  fontBytes = new Uint8Array(readFileSync(require.resolve("@expo-google-fonts/noto-sans-jp/400Regular/NotoSansJP_400Regular.ttf")));
});

const latin1 = (b: Uint8Array) => new TextDecoder("latin1").decode(b);

/** 手で書いた PDF（オブジェクトの並びから xref を作る） */
function rawPdf(objs: string[], info = 0): Uint8Array {
  let out = "%PDF-1.7\n";
  const offs: number[] = [];
  objs.forEach((o, i) => {
    offs.push(out.length);
    out += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const x = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offs.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R${info ? ` /Info ${info} 0 R` : ""} >>\nstartxref\n${x}\n%%EOF\n`;
  return new TextEncoder().encode(out);
}

function pixel(doc: ReturnType<PdfiumEngine["open"]>, x: number, yUp: number) {
  const r = doc.render(0, 1);
  const i = ((r.height - yUp) * r.width + x) * 4;
  return [r.rgba[i], r.rgba[i + 1], r.rgba[i + 2]];
}

describe("墨消し", () => {
  it("範囲の文字・画像の画素・図形・注釈を取り除き、黒で塗る", () => {
    const doc = engine.createEmpty();
    doc.insertBlankPage(0, { width: 400, height: 400 });
    const font = doc.loadFont(subsetter.subset(fontBytes, "公開ABC秘密の情報"));
    const png = new PNG({ width: 20, height: 20 });
    for (let i = 0; i < 400; i++) png.data.set([255, 0, 0, 255], i * 4);
    doc.editPage(0, (e) => {
      e.addText(font, "公開ABC", 20, [1, 0, 0, 1, 20, 350], [0, 0, 0]);
      e.addText(font, "秘密の情報", 20, [1, 0, 0, 1, 220, 350], [0, 0, 0]);
      // 半分だけ範囲にかかる画像（x 100〜300）、範囲に収まる図形
      e.addImage(new Uint8Array(PNG.sync.write(png)), "png", [200, 0, 0, 100, 100, 100]);
      e.addPath({ segs: [["M", 250, 250], ["L", 280, 250], ["L", 280, 280], ["Z"]], fill: [0, 0, 255] });
    });
    doc.addAnnotations(0, [{ subtype: "square", rect: { left: 300, bottom: 150, right: 350, top: 190 }, color: [0, 200, 0], appearance: "" }]);
    const r = doc.redact(0, [{ left: 210, bottom: 90, right: 390, top: 380 }]);
    expect(r.images).toBe(1);
    expect(r.annotations).toBe(1);
    const saved = doc.save();
    doc.close();

    const out = engine.open(saved);
    expect(out.extractText(0).replace(/\s/g, "")).toBe("公開ABC");
    expect(out.annotationSubtypes(0)).toEqual([]);
    expect(pixel(out, 150, 150)).toEqual([255, 0, 0]); // 範囲の外の画像は残る
    expect(pixel(out, 250, 150)).toEqual([0, 0, 0]); // 範囲は黒
    out.close();
  });

  it("表示座標（/Rotate を反映）で指定できる", () => {
    const doc = engine.createEmpty();
    doc.insertBlankPage(0, { width: 300, height: 200 });
    const font = doc.loadFont(subsetter.subset(fontBytes, "ABCXYZ"));
    doc.editPage(0, (e) => {
      e.addText(font, "ABC", 20, [1, 0, 0, 1, 20, 150], [0, 0, 0]);
      e.addText(font, "XYZ", 20, [1, 0, 0, 1, 200, 20], [0, 0, 0]);
    });
    doc.setRotation(0, 1);
    // 90°回転：元の右下（XYZ）は表示では左下
    const hits = doc.findText(0, "XYZ");
    expect(hits).toHaveLength(1);
    doc.redactDisplay(0, hits[0]);
    expect(doc.extractText(0).replace(/\s/g, "")).toBe("ABC");
    doc.close();
  });
});

const OC_CONTENT = "q 1 0 0 rg 10 10 50 50 re f Q /OC /MC0 BDC q 0 0 1 rg 100 100 50 50 re f Q EMC /OC /MC1 BDC q 0 1 0 rg 200 200 50 50 re f Q EMC";
const fixture = () =>
  rawPdf(
    [
      "<< /Type /Catalog /Pages 2 0 R /OCProperties << /OCGs [6 0 R 7 0 R] /D << /OFF [6 0 R] >> >> /Names << /JavaScript << /Names [(a) 10 0 R] >> /EmbeddedFiles << /Names [(f.txt) 11 0 R] >> >> /OpenAction 10 0 R /Metadata 13 0 R >>",
      "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
      "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 300] /Contents 4 0 R /Resources << /Properties << /MC0 6 0 R /MC1 7 0 R >> >> /Annots [5 0 R 8 0 R] /AA << /O 10 0 R >> >>",
      `<< /Length ${OC_CONTENT.length} >>\nstream\n${OC_CONTENT}\nendstream`,
      "<< /Type /Annot /Subtype /Link /Rect [0 0 50 50] /A << /S /JavaScript /JS (app.alert\\(2\\)) >> >>",
      "<< /Type /OCG /Name (Hidden) >>",
      "<< /Type /OCG /Name (Shown) >>",
      "<< /Type /Annot /Subtype /FileAttachment /Rect [250 250 270 270] /FS 11 0 R >>",
      "<< /Title (SecretTitle) /Author (Someone) >>",
      "<< /S /JavaScript /JS (app.alert\\(1\\)) >>",
      "<< /Type /Filespec /F (f.txt) /EF << /F 12 0 R >> >>",
      "<< /Type /EmbeddedFile /Length 11 >>\nstream\nhello-attac\nendstream",
      "<< /Type /Metadata /Subtype /XML /Length 8 >>\nstream\nxmp-data\nendstream",
    ],
    9,
  );

describe("情報の削除", () => {
  it("非表示のレイヤーの中身だけを取り除く（見えているものは残す）", () => {
    const r = removeHiddenLayersFromPdf(engine, fixture());
    expect(r.removed).toBe(1);
    const doc = engine.open(r.bytes);
    expect(doc.removeHiddenLayers(engine.open(r.bytes))).toBe(0);
    doc.close();
    // 取り込み直してレイヤーの設定がなくなっても、非表示だったものは出てこない
    const out = engine.createEmpty();
    const src = engine.open(r.bytes);
    out.importPages(src, [0], 0);
    expect(pixel(out, 125, 125)).toEqual([255, 255, 255]);
    expect(pixel(out, 225, 225)).toEqual([0, 255, 0]);
    expect(pixel(out, 30, 30)).toEqual([255, 0, 0]);
    out.close();
    src.close();
  });

  it("メタデータ・添付ファイル・JavaScript を取り除く", () => {
    const pdf = engine.open(fixture());
    const saved = pdf.save();
    pdf.close();
    const r = sanitizePdf(engine, saved, { metadata: true, attachments: true, javascript: true });
    expect(r.report).toEqual({ scripts: 2, metadata: 2, attachments: 2 });
    const text = latin1(r.bytes);
    for (const s of ["app.alert", "xmp-data", "SecretTitle", "Someone", "EmbeddedFile"]) expect(text).not.toContain(s);
    const doc = engine.open(r.bytes);
    expect(doc.attachmentCount()).toBe(0);
    expect(doc.annotationSubtypes(0)).toEqual(["other:2"]);
    expect(doc.getMeta("Title")).toBe("");
    doc.close();
  });

  it("選ばなかったものは残す", () => {
    const pdf = engine.open(fixture());
    const saved = pdf.save();
    pdf.close();
    const r = sanitizePdf(engine, saved, { javascript: true });
    expect(latin1(r.bytes)).not.toContain("app.alert");
    const doc = engine.open(r.bytes);
    expect(doc.attachmentCount()).toBe(1);
    expect(doc.getMeta("Title")).toBe("SecretTitle");
    doc.close();
  });

  it("ストリームの中身は読み飛ばす（同じ文字列があっても壊さない）", () => {
    const content = "BT /F1 12 Tf (/JS /Metadata) Tj ET";
    const pdf = rawPdf([
      "<< /Type /Catalog /Pages 2 0 R >>",
      "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
      "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Contents 4 0 R >>",
      `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
    ]);
    const r = scrubPdf(pdf, { javascript: true, metadata: true });
    expect(latin1(r.bytes)).toBe(latin1(pdf));
    expect(r.scripts + r.metadata).toBe(0);
  });
});
