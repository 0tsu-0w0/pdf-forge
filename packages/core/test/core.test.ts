import { describe, expect, it } from "vitest";
import {
  addOutlineNode,
  backgroundItems,
  editableOutline,
  inkRatio,
  isBlankRatio,
  moveOutlineNode,
  removeOutlineNode,
  type OutlineNode,
  type BackgroundSpec,
  currentFormValue,
  setFormValue,
  type FormWidget,
  addAnnotation,
  annotationBounds,
  contentToDisplayMatrix,
  documentAnnotations,
  flattenAnnotations,
  markupAnnotation,
  removeAnnotation,
  translateAnnotation,
  type Annotation,
  documentOutline,
  outlineSplitStarts,
  replacePages,
  contentToDisplay,
  cropPages,
  displayToContent,
  splitParts,
  amend,
  apply,
  blankPage,
  chain,
  commit,
  createHistory,
  decorationItems,
  deletePages,
  discard,
  displayRotation,
  duplicatePages,
  formatPageRange,
  imagePage,
  insertPages,
  invert,
  movePages,
  PAPER_SIZES,
  pageGeometry,
  pagesFromSource,
  parsePageRange,
  redo,
  referencedResources,
  resizePages,
  rotatePages,
  scale,
  setDecoration,
  translate,
  undo,
  type DocumentState,
  type SourceInfo,
  createStamp,
  stampLines,
  stampSize,
  estimateTextWidth,
  annotationBounds as stampBounds,
  createImageStamp,
  addField,
  createField,
  updateField,
  removeField,
  uniqueFieldName,
  usedFieldNames,
  createdFieldValues,
  FIELD_NAME_PATTERN,
} from "../src";

const A4 = PAPER_SIZES.A4;
const LETTER = PAPER_SIZES.Letter;

const source: SourceInfo = {
  id: "s1",
  name: "a.pdf",
  pageCount: 4,
  pages: [{ size: A4 }, { size: A4 }, { size: { width: 842, height: 595 } }, { size: LETTER }],
};

const doc = (): DocumentState => ({ pages: pagesFromSource(source) });
const order = (s: DocumentState) => s.pages.map((p) => (p.content.kind === "pdf" ? p.content.index : "B"));

describe("ページ操作", () => {
  it("挿入・削除", () => {
    let s = doc();
    s = insertPages(s, 1, [blankPage(A4)]);
    expect(order(s)).toEqual([0, "B", 1, 2, 3]);
    s = deletePages(s, [s.pages[0].id, s.pages[4].id]);
    expect(order(s)).toEqual(["B", 1, 2]);
  });

  it("移動（複数ページをまとめて、順番を保って）", () => {
    const s = doc();
    const [p0, p1, p2, p3] = s.pages.map((p) => p.id);
    expect(order(movePages(s, [p3, p0], p2))).toEqual([1, 0, 3, 2]);
    expect(order(movePages(s, [p0, p1], null))).toEqual([2, 3, 0, 1]);
    // 自分自身の前へは移動しない
    expect(movePages(s, [p1], p1)).toBe(s);
  });

  it("複製は直後に入り、新しい id になる", () => {
    const s = doc();
    const { state, newIds } = duplicatePages(s, [s.pages[1].id]);
    expect(order(state)).toEqual([0, 1, 1, 2, 3]);
    expect(newIds).toHaveLength(1);
    expect(state.pages[2].id).toBe(newIds[0]);
    expect(state.pages[2].id).not.toBe(state.pages[1].id);
  });

  it("回転するとページの表示サイズが入れ替わり、オーバーレイも一緒に動く", () => {
    let s = doc();
    const id = s.pages[0].id;
    s = {
      pages: s.pages.map((p, i) =>
        i === 0
          ? { ...p, overlays: [{ id: "o", type: "text", x: 10, y: 20, width: 100, height: 30, text: "あ", fontSize: 12, color: "#000000" }] }
          : p,
      ),
    };
    const r = rotatePages(s, [id], 90);
    expect(r.pages[0].rotation).toBe(90);
    expect(pageGeometry(r.pages[0]).size).toEqual({ width: A4.height, height: A4.width });
    // 中心 (60, 35) → (H - 35, 60)
    const o = r.pages[0].overlays[0];
    expect(o.x + o.width / 2).toBeCloseTo(A4.height - 35);
    expect(o.y + o.height / 2).toBeCloseTo(60);
    // 4回まわすと元に戻る
    const back = rotatePages(rotatePages(rotatePages(r, [id], 90), [id], 90), [id], 90);
    expect(back.pages[0].rotation).toBe(0);
    expect(back.pages[0].overlays[0].x).toBeCloseTo(10);
    expect(back.pages[0].overlays[0].y).toBeCloseTo(20);
  });
});

