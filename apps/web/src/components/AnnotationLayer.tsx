/**
 * 注釈の表示と編集。
 *
 * 注釈は元ページの座標で持っているので、SVG の <g transform> で表示の座標へ移して描く
 * （回転・切り抜き・サイズ変更をしても中身と一緒に動く）。形は書き出しと同じ annotationPaths。
 */
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  ANNOTATION_COLORS,
  annotationBounds,
  annotationOpacity,
  annotationLabel,
  annotationPaths,
  apply,
  contentPtPerDisplayPt,
  contentToDisplayMatrix,
  invert,
  createImageStamp,
  createStamp,
  markupAnnotation,
  newId,
  stampLines,
  type StampAnnotation,
  NOTE_SIZE,
  pageGeometry,
  translateAnnotation,
  updateAnnotation,
  type Annotation,
  type AnnotRect,
  type Matrix,
  type PageRef,
  type PathSeg,
  type Point,
} from "@pdf-forge/core";
import { imageUrl } from "../lib/image-urls";
import { pdf } from "../lib/pdf-client";
import { createAnnotation, deleteAnnotation, moveAnnotation, patchAnnotation, selectAnnotation } from "../state/annotations";
import { amend, discardLast, isAnnotTool, toast, useEditor, type AnnotTool } from "../state/store";

const pathD = (segs: PathSeg[]) => segs.map(([op, ...n]) => `${op}${n.map((v) => Math.round(v * 100) / 100).join(" ")}`).join("");
const svgMatrix = (m: Matrix) => `matrix(${m.join(" ")})`;
const rectD = (r: AnnotRect) => `M${r.left} ${r.top}H${r.right}V${r.bottom}H${r.left}Z`;

function AnnotationShape({ a, hitWidth, interactive, onPointerDown, onDoubleClick }: {
  a: Annotation;
  /** 当たり判定の線の太さ（元ページの座標） */
  hitWidth: number;
  interactive: boolean;
  onPointerDown?: React.PointerEventHandler;
  onDoubleClick?: React.MouseEventHandler;
}) {
  const paths = annotationPaths(a);
  const highlight = a.type === "markup" && a.kind === "highlight";
  return (
    <g
      opacity={annotationOpacity(a)}
      style={highlight ? { mixBlendMode: "multiply" } : undefined}
      data-annot-id={a.id}
      data-annot-type={a.type === "markup" ? a.kind : a.type === "shape" ? a.shape : a.type}
    >
      {paths.map((p, i) => (
        <path
          key={i}
          d={pathD(p.segs)}
          fill={p.fill ?? "none"}
          stroke={p.stroke?.color ?? "none"}
          strokeWidth={p.stroke?.width}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      ))}
      {a.type === "stamp" && <StampContent a={a} />}
      {interactive && (
        <g className="annot-hit" onPointerDown={onPointerDown} onDoubleClick={onDoubleClick}>
          {a.type === "markup" || a.type === "note" || a.type === "stamp" ? (
            <path d={rectD(annotationBounds(a))} fill="transparent" stroke="none" pointerEvents="all" />
          ) : (
            paths.map((p, i) => (
              <path key={i} d={pathD(p.segs)} fill="none" stroke="transparent" strokeWidth={Math.max(hitWidth, p.stroke?.width ?? 0)} pointerEvents="stroke" />
            ))
          )}
        </g>
      )}
      {a.type === "note" && a.text && <title>{a.text}</title>}
    </g>
  );
}

/** スタンプの文字・画像（枠は annotationPaths） */
function StampContent({ a }: { a: StampAnnotation }) {
  const r = a.rect;
  if (a.imageId) {
    return <image href={imageUrl(a.imageId)} x={r.left} y={r.top} width={r.right - r.left} height={r.bottom - r.top} preserveAspectRatio="none" />;
  }
  return (
    <>
      {stampLines(a).map((l, i) => (
        <text key={i} x={l.x} y={l.y} fontSize={l.size} fill={a.color} textAnchor="middle" className="stamp-text">
          {l.text}
        </text>
      ))}
    </>
  );
}

