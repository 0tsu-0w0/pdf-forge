import type { ReactNode } from "react";
import {
  addImageToActivePage,
  deleteSelected,
  duplicateSelected,
  extractSelected,
  insertImagesWithDialog,
  insertPdfWithDialog,
  openWithDialog,
  rotateSelected,
  save,
  saveAs,
  shiftSelected,
} from "../state/actions";
import { redo, undo, useCanRedo, useCanUndo, useDoc, useEditor } from "../state/store";
import { PX_PER_PT_AT_100, zoomStep } from "./Viewer";
import { pageGeometry } from "@pdf-forge/core";

function Btn({
  label,
  icon,
  onClick,
  disabled,
  shortcut,
  pressed,
  testId,
}: {
  label: string;
  icon: ReactNode;
  onClick: () => void;
  disabled?: boolean;
  shortcut?: string;
  pressed?: boolean;
  testId?: string;
}) {
  return (
    <button
      className={`tool-btn ${pressed ? "is-pressed" : ""}`}
      onClick={onClick}
      disabled={disabled}
      title={shortcut ? `${label}（${shortcut}）` : label}
      aria-pressed={pressed}
      data-testid={testId}
    >
      <span className="tool-icon" aria-hidden>
        {icon}
      </span>
      <span className="tool-label">{label}</span>
    </button>
  );
}

const Group = ({ label, children }: { label: string; children: ReactNode }) => (
  <div className="tool-group" role="group" aria-label={label}>
    {children}
  </div>
);

/** 線画アイコン（24×24） */
const I = ({ d }: { d: string }) => (
  <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
    <path d={d} />
  </svg>
);
const icons = {
  open: <I d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />,
  save: <I d="M5 3h11l3 3v13a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2zM7 3v5h8V3M7 21v-7h10v7" />,
  saveAs: <I d="M5 3h11l3 3v6M7 3v5h8V3M3 5v14a2 2 0 0 0 2 2h6M15 19h6M18 16v6" />,
  undo: <I d="M9 14 4 9l5-5M4 9h10a6 6 0 0 1 0 12h-3" />,
  redo: <I d="m15 14 5-5-5-5M20 9H10a6 6 0 0 0 0 12h3" />,
  insertPdf: <I d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9zM14 3v6h6M12 12v6M9 15h6" />,
  blank: <I d="M6 3h12a1 1 0 0 1 1 1v16a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1z" />,
  image: <I d="M4 5h16v14H4zM4 15l4-4 5 5M13 13l2-2 5 5M15.5 8.5h.01" />,
  delete: <I d="M4 7h16M10 11v6M14 11v6M5 7l1 13h12l1-13M9 7V4h6v3" />,
  rotL: <I d="M3 12a9 9 0 1 0 3-6.7L3 8M3 3v5h5" />,
  rotR: <I d="M21 12a9 9 0 1 1-3-6.7L21 8M21 3v5h-5" />,
  dup: <I d="M8 8h12v12H8zM4 16V4h12" />,
  up: <I d="M12 19V5M5 12l7-7 7 7" />,
  down: <I d="M12 5v14M19 12l-7 7-7-7" />,
  resize: <I d="M4 9V4h5M20 15v5h-5M4 4l7 7M20 20l-7-7" />,
  extract: <I d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9zM12 18v-6M9 15l3 3 3-3" />,
  text: <I d="M5 6V4h14v2M12 4v16M9 20h6" />,
  zoomOut: <I d="M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM21 21l-5-5M8 11h6" />,
  zoomIn: <I d="M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM21 21l-5-5M8 11h6M11 8v6" />,
  fit: <I d="M4 8V4h4M16 4h4v4M20 16v4h-4M8 20H4v-4" />,
  grid: <I d="M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z" />,
  pages: <I d="M7 3h10v8H7zM7 13h10v8H7z" />,
};

