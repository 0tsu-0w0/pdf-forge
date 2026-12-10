/**
 * 作った入力欄（S-03）の表示と編集。欄は元ページの座標で持ち、表示の座標に移して置く。
 * ドラッグで移動、右下の角で大きさを変える。入力欄の道具を選んでいるときは、クリックした所に欄を置く。
 */
import { useState } from "react";
import {
  apply,
  contentToDisplayMatrix,
  FIELD_SIZES,
  invert,
  pageGeometry,
  type AnnotRect,
  type FieldDef,
  type Matrix,
  type PageRef,
} from "@pdf-forge/core";
import { FIELD_TOOL_TYPES, patchField, placeField, selectField } from "../state/fields";
import { isFieldTool, useEditor, type FieldTool } from "../state/store";

type Box = { x: number; y: number; width: number; height: number };

/** 元ページの座標の矩形 → 表示の座標（pt）の矩形 */
function toBox(r: AnnotRect, m: Matrix): Box {
  const pts = [apply(m, r.left, r.top), apply(m, r.right, r.bottom)];
  const x = Math.min(pts[0][0], pts[1][0]);
  const y = Math.min(pts[0][1], pts[1][1]);
  return { x, y, width: Math.abs(pts[0][0] - pts[1][0]), height: Math.abs(pts[0][1] - pts[1][1]) };
}

/** 表示の座標（pt）の矩形 → 元ページの座標の矩形 */
function toRect(b: Box, inv: Matrix): AnnotRect {
  const p = apply(inv, b.x, b.y);
  const q = apply(inv, b.x + b.width, b.y + b.height);
  return { left: Math.min(p[0], q[0]), top: Math.min(p[1], q[1]), right: Math.max(p[0], q[0]), bottom: Math.max(p[1], q[1]) };
}

export function FieldLayer({ page, pxPerPt: k }: { page: PageRef; pxPerPt: number }) {
  const tool = useEditor((s) => s.tool);
  const selected = useEditor((s) => (s.selectedField?.pageId === page.id ? s.selectedField.id : null));
  const m = contentToDisplayMatrix(page);
  const inv = invert(m);
  const placing = isFieldTool(tool);
  const fields = page.fields ?? [];
  if (!fields.length && !placing) return null;

  const place = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || !isFieldTool(tool)) return;
    e.stopPropagation();
    e.preventDefault();
    const box = e.currentTarget.getBoundingClientRect();
    const { size } = pageGeometry(page);
    const t = FIELD_TOOL_TYPES[tool as FieldTool];
    const s = t.multiline ? { width: 200, height: 60 } : FIELD_SIZES[t.type];
    // クリックした所が欄の左上（ページからはみ出さない）
    const x = Math.max(0, Math.min((e.clientX - box.left) / k, size.width - s.width));
    const y = Math.max(0, Math.min((e.clientY - box.top) / k, size.height - s.height));
    placeField(page.id, tool as FieldTool, toRect({ x, y, ...s }, inv));
  };

  return (
    <>
      {fields.map((f) => (
        <FieldBox key={f.id} page={page} field={f} k={k} m={m} inv={inv} selected={f.id === selected} disabled={placing} />
      ))}
      {placing && <div className="field-draw" onPointerDown={place} data-testid="field-draw" aria-label={`${FIELD_TOOL_TYPES[tool as FieldTool].label}を置く`} />}
    </>
  );
}

function FieldBox({ page, field: f, k, m, inv, selected, disabled }: { page: PageRef; field: FieldDef; k: number; m: Matrix; inv: Matrix; selected: boolean; disabled: boolean }) {
  const [live, setLive] = useState<Box | null>(null);
  const box = live ?? toBox(f.rect, m);

  /** ドラッグ（mode：移動か大きさの変更） */
  const drag = (mode: "move" | "resize") => (e: React.PointerEvent) => {
    if (e.button !== 0 || disabled) return;
    e.stopPropagation();
    e.preventDefault();
    selectField(page.id, f.id);
    const start = toBox(f.rect, m);
    const sx = e.clientX;
    const sy = e.clientY;
    const target = e.currentTarget as HTMLElement;
    target.setPointerCapture(e.pointerId);
    let moved = false;
    let last = start;
    const next = (ev: PointerEvent): Box => {
      const dx = (ev.clientX - sx) / k;
      const dy = (ev.clientY - sy) / k;
      return mode === "move" ? { ...start, x: start.x + dx, y: start.y + dy } : { ...start, width: Math.max(8, start.width + dx), height: Math.max(8, start.height + dy) };
    };
    const move = (ev: PointerEvent) => {
      if (!moved && Math.hypot(ev.clientX - sx, ev.clientY - sy) < 3) return;
      moved = true;
      last = next(ev);
      setLive(last);
    };
    const up = () => {
      target.removeEventListener("pointermove", move);
      target.removeEventListener("pointerup", up);
      setLive(null);
      if (moved) patchField(page.id, f.id, { rect: toRect(last, inv) });
    };
    target.addEventListener("pointermove", move);
    target.addEventListener("pointerup", up);
  };

  return (
    <div
      className={`created-field is-${f.type} ${selected ? "is-selected" : ""}`}
      style={{ left: box.x * k, top: box.y * k, width: box.width * k, height: box.height * k, fontSize: Math.max(8, Math.min(12, box.height * 0.6)) * k }}
      onPointerDown={drag("move")}
      title={`${f.name}（ドラッグで移動）`}
      data-testid="created-field"
      data-name={f.name}
    >
      <span className="created-field-name">{f.name}</span>
      <FieldContent f={f} />
      {selected && <span className="created-field-resize" onPointerDown={drag("resize")} data-testid="field-resize" aria-label="大きさを変える" />}
    </div>
  );
}

function FieldContent({ f }: { f: FieldDef }) {
  if (f.type === "checkbox") return <span className="created-field-check">{f.value === true ? "✓" : ""}</span>;
  if (f.type === "listbox") {
    return (
      <span className="created-field-list">
        {(f.options ?? []).map((o, i) => (
          <span key={i} className={o === f.value ? "is-on" : ""}>
            {o}
          </span>
        ))}
      </span>
    );
  }
  const text = typeof f.value === "string" ? f.value : "";
  return (
    <span className="created-field-value">
      {text}
      {f.type === "combobox" && <span className="created-field-arrow">▾</span>}
    </span>
  );
}