/** 編集できない注釈（サムネイル用） */
export function StaticAnnotations({ page, pxPerPt: k }: { page: PageRef; pxPerPt: number }) {
  if (!page.annotations?.length) return null;
  const { width, height } = pageGeometry(page).size;
  return (
    <svg className="annot-layer" width={width * k} height={height * k} viewBox={`0 0 ${width} ${height}`} aria-hidden>
      <g transform={svgMatrix(contentToDisplayMatrix(page))}>
        {page.annotations.map((a) => (
          <AnnotationShape key={a.id} a={a} hitWidth={0} interactive={false} />
        ))}
      </g>
    </svg>
  );
}

/** 本文表示での注釈（選ぶ・動かす・描く） */
export function AnnotationLayer({ page, pxPerPt: k }: { page: PageRef; pxPerPt: number }) {
  const tool = useEditor((s) => s.tool);
  const selected = useEditor((s) => (s.selectedAnnotation?.pageId === page.id ? s.selectedAnnotation.id : null));
  const editingNote = useEditor((s) => (s.editingNote?.pageId === page.id ? s.editingNote.id : null));
  const [drag, setDrag] = useState<{ id: string; du: number; dv: number } | null>(null);
  const [draft, setDraft] = useState<Annotation | null>(null);

  const { width, height } = pageGeometry(page).size;
  const m = contentToDisplayMatrix(page);
  const inv = invert(m);
  /** 表示上の CSS ピクセル（ページの左上から）→ 元ページの座標 */
  const toContent = (px: number, py: number): Point => apply(inv, px / k, py / k);
  /** 画面上の移動量 → 元ページの座標での移動量 */
  const deltaToContent = (dx: number, dy: number): Point => {
    const [a, b] = apply(inv, dx / k, dy / k);
    const [c, d] = apply(inv, 0, 0);
    return [a - c, b - d];
  };
  const unit = contentPtPerDisplayPt(page);
  const drawing = isAnnotTool(tool);
  const list = page.annotations ?? [];

  const startMove = (a: Annotation) => (e: React.PointerEvent) => {
    if (e.button !== 0 || drawing) return;
    e.stopPropagation();
    selectAnnotation(page.id, a.id);
    const target = e.currentTarget as HTMLElement;
    target.setPointerCapture(e.pointerId);
    const sx = e.clientX;
    const sy = e.clientY;
    let moved = false;
    const move = (ev: PointerEvent) => {
      if (!moved && Math.hypot(ev.clientX - sx, ev.clientY - sy) < 3) return;
      moved = true;
      const [du, dv] = deltaToContent(ev.clientX - sx, ev.clientY - sy);
      setDrag({ id: a.id, du, dv });
    };
    const up = (ev: PointerEvent) => {
      target.removeEventListener("pointermove", move);
      target.removeEventListener("pointerup", up);
      setDrag(null);
      if (moved) {
        const [du, dv] = deltaToContent(ev.clientX - sx, ev.clientY - sy);
        moveAnnotation(page.id, a.id, du, dv);
      }
    };
    target.addEventListener("pointermove", move);
    target.addEventListener("pointerup", up);
  };

  const shown = list.map((a) => (drag?.id === a.id ? translateAnnotation(a, drag.du, drag.dv) : a));
  const sel = shown.find((a) => a.id === selected && !a.flattened);
  const note = shown.find((a) => a.id === editingNote && a.type === "note");

  return (
    <>
      <svg
        className={`annot-layer ${drawing ? "" : "is-interactive"}`}
        width={width * k}
        height={height * k}
        viewBox={`0 0 ${width} ${height}`}
        data-testid="annot-layer"
      >
        <g transform={svgMatrix(m)}>
          {shown.map((a) => (
            <AnnotationShape
              key={a.id}
              a={a}
              hitWidth={(10 / k) * unit}
              interactive={!a.flattened && !drawing}
              onPointerDown={startMove(a)}
              onDoubleClick={(e) => {
                e.stopPropagation();
                if (a.type === "note") useEditor.setState({ editingNote: { pageId: page.id, id: a.id } });
              }}
            />
          ))}
          {draft && <AnnotationShape a={draft} hitWidth={0} interactive={false} />}
          {sel && (
            <path
              className="annot-selection"
              d={rectD(pad(annotationBounds(sel), 3 * unit))}
              fill="none"
              strokeWidth={unit}
              vectorEffect="non-scaling-stroke"
              data-testid="annot-selected"
            />
          )}
        </g>
      </svg>
      {drawing && <DrawSurface page={page} tool={tool} k={k} toContent={toContent} unit={unit} setDraft={setDraft} />}
      {note && note.type === "note" && <NoteEditor page={page} note={note} pos={apply(m, note.at[0] + NOTE_SIZE, note.at[1])} k={k} />}
    </>
  );
}

