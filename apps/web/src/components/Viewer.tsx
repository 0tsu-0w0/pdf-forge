/**
 * 本文表示：全ページを縦に連続して並べる。テキストツールのときはクリックした位置に文字を置く。
 */
import { useCallback, useEffect, useRef } from "react";
import { addTextAt, clearSelection, selectPage } from "../state/actions";
import { useDoc, useEditor } from "../state/store";
import { EditableOverlays } from "./Overlays";
import { AnnotationLayer } from "./AnnotationLayer";
import { FormLayer } from "./FormLayer";
import { isAnnotTool } from "../state/store";
import { PageFrame } from "./PageFrame";

/** 100% のときの pt あたりの CSS ピクセル（96dpi） */
export const PX_PER_PT_AT_100 = 96 / 72;
export const ZOOM_STEPS = [0.25, 0.33, 0.5, 0.67, 0.75, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4];

export function zoomStep(current: number, dir: 1 | -1): number {
  if (dir > 0) return ZOOM_STEPS.find((z) => z > current + 1e-6) ?? ZOOM_STEPS[ZOOM_STEPS.length - 1];
  return [...ZOOM_STEPS].reverse().find((z) => z < current - 1e-6) ?? ZOOM_STEPS[0];
}

export function Viewer() {
  const doc = useDoc();
  const zoom = useEditor((s) => s.zoom);
  const tool = useEditor((s) => s.tool);
  const scrollRequest = useEditor((s) => s.scrollRequest);
  const scroller = useRef<HTMLDivElement>(null);
  const k = zoom * PX_PER_PT_AT_100;

  // 指定ページへスクロール
  useEffect(() => {
    if (!scrollRequest) return;
    const el = scroller.current?.querySelector(`[data-page-id="${scrollRequest.pageId}"]`);
    el?.scrollIntoView({ block: "nearest", behavior: "auto" });
  }, [scrollRequest]);

  // いちばん大きく見えているページを「表示中」にする
  useEffect(() => {
    const root = scroller.current;
    if (!root) return;
    const ratios = new Map<string, number>();
    const io = new IntersectionObserver(
      (entries) => {
        for (const e of entries) ratios.set((e.target as HTMLElement).dataset.pageId!, e.intersectionRatio);
        let best: string | null = null;
        let bestRatio = 0;
        for (const [id, r] of ratios) if (r > bestRatio) [best, bestRatio] = [id, r];
        if (best && best !== useEditor.getState().activePageId && useEditor.getState().selection.length <= 1) {
          useEditor.setState({ activePageId: best });
        }
      },
      { root, threshold: [0, 0.25, 0.5, 0.75, 1] },
    );
    root.querySelectorAll("[data-page-id]").forEach((el) => io.observe(el));
    return () => io.disconnect();
  }, [doc.pages, zoom]);

  // Ctrl + ホイールで拡大縮小
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey) return;
      e.preventDefault();
      useEditor.setState((s) => ({ zoom: zoomStep(s.zoom, e.deltaY < 0 ? 1 : -1) }));
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, []);

  const onPagePointerDown = useCallback(
    (pageId: string) => (e: React.PointerEvent<HTMLDivElement>) => {
      if (e.button !== 0) return;
      if (useEditor.getState().tool === "text") {
        const rect = e.currentTarget.getBoundingClientRect();
        e.preventDefault();
        addTextAt(pageId, (e.clientX - rect.left) / k, (e.clientY - rect.top) / k);
        return;
      }
      useEditor.setState({ selectedOverlay: null, editingOverlay: null, selectedAnnotation: null, editingNote: null });
      selectPage(pageId, e.shiftKey ? "range" : e.ctrlKey || e.metaKey ? "toggle" : "single");
    },
    [k],
  );

  return (
    <div
      ref={scroller}
      className={`viewer ${tool === "text" ? "is-text-tool" : ""} ${isAnnotTool(tool) ? "is-annot-tool" : ""}`}
      onPointerDown={(e) => {
        if (e.target === e.currentTarget) clearSelection();
      }}
      data-testid="viewer"
    >
      {doc.pages.map((p, i) => (
        <div key={p.id} className="viewer-page">
          <PageFrame
            page={p}
            pxPerPt={k}
            dataPageId={p.id}
            onPointerDown={onPagePointerDown(p.id)}
            renderOverlays={(page, kk) => (
              <>
                <FormLayer page={page} pxPerPt={kk} />
                <EditableOverlays page={page} pxPerPt={kk} />
                <AnnotationLayer page={page} pxPerPt={kk} />
              </>
            )}
            className="viewer-frame"
            showSearch
          />
          <div className="viewer-page-number">
            {i + 1} / {doc.pages.length}
          </div>
        </div>
      ))}
    </div>
  );
}
