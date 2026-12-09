import { useRef, useState } from "react";
import {
  cropInDisplay,
  mmToPt,
  pageGeometry,
  ptToMm,
  type Margins,
} from "@pdf-forge/core";
import { cropTargets } from "../state/actions";
import { getDoc, useEditor } from "../state/store";
import { Modal } from "./Dialogs";
import { PageFrame } from "./PageFrame";
import { TargetFieldset, useTargetPages } from "./TargetPages";

const close = () => useEditor.setState({ dialog: null });
const PREVIEW = 360;
const SIDES = ["top", "bottom", "left", "right"] as const;
const SIDE_NAMES = { top: "上", bottom: "下", left: "左", right: "右" };

type Handle =
  | "move"
  | "draw"
  | "n"
  | "s"
  | "e"
  | "w"
  | "ne"
  | "nw"
  | "se"
  | "sw";
const HANDLES: Handle[] = ["n", "s", "e", "w", "ne", "nw", "se", "sw"];

/** 表示の向きでの残す範囲（pt） */
interface Rect {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

const round1 = (v: number) => Math.round(v * 10) / 10;

export function CropDialog() {
  const t = useTargetPages();
  const pages = getDoc().pages;
  const page =
    pages[t.indices[0]] ??
    pages.find((p) => p.id === useEditor.getState().activePageId) ??
    pages[0];
  // 切り抜く前の見た目（サイズ変更もしないで、中身そのまま）
  const bare = { ...page, crop: null, resize: null };
  const { width: W, height: H } = pageGeometry(bare).size;
  const k = PREVIEW / Math.max(W, H);

  const initial = cropInDisplay(page);
  const [m, setM] = useState<Margins>(initial);
  const rect: Rect = {
    x0: m.left,
    y0: m.top,
    x1: W - m.right,
    y1: H - m.bottom,
  };
  // まだ切り抜いていなければ枠を出さない（最初のドラッグで囲む）
  const uncropped = !m.top && !m.right && !m.bottom && !m.left;
  const setRect = (r: Rect) => {
    const x0 = Math.max(0, Math.min(r.x0, r.x1));
    const x1 = Math.min(W, Math.max(r.x0, r.x1));
    const y0 = Math.max(0, Math.min(r.y0, r.y1));
    const y1 = Math.min(H, Math.max(r.y0, r.y1));
    setM({ left: x0, top: y0, right: W - x1, bottom: H - y1 });
  };

  const drag = useRef<{
    handle: Handle;
    px: number;
    py: number;
    start: Rect;
    before: Margins;
  } | null>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const toPt = (e: React.PointerEvent) => {
    const r = boxRef.current!.getBoundingClientRect();
    return [(e.clientX - r.left) / k, (e.clientY - r.top) / k] as const;
  };
  const onDown = (e: React.PointerEvent) => {
    const handle =
      ((e.target as HTMLElement).dataset.handle as Handle | undefined) ??
      "draw";
    const [px, py] = toPt(e);
    drag.current = {
      handle,
      px,
      py,
      start: handle === "draw" ? { x0: px, y0: py, x1: px, y1: py } : rect,
      before: m,
    };
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    e.preventDefault();
  };
  const onMove = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    const [px, py] = toPt(e);
    const dx = px - d.px;
    const dy = py - d.py;
    const s = d.start;
    if (d.handle === "draw")
      return setRect({ x0: s.x0, y0: s.y0, x1: px, y1: py });
    if (d.handle === "move") {
      const w = s.x1 - s.x0;
      const h = s.y1 - s.y0;
      const x0 = Math.max(0, Math.min(W - w, s.x0 + dx));
      const y0 = Math.max(0, Math.min(H - h, s.y0 + dy));
      return setRect({ x0, y0, x1: x0 + w, y1: y0 + h });
    }
    const r = { ...s };
    if (d.handle.includes("n")) r.y0 = s.y0 + dy;
    if (d.handle.includes("s")) r.y1 = s.y1 + dy;
    if (d.handle.includes("w")) r.x0 = s.x0 + dx;
    if (d.handle.includes("e")) r.x1 = s.x1 + dx;
    setRect(r);
  };
  const onUp = () => {
    const d = drag.current;
    drag.current = null;
    // クリックしただけ（ほとんど動かしていない）なら、囲む前の範囲に戻す
    if (
      d?.handle === "draw" &&
      (rect.x1 - rect.x0 < 5 || rect.y1 - rect.y0 < 5)
    )
      setM(d.before);
  };

