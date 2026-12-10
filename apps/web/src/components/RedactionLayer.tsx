/**
 * 墨消しの範囲の印（まだ適用していないもの）。赤い枠で見せ、× で外せる。
 * 墨消しの道具を選んでいるときは、ドラッグした範囲に印を付ける。
 */
import { useState } from "react";
import { apply, contentToDisplayMatrix, invert, type AnnotRect, type Matrix, type PageRef } from "@pdf-forge/core";
import { addRedactionMarks, deleteRedactionMark } from "../state/redaction";
import { toast, useEditor } from "../state/store";

type Box = { x: number; y: number; width: number; height: number };

function toBox(r: AnnotRect, m: Matrix): Box {
  const p = apply(m, r.left, r.top);
  const q = apply(m, r.right, r.bottom);
  return { x: Math.min(p[0], q[0]), y: Math.min(p[1], q[1]), width: Math.abs(p[0] - q[0]), height: Math.abs(p[1] - q[1]) };
}

function toRect(b: Box, inv: Matrix): AnnotRect {
  const p = apply(inv, b.x, b.y);
  const q = apply(inv, b.x + b.width, b.y + b.height);
  return { left: Math.min(p[0], q[0]), top: Math.min(p[1], q[1]), right: Math.max(p[0], q[0]), bottom: Math.max(p[1], q[1]) };
}

export function RedactionLayer({ page, pxPerPt: k }: { page: PageRef; pxPerPt: number }) {
  const tool = useEditor((s) => s.tool);
  const [draft, setDraft] = useState<Box | null>(null);
  const marks = page.redactions ?? [];
  const drawing = tool === "redact";
  if (!marks.length && !drawing) return null;
  const m = contentToDisplayMatrix(page);
  const inv = invert(m);

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    e.preventDefault();
    if (page.content.kind !== "pdf") {
      toast("空白のページには墨消しする中身がありません", "error");
      return;
    }
    useEditor.setState({ activePageId: page.id });
    const el = e.currentTarget;
    el.setPointerCapture(e.pointerId);
    const r = el.getBoundingClientRect();
    const sx = (e.clientX - r.left) / k;
    const sy = (e.clientY - r.top) / k;
    const boxAt = (ev: { clientX: number; clientY: number }): Box => {
      const x = (ev.clientX - r.left) / k;
      const y = (ev.clientY - r.top) / k;
      return { x: Math.min(sx, x), y: Math.min(sy, y), width: Math.abs(x - sx), height: Math.abs(y - sy) };
    };
    const move = (ev: PointerEvent) => setDraft(boxAt(ev));
    const up = (ev: PointerEvent) => {
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
      setDraft(null);
      const b = boxAt(ev);
      if (b.width * k < 4 || b.height * k < 4) return;
      addRedactionMarks(page.id, [toRect(b, inv)]);
    };
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
  };

  const style = (b: Box) => ({ left: b.x * k, top: b.y * k, width: b.width * k, height: b.height * k });
  return (
    <>
      {marks.map((r, i) => (
        <div key={i} className="redact-mark" style={style(toBox(r, m))} data-testid="redact-mark">
          <button
            type="button"
            className="redact-mark-remove"
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation();
              deleteRedactionMark(page.id, i);
            }}
            aria-label="この墨消しの範囲を外す"
            title="範囲を外す"
          >
            ×
          </button>
        </div>
      ))}
      {drawing && (
        <div className="redact-draw" onPointerDown={onPointerDown} data-testid="redact-draw" aria-label="墨消しする範囲をドラッグで囲む">
          {draft && <div className="redact-mark is-draft" style={style(draft)} />}
        </div>
      )}
    </>
  );
}