describe("ページサイズ変更", () => {
  it("縦横比を保って収める：横向き A4 → 縦 A4 は中央に縮小", () => {
    const s = doc();
    const r = resizePages(s, [s.pages[2].id], { ...A4, mode: "fit", margins: { top: 0, right: 0, bottom: 0, left: 0 } });
    const g = pageGeometry(r.pages[2]);
    expect(g.size).toEqual(A4);
    expect(g.scaleX).toBeCloseTo(A4.width / 842);
    expect(g.offsetX).toBeCloseTo(0);
    expect(g.offsetY).toBeCloseTo((A4.height - 595 * g.scaleY) / 2);
  });

  it("引き伸ばし・拡大縮小なし・余白", () => {
    const p = pagesFromSource(source, [3])[0];
    const stretch = pageGeometry({ ...p, resize: { ...A4, mode: "stretch", margins: { top: 0, right: 0, bottom: 0, left: 0 } } });
    expect(stretch.scaleX).toBeCloseTo(A4.width / LETTER.width);
    expect(stretch.scaleY).toBeCloseTo(A4.height / LETTER.height);
    const none = pageGeometry({ ...p, resize: { ...A4, mode: "none", margins: { top: 0, right: 0, bottom: 0, left: 0 } } });
    expect(none.scaleX).toBe(1);
    expect(none.offsetX).toBeCloseTo((A4.width - LETTER.width) / 2);
    const margin = pageGeometry({ ...p, resize: { ...A4, mode: "fit", margins: { top: 20, right: 30, bottom: 20, left: 30 } } });
    expect(margin.offsetX).toBeGreaterThanOrEqual(30 - 1e-9);
    expect(margin.offsetX + LETTER.width * margin.scaleX).toBeLessThanOrEqual(A4.width - 30 + 1e-9);
  });

  it("寄せ方：拡大縮小なしで左上・右下に置ける", () => {
    const p = pagesFromSource(source, [3])[0];
    const base = { ...A4, mode: "none" as const, margins: { top: 10, right: 10, bottom: 10, left: 10 } };
    const tl = pageGeometry({ ...p, resize: { ...base, align: { x: 0, y: 0 } } });
    expect(tl.offsetX).toBeCloseTo(10);
    expect(tl.offsetY).toBeCloseTo(10);
    const br = pageGeometry({ ...p, resize: { ...base, align: { x: 1, y: 1 } } });
    expect(br.offsetX).toBeCloseTo(A4.width - 10 - LETTER.width);
    expect(br.offsetY).toBeCloseTo(A4.height - 10 - LETTER.height);
  });

  it("サイズ変更済みのページを回転：90° は用紙・余白・寄せ方が一緒に回り、180° は用紙の縦横が変わらない", () => {
    const s = doc();
    const id = s.pages[0].id;
    const margins = { top: 10, right: 20, bottom: 30, left: 40 };
    const r = resizePages(s, [id], { ...LETTER, mode: "none", margins, align: { x: 0, y: 0 } });
    const before = pageGeometry(r.pages[0]);

    const r90 = rotatePages(r, [id], 90).pages[0];
    expect(r90.resize).toMatchObject({ width: LETTER.height, height: LETTER.width, align: { x: 1, y: 0 } });
    expect(r90.resize!.margins).toEqual({ top: 40, right: 10, bottom: 20, left: 30 });

    const r180 = rotatePages(r, [id], 180).pages[0];
    expect(r180.resize).toMatchObject({ width: LETTER.width, height: LETTER.height, align: { x: 1, y: 1 } });
    // 中身は用紙の中で点対称の位置に来る
    const g = pageGeometry(r180);
    expect(g.offsetX + g.content.width).toBeCloseTo(LETTER.width - before.offsetX);
    expect(g.offsetY + g.content.height).toBeCloseTo(LETTER.height - before.offsetY);
  });

  it("オーバーレイは中身と一緒に移動・拡大縮小する", () => {
    const p = { ...pagesFromSource(source, [2])[0] };
    p.overlays = [{ id: "o", type: "text", x: 0, y: 0, width: 842, height: 595, text: "x", fontSize: 20, color: "#000000" }];
    const r = resizePages({ pages: [p] }, [p.id], { ...A4, mode: "fit", margins: { top: 0, right: 0, bottom: 0, left: 0 } });
    const g = pageGeometry(r.pages[0]);
    const o = r.pages[0].overlays[0];
    expect(o.x).toBeCloseTo(g.offsetX);
    expect(o.y).toBeCloseTo(g.offsetY);
    expect(o.width).toBeCloseTo(842 * g.scaleX);
    expect(o.type === "text" && o.fontSize).toBeCloseTo(20 * g.scaleX);
  });
});

