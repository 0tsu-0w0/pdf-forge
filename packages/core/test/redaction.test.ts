import { describe, expect, it } from "vitest";
import {
  addField,
  addRedactions,
  applyRedactionState,
  clearRedactions,
  createField,
  createStamp,
  addAnnotation,
  pagesFromSource,
  PAPER_SIZES,
  redactionCount,
  redactionTargets,
  removeRedaction,
  rotatePages,
  type DocumentState,
  type SourceInfo,
} from "../src";

const A4 = PAPER_SIZES.A4;
const source: SourceInfo = { id: "s1", name: "a.pdf", pageCount: 2, pages: [{ size: A4 }, { size: A4 }] };
const doc = (): DocumentState => ({ pages: pagesFromSource(source) });
const R = { left: 100, top: 100, right: 200, bottom: 150 };

describe("墨消し", () => {
  it("印を付ける・外す・数える（小さすぎる範囲は無視）", () => {
    let s = doc();
    const [a, b] = s.pages.map((p) => p.id);
    s = addRedactions(s, a, [R, { left: 0, top: 0, right: 0.5, bottom: 10 }]);
    s = addRedactions(s, b, [R, { ...R, top: 300, bottom: 320 }]);
    expect(redactionCount(s)).toBe(3);
    s = removeRedaction(s, b, 0);
    expect(s.pages[1].redactions).toEqual([{ ...R, top: 300, bottom: 320 }]);
    s = removeRedaction(s, b, 0);
    expect("redactions" in s.pages[1]).toBe(false);
    expect(redactionCount(clearRedactions(s))).toBe(0);
  });

  it("同じ元ページを使うページの印はまとめて適用する", () => {
    let s = doc();
    s = { pages: [...s.pages, { ...s.pages[0], id: "dup" }] };
    s = addRedactions(s, s.pages[0].id, [R]);
    s = addRedactions(s, "dup", [{ ...R, top: 400, bottom: 420 }]);
    const t = redactionTargets(s);
    expect([...t.keys()]).toEqual(["s1"]);
    expect(t.get("s1")!.get(0)).toHaveLength(2);
    expect(t.get("s1")!.has(1)).toBe(false);
  });

  it("適用すると写しに付け替え、範囲に重なる書き込み・注釈・入力欄を取り除く", () => {
    let s = doc();
    const id = s.pages[0].id;
    s = rotatePages(s, [id], 90);
    s = addAnnotation(s, id, createStamp({ label: "済", color: "#d00", shape: "box" }, 150, 125));
    s = addAnnotation(s, id, createStamp({ label: "残", color: "#d00", shape: "box" }, 400, 700));
    s = addField(s, id, createField("text", "inside", 110, 110));
    s = addField(s, id, createField("text", "outside", 300, 600));
    s = addRedactions(s, id, [R]);
    s = { ...s, formValues: { s1: { name: "x" } } };
    const out = applyRedactionState(s, new Map([["s1", "s2"]]));
    expect(out.pages.every((p) => p.content.kind === "pdf" && p.content.sourceId === "s2")).toBe(true);
    expect(out.pages[0].annotations).toHaveLength(1);
    expect(out.pages[0].fields?.map((f) => f.name)).toEqual(["outside"]);
    expect(out.pages[0].redactions).toBeUndefined();
    expect(out.formValues).toEqual({ s2: { name: "x" } });
  });
});
