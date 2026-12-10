/**
 * 本文表示での、追加したテキスト・画像（ドラッグで移動、画像は右下でサイズ変更、テキストはダブルクリックで編集）。
 * ドラッグ中は画面だけ動かし、離したときに1回だけ履歴に積む。
 */
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  TEXT_FONT_FAMILY,
  TEXT_LINE_HEIGHT,
  updateOverlay,
  type ImageOverlay,
  type Overlay,
  type PageRef,
  type TextOverlay,
} from "@pdf-forge/core";
import { imageUrl } from "../lib/image-urls";
import { deleteOverlay, patchOverlay } from "../state/actions";
import { amend, discardLast, useEditor } from "../state/store";

type Box = { x: number; y: number; width: number; height: number };

function useDrag(k: number, onEnd: (dx: number, dy: number) => void) {
  const [delta, setDelta] = useState<{ dx: number; dy: number } | null>(null);
  const start = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    const sx = e.clientX;
    const sy = e.clientY;
    const target = e.currentTarget as HTMLElement;
    target.setPointerCapture(e.pointerId);
    let moved = false;
    const move = (ev: PointerEvent) => {
      const dx = (ev.clientX - sx) / k;
      const dy = (ev.clientY - sy) / k;
      if (!moved && Math.hypot(dx * k, dy * k) < 3) return;
      moved = true;
      setDelta({ dx, dy });
    };
    const up = (ev: PointerEvent) => {
      target.removeEventListener("pointermove", move);
      target.removeEventListener("pointerup", up);
      setDelta(null);
      if (moved) onEnd((ev.clientX - sx) / k, (ev.clientY - sy) / k);
    };
    target.addEventListener("pointermove", move);
    target.addEventListener("pointerup", up);
  };
  return { delta, start };
}

export function EditableOverlays({ page, pxPerPt: k }: { page: PageRef; pxPerPt: number }) {
  return (
    <>
      {page.overlays.map((o) => (
        <OverlayItem key={o.id} page={page} overlay={o} k={k} />
      ))}
    </>
  );
}

function OverlayItem({ page, overlay: o, k }: { page: PageRef; overlay: Overlay; k: number }) {
  const selected = useEditor((s) => s.selectedOverlay?.overlayId === o.id);
  const editing = useEditor((s) => s.editingOverlay?.overlayId === o.id);
  const select = () =>
    useEditor.setState({
      selectedOverlay: { pageId: page.id, overlayId: o.id },
      selectedField: null,
      activePageId: page.id,
      editingOverlay: useEditor.getState().editingOverlay?.overlayId === o.id ? useEditor.getState().editingOverlay : null,
    });

  const drag = useDrag(k, (dx, dy) => patchOverlay(page.id, o.id, { x: o.x + dx, y: o.y + dy }));
  const box: Box = { x: o.x + (drag.delta?.dx ?? 0), y: o.y + (drag.delta?.dy ?? 0), width: o.width, height: o.height };

  if (o.type === "text") {
    return (
      <TextItem
        page={page}
        overlay={o}
        box={box}
        k={k}
        selected={selected}
        editing={editing}
        onPointerDown={(e) => {
          select();
          if (!editing) drag.start(e);
          else e.stopPropagation();
        }}
      />
    );
  }
  return (
    <ImageItem
      page={page}
      overlay={o}
      box={box}
      k={k}
      selected={selected}
      onPointerDown={(e) => {
        select();
        drag.start(e);
      }}
    />
  );
}

