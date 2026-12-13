/**
 * 文字の直接編集（C-08）。道具を選んでいるあいだ、元ページの文字を行ごとに枠で示し、
 * クリックするとその場で書き換えられる（Enter・枠の外をクリックで確定、Esc で取り消し）。
 */
import { useEffect, useRef, useState } from "react";
import { apply, contentToDisplayMatrix, type PageRef } from "@pdf-forge/core";
import type { TextBlock } from "@pdf-forge/engine";
import { useEditor } from "../state/store";
import { editTextBlock, loadTextBlocks } from "../state/textEdit";

/** 文字の幅のおおよその見積もり（全角 1em、それ以外 0.6em） */
const ems = (t: string) => [...t].reduce((n, c) => n + (/[\u0000-\u024f]/.test(c) ? 0.6 : 1), 0);

export function TextEditLayer({ page, pxPerPt: k }: { page: PageRef; pxPerPt: number }) {
  const active = useEditor((s) => s.tool === "edit-text");
  const content = page.content;
  const key = content.kind === "pdf" ? `${content.sourceId}:${content.index}` : "";
  const [blocks, setBlocks] = useState<{ key: string; list: TextBlock[] } | null>(null);
  const [editing, setEditing] = useState<{ block: TextBlock; text: string } | null>(null);
  const current = useRef(editing);
  current.current = editing;

  useEffect(() => {
    if (!active || content.kind !== "pdf") return;
    let alive = true;
    void loadTextBlocks(content.sourceId, content.index).then((list) => alive && setBlocks({ key, list }));
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, key]);

  useEffect(() => {
    if (!active) setEditing(null);
  }, [active]);

  if (!active || content.kind !== "pdf" || blocks?.key !== key) return null;
  const m = contentToDisplayMatrix(page);
  const scale = Math.sqrt(Math.abs(m[0] * m[3] - m[1] * m[2]));
  const box = (b: TextBlock) => {
    const p = apply(m, b.rect.left, b.rect.top);
    const q = apply(m, b.rect.right, b.rect.bottom);
    return { left: Math.min(p[0], q[0]) * k, top: Math.min(p[1], q[1]) * k, width: Math.abs(p[0] - q[0]) * k, height: Math.abs(p[1] - q[1]) * k };
  };
  const finish = (save: boolean) => {
    const e = current.current;
    current.current = null;
    setEditing(null);
    if (save && e) void editTextBlock(page, e.block, e.text);
  };

  return (
    <div className="text-edit-layer" onPointerDown={(e) => e.target === e.currentTarget && editing && (e.stopPropagation(), finish(true))}>
      {blocks.list.map((b, i) => {
        const r = box(b);
        if (editing?.block === b) {
          const [cr, cg, cb] = b.color;
          const fontPx = Math.max(8, b.fontSize * scale * k * 0.92);
          return (
            <input
              key={i}
              className="text-edit-input"
              style={{
                left: r.left - 2,
                top: r.top - 2,
                width: Math.max(r.width + 4, ems(editing.text) * fontPx + fontPx * 1.5),
                height: r.height + 4,
                fontSize: fontPx,
                color: `rgb(${cr},${cg},${cb})`,
              }}
              value={editing.text}
              autoFocus
              onPointerDown={(e) => e.stopPropagation()}
              onChange={(e) => setEditing({ block: b, text: e.target.value })}
              onKeyDown={(e) => {
                e.stopPropagation();
                if (e.key === "Enter" && !e.nativeEvent.isComposing) finish(true);
                else if (e.key === "Escape") finish(false);
              }}
              onBlur={() => finish(true)}
              aria-label="書き換える文字"
              data-testid="text-edit-input"
            />
          );
        }
        return (
          <div
            key={i}
            className="text-edit-block"
            style={r}
            title={`${b.text}（${b.fontName || "書体不明"} ${b.fontSize}pt）`}
            onPointerDown={(e) => {
              e.stopPropagation();
              e.preventDefault();
              // 書き換え中なら、まず確定する（確定すると行の並びが変わるので、続けて選ぶのはそのあと）
              if (current.current) return finish(true);
              useEditor.setState({ activePageId: page.id });
              setEditing({ block: b, text: b.text });
            }}
            data-testid="text-edit-block"
          />
        );
      })}
    </div>
  );
}