  const keptW = W - m.left - m.right;
  const keptH = H - m.top - m.bottom;
  const valid = keptW >= 10 && keptH >= 10 && t.ids.length > 0 && !t.error;

  return (
    <Modal
      wide
      title="切り抜き"
      onClose={close}
      footer={
        <>
          <button
            onClick={() => {
              cropTargets(t.ids, null);
              close();
            }}
            disabled={!t.ids.length}
            data-testid="crop-clear"
          >
            切り抜きを外す
          </button>
          <span className="spacer" />
          <button onClick={close}>キャンセル</button>
          <button
            className="primary"
            disabled={!valid}
            data-testid="crop-ok"
            onClick={() => {
              cropTargets(t.ids, m);
              close();
            }}
          >
            {t.ids.length}ページに適用
          </button>
        </>
      }
    >
      <div className="crop-layout">
        <div className="crop-preview">
          <div
            ref={boxRef}
            className="crop-stage"
            style={{ width: W * k, height: H * k }}
            onPointerDown={onDown}
            onPointerMove={onMove}
            onPointerUp={onUp}
            data-testid="crop-stage"
          >
            <PageFrame page={bare} pxPerPt={k} />
            {!uncropped && (
              <>
                <div className="crop-shade" aria-hidden>
                  <div
                    style={{
                      left: rect.x0 * k,
                      top: rect.y0 * k,
                      width: (rect.x1 - rect.x0) * k,
                      height: (rect.y1 - rect.y0) * k,
                    }}
                  />
                </div>
                <div
                  className="crop-rect"
                  data-handle="move"
                  style={{
                    left: rect.x0 * k,
                    top: rect.y0 * k,
                    width: (rect.x1 - rect.x0) * k,
                    height: (rect.y1 - rect.y0) * k,
                  }}
                >
                  {HANDLES.map((h) => (
                    <span
                      key={h}
                      className={`crop-handle crop-${h}`}
                      data-handle={h}
                    />
                  ))}
                </div>
              </>
            )}
          </div>
          <p className="hint small">
            残す範囲をドラッグで囲みます。枠の角や辺で大きさを、枠の中で位置を変えられます。（
            {(t.indices[0] ?? 0) + 1}ページ目）
          </p>
        </div>
        <div className="resize-form">
          <TargetFieldset t={t} />
          <fieldset>
            <legend>削る量（mm）</legend>
            <div className="field-row margins">
              {SIDES.map((side) => (
                <label key={side} className="field">
                  {SIDE_NAMES[side]}
                  <input
                    type="number"
                    min={0}
                    step={0.5}
                    value={round1(ptToMm(m[side]))}
                    data-testid={`crop-${side}`}
                    onChange={(e) =>
                      setM({
                        ...m,
                        [side]: Math.max(0, mmToPt(Number(e.target.value))),
                      })
                    }
                  />
                </label>
              ))}
            </div>
            <p className="hint small">
              残る大きさ：{Math.round(ptToMm(Math.max(0, keptW)))}×
              {Math.round(ptToMm(Math.max(0, keptH)))} mm
            </p>
            {!valid && keptW < 10 && (
              <p className="error-text small">削りすぎです</p>
            )}
          </fieldset>
          <p className="hint small">
            ほかのページにも、見えている向きで同じ量を削ります。切り抜いた外側は保存した
            PDF では表示されません。
          </p>
        </div>
      </div>
    </Modal>
  );
}