describe("画像ページ", () => {
  it("画像は余白を残して中央に収まる", () => {
    const p = imagePage("img", { width: 1000, height: 500 }, A4, 20);
    const o = p.overlays[0];
    expect(o.width).toBeCloseTo(A4.width - 40);
    expect(o.x).toBeCloseTo(20);
    expect(o.y + o.height / 2).toBeCloseTo(A4.height / 2);
  });
});

describe("取り消し・やり直し", () => {
  it("commit / undo / redo", () => {
    let h = createHistory(doc());
    const first = h.present;
    h = commit(h, deletePages(h.present, [h.present.pages[0].id]));
    expect(h.present.pages).toHaveLength(3);
    h = undo(h);
    expect(h.present).toBe(first);
    h = redo(h);
    expect(h.present.pages).toHaveLength(3);
    // 新しい操作でやり直し履歴は消える
    h = undo(h);
    h = commit(h, insertPages(h.present, 0, [blankPage(A4)]));
    expect(h.future).toHaveLength(0);
  });

  it("amend は直前の操作に含め、discard は直前の操作を消す", () => {
    let h = createHistory(doc());
    const first = h.present;
    h = commit(h, insertPages(h.present, 0, [blankPage(A4)]));
    h = amend(h, deletePages(h.present, [h.present.pages[1].id]));
    expect(h.past).toHaveLength(1);
    expect(h.present.pages).toHaveLength(4);
    expect(undo(h).present).toBe(first);
    h = discard(h);
    expect(h.present).toBe(first);
    expect(h.past).toHaveLength(0);
    expect(h.future).toHaveLength(0);
  });
});

describe("ページ範囲", () => {
  it("読み取り", () => {
    expect(parsePageRange("1-3, 5", 10)).toEqual([0, 1, 2, 4]);
    expect(parsePageRange("８-", 10)).toEqual([7, 8, 9]);
    expect(parsePageRange("-2、4〜5", 10)).toEqual([0, 1, 3, 4]);
    expect(() => parsePageRange("0", 10)).toThrow();
    expect(() => parsePageRange("3-1", 10)).toThrow();
    expect(() => parsePageRange("11", 10)).toThrow();
    expect(() => parsePageRange("a", 10)).toThrow();
  });
  it("書き出し", () => {
    expect(formatPageRange([0, 1, 2, 4, 7, 8])).toBe("1-3, 5, 8-9");
  });
});

describe("しおり", () => {
  const src = (id: string, n: number) => ({ id, name: id, pageCount: n, pages: Array.from({ length: n }, () => ({ size: { width: 10, height: 10 } })) });
  const outline = [
    { title: "A", page: 0, children: [{ title: "A1", page: 1, children: [] }] },
    { title: "B", page: null, children: [{ title: "B1", page: 2, children: [] }] },
    { title: "C", page: 3, children: [] },
  ];
  it("文書のページに付け替え、消したページのしおりは外す", () => {
    const a = pagesFromSource(src("a", 4));
    const b = pagesFromSource(src("b", 1));
    // b の1ページ目、a の 3・1・3（複製）ページ目。a の 2・4 ページ目は消した
    const state = { pages: [b[0], a[2], a[0], { ...a[2], id: "dup" }] };
    const result = documentOutline(state, { a: outline, b: [{ title: "表紙", page: 0, children: [] }] });
    expect(result).toEqual([
      { title: "表紙", page: 0, children: [] },
      { title: "A", page: 2, children: [] },
      { title: "B", page: null, children: [{ title: "B1", page: 1, children: [] }] },
    ]);
  });
  it("一番上のしおりの位置で区切る（行き先のない見出しは最初の子の位置）", () => {
    expect(outlineSplitStarts(outline)).toEqual([2, 3]);
    expect(outlineSplitStarts([{ title: "x", page: 0, children: [] }])).toEqual([]);
  });
});