const pad = (r: AnnotRect, d: number): AnnotRect => ({ left: r.left - d, top: r.top - d, right: r.right + d, bottom: r.bottom + d });

/** 注釈を描く道具を選んでいるときに、ページ全体で操作を受け取る面 */
function DrawSurface({ page, tool, k, toContent, unit, setDraft }: {
  page: PageRef;
  tool: AnnotTool;
  k: number;
  toContent: (px: number, py: number) => Point;
  unit: number;
  setDraft: (a: Annotation | null) => void;
}) {
  const busy = useRef(false);
  const pending = useRef<[Point, Point] | null>(null);
  const textRange = async (from: Point, to: Point) => {
    if (page.content.kind !== "pdf") return { rects: [], text: "" };
    return pdf.textRange(page.content.sourceId, page.content.index, from, to);
  };

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    e.preventDefault();
    useEditor.setState({ activePageId: page.id, selectedAnnotation: null, editingNote: null });
    const el = e.currentTarget;
    const box = el.getBoundingClientRect();
    const at = (ev: { clientX: number; clientY: number }) => toContent(ev.clientX - box.left, ev.clientY - box.top);
    const start = at(e);
    const color = ANNOTATION_COLORS[tool === "highlight" || tool === "underline" || tool === "strikeout" || tool === "ink" || tool === "note" ? tool : "shape"];

    if (tool === "stamp") {
      const choice = useEditor.getState().stamp;
      if (!choice) return;
      const stamp = "imageId" in choice ? createImageStamp(choice.imageId, choice.name, choice.aspect, start[0], start[1], 120 * unit) : createStamp(choice, start[0], start[1]);
      if (!("imageId" in choice) && unit !== 1) {
        // 表示の大きさで見て同じ大きさにする（縮小したページでも大きくなりすぎない）
        const cx = start[0];
        const cy = start[1];
        const r = stamp.rect;
        stamp.rect = { left: cx + (r.left - cx) * unit, right: cx + (r.right - cx) * unit, top: cy + (r.top - cy) * unit, bottom: cy + (r.bottom - cy) * unit };
      }
      createAnnotation(page.id, stamp);
      useEditor.setState({ tool: "select" });
      return;
    }
    if (tool === "note") {
      createAnnotation(page.id, { id: newId("a"), type: "note", color, at: [start[0] - NOTE_SIZE / 2, start[1] - NOTE_SIZE / 2], text: "", created: new Date().toISOString() });
      useEditor.setState({ tool: "select" });
      return;
    }
    if ((tool === "highlight" || tool === "underline" || tool === "strikeout") && page.content.kind !== "pdf") {
      toast("このページには文字がありません", "error");
      return;
    }

    el.setPointerCapture(e.pointerId);
    let current: Annotation | null = null;
    const ink: Point[] = [start];
    let last: Point = start;
    let markupText = "";

    const preview = async (to: Point) => {
      if (tool === "highlight" || tool === "underline" || tool === "strikeout") {
        // 文字の範囲は Worker に聞く（返事を待つ間に動いたら、最後の位置だけもう一度聞く）
        pending.current = [start, to];
        if (busy.current) return;
        busy.current = true;
        try {
          while (pending.current) {
            const [p, q] = pending.current;
            pending.current = null;
            const r = await textRange(p, q);
            markupText = r.text;
            current = r.rects.length ? { ...markupAnnotation(tool, r.rects, r.text), id: "draft" } : null;
            setDraft(current);
          }
        } finally {
          busy.current = false;
        }
        return;
      }
      if (tool === "ink") {
        const [x0, y0] = last;
        if (Math.hypot(to[0] - x0, to[1] - y0) < unit) return;
        ink.push(to);
        last = to;
        current = { id: "draft", type: "ink", color, strokes: [[...ink]], width: 2 * unit };
      } else {
        current = { id: "draft", type: "shape", shape: tool, color, from: start, to, width: 2 * unit };
      }
      setDraft(current);
    };

    const move = (ev: PointerEvent) => void preview(at(ev));
    const up = async (ev: PointerEvent) => {
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
      const end = at(ev);
      if (tool === "highlight" || tool === "underline" || tool === "strikeout") {
        const r = await textRange(start, end);
        setDraft(null);
        if (!r.rects.length) return toast("文字のある所をドラッグしてください", "error");
        markupText = r.text;
        createAnnotation(page.id, markupAnnotation(tool, r.rects, markupText.trim()));
        return;
      }
      setDraft(null);
      if (tool === "ink") {
        if (ink.length < 2) return;
        createAnnotation(page.id, { id: newId("a"), type: "ink", color, strokes: [ink], width: 2 * unit });
        return;
      }
      const dist = Math.hypot(end[0] - start[0], end[1] - start[1]) / unit;
      if (dist < 4) return;
      createAnnotation(page.id, { id: newId("a"), type: "shape", shape: tool, color, from: start, to: end, width: 2 * unit });
    };
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
  };

  return (
    <div
      className={`annot-draw is-${tool}`}
      style={{ width: "100%", height: "100%" }}
      onPointerDown={onPointerDown}
      data-testid="annot-draw"
      aria-label={`${annotationLabel(toolSample(tool))}を描く`}
    />
  );
}

