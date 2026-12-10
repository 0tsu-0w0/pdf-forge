/**
 * しおり（目次）の一覧と編集。
 * 編集する前は元ファイルのしおりを今の文書のページに付け替えて出し、編集したら文書（outline）に持つ。
 * 保存する PDF にも同じしおりが入る。
 */
import { useEffect, useMemo, useRef, useState } from "react";
import {
  addOutlineNode,
  documentOutline,
  editableOutline,
  findOutlineNode,
  moveOutlineNode,
  newId,
  removeOutlineNode,
  updateOutlineNode,
  type OutlineItem,
  type OutlineNode,
} from "@pdf-forge/core";
import { selectPage } from "../state/actions";
import { commit, requestScroll, toast, useDoc, useEditor } from "../state/store";

function useOutlines() {
  const sources = useEditor((s) => s.sources);
  return useMemo(() => {
    const outlines: Record<string, OutlineItem[] | undefined> = {};
    for (const [id, src] of Object.entries(sources)) outlines[id] = src.outline;
    return outlines;
  }, [sources]);
}

export function useDocumentOutline(): OutlineItem[] {
  const doc = useDoc();
  const outlines = useOutlines();
  return useMemo(() => documentOutline(doc, outlines), [doc, outlines]);
}

/** 画面に出すしおり（編集できる形）。まだ編集していなければ元ファイルのしおりから作る */
function useOutlineNodes(): OutlineNode[] {
  const doc = useDoc();
  const outlines = useOutlines();
  return useMemo(() => editableOutline(doc, outlines), [doc, outlines]);
}

/** 今のページを含むしおり（ページ番号が今のページ以下で最後のもの） */
function currentNode(nodes: OutlineNode[], index: Map<string, number>, active: number): string | null {
  let best: { id: string; page: number } | null = null;
  const walk = (list: OutlineNode[]) => {
    for (const n of list) {
      const p = n.pageId === null ? undefined : index.get(n.pageId);
      if (p !== undefined && p <= active && (!best || p >= best.page)) best = { id: n.id, page: p };
      walk(n.children);
    }
  };
  walk(nodes);
  return (best as { id: string } | null)?.id ?? null;
}

export function OutlinePanel() {
  const doc = useDoc();
  const nodes = useOutlineNodes();
  const activePageId = useEditor((s) => s.activePageId);
  const [selected, setSelected] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const index = useMemo(() => new Map(doc.pages.map((p, i) => [p.id, i])), [doc.pages]);
  const active = activePageId ? (index.get(activePageId) ?? -1) : -1;
  const current = currentNode(nodes, index, active);
  const sel = selected ? findOutlineNode(nodes, selected) : null;

  /** しおりを書き換える（初めての編集なら、画面に出しているものを元にする） */
  const edit = (fn: (n: OutlineNode[]) => OutlineNode[]) => commit((d) => ({ ...d, outline: fn(d.outline ?? nodes) }));

  const add = () => {
    if (!activePageId) return toast("しおりを付けるページを表示してください", "error");
    const node: OutlineNode = { id: newId("b"), title: `${active + 1}ページ`, pageId: activePageId, children: [] };
    edit((n) => addOutlineNode(n, node, sel?.node.id));
    setSelected(node.id);
    setRenaming(node.id);
  };
  const act = (fn: (n: OutlineNode[], id: string) => OutlineNode[]) => sel && edit((n) => fn(n, sel.node.id));

  return (
    <div className="outline-panel">
      <div className="outline-tools" role="toolbar" aria-label="しおりの編集">
        <button onClick={add} disabled={!activePageId} title="表示中のページへのしおりを足す" data-testid="outline-add">
          ＋ 追加
        </button>
        <button onClick={() => sel && setRenaming(sel.node.id)} disabled={!sel} title="名前を変える（F2）" data-testid="outline-rename">
          名前
        </button>
        <button
          onClick={() => act((n, id) => updateOutlineNode(n, id, { pageId: activePageId }))}
          disabled={!sel || !activePageId}
          title="行き先を表示中のページにする"
          data-testid="outline-retarget"
        >
          行き先
        </button>
        <span className="outline-tools-break" />
        <button onClick={() => act((n, id) => moveOutlineNode(n, id, "up"))} disabled={!sel || sel.index === 0} aria-label="上へ" title="上へ" data-testid="outline-up">
          ↑
        </button>
        <button onClick={() => act((n, id) => moveOutlineNode(n, id, "down"))} disabled={!sel || sel.index === sel.list.length - 1} aria-label="下へ" title="下へ" data-testid="outline-down">
          ↓
        </button>
        <button onClick={() => act((n, id) => moveOutlineNode(n, id, "outdent"))} disabled={!sel?.parent} aria-label="階層を上げる" title="階層を上げる" data-testid="outline-outdent">
          ←
        </button>
        <button onClick={() => act((n, id) => moveOutlineNode(n, id, "indent"))} disabled={!sel || sel.index === 0} aria-label="1つ前のしおりの下に入れる" title="1つ前のしおりの下に入れる" data-testid="outline-indent">
          →
        </button>
        <button
          onClick={() => {
            act(removeOutlineNode);
            setSelected(null);
          }}
          disabled={!sel}
          aria-label="削除"
          title="削除（下の階層も消えます）"
          data-testid="outline-delete"
        >
          ×
        </button>
      </div>
      {nodes.length ? (
        <ul className="outline" role="tree" aria-label="しおり">
          {nodes.map((n) => (
            <Node
              key={n.id}
              node={n}
              depth={0}
              index={index}
              current={current}
              selected={selected}
              renaming={renaming}
              onSelect={setSelected}
              onRename={(id, title) => {
                setRenaming(null);
                if (title !== null) edit((list) => updateOutlineNode(list, id, { title }));
              }}
              onStartRename={setRenaming}
            />
          ))}
        </ul>
      ) : (
        <p className="hint outline-empty">しおりはまだありません。ページを表示して「＋ 追加」で作れます。</p>
      )}
    </div>
  );
}