describe("ページの置き換え", () => {
  it("対象の最初の位置に、新しいページを入れる（枚数が違ってもよい）", () => {
    const pages = ["a", "b", "c", "d", "e"].map((id) => ({ ...blankPage({ width: 10, height: 10 }), id }));
    const nw = ["x", "y", "z"].map((id) => ({ ...blankPage({ width: 10, height: 10 }), id }));
    const ids = (s: { pages: { id: string }[] }) => s.pages.map((p) => p.id).join("");
    expect(ids(replacePages({ pages }, ["b", "c"], nw))).toBe("axyzde");
    expect(ids(replacePages({ pages }, ["d", "b"], nw.slice(0, 1)))).toBe("axce");
    expect(ids(replacePages({ pages }, ["q"], nw))).toBe("abcde");
  });
});

describe("切り抜き", () => {
  const page = (rotation: 0 | 90 | 180 | 270 = 0) => ({ ...blankPage({ width: 600, height: 800 }), rotation });
  it("切り抜くとページが小さくなり、回転しても中身と一緒に回る", () => {
    const s0 = { pages: [page()] };
    const s1 = cropPages(s0, [s0.pages[0].id], { top: 100, right: 50, bottom: 0, left: 50 });
    expect(pageGeometry(s1.pages[0]).size).toEqual({ width: 500, height: 700 });
    const s2 = rotatePages(s1, [s1.pages[0].id], 90);
    expect(pageGeometry(s2.pages[0]).size).toEqual({ width: 700, height: 500 });
    // 元ページの (50, 100)（切り抜いた左上）は、右回転後は表示の右上
    expect(contentToDisplay(s2.pages[0], 50, 100)).toEqual([700, 0]);
  });
  it("表示座標と元ページの座標の行き来（回転・切り抜き・サイズ変更）", () => {
    for (const r of [0, 90, 180, 270] as const) {
      const p = { ...page(r), crop: { top: 10, right: 20, bottom: 30, left: 40 }, resize: { width: 300, height: 300, mode: "fit" as const, margins: { top: 5, right: 5, bottom: 5, left: 5 } } };
      const [x, y] = contentToDisplay(p, 123, 456);
      const [u, v] = displayToContent(p, x, y);
      expect(u).toBeCloseTo(123);
      expect(v).toBeCloseTo(456);
    }
  });
  it("書き込みは中身の同じ場所に残る", () => {
    const p = page();
    p.overlays = [{ id: "o", type: "text", x: 200, y: 300, width: 100, height: 20, text: "x", fontSize: 12, color: "#000000" }];
    const s = cropPages({ pages: [p] }, [p.id], { top: 100, right: 0, bottom: 0, left: 50 });
    expect(s.pages[0].overlays[0]).toMatchObject({ x: 150, y: 200 });
    // 外すと元に戻る
    const back = cropPages(s, [p.id], null);
    expect(back.pages[0].crop).toBeNull();
    expect(back.pages[0].overlays[0]).toMatchObject({ x: 200, y: 300 });
  });
  it("削りすぎは残りが 1pt になるまでに抑える", () => {
    const p = page();
    const s = cropPages({ pages: [p] }, [p.id], { top: 0, right: 500, bottom: 0, left: 500 });
    expect(pageGeometry(s.pages[0]).size.width).toBeCloseTo(1);
  });
});

