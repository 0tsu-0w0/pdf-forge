import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { beforeAll, describe, expect, it } from "vitest";
import { PNG } from "pngjs";
import {
  blankPage,
  cropPages,
  duplicatePages,
  insertPages,
  movePages,
  newId,
  PAPER_SIZES,
  pageGeometry,
  pagesFromSource,
  resizePages,
  rotatePages,
  setDecoration,
  addOutlineNode,
  editableOutline,
  moveOutlineNode,
  updateOutlineNode,
  addField,
  createField,
  createImageStamp,
  createStamp,
  stampBorderWidth,
  uniqueFieldName,
  usedFieldNames,
  type DocumentState,
  type PageRef,
  type SourceInfo,
} from "@pdf-forge/core";
import { exportDocument, splitDocument, ExportAbortedError, permissionBits, FontSubsetter, PasswordError, PdfiumEngine, type ExportImage } from "../src";

const require = createRequire(import.meta.url);
const A4 = PAPER_SIZES.A4;
const LETTER = PAPER_SIZES.Letter;

let engine: PdfiumEngine;
let subsetter: FontSubsetter;
let fontBytes: Uint8Array;
let red: ExportImage;

/** 各ページに「<label>-<n>」と書いたテスト用PDF */
function makePdf(label: string, sizes: { width: number; height: number }[], rotations: (0 | 1 | 2 | 3)[] = []): Uint8Array {
  const doc = engine.createEmpty();
  const font = doc.loadFont(subsetter.subset(fontBytes, `${label}-0123456789`));
  sizes.forEach((s, i) => {
    doc.insertBlankPage(i, s);
    doc.editPage(i, (e) => e.addText(font, `${label}-${i + 1}`, 24, [1, 0, 0, 1, 40, s.height - 60], [0, 0, 0]));
    if (rotations[i]) doc.setRotation(i, rotations[i]);
  });
  const bytes = doc.save();
  doc.close();
  return bytes;
}

function sourceInfo(id: string, bytes: Uint8Array): SourceInfo {
  const doc = engine.open(bytes);
  const pages = Array.from({ length: doc.pageCount }, (_, i) => ({ size: doc.pageSize(i) }));
  doc.close();
  return { id, name: `${id}.pdf`, pageCount: pages.length, pages };
}

function redPng(): Uint8Array {
  const png = new PNG({ width: 4, height: 4 });
  for (let i = 0; i < 16; i++) png.data.set([255, 0, 0, 255], i * 4);
  return new Uint8Array(PNG.sync.write(png));
}

/** 表示座標 (x, y)（pt、左上原点）の画素の色 */
function pixelAt(doc: ReturnType<PdfiumEngine["open"]>, index: number, x: number, y: number) {
  const { width, rgba } = doc.render(index, 1);
  const i = (Math.round(y) * width + Math.round(x)) * 4;
  return [rgba[i], rgba[i + 1], rgba[i + 2]];
}

beforeAll(async () => {
  engine = await PdfiumEngine.create(readFileSync(require.resolve("@embedpdf/pdfium/pdfium.wasm")));
  subsetter = await FontSubsetter.create(readFileSync(require.resolve("harfbuzzjs/dist/harfbuzz-subset.wasm")));
  fontBytes = new Uint8Array(
    readFileSync(require.resolve("@expo-google-fonts/noto-sans-jp/400Regular/NotoSansJP_400Regular.ttf")),
  );
  red = { bytes: redPng(), kind: "png" };
});

