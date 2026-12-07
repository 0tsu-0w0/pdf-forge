/**
 * 1ページの見た目。書き出しと同じ pageGeometry で配置するので、画面と保存結果が一致する。
 *
 * - 元ページは Worker で「元の向き」に描き、追加の回転・サイズ変更は CSS で重ねる
 * - 画面外のページは描かない（IntersectionObserver）
 */
import { memo, useEffect, useRef, useState, type ReactNode } from "react";
import { pageGeometry, type PageRef } from "@pdf-forge/core";
import { renderPage } from "../lib/pdf-client";
import { imageUrl } from "../lib/image-urls";
import { TEXT_FONT_FAMILY, TEXT_LINE_HEIGHT } from "@pdf-forge/core";

function useNearViewport<T extends Element>(rootMargin = "600px") {
  const ref = useRef<T>(null);
  const [near, setNear] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const io = new IntersectionObserver(([e]) => setNear(e.isIntersecting), { rootMargin });
    io.observe(el);
    return () => io.disconnect();
  }, [rootMargin]);
  return [ref, near] as const;
}

const SourceCanvas = memo(function SourceCanvas({
  sourceId,
  index,
  cssWidth,
  cssHeight,
  ptWidth,
}: {
  sourceId: string;
  index: number;
  cssWidth: number;
  cssHeight: number;
  /** 元ページの表示幅（pt） */
  ptWidth: number;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  const dpr = window.devicePixelRatio || 1;
  const scale = (cssWidth * dpr) / ptWidth;
  useEffect(() => {
    let alive = true;
    renderPage(sourceId, index, scale)
      .then((bitmap) => {
        const c = ref.current;
        if (!alive || !c) return;
        c.width = bitmap.width;
        c.height = bitmap.height;
        c.getContext("2d")?.drawImage(bitmap, 0, 0);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [sourceId, index, scale]);
  return <canvas ref={ref} className="page-canvas" style={{ width: cssWidth, height: cssHeight }} />;
});

export interface PageFrameProps {
  page: PageRef;
  /** pt あたりの CSS ピクセル */
  pxPerPt: number;
  className?: string;
  /** オーバーレイの描画を差し替える（編集画面用） */
  renderOverlays?: (page: PageRef, pxPerPt: number) => ReactNode;
  onPointerDown?: React.PointerEventHandler<HTMLDivElement>;
  dataPageId?: string;
}

export const PageFrame = memo(function PageFrame({ page, pxPerPt: k, className, renderOverlays, onPointerDown, dataPageId }: PageFrameProps) {
  const [ref, near] = useNearViewport<HTMLDivElement>();
  const g = pageGeometry(page);
  const boxW = g.content.width * g.scaleX * k;
  const boxH = g.content.height * g.scaleY * k;
  const quarter = page.rotation === 90 || page.rotation === 270;
  // 元の向きの canvas の大きさ（回転後に box にぴったり合う）
  const natW = quarter ? boxH : boxW;
  const natH = quarter ? boxW : boxH;

  return (
    <div
      ref={ref}
      className={`page-frame ${className ?? ""}`}
      style={{ width: g.size.width * k, height: g.size.height * k }}
      onPointerDown={onPointerDown}
      data-page-id={dataPageId}
    >
      {page.content.kind === "pdf" && near && (
        <div className="page-content" style={{ left: g.offsetX * k, top: g.offsetY * k, width: boxW, height: boxH }}>
          <div
            className="page-rotor"
            style={{ width: natW, height: natH, transform: `translate(-50%, -50%) rotate(${page.rotation}deg)` }}
          >
            <SourceCanvas
              sourceId={page.content.sourceId}
              index={page.content.index}
              cssWidth={natW}
              cssHeight={natH}
              ptWidth={page.content.size.width}
            />
          </div>
        </div>
      )}
      {near && (renderOverlays ? renderOverlays(page, k) : <StaticOverlays page={page} pxPerPt={k} />)}
    </div>
  );
});

/** 編集できないオーバーレイ（サムネイル用） */
export function StaticOverlays({ page, pxPerPt: k }: { page: PageRef; pxPerPt: number }) {
  return (
    <>
      {page.overlays.map((o) =>
        o.type === "image" ? (
          <img
            key={o.id}
            className="overlay-static"
            src={imageUrl(o.imageId)}
            alt=""
            draggable={false}
            style={{ left: o.x * k, top: o.y * k, width: o.width * k, height: o.height * k }}
          />
        ) : (
          <div
            key={o.id}
            className="overlay-static overlay-text-static"
            style={{
              left: o.x * k,
              top: o.y * k,
              fontSize: o.fontSize * k,
              lineHeight: TEXT_LINE_HEIGHT,
              fontFamily: TEXT_FONT_FAMILY,
              color: o.color,
            }}
          >
            {o.text}
          </div>
        ),
      )}
    </>
  );
}