describe("分割", () => {
  it("n ページずつ", () => {
    expect(splitParts(5, { mode: "every", n: 2 })).toEqual([[0, 1], [2, 3], [4]]);
    expect(splitParts(3, { mode: "every", n: 10 })).toEqual([[0, 1, 2]]);
  });
  it("指定したページの前で区切る", () => {
    expect(splitParts(10, { mode: "at", at: "3, 7" })).toEqual([[0, 1], [2, 3, 4, 5], [6, 7, 8, 9]]);
    expect(splitParts(4, { mode: "at", at: "1, 2" })).toEqual([[0], [1, 2, 3]]);
  });
  it("読めない指定はエラー", () => {
    expect(() => splitParts(4, { mode: "every", n: 0 })).toThrow(RangeError);
    expect(() => splitParts(4, { mode: "at", at: "1" })).toThrow(RangeError);
    expect(() => splitParts(4, { mode: "at", at: "9" })).toThrow(RangeError);
  });
});

describe("行列", () => {
  it("回転の表示変換は四隅を正しく移す", () => {
    const w = 100;
    const h = 200;
    // 90° 回すと表示は 200×100。元の左下 (0,0) は表示の左上 (0, w)
    expect(apply(displayRotation(90, w, h), 0, 0)).toEqual([0, w]);
    expect(apply(displayRotation(90, w, h), 0, h)).toEqual([h, w]);
    expect(apply(displayRotation(180, w, h), 0, 0)).toEqual([w, h]);
    expect(apply(displayRotation(270, w, h), 0, 0)).toEqual([h, 0]);
  });
  it("逆行列と合成", () => {
    const m = chain(scale(2, 3), translate(5, 7), displayRotation(90, 10, 20));
    const [x, y] = apply(m, 3, 4);
    const [bx, by] = apply(invert(m), x, y);
    expect(bx).toBeCloseTo(3);
    expect(by).toBeCloseTo(4);
  });
});

describe("ページ全体への付加", () => {
  const ctx = { date: "2026/12/09", fileName: "見積書" };
  const base = { fontSize: 10, margin: 20, color: "#000000" };

  it("ページ番号：範囲内で数え、書式・位置どおり", () => {
    let s = doc(); // 4ページ
    s = setDecoration(s, "pageNumbers", { ...base, position: "bottom-center", format: "n/total", start: 1, range: "2-" });
    expect(decorationItems(s, 0, ctx)).toEqual([]);
    const [it] = decorationItems(s, 1, ctx);
    expect(it).toMatchObject({ kind: "text", text: "1 / 3", align: 0.5, x: A4.width / 2, y: A4.height - 20 });
    expect(decorationItems(s, 3, ctx)[0]).toMatchObject({ text: "3 / 3" });
    s = setDecoration(s, "pageNumbers", { ...base, position: "top-right", format: "-n-", start: 5, range: "" });
    expect(decorationItems(s, 0, ctx)[0]).toMatchObject({ text: "- 5 -", align: 1, x: A4.width - 20, y: 20 });
  });

  it("ヘッダー・フッター：置き換え文字", () => {
    const s = setDecoration(doc(), "headerFooter", { ...base, range: "", texts: { "top-left": "{file}（{date}）", "bottom-right": "{page}/{total}" } });
    const items = decorationItems(s, 2, ctx);
    expect(items.map((i) => i.kind === "text" && i.text)).toEqual(["見積書（2026/12/09）", "3/4"]);
  });

  it("透かし：中央・角度・不透明度。回転したページでも表示の向きの中央に置く", () => {
    let s = doc();
    s = setDecoration(s, "watermark", {
      content: { kind: "text", text: "社外秘", fontSize: 60, color: "#ff0000" },
      opacity: 0.3,
      angle: 45,
      align: { x: 0.5, y: 0.5 },
      margin: 0,
      range: "",
    });
    s = rotatePages(s, [s.pages[0].id], 90);
    const [w] = decorationItems(s, 0, ctx);
    expect(w).toMatchObject({ kind: "text", x: A4.height / 2, y: A4.width / 2, angle: 45, opacity: 0.3 });
  });

  it("ページを消しても設定は残り、範囲は今のページ数で解釈する", () => {
    let s = setDecoration(doc(), "pageNumbers", { ...base, position: "bottom-center", format: "n", start: 1, range: "" });
    s = deletePages(s, [s.pages[0].id]);
    expect(s.decorations?.pageNumbers).toBeDefined();
    expect(decorationItems(s, 2, ctx)[0]).toMatchObject({ text: "3" });
    expect(setDecoration(s, "pageNumbers", undefined).decorations?.pageNumbers).toBeUndefined();
  });

  it("透かしの画像は使用中の資源に数える", () => {
    const s = setDecoration(doc(), "watermark", {
      content: { kind: "image", imageId: "img1", width: 100, height: 50 },
      opacity: 0.5,
      angle: 0,
      align: { x: 0, y: 0 },
      margin: 10,
      range: "",
    });
    expect(referencedResources(s).images.has("img1")).toBe(true);
    expect(decorationItems(s, 0, ctx)[0]).toMatchObject({ kind: "image", x: 60, y: 35 });
  });
});