export function Toolbar({ view, setView }: { view: "pages" | "grid"; setView: (v: "pages" | "grid") => void }) {
  const doc = useDoc();
  const hasDoc = doc.pages.length > 0;
  const selCount = useEditor((s) => s.selection.length);
  const hasTarget = useEditor((s) => s.selection.length > 0 || !!s.activePageId) && hasDoc;
  const tool = useEditor((s) => s.tool);
  const zoom = useEditor((s) => s.zoom);
  const canUndo = useCanUndo();
  const canRedo = useCanRedo();

  const fitWidth = () => {
    const el = document.querySelector(".viewer");
    if (!el || !doc.pages.length) return;
    const widest = Math.max(...doc.pages.map((p) => pageGeometry(p).size.width));
    useEditor.setState({ zoom: Math.max(0.1, (el.clientWidth - 64) / (widest * PX_PER_PT_AT_100)) });
  };

  const target = selCount > 1 ? `${selCount}ページ` : "ページ";

  return (
    <div className="toolbar" role="toolbar" aria-label="ツールバー">
      <Group label="ファイル">
        <Btn label="開く" icon={icons.open} onClick={openWithDialog} shortcut="Ctrl+O" testId="open" />
        <Btn label="保存" icon={icons.save} onClick={save} disabled={!hasDoc} shortcut="Ctrl+S" testId="save" />
        <Btn label="別名で保存" icon={icons.saveAs} onClick={saveAs} disabled={!hasDoc} shortcut="Ctrl+Shift+S" />
      </Group>
      <Group label="取り消し">
        <Btn label="元に戻す" icon={icons.undo} onClick={undo} disabled={!canUndo} shortcut="Ctrl+Z" testId="undo" />
        <Btn label="やり直し" icon={icons.redo} onClick={redo} disabled={!canRedo} shortcut="Ctrl+Y" />
      </Group>
      <Group label="挿入">
        <Btn label="PDFを挿入" icon={icons.insertPdf} onClick={insertPdfWithDialog} disabled={!hasDoc} />
        <Btn label="空白ページ" icon={icons.blank} onClick={() => useEditor.setState({ dialog: { kind: "blank" } })} disabled={!hasDoc} testId="insert-blank" />
        <Btn label="画像ページ" icon={icons.image} onClick={insertImagesWithDialog} disabled={!hasDoc} />
      </Group>
      <Group label="ページ">
        <Btn label={`${target}を削除`} icon={icons.delete} onClick={deleteSelected} disabled={!hasTarget} shortcut="Delete" testId="delete" />
        <Btn label="左に回転" icon={icons.rotL} onClick={() => rotateSelected(270)} disabled={!hasTarget} shortcut="Ctrl+[" />
        <Btn label="右に回転" icon={icons.rotR} onClick={() => rotateSelected(90)} disabled={!hasTarget} shortcut="Ctrl+]" testId="rotate-right" />
        <Btn label="複製" icon={icons.dup} onClick={duplicateSelected} disabled={!hasTarget} shortcut="Ctrl+D" testId="duplicate" />
        <Btn label="前へ" icon={icons.up} onClick={() => shiftSelected(-1)} disabled={!hasTarget} shortcut="Alt+↑" />
        <Btn label="後ろへ" icon={icons.down} onClick={() => shiftSelected(1)} disabled={!hasTarget} shortcut="Alt+↓" />
        <Btn label="サイズ変更" icon={icons.resize} onClick={() => useEditor.setState({ dialog: { kind: "resize" } })} disabled={!hasDoc} testId="resize" />
        <Btn label="抜き出し" icon={icons.extract} onClick={extractSelected} disabled={!hasTarget} />
      </Group>
      <Group label="書き込み">
        <Btn
          label="テキスト"
          icon={icons.text}
          onClick={() => useEditor.setState({ tool: tool === "text" ? "select" : "text" })}
          pressed={tool === "text"}
          disabled={!hasDoc}
          shortcut="T"
          testId="text-tool"
        />
        <Btn label="画像" icon={icons.image} onClick={addImageToActivePage} disabled={!hasTarget} />
      </Group>
      <div className="toolbar-spacer" />
      <Group label="表示">
        <Btn label={view === "grid" ? "本文表示" : "ページ整理"} icon={view === "grid" ? icons.pages : icons.grid} onClick={() => setView(view === "grid" ? "pages" : "grid")} disabled={!hasDoc} testId="toggle-view" />
        <Btn label="縮小" icon={icons.zoomOut} onClick={() => useEditor.setState({ zoom: zoomStep(zoom, -1) })} disabled={!hasDoc} shortcut="Ctrl+-" />
        <span className="zoom-value" aria-live="polite">
          {Math.round(zoom * 100)}%
        </span>
        <Btn label="拡大" icon={icons.zoomIn} onClick={() => useEditor.setState({ zoom: zoomStep(zoom, 1) })} disabled={!hasDoc} shortcut="Ctrl++" />
        <Btn label="幅に合わせる" icon={icons.fit} onClick={fitWidth} disabled={!hasDoc || view === "grid"} />
      </Group>
    </div>
  );
}