describe("exportDocument", () => {
  it("並べ替え・削除・空白挿入・複製・他ファイルの結合", async () => {
    const a = makePdf("A", [A4, A4, A4]);
    const b = makePdf("B", [LETTER]);
    const sa = sourceInfo("a", a);
    const sb = sourceInfo("b", b);
    let s: DocumentState = { pages: [...pagesFromSource(sa), ...pagesFromSource(sb)] };
    const [a1, a2, a3, b1] = s.pages.map((p) => p.id);
    s = movePages(s, [b1], a1); // B-1, A-1, A-2, A-3
    s = { pages: s.pages.filter((p) => p.id !== a2) }; // B-1, A-1, A-3
    s = insertPages(s, 2, [blankPage(A4)]); // B-1, A-1, 空白, A-3
    s = duplicatePages(s, [a3]).state; // B-1, A-1, 空白, A-3, A-3

    const bytes = await exportDocument(engine, s, new Map([["a", { bytes: a }], ["b", { bytes: b }]]), new Map());
    const doc = engine.open(bytes);
    const texts = Array.from({ length: doc.pageCount }, (_, i) => doc.extractText(i).trim());
    expect(texts).toEqual(["B-1", "A-1", "", "A-3", "A-3"]);
    expect(doc.pageSize(0).width).toBeCloseTo(LETTER.width, 0);
    doc.close();
  });

  // 元ページの /Rotate（0 と 90）× 追加の回転 × サイズ変更の有無の、すべての組み合わせで
  // 「画面で置いた位置」に画像が出ることを画素で確かめる
  const cases: { srcRot: 0 | 1; extra: 0 | 90 | 180 | 270; resize: boolean }[] = [];
  for (const srcRot of [0, 1] as const)
    for (const extra of [0, 90, 180, 270] as const) for (const resize of [false, true]) cases.push({ srcRot, extra, resize });

  it.each(cases)("オーバーレイの位置：元の回転 $srcRot×90° / 追加 $extra° / サイズ変更 $resize", async ({ srcRot, extra, resize }) => {
    const src = makePdf("R", [{ width: 400, height: 300 }], [srcRot]);
    const info = sourceInfo("r", src);
    let s: DocumentState = { pages: pagesFromSource(info) };
    const id = s.pages[0].id;
    if (extra) s = rotatePages(s, [id], extra);
    if (resize) s = resizePages(s, [id], { ...A4, mode: "fit", margins: { top: 10, right: 10, bottom: 10, left: 10 } });

    const g = pageGeometry(s.pages[0]);
    const box = { x: 50, y: 60, width: 40, height: 30 };
    const page: PageRef = {
      ...s.pages[0],
      overlays: [{ id: newId("o"), type: "image", imageId: "red", ...box }],
    };
    const bytes = await exportDocument(engine, { pages: [page] }, new Map([["r", { bytes: src }]]), new Map([["red", red]]));

    const doc = engine.open(bytes);
    const size = doc.pageSize(0);
    expect(size.width).toBeCloseTo(g.size.width, 0);
    expect(size.height).toBeCloseTo(g.size.height, 0);
    // 枠の中は赤、枠の少し外は赤でない
    expect(pixelAt(doc, 0, box.x + box.width / 2, box.y + box.height / 2)).toEqual([255, 0, 0]);
    expect(pixelAt(doc, 0, box.x + 3, box.y + 3)).toEqual([255, 0, 0]);
    expect(pixelAt(doc, 0, box.x + box.width + 6, box.y + box.height / 2)).not.toEqual([255, 0, 0]);
    expect(pixelAt(doc, 0, box.x + box.width / 2, box.y - 6)).not.toEqual([255, 0, 0]);
    // 元の文字も残っている
    expect(doc.extractText(0)).toContain("R-1");
    doc.close();
  });

  it("サイズ変更：縦横比を保って中央に配置される", async () => {
    const src = makePdf("L", [{ width: 842, height: 595 }]);
    const info = sourceInfo("l", src);
    let s: DocumentState = { pages: pagesFromSource(info) };
    s = resizePages(s, [s.pages[0].id], { ...A4, mode: "fit", margins: { top: 0, right: 0, bottom: 0, left: 0 } });
    const g = pageGeometry(s.pages[0]);
    const bytes = await exportDocument(engine, s, new Map([["l", { bytes: src }]]), new Map());
    const doc = engine.open(bytes);
    expect(doc.pageSize(0).width).toBeCloseTo(A4.width, 0);
    // 中身の上と下は白い余白
    expect(pixelAt(doc, 0, A4.width / 2, g.offsetY / 2)).toEqual([255, 255, 255]);
    expect(doc.extractText(0)).toContain("L-1");
    doc.close();
  });

  describe("検索・しおり", () => {
    it("文字列を探し、元ページの表示座標で位置を返す（/Rotate も反映）", () => {
      const plain = engine.open(makePdf("Q", [A4, A4]));
      const hits = plain.findText(1, "q-2");
      expect(hits).toHaveLength(1);
      const r = hits[0][0];
      expect(r.left).toBeGreaterThan(35);
      expect(r.left).toBeLessThan(45);
      // ベースラインは上から 60pt（左上原点）
      expect(r.bottom).toBeGreaterThan(55);
      expect(r.bottom).toBeLessThan(70);
      expect(r.top).toBeLessThan(r.bottom - 10);
      expect(plain.findText(1, "q-2", { matchCase: true })).toHaveLength(0);
      expect(plain.findText(0, "Q-")).toHaveLength(1);
      // 右に90°回したページ：中心が回した位置にある
      const turned = engine.open(makePdf("Q", [A4, A4], [0, 1]));
      const t = turned.findText(1, "Q-2")[0][0];
      const [cx, cy] = [(r.left + r.right) / 2, (r.top + r.bottom) / 2];
      expect((t.left + t.right) / 2).toBeCloseTo(A4.height - cy, 0);
      expect((t.top + t.bottom) / 2).toBeCloseTo(cx, 0);
      plain.close();
      turned.close();
    });

    it("しおりを引き継ぐ（並べ替え・削除に合わせて付け替え、分割でも残る）", async () => {
      const doc = engine.open(makePdf("B", [A4, A4, A4, A4]));
      doc.addOutline([
        { title: "第1章", page: 0, children: [{ title: "1.1 節", page: 1, children: [] }] },
        { title: "第2章", page: 2, children: [] },
        { title: "付録", page: 3, children: [] },
      ]);
      const src = doc.save();
      doc.close();
      const info = sourceInfo("b", src);
      const reread = engine.open(src);
      expect(reread.outline()).toEqual([
        { title: "第1章", page: 0, children: [{ title: "1.1 節", page: 1, children: [] }] },
        { title: "第2章", page: 2, children: [] },
        { title: "付録", page: 3, children: [] },
      ]);
      reread.close();
      // 2ページ目を消し、4ページ目を先頭へ
      let s: DocumentState = { pages: pagesFromSource(info) };
      const [p1, p2, , p4] = s.pages;
      s = { ...s, pages: s.pages.filter((p) => p !== p2) };
      s = movePages(s, [p4.id], p1.id);
      const out = await exportDocument(engine, s, new Map([["b", { bytes: src }]]), new Map());
      const o = engine.open(out);
      expect(o.outline()).toEqual([
        { title: "第1章", page: 1, children: [] },
        { title: "第2章", page: 2, children: [] },
        { title: "付録", page: 0, children: [] },
      ]);
      o.close();
      const parts = await splitDocument(engine, out, [[0, 1], [2]], s);
      const second = engine.open(parts[1]);
      expect(second.outline()).toEqual([{ title: "第2章", page: 0, children: [] }]);
      second.close();
      // 引き継がない指定
      const none = engine.open(await exportDocument(engine, s, new Map([["b", { bytes: src }]]), new Map(), { outline: false }));
      expect(none.outline()).toEqual([]);
      none.close();
    });

    it("編集したしおり：元ファイルに直接書き込む保存でも、取り込み直す保存でも置き換わる", async () => {
      const doc = engine.open(makePdf("E", [A4, A4, A4]));
      doc.addOutline([{ title: "旧", page: 0, children: [] }]);
      const src = doc.save();
      doc.close();
      const info = sourceInfo("e", src);
      let s: DocumentState = { pages: pagesFromSource(info) };
      let nodes = editableOutline(s, { e: [{ title: "旧", page: 0, children: [] }] });
      expect(nodes.map((n) => [n.title, n.pageId])).toEqual([["旧", s.pages[0].id]]);
      nodes = updateOutlineNode(nodes, nodes[0].id, { title: "表紙" });
      nodes = addOutlineNode(nodes, { id: "b2", title: "本文", pageId: s.pages[1].id, children: [] }, nodes[0].id);
      nodes = addOutlineNode(nodes, { id: "b3", title: "まとめ", pageId: s.pages[2].id, children: [] }, "b2");
      nodes = moveOutlineNode(nodes, "b3", "indent");
      s = { ...s, outline: nodes };
      const expected = [
        { title: "表紙", page: 0, children: [] },
        { title: "本文", page: 1, children: [{ title: "まとめ", page: 2, children: [] }] },
      ];
      const inPlace = engine.open(await exportDocument(engine, s, new Map([["e", { bytes: src }]]), new Map()));
      expect(inPlace.outline()).toEqual(expected);
      inPlace.close();
      // ページを並べ替えると、しおりはページに付いていく
      const moved = movePages(s, [s.pages[2].id], s.pages[0].id);
      const re = engine.open(await exportDocument(engine, moved, new Map([["e", { bytes: src }]]), new Map()));
      expect(re.outline()).toEqual([
        { title: "表紙", page: 1, children: [] },
        { title: "本文", page: 2, children: [{ title: "まとめ", page: 0, children: [] }] },
      ]);
      re.close();
    });

    it("背景：色・画像をページの内容の下に敷く", async () => {
      const src = makePdf("G", [{ width: 300, height: 200 }, { width: 300, height: 200 }]);
      let s: DocumentState = { pages: pagesFromSource(sourceInfo("g", src)) };
      s = setDecoration(s, "background", { content: { kind: "color", color: "#00ff00" }, opacity: 1, range: "1" });
      const out = engine.open(await exportDocument(engine, s, new Map([["g", { bytes: src }]]), new Map()));
      expect(pixelAt(out, 0, 250, 150)).toEqual([0, 255, 0]);
      // 文字は背景の上に見えている
      const { width, rgba } = out.render(0, 1);
      let dark = 0;
      for (let y = 40; y < 70; y++) for (let x = 40; x < 120; x++) if (rgba[(y * width + x) * 4 + 1] < 100) dark++;
      expect(dark).toBeGreaterThan(20);
      expect(out.extractText(0)).toContain("G-1");
      // 範囲外のページには敷かない
      expect(pixelAt(out, 1, 250, 150)).toEqual([255, 255, 255]);
      out.close();

      // 画像（全体を覆う）・サイズ変更したページ
      let t: DocumentState = { pages: pagesFromSource(sourceInfo("g", src)) };
      t = resizePages(t, [t.pages[1].id], { ...A4, mode: "fit", margins: { top: 0, right: 0, bottom: 0, left: 0 } });
      t = setDecoration(t, "background", { content: { kind: "image", imageId: "red", width: 4, height: 4, fit: "cover" }, opacity: 1, range: "" });
      const out2 = engine.open(await exportDocument(engine, t, new Map([["g", { bytes: src }]]), new Map([["red", red]])));
      expect(pixelAt(out2, 0, 290, 190)).toEqual([255, 0, 0]);
      expect(pixelAt(out2, 1, 5, 5)).toEqual([255, 0, 0]);
      expect(out2.extractText(1)).toContain("G-2");
      out2.close();
    });
  });

  describe("フォーム", () => {
    const formBytes = () => new Uint8Array(readFileSync(new URL("../../../spike/fixtures/form-1.pdf", import.meta.url)));

    it("入力欄の一覧（種類・位置・値・選択肢）", () => {
      const doc = engine.open(formBytes());
      const fields = doc.formFields();
      doc.close();
      expect(fields.map((f) => `${f.name}:${f.type}`)).toEqual(["name:text", "memo:text", "agree:checkbox", "plan:radio", "plan:radio", "plan:radio", "region:combobox"]);
      expect(fields[0].rect).toEqual({ left: 140, top: 108, right: 390, bottom: 130 });
      expect(fields[1].multiline).toBe(true);
      expect(fields[2]).toMatchObject({ checked: false, exportValue: "Yes" });
      expect(fields.filter((f) => f.name === "plan").map((f) => [f.exportValue, f.checked])).toEqual([["A", true], ["B", false], ["C", false]]);
      expect(fields[6]).toMatchObject({ value: "Tokyo", options: ["Tokyo", "Osaka", "Fukuoka"] });
    });

    it("入力した値を入れて保存する（日本語はページに描く）", async () => {
      const bytes = formBytes();
      const info = sourceInfo("f", bytes);
      const s: DocumentState = { pages: pagesFromSource(info), formValues: { f: { name: "山田 太郎", agree: true, plan: "C", region: "Fukuoka", memo: "abc" } } };
      const out = engine.open(await exportDocument(engine, s, new Map([["f", { bytes }]]), new Map(), { font: { bytes: fontBytes, subsetter } }));
      const vals = Object.fromEntries(out.formFields().map((f) => [f.name, f.type === "checkbox" ? f.checked : f.value]));
      expect(vals).toMatchObject({ name: "山田 太郎", agree: true, region: "Fukuoka", memo: "abc" });
      // ページの並びを変えていないので元ファイルに直接書き込み、ラジオのグループも保たれる
      expect(out.formFields().filter((f) => f.name === "plan").map((f) => f.checked)).toEqual([false, false, true]);
      // 日本語の値は、ページの文字として入っている
      expect(out.extractText(0)).toContain("山田 太郎");
      // 焼き込んでも（サイズ変更の経路）ラジオの選択が見た目に出る：C の丸の中心が濃い
      out.flattenPage(0);
      const [r] = pixelAt(out, 0, 269, 317);
      expect(r).toBeLessThan(120);
      const [r2] = pixelAt(out, 0, 149, 317);
      expect(r2).toBeGreaterThan(150);
      out.close();
    });
  });

  describe("注釈", () => {
    function annotated(rotation: 0 | 90 = 0, flattened = false) {
      const base = makePdf("N", [A4]);
      const info = sourceInfo("n", base);
      let s: DocumentState = { pages: pagesFromSource(info) };
      if (rotation) s = rotatePages(s, [s.pages[0].id], rotation);
      // 元ページの座標（左上 100〜200）に赤い太枠、(300, 300) から下に向けて黄色のハイライト
      s.pages[0].annotations = [
        { id: "r", type: "shape", shape: "rect", color: "#ff0000", from: [100, 100], to: [200, 200], width: 10, flattened },
        { id: "h", type: "markup", kind: "highlight", color: "#ffff00", rects: [{ left: 300, top: 300, right: 400, bottom: 320 }], text: "abc", flattened },
        { id: "c", type: "note", color: "#ffd400", at: [450, 50], text: "メモ", flattened },
        { id: "i", type: "ink", color: "#0000ff", strokes: [[[50, 500], [150, 520], [250, 500]]], width: 3, flattened },
        { id: "a", type: "shape", shape: "arrow", color: "#00ff00", from: [50, 600], to: [250, 600], width: 2, flattened },
      ];
      return { s, base };
    }

    it("ドラッグした範囲の文字と矩形（/Rotate 付きでも表示座標）", () => {
      for (const rot of [0, 1] as const) {
        const doc = engine.open(makePdf("Txt", [A4], [rot]));
        // makePdf は回転なしのページ座標 (40, H-60) から 24pt で「Txt-1」と書く
        // 右に回したページでは、右上に縦向きに並ぶ
        const p = rot ? ([790, 45] as [number, number]) : ([45, 54] as [number, number]);
        const q = rot ? ([790, 90] as [number, number]) : ([90, 54] as [number, number]);
        const r = doc.textRange(0, p, q);
        expect(r.text.length).toBeGreaterThan(1);
        expect("Txt-1".startsWith(r.text) || r.text.startsWith("Txt")).toBe(true);
        expect(r.rects.length).toBe(1);
        if (!rot) {
          expect(r.rects[0].top).toBeGreaterThan(30);
          expect(r.rects[0].bottom).toBeLessThan(70);
        } else {
          expect(r.rects[0].left).toBeGreaterThan(770);
          expect(r.rects[0].top).toBeLessThan(50);
        }
        expect(doc.textRange(0, [400, 400], [450, 400]).rects).toEqual([]);
        doc.close();
      }
    });

    it("PDF の注釈として書き出し、見た目も付く", async () => {
      const { s, base } = annotated();
      const out = engine.open(await exportDocument(engine, s, new Map([["n", { bytes: base }]]), new Map()));
      expect(out.annotationSubtypes(0).sort()).toEqual(["highlight", "ink", "ink", "square", "text"]);
      // 枠の線の上は赤、内側は白
      expect(pixelAt(out, 0, 102, 150)).toEqual([255, 0, 0]);
      expect(pixelAt(out, 0, 150, 150)).toEqual([255, 255, 255]);
      // ハイライトは透けた黄色
      const [r, g, b] = pixelAt(out, 0, 350, 310);
      expect(r).toBeGreaterThan(240);
      expect(g).toBeGreaterThan(240);
      expect(b).toBeLessThan(200);
      expect(b).toBeGreaterThan(80);
      out.close();
    });

    it("確定（フラット化）すると注釈ではなくページの中身になる", async () => {
      const { s, base } = annotated(0, true);
      const out = engine.open(await exportDocument(engine, s, new Map([["n", { bytes: base }]]), new Map()));
      expect(out.annotationSubtypes(0)).toEqual([]);
      expect(pixelAt(out, 0, 102, 150)).toEqual([255, 0, 0]);
      const [, , b] = pixelAt(out, 0, 350, 310);
      expect(b).toBeLessThan(200);
      expect(b).toBeGreaterThan(80);
      out.close();
    });

    it("ページを回しても中身と一緒に回る", async () => {
      const { s, base } = annotated(90);
      const out = engine.open(await exportDocument(engine, s, new Map([["n", { bytes: base }]]), new Map()));
      // 元の (102, 150) は、右に回すと (H - 150, 102)
      expect(pixelAt(out, 0, A4.height - 150, 102)).toEqual([255, 0, 0]);
      expect(pixelAt(out, 0, A4.height - 150, 150)).toEqual([255, 255, 255]);
      out.close();
      // サイズ変更（XObject で描く経路）でも同じ場所
      const resized = resizePages(s, [s.pages[0].id], { width: A4.height, height: A4.width, mode: "fit", margins: { top: 0, right: 0, bottom: 0, left: 0 } });
      const out2 = engine.open(await exportDocument(engine, resized, new Map([["n", { bytes: base }]]), new Map()));
      expect(pixelAt(out2, 0, A4.height - 150, 102)).toEqual([255, 0, 0]);
      out2.close();
    });
  });

  describe("切り抜き", () => {
    /** 表示の左上 100pt 四方が赤い、/Rotate 90 の横長ページ（842×595） */
    async function redCornerPdf() {
      const base = makePdf("C", [A4], [1]);
      const info = sourceInfo("c0", base);
      const s: DocumentState = { pages: pagesFromSource(info) };
      s.pages[0].overlays = [{ id: "r", type: "image", imageId: "red", x: 0, y: 0, width: 100, height: 100 }];
      const bytes = await exportDocument(engine, s, new Map([["c0", { bytes: base }]]), new Map([["red", red]]));
      return { bytes, info: sourceInfo("c", bytes) };
    }

    it("回転付きのページを切り抜く（CropBox）", async () => {
      const { bytes, info } = await redCornerPdf();
      expect(info.pages[0].size.width).toBeCloseTo(842, 0);
      for (const [crop, w, color] of [
        [{ top: 0, right: 0, bottom: 0, left: 100 }, 742, [255, 255, 255]],
        [{ top: 0, right: 742, bottom: 495, left: 0 }, 100, [255, 0, 0]],
      ] as const) {
        let s: DocumentState = { pages: pagesFromSource(info) };
        s = cropPages(s, [s.pages[0].id], crop);
        // さらに右に回しても、切り抜いた範囲は中身と一緒に回る
        const turned = rotatePages(s, [s.pages[0].id], 90);
        for (const st of [s, turned]) {
          const out = engine.open(await exportDocument(engine, st, new Map([["c", { bytes }]]), new Map()));
          const g = pageGeometry(st.pages[0]);
          expect(out.pageSize(0).width).toBeCloseTo(g.size.width, 0);
          expect(out.pageSize(0).height).toBeCloseTo(g.size.height, 0);
          // 元の左上（表示）付近の色
          const [x, y] = st === s ? [10, 10] : [g.size.width - 10, 10];
          expect(pixelAt(out, 0, x, y)).toEqual(color);
          out.close();
        }
        expect(pageGeometry(s.pages[0]).size.width).toBeCloseTo(w, 0);
      }
    });

    it("サイズ変更と組み合わせても、切り抜いた外側は余白に出ない", async () => {
      const { bytes, info } = await redCornerPdf();
      let s: DocumentState = { pages: pagesFromSource(info) };
      // 赤のすぐ右（x 100〜200, y 0〜100）だけを残し、余白 50 で 300×300 に引き伸ばす
      s = cropPages(s, [s.pages[0].id], { top: 0, right: 642, bottom: 495, left: 100 });
      s = resizePages(s, [s.pages[0].id], { width: 300, height: 300, mode: "stretch", margins: { top: 50, right: 50, bottom: 50, left: 50 } });
      const out = engine.open(await exportDocument(engine, s, new Map([["c", { bytes }]]), new Map()));
      expect(pixelAt(out, 0, 25, 150)).toEqual([255, 255, 255]);
      expect(pixelAt(out, 0, 55, 150)).toEqual([255, 255, 255]);
      out.close();
      // 比べ：赤を含めて残すと左端が赤くなる
      let t: DocumentState = { pages: pagesFromSource(info) };
      t = cropPages(t, [t.pages[0].id], { top: 0, right: 642, bottom: 495, left: 0 });
      t = resizePages(t, [t.pages[0].id], { width: 300, height: 300, mode: "stretch", margins: { top: 50, right: 50, bottom: 50, left: 50 } });
      const out2 = engine.open(await exportDocument(engine, t, new Map([["c", { bytes }]]), new Map()));
      expect(pixelAt(out2, 0, 55, 150)).toEqual([255, 0, 0]);
      expect(pixelAt(out2, 0, 25, 150)).toEqual([255, 255, 255]);
      out2.close();
    });
  });

  it("日本語テキストのオーバーレイ（複数行・色）", async () => {
    const page = blankPage(A4);
    page.overlays.push({
      id: "t",
      type: "text",
      x: 100,
      y: 100,
      width: 300,
      height: 60,
      text: "承認済み\n2026年12月7日",
      fontSize: 20,
      color: "#cc0000",
    });
    const bytes = await exportDocument(engine, { pages: [page] }, new Map(), new Map(), {
      font: { bytes: fontBytes, subsetter },
      title: "テスト",
    });
    expect(bytes.byteLength).toBeLessThan(60_000); // サブセット化されている
    const doc = engine.open(bytes);
    const text = doc.extractText(0);
    expect(text).toContain("承認済み");
    expect(text).toContain("2026年12月7日");
    doc.close();
  });

  it("テキストがあるのにフォントがなければエラー", async () => {
    const page = blankPage(A4);
    page.overlays.push({ id: "t", type: "text", x: 0, y: 0, width: 10, height: 10, text: "あ", fontSize: 10, color: "#000000" });
    await expect(exportDocument(engine, { pages: [page] }, new Map(), new Map())).rejects.toThrow();
  });

  it("パスワード付きPDFは PasswordError、正しいパスワードで書き出せる", async () => {
    const plain = makePdf("P", [A4]);
    const doc = engine.open(plain);
    doc.setEncryption("secret", "owner");
    const encrypted = doc.save();
    doc.close();
    expect(() => engine.open(encrypted)).toThrow(PasswordError);
    expect(() => engine.open(encrypted, "wrong")).toThrow(PasswordError);
    const info = (() => {
      const d = engine.open(encrypted, "secret");
      const r = { id: "p", name: "p.pdf", pageCount: 1, pages: [{ size: d.pageSize(0) }] };
      d.close();
      return r;
    })();
    const out = await exportDocument(engine, { pages: pagesFromSource(info) }, new Map([["p", { bytes: encrypted, password: "secret" }]]), new Map());
    const re = engine.open(out); // 書き出したものはパスワードなしで開ける
    expect(re.extractText(0)).toContain("P-1");
    re.close();
  });

  it("分割：ページの組ごとの PDF に、文書情報とパスワードを付けて分ける", async () => {
    const src = makePdf("S", [A4, A4, LETTER, A4, A4]);
    const info = sourceInfo("s", src);
    const state = { pages: pagesFromSource(info), metadata: { author: "作成者" }, security: { userPassword: "pw", ownerPassword: "", allowPrint: true, allowCopy: true } };
    const whole = await exportDocument(engine, state, new Map([["s", { bytes: src }]]), new Map(), { security: null });
    const parts = await splitDocument(engine, whole, [[0, 1], [2, 3, 4]], state, { title: "分割" });
    expect(parts).toHaveLength(2);
    expect(() => engine.open(parts[0])).toThrow(PasswordError);
    const a = engine.open(parts[0], "pw");
    const b = engine.open(parts[1], "pw");
    expect([a.pageCount, b.pageCount]).toEqual([2, 3]);
    expect(b.extractText(0)).toContain("S-3");
    expect(a.getMeta("Author")).toBe("作成者");
    expect(a.getMeta("Title")).toBe("分割");
    a.close();
    b.close();
  });

  it("進み具合を知らせ、中止できる", async () => {
    const pages = Array.from({ length: 300 }, () => blankPage(A4));
    const seen: number[] = [];
    await exportDocument(engine, { pages }, new Map(), new Map(), { onProgress: (done, total) => {
      expect(total).toBe(300);
      seen.push(done);
    } });
    expect(seen.at(-1)).toBe(300);
    expect(seen).toEqual([...seen].sort((a, b) => a - b));

    const ac = new AbortController();
    ac.abort();
    await expect(exportDocument(engine, { pages }, new Map(), new Map(), { signal: ac.signal })).rejects.toBeInstanceOf(ExportAbortedError);

    // 途中で中止（最初の進捗の知らせで中止を指示）
    const ac2 = new AbortController();
    let calls = 0;
    const big = Array.from({ length: 3000 }, () => blankPage(A4));
    const p = exportDocument(engine, { pages: big }, new Map(), new Map(), {
      signal: ac2.signal,
      onProgress: () => {
        calls++;
        ac2.abort();
      },
    });
    await expect(p).rejects.toBeInstanceOf(ExportAbortedError);
    expect(calls).toBeGreaterThan(0);
  });

  describe("ページ全体への付加・文書情報・パスワード", () => {
    const font = () => ({ bytes: fontBytes, subsetter });
    const ctx = { date: "2026/12/09", fileName: "見積書" };

    it("ページ番号とヘッダーが範囲どおりに入り、中央揃え・右揃えになる", async () => {
      const src = makePdf("N", [A4, A4, A4]);
      let s: DocumentState = { pages: pagesFromSource(sourceInfo("n", src)) };
      s = setDecoration(s, "pageNumbers", { position: "bottom-center", format: "n/total", start: 1, range: "2-", fontSize: 12, margin: 20, color: "#000000" });
      s = setDecoration(s, "headerFooter", { texts: { "top-right": "{file} {date}" }, range: "", fontSize: 10, margin: 20, color: "#000000" });
      const out = engine.open(await exportDocument(engine, s, new Map([["n", { bytes: src }]]), new Map(), { font: font(), decorationContext: ctx }));
      expect(out.extractText(0)).not.toContain("/ 2");
      expect(out.extractText(1)).toContain("1 / 2");
      expect(out.extractText(2)).toContain("2 / 2");
      expect(out.extractText(0)).toContain("見積書 2026/12/09");
      // ページ番号は下端中央（中心の左右に文字がある）、ヘッダーは右端の余白の内側で終わる
      const { width, height, rgba } = out.render(1, 1);
      const dark = (x: number, y: number) => rgba[(y * width + x) * 4] < 128;
      const row = Math.round(height - 20 - 4);
      const xs = Array.from({ length: width }, (_, x) => x).filter((x) => dark(x, row));
      expect(xs.length).toBeGreaterThan(0);
      expect((Math.min(...xs) + Math.max(...xs)) / 2).toBeCloseTo(width / 2, -1);
      const hrow = 20 + 5;
      const hx = Array.from({ length: width }, (_, x) => x).filter((x) => dark(x, hrow));
      expect(Math.max(...hx)).toBeLessThanOrEqual(width - 20 + 1);
      expect(Math.max(...hx)).toBeGreaterThan(width - 30);
      out.close();
    });

    it("透かし：半透明・回転したページでも表示の中央", async () => {
      const src = makePdf("W", [{ width: 400, height: 300 }]);
      let s: DocumentState = { pages: pagesFromSource(sourceInfo("w", src)) };
      s = rotatePages(s, [s.pages[0].id], 90);
      s = setDecoration(s, "watermark", {
        content: { kind: "image", imageId: "red", width: 100, height: 100 },
        opacity: 0.25,
        angle: 0,
        align: { x: 0.5, y: 0.5 },
        margin: 0,
        range: "",
      });
      const out = engine.open(await exportDocument(engine, s, new Map([["w", { bytes: src }]]), new Map([["red", red]])));
      const size = out.pageSize(0);
      expect(size.width).toBeCloseTo(300, 0);
      const [r, g, b] = pixelAt(out, 0, size.width / 2, size.height / 2);
      expect(r).toBe(255);
      expect(g).toBeGreaterThan(170); // 赤を 25% で重ねた薄い赤
      expect(g).toBeLessThan(215);
      expect(b).toBe(g);
      expect(pixelAt(out, 0, size.width / 2 - 55, size.height / 2)).toEqual([255, 255, 255]);
      out.close();
    });

    it("文書情報とパスワード（印刷・コピーを禁止）", async () => {
      const s: DocumentState = { pages: [blankPage(A4)] };
      const bytes = await exportDocument(engine, s, new Map(), new Map(), {
        metadata: { title: "見積書", author: "山田", subject: "件名", keywords: "a, b" },
        security: { userPassword: "open", ownerPassword: "owner", allowPrint: false, allowCopy: false },
      });
      expect(() => engine.open(bytes)).toThrow(PasswordError);
      const out = engine.open(bytes, "open");
      expect(out.isEncrypted).toBe(true);
      expect(out.getMeta("Title")).toBe("見積書");
      expect(out.getMeta("Author")).toBe("山田");
      expect(out.getMeta("Keywords")).toBe("a, b");
      const p = out.permissions;
      expect(p & 4).toBe(0);
      expect(p & 16).toBe(0);
      out.close();
      expect(permissionBits({ allowPrint: true, allowCopy: true })).toBe(-4);

      // パスワードなしで保存すれば保護が外れる
      const plain = engine.open(await exportDocument(engine, s, new Map(), new Map()));
      expect(plain.isEncrypted).toBe(false);
      plain.close();
    });
  });

  describe("スタンプ・入力欄の作成", () => {
    const fontOpt = () => ({ font: { bytes: fontBytes, subsetter } });

    it("スタンプ：注釈（Stamp）として付け、確定すればページの中身になる", async () => {
      const page = blankPage(A4);
      const stamp = createStamp({ label: "承認", sub: "2026.12.10", color: "#d32f2f", shape: "box" }, 200, 200);
      const round = { ...createStamp({ label: "済", color: "#d32f2f", shape: "round" }, 400, 200), flattened: true };
      const s: DocumentState = { pages: [{ ...page, annotations: [stamp, round] }] };
      const out = engine.open(await exportDocument(engine, s, new Map(), new Map(), fontOpt()));
      expect(out.annotationSubtypes(0)).toEqual(["stamp"]);
      // 確定したスタンプの文字はページの文字として取り出せる。注釈のスタンプの文字は含まない
      const text = out.extractText(0);
      expect(text).toContain("済");
      expect(text).not.toContain("承認");
      // 枠の線が赤く描かれる（注釈の見た目も描画される）
      const [r, g] = pixelAt(out, 0, stamp.rect.left + stampBorderWidth(stamp.rect) / 2, 200);
      expect(r).toBeGreaterThan(150);
      expect(g).toBeLessThan(120);
      // 文字が描かれている（中央付近に赤い点がある）
      const { width, rgba } = out.render(0, 1);
      let redPixels = 0;
      for (let y = Math.round(stamp.rect.top) + 4; y < stamp.rect.bottom - 4; y++) {
        for (let x = Math.round(stamp.rect.left) + 6; x < stamp.rect.right - 6; x++) {
          const i = (y * width + x) * 4;
          if (rgba[i] > 150 && rgba[i + 1] < 120) redPixels++;
        }
      }
      expect(redPixels).toBeGreaterThan(30);
      out.close();
    });

    it("画像のスタンプ", async () => {
      const page = blankPage(A4);
      const stamp = createImageStamp("red", "印影", 1, 100, 100, 40);
      const s: DocumentState = { pages: [{ ...page, annotations: [stamp] }] };
      const out = engine.open(await exportDocument(engine, s, new Map(), new Map([["red", red]])));
      expect(out.annotationSubtypes(0)).toEqual(["stamp"]);
      expect(pixelAt(out, 0, 100, 100)).toEqual([255, 0, 0]);
      out.close();
    });

    it("入力欄を作る：種類・名前・選択肢・最初の値", async () => {
      let s: DocumentState = { pages: [blankPage(A4)] };
      const id = s.pages[0].id;
      const used = usedFieldNames(s);
      const name = createField("text", uniqueFieldName("text", used), 50, 50);
      s = addField(s, id, { ...name, value: "山田 太郎" });
      s = addField(s, id, { ...createField("text", "memo", 50, 100, { width: 200, height: 80 }), multiline: true, required: true, value: "hello" });
      s = addField(s, id, { ...createField("checkbox", "agree", 50, 200), value: true });
      s = addField(s, id, { ...createField("combobox", "size", 50, 240), options: ["S", "M", "L"], value: "M" });
      s = addField(s, id, createField("listbox", "list1", 50, 280));
      expect(usedFieldNames(s).has("text1")).toBe(true);
      expect(uniqueFieldName("text", usedFieldNames(s))).toBe("text2");
      const out = engine.open(await exportDocument(engine, s, new Map(), new Map(), fontOpt()));
      const fields = out.formFields();
      const by = Object.fromEntries(fields.map((f) => [f.name, f]));
      expect(Object.keys(by).sort()).toEqual(["agree", "list1", "memo", "size", "text1"]);
      expect(by.text1.type).toBe("text");
      expect(by.text1.value).toBe("山田 太郎");
      // 左上原点の座標で、作った位置に置かれる
      expect(by.text1.rect.left).toBeCloseTo(50, 0);
      expect(by.text1.rect.top).toBeCloseTo(50, 0);
      expect(by.text1.rect.right).toBeCloseTo(210, 0);
      expect(by.memo.multiline).toBe(true);
      expect(by.memo.value).toBe("hello");
      expect(by.agree.checked).toBe(true);
      expect(by.size.type).toBe("combobox");
      expect(by.size.options).toEqual(["S", "M", "L"]);
      expect(by.size.value).toBe("M");
      expect(by.list1.options).toEqual(["選択肢1", "選択肢2"]);
      // 日本語の値は日本語フォントでページに描く
      expect(out.extractText(0)).toContain("山田");
      out.close();
    });

    it("複製したページの入力欄は、名前に番号を付けて別の欄にする", async () => {
      let s: DocumentState = { pages: [blankPage(A4)] };
      s = addField(s, s.pages[0].id, createField("text", "name", 50, 50));
      s = duplicatePages(s, [s.pages[0].id]).state;
      const out = engine.open(await exportDocument(engine, s, new Map(), new Map()));
      expect(out.formFields().map((f) => [f.page, f.name])).toEqual([
        [0, "name"],
        [1, "name_2"],
      ]);
      out.close();
    });
  });
});