describe("注釈", () => {
  const rect: Annotation = { id: "r", type: "shape", shape: "rect", color: "#ff0000", from: [200, 300], to: [100, 100], width: 4 };

  it("範囲は線の太さを含み、移動できる", () => {
    expect(annotationBounds(rect)).toEqual({ left: 98, top: 98, right: 202, bottom: 302 });
    const moved = translateAnnotation(rect, 10, -5);
    expect(annotationBounds(moved)).toEqual({ left: 108, top: 93, right: 212, bottom: 297 });
    const m = markupAnnotation("highlight", [{ left: 0, top: 0, right: 50, bottom: 10 }], "abc");
    expect(annotationBounds(m)).toEqual({ left: 0, top: 0, right: 50, bottom: 10 });
    expect(m.color).toBe("#ffd400");
  });

  it("回転・切り抜き・サイズ変更をしても、元ページの座標から表示の座標へ同じ変換で移る", () => {
    let s: DocumentState = { pages: [blankPage(PAPER_SIZES.A4)] };
    const id = s.pages[0].id;
    s = cropPages(s, [id], { top: 10, right: 20, bottom: 30, left: 40 });
    s = rotatePages(s, [id], 90);
    s = resizePages(s, [id], { width: 500, height: 500, mode: "fit", margins: { top: 5, right: 5, bottom: 5, left: 5 } });
    const p = s.pages[0];
    const m = contentToDisplayMatrix(p);
    for (const [u, v] of [[0, 0], [100, 200], [300, 50]] as const) {
      const [x, y] = apply(m, u, v);
      const [ex, ey] = contentToDisplay(p, u, v);
      expect(x).toBeCloseTo(ex, 6);
      expect(y).toBeCloseTo(ey, 6);
    }
  });

  it("追加・削除・確定・一覧・複製", () => {
    let s: DocumentState = { pages: [blankPage(PAPER_SIZES.A4), blankPage(PAPER_SIZES.A4)] };
    const [a, b] = s.pages.map((p) => p.id);
    s = addAnnotation(s, b, rect);
    s = addAnnotation(s, a, { id: "n", type: "note", color: "#ffd400", at: [10, 500], text: "下" });
    s = addAnnotation(s, a, { id: "n2", type: "note", color: "#ffd400", at: [10, 20], text: "上" });
    expect(documentAnnotations(s).map((e) => [e.pageIndex, e.annotation.id])).toEqual([[0, "n2"], [0, "n"], [1, "r"]]);
    const flat = flattenAnnotations(s);
    expect(documentAnnotations(flat).every((e) => e.annotation.flattened)).toBe(true);
    expect(s.pages[0].annotations?.[0].flattened).toBeUndefined();
    s = removeAnnotation(s, a, "n");
    expect(s.pages[0].annotations?.map((x) => x.id)).toEqual(["n2"]);
    const dup = duplicatePages({ ...s, metadata: { title: "t" } }, [b]);
    expect(dup.state.metadata?.title).toBe("t");
    expect(dup.state.pages[2].annotations?.[0].id).not.toBe("r");
  });
});

describe("フォーム", () => {
  const rect = { left: 0, top: 0, right: 10, bottom: 10 };
  const fields: FormWidget[] = [
    { page: 0, name: "name", type: "text", rect, value: "初期" },
    { page: 0, name: "ok", type: "checkbox", rect, value: "Off", checked: false, exportValue: "Yes" },
    { page: 0, name: "plan", type: "radio", rect, value: "A", checked: true, exportValue: "A" },
    { page: 0, name: "plan", type: "radio", rect, value: "A", checked: false, exportValue: "B" },
  ];
  it("初期値と入力した値", () => {
    let s: DocumentState = { pages: [], metadata: { title: "t" } };
    expect(fields.map((f) => currentFormValue(s, "s", f, fields))).toEqual(["初期", false, "A", "A"]);
    s = setFormValue(s, "s", "plan", "B");
    s = setFormValue(s, "s", "ok", true);
    expect(fields.map((f) => currentFormValue(s, "s", f, fields))).toEqual(["初期", true, "B", "B"]);
    expect(currentFormValue(s, "other", fields[1], fields)).toBe(false);
    expect(s.metadata?.title).toBe("t");
  });
});