function TextItem({
  page,
  overlay: o,
  box,
  k,
  selected,
  editing,
  onPointerDown,
}: {
  page: PageRef;
  overlay: TextOverlay;
  box: Box;
  k: number;
  selected: boolean;
  editing: boolean;
  onPointerDown: React.PointerEventHandler;
}) {
  const measureRef = useRef<HTMLDivElement>(null);
  const areaRef = useRef<HTMLTextAreaElement>(null);
  const [draft, setDraft] = useState(o.text);
  const draftRef = useRef(o.text);
  draftRef.current = draft;

  // 編集の開始：すぐに入力できるようにする。
  // 編集の終了（フォーカスが外れた・背景をクリックした・Esc など理由を問わず）：入力内容を確定する
  useLayoutEffect(() => {
    if (!editing) return;
    setDraft(o.text);
    draftRef.current = o.text;
    const el = areaRef.current;
    el?.focus();
    el?.select();
    return () => {
      const text = draftRef.current;
      // 置いたばかりの枠なら、入力した文字は「テキストを追加」と同じ1回の操作として扱う
      const prev = useEditor.getState().history.past.at(-1);
      const justAdded =
        o.text === "" && !!prev && !prev.pages.some((p) => p.id === page.id && p.overlays.some((x) => x.id === o.id));
      if (justAdded) {
        if (!text.trim()) discardLast();
        else amend((d) => updateOverlay(d, page.id, o.id, { text }));
      } else if (!text.trim()) deleteOverlay(page.id, o.id);
      else if (text !== o.text) patchOverlay(page.id, o.id, { text });
    };
    // 編集の開始・終了のときだけ動かす
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editing]);

  // 文字枠の大きさを測って保存しておく（回転・サイズ変更時の位置計算に使う）
  useLayoutEffect(() => {
    const el = measureRef.current;
    if (!el || editing) return;
    const w = el.offsetWidth / k;
    const h = el.offsetHeight / k;
    if (o.text && (Math.abs(w - o.width) > 0.5 || Math.abs(h - o.height) > 0.5)) {
      // 寸法の更新は履歴に積まない（見た目は変わらないため）
      useEditor.setState((s) => {
        const present = {
          ...s.history.present,
          pages: s.history.present.pages.map((p) =>
            p.id === page.id
              ? { ...p, overlays: p.overlays.map((x) => (x.id === o.id ? { ...x, width: w, height: h } : x)) }
              : p,
          ),
        };
        return {
          history: { ...s.history, present },
          // 保存済みの状態を測り直しただけなら、未保存扱いにしない
          savedState: s.savedState === s.history.present ? present : s.savedState,
        };
      });
    }
  });

  const finish = () => {
    if (useEditor.getState().editingOverlay?.overlayId === o.id) useEditor.setState({ editingOverlay: null });
  };

  const style: React.CSSProperties = {
    left: box.x * k,
    top: box.y * k,
    fontSize: o.fontSize * k,
    lineHeight: TEXT_LINE_HEIGHT,
    fontFamily: TEXT_FONT_FAMILY,
    color: o.color,
  };

  if (editing) {
    const lines = draft.split("\n");
    return (
      <textarea
        ref={areaRef}
        className="overlay overlay-text-edit"
        style={{
          ...style,
          width: `${Math.max(4, ...lines.map((l) => l.length)) + 1}em`,
          height: `${lines.length * TEXT_LINE_HEIGHT}em`,
        }}
        value={draft}
        placeholder="テキストを入力"
        onChange={(e) => setDraft(e.target.value)}
        onBlur={finish}
        onPointerDown={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === "Escape" || (e.key === "Enter" && (e.ctrlKey || e.metaKey))) {
            e.preventDefault();
            (e.target as HTMLTextAreaElement).blur();
          }
        }}
        aria-label="追加するテキスト"
      />
    );
  }

  return (
    <div
      ref={measureRef}
      className={`overlay overlay-text ${selected ? "is-selected" : ""}`}
      style={style}
      onPointerDown={onPointerDown}
      onDoubleClick={(e) => {
        e.stopPropagation();
        useEditor.setState({ editingOverlay: { pageId: page.id, overlayId: o.id } });
      }}
      title="ドラッグで移動、ダブルクリックで編集"
    >
      {o.text}
    </div>
  );
}

function ImageItem({
  page,
  overlay: o,
  box,
  k,
  selected,
  onPointerDown,
}: {
  page: PageRef;
  overlay: ImageOverlay;
  box: Box;
  k: number;
  selected: boolean;
  onPointerDown: React.PointerEventHandler;
}) {
  const [size, setSize] = useState<{ width: number; height: number } | null>(null);
  const startResize = (e: React.PointerEvent) => {
    e.stopPropagation();
    const target = e.currentTarget as HTMLElement;
    target.setPointerCapture(e.pointerId);
    const sx = e.clientX;
    const aspect = o.height / o.width;
    const calc = (ev: PointerEvent) => {
      const w = Math.max(8, o.width + (ev.clientX - sx) / k);
      return { width: w, height: w * aspect };
    };
    const move = (ev: PointerEvent) => setSize(calc(ev));
    const up = (ev: PointerEvent) => {
      target.removeEventListener("pointermove", move);
      target.removeEventListener("pointerup", up);
      setSize(null);
      patchOverlay(page.id, o.id, calc(ev));
    };
    target.addEventListener("pointermove", move);
    target.addEventListener("pointerup", up);
  };
  const w = size?.width ?? box.width;
  const h = size?.height ?? box.height;
  return (
    <div
      className={`overlay overlay-image ${selected ? "is-selected" : ""}`}
      style={{ left: box.x * k, top: box.y * k, width: w * k, height: h * k }}
      onPointerDown={onPointerDown}
      title="ドラッグで移動、右下の角でサイズ変更"
    >
      <img src={imageUrl(o.imageId)} alt="" draggable={false} />
      {selected && <div className="resize-handle" onPointerDown={startResize} aria-label="サイズ変更" />}
    </div>
  );
}
