/**
 * しおり（目次）の一覧。元ファイルのしおりを今の文書のページに付け替えて出す（保存する PDF にも同じしおりが入る）。
 */
import { useMemo, useState } from "react";
import { documentOutline, type OutlineItem } from "@pdf-forge/core";
import { selectPage } from "../state/actions";
import { requestScroll, useDoc, useEditor } from "../state/store";

export function useDocumentOutline(): OutlineItem[] {
  const doc = useDoc();
  const sources = useEditor((s) => s.sources);
  return useMemo(() => {
    const outlines: Record<string, OutlineItem[] | undefined> = {};
    for (const [id, src] of Object.entries(sources)) outlines[id] = src.outline;
    return documentOutline(doc, outlines);
  }, [doc, sources]);
}

/** 今のページを含むしおり（ページ番号が今のページ以下で最後のもの） */
function currentItem(items: OutlineItem[], active: number): OutlineItem | null {
  let best: OutlineItem | null = null;
  const walk = (list: OutlineItem[]) => {
    for (const it of list) {
      if (it.page !== null && it.page <= active && (!best || it.page >= best.page!)) best = it;
      walk(it.children);
    }
  };
  walk(items);
  return best;
}

export function OutlinePanel({ items }: { items: OutlineItem[] }) {
  const doc = useDoc();
  const activePageId = useEditor((s) => s.activePageId);
  const active = doc.pages.findIndex((p) => p.id === activePageId);
  const current = currentItem(items, active);
  if (!items.length) return <p className="hint outline-empty">この文書にはしおりがありません。</p>;
  return (
    <ul className="outline" role="tree" aria-label="しおり">
      {items.map((it, i) => (
        <Node key={i} item={it} current={current} depth={0} />
      ))}
    </ul>
  );
}

function Node({ item, current, depth }: { item: OutlineItem; current: OutlineItem | null; depth: number }) {
  const [open, setOpen] = useState(depth < 1);
  const doc = useDoc();
  const go = () => {
    if (item.page === null) return setOpen(!open);
    const page = doc.pages[item.page];
    if (!page) return;
    selectPage(page.id, "single");
    requestScroll(page.id);
  };
  return (
    <li role="treeitem" aria-expanded={item.children.length ? open : undefined} aria-current={item === current ? "location" : undefined}>
      <div className={`outline-row ${item === current ? "is-current" : ""}`} style={{ paddingLeft: 4 + depth * 14 }}>
        {item.children.length ? (
          <button className="outline-toggle" onClick={() => setOpen(!open)} aria-label={open ? "閉じる" : "開く"}>
            {open ? "▾" : "▸"}
          </button>
        ) : (
          <span className="outline-toggle" />
        )}
        <button className="outline-title" onClick={go} title={item.title} data-testid="outline-item">
          <span>{item.title || "（無題）"}</span>
          {item.page !== null && <small>{item.page + 1}</small>}
        </button>
      </div>
      {open && item.children.length > 0 && (
        <ul role="group">
          {item.children.map((c, i) => (
            <Node key={i} item={c} current={current} depth={depth + 1} />
          ))}
        </ul>
      )}
    </li>
  );
}