describe("P2：しおり編集・背景・白紙判定", () => {
  const n = (id: string, children: OutlineNode[] = []): OutlineNode => ({ id, title: id, pageId: null, children });
  const shape = (nodes: OutlineNode[]): unknown => nodes.map((x) => (x.children.length ? [x.id, shape(x.children)] : x.id));

  it("しおりの移動・字下げ・字上げ・削除", () => {
    let t = [n("a"), n("b", [n("b1"), n("b2")]), n("c")];
    t = moveOutlineNode(t, "c", "up");
    expect(shape(t)).toEqual(["a", "c", ["b", ["b1", "b2"]]]);
    t = moveOutlineNode(t, "c", "indent");
    expect(shape(t)).toEqual([["a", ["c"]], ["b", ["b1", "b2"]]]);
    t = moveOutlineNode(t, "b2", "outdent");
    expect(shape(t)).toEqual([["a", ["c"]], ["b", ["b1"]], "b2"]);
    // 先頭は上へ・字下げできない、一番上の階層は字上げできない
    expect(shape(moveOutlineNode(t, "a", "up"))).toEqual(shape(t));
    expect(shape(moveOutlineNode(t, "b1", "indent"))).toEqual(shape(t));
    expect(shape(moveOutlineNode(t, "a", "outdent"))).toEqual(shape(t));
    t = addOutlineNode(t, n("x"), "c");
    expect(shape(t)).toEqual([["a", ["c", "x"]], ["b", ["b1"]], "b2"]);
    t = removeOutlineNode(t, "b");
    expect(shape(t)).toEqual([["a", ["c", "x"]], "b2"]);
  });

  it("編集したしおりはページの id で持ち、消したページのものは外れる", () => {
    const pages = [blankPage(PAPER_SIZES.A4), blankPage(PAPER_SIZES.A4)];
    const s = { pages };
    expect(editableOutline(s, {})).toEqual([]);
    const outline: OutlineNode[] = [
      { id: "1", title: "一", pageId: pages[1].id, children: [] },
      { id: "2", title: "見出し", pageId: null, children: [{ id: "3", title: "消えた", pageId: "nope", children: [] }] },
    ];
    expect(documentOutline({ pages, outline }, {})).toEqual([
      { title: "一", page: 1, children: [] },
      { title: "見出し", page: null, children: [] },
    ]);
  });

  it("背景の配置（色はページ全体、画像は収める・覆う・引き伸ばす）", () => {
    const page = blankPage({ width: 200, height: 100 });
    const st = (spec: BackgroundSpec) => setDecoration({ pages: [page] }, "background", spec);
    expect(backgroundItems(st({ content: { kind: "color", color: "#ff0000" }, opacity: 0.5, range: "" }), 0)).toEqual([
      { kind: "rect", x: 100, y: 50, width: 200, height: 100, color: "#ff0000", opacity: 0.5 },
    ]);
    const img = (fit: "fit" | "cover" | "stretch") => backgroundItems(st({ content: { kind: "image", imageId: "i", width: 10, height: 10, fit }, opacity: 1, range: "" }), 0)[0];
    expect(img("fit")).toMatchObject({ width: 100, height: 100 });
    expect(img("cover")).toMatchObject({ width: 200, height: 200 });
    expect(img("stretch")).toMatchObject({ width: 200, height: 100 });
    expect(backgroundItems(st({ content: { kind: "color", color: "#ff0000" }, opacity: 1, range: "2" }), 0)).toEqual([]);
  });

  it("白紙の判定：汚れ・端の影は無視し、文字があれば白紙でない", () => {
    const w = 100;
    const h = 140;
    const make = (paint: (x: number, y: number) => number) => {
      const px = new Uint8Array(w * h * 4);
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) px.set([paint(x, y), paint(x, y), paint(x, y), 255], (y * w + x) * 4);
      return px;
    };
    // 少し黄ばんだ紙＋端の影＋小さな汚れ1点
    const blank = make((x, y) => (x < 3 || y > h - 3 ? 40 : x === 50 && y === 70 ? 0 : 235));
    expect(isBlankRatio(inkRatio(blank, w, h))).toBe(true);
    // 文字のような横線が数本
    const text = make((x, y) => (y % 20 === 0 && y > 10 && y < 130 && x > 10 && x < 90 ? 0 : 250));
    expect(isBlankRatio(inkRatio(text, w, h))).toBe(false);
  });
});

