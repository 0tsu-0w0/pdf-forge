/**
 * 1ページの見た目。書き出しと同じ pageGeometry で配置するので、画面と保存結果が一致する。
 *
 * - 元ページは Worker で「元の向き」に描き、追加の回転・サイズ変更は CSS で重ねる
 * - 画面外のページは描かない（IntersectionObserver）
 */
import { memo, useEffect, useRef, useState, type ReactNode } from "react";
import { cropInDisplay, pageGeometry, rotateSize, type PageRef } from "@pdf-forge/core";
import { renderPage } from "../lib/pdf-client";
import { imageUrl } from "../lib/image-urls";
import { backgroundItems, decorationItems, TEXT_FONT_FAMILY, TEXT_LINE_HEIGHT, type DecorationItem } from "@pdf-forge/core";
import { decorationContext, useEditor } from "../state/store";
import { pageHits, useSearch } from "../state/search";
import { StaticAnnotations } from "./AnnotationLayer";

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
  /** 検索のハイライトを出す（本文表示） */
  showSearch?: boolean;
}

export const PageFrame = memo(function PageFrame({ page, pxPerPt: k, className, renderOverlays, onPointerDown, dataPageId, showSearch }: PageFrameProps) {
  const [ref, near] = useNearViewport<HTMLDivElement>();
  const g = pageGeometry(page);
  const boxW = g.content.width * g.scaleX * k;
  const boxH = g.content.height * g.scaleY * k;
  // 切り抜き前の中身全体（表示の向き）。box からはみ出した部分は隠れる
  const full = rotateSize(page.content.size, page.rotation);
  const fullW = full.width * g.scaleX * k;
  const fullH = full.height * g.scaleY * k;
  const dc = cropInDisplay(page);
  const quarter = page.rotation === 90 || page.rotation === 270;
  // 元の向きの canvas の大きさ（回転後に中身全体にぴったり合う）
  const natW = quarter ? fullH : fullW;
  const natH = quarter ? fullW : fullH;

  return (
    <div
      ref={ref}
      className={`page-frame ${className ?? ""}`}
      style={{ width: g.size.width * k, height: g.size.height * k }}
      onPointerDown={onPointerDown}
      data-page-id={dataPageId}
    >
      {near && <DecorationLayer pageId={page.id} under />}
      {page.content.kind === "pdf" && near && (
        <div className="page-content" style={{ left: g.offsetX * k, top: g.offsetY * k, width: boxW, height: boxH }}>
          <div className="page-full" style={{ left: -dc.left * g.scaleX * k, top: -dc.top * g.scaleY * k, width: fullW, height: fullH }}>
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
        </div>
      )}
      {near &&
        (renderOverlays ? (
          renderOverlays(page, k)
        ) : (
          <>
            <StaticOverlays page={page} pxPerPt={k} />
            <StaticAnnotations page={page} pxPerPt={k} />
          </>
        ))}
      {near && <DecorationLayer pageId={page.id} />}
      {near && showSearch && <SearchLayer page={page} pxPerPt={k} />}
    </div>
  );
});

/** 検索で見つかった箇所。今の箇所は色を変え、画面の中ほどに来るようにスクロールする */
function SearchLayer({ page, pxPerPt: k }: { page: PageRef; pxPerPt: number }) {
  const results = useSearch((s) => s.results);
  const searched = useSearch((s) => s.searched);
  const matchCase = useSearch((s) => s.matchCase);
  const current = useSearch((s) => (s.current?.pageId === page.id ? s.current.n : -1));
  const currentRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (current >= 0) currentRef.current?.scrollIntoView({ block: "center", inline: "nearest" });
  }, [current, results]);
  const hits = pageHits(page, { results, searched, matchCase });
  if (!hits.length) return null;
  return (
    <div className="search-layer" aria-hidden>
      {hits.flatMap((rects, n) =>
        rects.map((r, j) => (
          <div
            key={`${n}-${j}`}
            ref={n === current && j === 0 ? currentRef : undefined}
            className={`search-hit ${n === current ? "is-current" : ""}`}
            style={{ left: r.x * k - 1, top: r.y * k - 1, width: r.width * k + 2, height: r.height * k + 2 }}
          />
        )),
      )}
    </div>
  );
}

/**
 * ページ番号・ヘッダー／フッター・透かし。書き出しと同じ decorationItems で配置する。
 * SVG は pt 単位の viewBox で描くので、拡大率に関係なく位置が合う（文字はベースラインで揃う）。
 */
function DecorationLayer({ pageId, under = false }: { pageId: string; under?: boolean }) {
  const doc = useEditor((s) => s.history.present);
  const fileName = useEditor((s) => s.fileName);
  if (!doc.decorations) return null;
  const index = doc.pages.findIndex((p) => p.id === pageId);
  if (index < 0) return null;
  // under：背景（ページの内容より下）。元ページは透明な地で描くので、下に敷いたものが見える
  const items: DecorationItem[] = under ? backgroundItems(doc, index) : decorationItems(doc, index, decorationContext(fileName));
  if (!items.length) return null;
  const { width, height } = pageGeometry(doc.pages[index]).size;
  return (
    <svg className={`decoration-layer ${under ? "is-under" : ""}`} viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" aria-hidden data-testid={under ? "background-layer" : undefined}>
      {items.map((it, i) =>
        it.kind === "rect" ? (
          <rect key={i} x={it.x - it.width / 2} y={it.y - it.height / 2} width={it.width} height={it.height} fill={it.color} fillOpacity={it.opacity} />
        ) : it.kind === "text" ? (
          <text
            key={i}
            x={it.x}
            y={it.y + it.baselineShift}
            textAnchor={it.align === 0 ? "start" : it.align === 0.5 ? "middle" : "end"}
            fontSize={it.fontSize}
            fontFamily={TEXT_FONT_FAMILY}
            fill={it.color}
            fillOpacity={it.opacity}
            transform={it.angle ? `rotate(${-it.angle} ${it.x} ${it.y})` : undefined}
            style={{ whiteSpace: "pre" }}
          >
            {it.text}
          </text>
        ) : (
          <image
            key={i}
            href={imageUrl(it.imageId)}
            x={it.x - it.width / 2}
            y={it.y - it.height / 2}
            width={it.width}
            height={it.height}
            opacity={it.opacity}
            preserveAspectRatio="none"
            transform={it.angle ? `rotate(${-it.angle} ${it.x} ${it.y})` : undefined}
          />
        ),
      )}
    </svg>
  );
}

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