function toolSample(tool: AnnotTool): Annotation {
  if (tool === "highlight" || tool === "underline" || tool === "strikeout") return markupAnnotation(tool, []);
  if (tool === "ink") return { id: "", type: "ink", color: "", strokes: [], width: 1 };
  if (tool === "note") return { id: "", type: "note", color: "", at: [0, 0], text: "" };
  if (tool === "stamp") return { id: "", type: "stamp", color: "", label: "", shape: "box", rect: { left: 0, top: 0, right: 0, bottom: 0 } };
  return { id: "", type: "shape", shape: tool, color: "", from: [0, 0], to: [0, 0], width: 1 };
}

/** コメントの本文の編集（アイコンの右に出す） */
function NoteEditor({ page, note, pos, k }: { page: PageRef; note: Extract<Annotation, { type: "note" }>; pos: Point; k: number }) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const [text, setText] = useState(note.text);
  const textRef = useRef(text);
  textRef.current = text;

  useLayoutEffect(() => {
    ref.current?.focus();
    return () => {
      const value = textRef.current;
      // 置いたばかりのコメントなら、本文の入力は「置いた」のと同じ1回の操作にする
      const prev = useEditor.getState().history.past.at(-1);
      const justAdded = note.text === "" && !!prev && !prev.pages.some((p) => p.id === page.id && p.annotations?.some((a) => a.id === note.id));
      if (justAdded) {
        if (!value.trim()) discardLast();
        else amend((d) => updateAnnotation(d, page.id, note.id, (a) => ({ ...a, text: value }) as Annotation));
      } else if (!value.trim()) deleteAnnotation(page.id, note.id);
      else if (value !== note.text) patchAnnotation(page.id, note.id, { text: value });
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    setText(note.text);
  }, [note.text]);

  const close = () => useEditor.setState({ editingNote: null });
  return (
    <div className="note-editor" style={{ left: pos[0] * k + 6, top: pos[1] * k }} onPointerDown={(e) => e.stopPropagation()}>
      <textarea
        ref={ref}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onBlur={close}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === "Escape" || (e.key === "Enter" && (e.ctrlKey || e.metaKey))) {
            e.preventDefault();
            (e.target as HTMLTextAreaElement).blur();
          }
        }}
        placeholder="コメントを入力"
        aria-label="コメント"
        data-testid="note-text"
      />
    </div>
  );
}