describe("P2：スタンプ・入力欄の作成", () => {
  it("スタンプ：文字の長さに合わせた大きさ、枠の中に収まる文字の配置", () => {
    expect(estimateTextWidth("承認")).toBe(2);
    expect(estimateTextWidth("OK")).toBeCloseTo(1.2);
    const s1 = stampSize("済", undefined, "box");
    const s2 = stampSize("確認済", undefined, "box");
    expect(s2.width).toBeGreaterThan(s1.width);
    expect(stampSize("承認", "2026.12.10", "box").height).toBeGreaterThan(s1.height);
    const round = stampSize("済", undefined, "round");
    expect(round.width).toBe(round.height);

    const a = createStamp({ label: "承認", sub: "2026.12.10", color: "#d32f2f", shape: "box" }, 100, 100);
    expect((a.rect.left + a.rect.right) / 2).toBeCloseTo(100);
    const lines = stampLines(a);
    expect(lines.map((l) => l.text)).toEqual(["承認", "2026.12.10"]);
    for (const l of lines) {
      expect(l.y).toBeGreaterThan(a.rect.top);
      expect(l.y).toBeLessThan(a.rect.bottom);
      expect(l.size * estimateTextWidth(l.text)).toBeLessThanOrEqual(a.rect.right - a.rect.left);
    }
    expect(lines[0].size).toBeGreaterThan(lines[1].size);
    expect(stampBounds(a)).toEqual(a.rect);
    const moved = translateAnnotation(a, 10, -5);
    expect(moved.type === "stamp" && moved.rect.left).toBeCloseTo(a.rect.left + 10);
  });

  it("画像のスタンプは文書が参照する画像に含まれる", () => {
    const page = blankPage({ width: 300, height: 300 });
    const s: DocumentState = { pages: [{ ...page, annotations: [createImageStamp("img1", "印影", 2, 50, 50, 100)] }] };
    const stamp = s.pages[0].annotations![0];
    expect(stamp.type === "stamp" && stamp.rect.bottom - stamp.rect.top).toBeCloseTo(50);
    expect([...referencedResources(s).images]).toEqual(["img1"]);
  });

  it("入力欄：重ならない名前・追加・変更・削除・書き出す値", () => {
    let s: DocumentState = { pages: [blankPage({ width: 300, height: 300 })] };
    const id = s.pages[0].id;
    const source = { fields: [{ page: 0, name: "text1", type: "text" as const, rect: { left: 0, top: 0, right: 1, bottom: 1 }, value: "" }] };
    expect(uniqueFieldName("text", usedFieldNames(s, [source]))).toBe("text2");
    const t = createField("text", "text2", 10, 20);
    expect(t.rect).toEqual({ left: 10, top: 20, right: 170, bottom: 42 });
    s = addField(s, id, { ...t, value: "山田" });
    s = addField(s, id, { ...createField("checkbox", "check1", 10, 60), value: true });
    const c = createField("combobox", "choice1", 10, 90);
    expect(c.options).toHaveLength(2);
    s = addField(s, id, c);
    s = updateField(s, id, c.id, { value: "選択肢2" });
    expect(createdFieldValues(s.pages[0].fields!)).toEqual({ text2: "山田", choice1: "選択肢2" });
    s = removeField(s, id, t.id);
    expect(s.pages[0].fields!.map((f) => f.name)).toEqual(["check1", "choice1"]);
    expect(FIELD_NAME_PATTERN.test("name_1-a")).toBe(true);
    expect(FIELD_NAME_PATTERN.test("氏名")).toBe(false);
  });
});