interface NodeProps {
  node: OutlineNode;
  depth: number;
  index: Map<string, number>;
  current: string | null;
  selected: string | null;
  renaming: string | null;
  onSelect(id: string): void;
  onRename(id: string, title: string | null): void;
  onStartRename(id: string): void;
}

function Node({ node, depth, ...p }: NodeProps) {
  const [open, setOpen] = useState(depth < 1);
  const doc = useDoc();
  const page = node.pageId === null ? undefined : p.index.get(node.pageId);
  const go = () => {
    p.onSelect(node.id);
    if (page === undefined) return setOpen(!open);
    selectPage(doc.pages[page].id, "single");
    requestScroll(doc.pages[page].id);
  };
  const isSel = p.selected === node.id;
  return (
    <li role="treeitem" aria-expanded={node.children.length ? open : undefined} aria-selected={isSel} aria-current={node.id === p.current ? "location" : undefined}>
      <div className={`outline-row ${node.id === p.current ? "is-current" : ""} ${isSel ? "is-selected" : ""}`} style={{ paddingLeft: 4 + depth * 14 }}>
        {node.children.length ? (
          <button className="outline-toggle" onClick={() => setOpen(!open)} aria-label={open ? "閉じる" : "開く"}>
            {open ? "▾" : "▸"}
          </button>
        ) : (
          <span className="outline-toggle" />
        )}
        {p.renaming === node.id ? (
          <RenameInput title={node.title} onDone={(t) => p.onRename(node.id, t)} />
        ) : (
          <button
            className="outline-title"
            onClick={go}
            onDoubleClick={() => p.onStartRename(node.id)}
            onKeyDown={(e) => {
              if (e.key === "F2") p.onStartRename(node.id);
            }}
            title={node.title}
            data-testid="outline-item"
          >
            <span>{node.title || "（無題）"}</span>
            {page !== undefined && <small>{page + 1}</small>}
          </button>
        )}
      </div>
      {open && node.children.length > 0 && (
        <ul role="group">
          {node.children.map((c) => (
            <Node key={c.id} node={c} depth={depth + 1} {...p} />
          ))}
        </ul>
      )}
    </li>
  );
}

function RenameInput({ title, onDone }: { title: string; onDone: (t: string | null) => void }) {
  const [value, setValue] = useState(title);
  const ref = useRef<HTMLInputElement>(null);
  const done = useRef(false);
  useEffect(() => {
    ref.current?.focus();
    ref.current?.select();
  }, []);
  const finish = (t: string | null) => {
    if (done.current) return;
    done.current = true;
    onDone(t === null || t.trim() === title ? null : t.trim());
  };
  return (
    <input
      ref={ref}
      className="outline-rename"
      value={value}
      aria-label="しおりの名前"
      data-testid="outline-rename-input"
      onChange={(e) => setValue(e.target.value)}
      onBlur={() => finish(value)}
      onKeyDown={(e) => {
        if (e.key === "Enter") finish(value);
        else if (e.key === "Escape") {
          e.stopPropagation();
          finish(null);
        }
      }}
    />
  );
}
