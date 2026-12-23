import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  addImageToActivePage,
  deleteSelected,
  duplicateSelected,
  extractSelected,
  insertImagesWithDialog,
  insertPdfWithDialog,
  openRecent,
  openWithDialog,
  replaceSelectedWithDialog,
  rotateSelected,
  save,
  saveAs,
  shiftSelected,
  exportOffice,
} from "../state/actions";
import { openSearch } from "../state/search";
import { FIELD_TOOL_TYPES, setFieldTool } from "../state/fields";
import { isAnnotTool, isFieldTool, redo, requestScroll, setViewOptions, undo, useCanRedo, useCanUndo, useDoc, useEditor, type AnnotTool, type FieldTool, type ViewMode } from "../state/store";
import { flattenAllAnnotations, setTool, showAnnotationList } from "../state/annotations";
import { applyAllRedactions, clearAllRedactionMarks, setRedactTool } from "../state/redaction";
import { setEditTextTool } from "../state/textEdit";
import { useRecent } from "../state/recent";
import { PX_PER_PT_AT_100, zoomStep } from "./Viewer";
import { pageGeometry, redactionCount } from "@pdf-forge/core";

function Btn({
  label,
  icon,
  onClick,
  disabled,
  shortcut,
  pressed,
  testId,
  compact,
  title,
}: {
  label: string;
  icon: ReactNode;
  onClick: () => void;
  disabled?: boolean;
  shortcut?: string;
  pressed?: boolean;
  testId?: string;
  /** アイコンだけ（名前はツールチップと読み上げ） */
  compact?: boolean;
  /** ツールチップと読み上げの名前（省略時は label） */
  title?: string;
}) {
  return (
    <button
      className={`tool-btn ${pressed ? "is-pressed" : ""} ${compact ? "is-compact" : ""}`}
      onClick={onClick}
      aria-label={compact || title ? (title ?? label) : undefined}
      disabled={disabled}
      title={shortcut ? `${title ?? label}（${shortcut}）` : (title ?? label)}
      aria-pressed={pressed}
      data-testid={testId}
    >
      <span className="tool-icon" aria-hidden>
        {icon}
      </span>
      {!compact && <span className="tool-label">{label}</span>}
    </button>
  );
}

export interface MenuItem {
  label: string;
  onClick: () => void;
  disabled?: boolean;
  testId?: string;
  /** 設定済みの印 */
  checked?: boolean;
}

/** ボタンを押すと下に開く項目の一覧 */
function Menu({
  label,
  icon,
  items,
  disabled,
  testId,
  pressed,
  compact,
}: {
  label: string;
  icon: ReactNode;
  items: MenuItem[];
  disabled?: boolean;
  testId?: string;
  pressed?: boolean;
  /** 文字を出さずアイコンだけにする */
  compact?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState({ top: 0, left: 0 });
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", onDown);
    return () => document.removeEventListener("pointerdown", onDown);
  }, [open]);
  const focusItem = (delta: number) => {
    const list = [...(ref.current?.querySelectorAll<HTMLButtonElement>(".menu-item:not(:disabled)") ?? [])];
    const i = list.indexOf(document.activeElement as HTMLButtonElement);
    list[(i + delta + list.length) % list.length]?.focus();
  };
  return (
    <div
      className="menu-wrap"
      ref={ref}
      onKeyDown={(e) => {
        if (!open) return;
        if (e.key === "Escape") {
          e.stopPropagation();
          setOpen(false);
          ref.current?.querySelector<HTMLButtonElement>(".tool-btn")?.focus();
        } else if (e.key === "ArrowDown") {
          e.preventDefault();
          focusItem(1);
        } else if (e.key === "ArrowUp") {
          e.preventDefault();
          focusItem(-1);
        }
      }}
    >
      <button
        className={`tool-btn ${open || pressed ? "is-pressed" : ""} ${compact ? "is-compact" : ""}`}
        aria-label={compact ? label : undefined}
        onClick={(e) => {
          // ツールバーは横にスクロールするので、メニューは画面に対して置く
          const r = e.currentTarget.getBoundingClientRect();
          setPos({ top: r.bottom + 4, left: Math.min(r.left, window.innerWidth - 240) });
          setOpen(!open);
        }}
        disabled={disabled}
        aria-haspopup="menu"
        aria-expanded={open}
        title={label}
        data-testid={testId}
      >
        <span className="tool-icon" aria-hidden>
          {icon}
        </span>
        {!compact && <span className="tool-label">{label} ▾</span>}
      </button>
      {open && (
        <div className="menu" role="menu" aria-label={label} style={pos}>
          {items.map((it) => (
            <button
              key={it.label}
              role="menuitem"
              className="menu-item"
              disabled={it.disabled}
              data-testid={it.testId}
              onClick={() => {
                setOpen(false);
                it.onClick();
              }}
            >
              <span className="menu-check" aria-hidden>
                {it.checked ? "✓" : ""}
              </span>
              {it.label}
            </button>
          ))}
        </div>
      )}
    </div>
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
  replace: <I d="M4 8h13l-3-3M20 16H7l3 3" />,
  crop: <I d="M6 2v14a2 2 0 0 0 2 2h14M2 6h14a2 2 0 0 1 2 2v14" />,
  extract: <I d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9zM12 18v-6M9 15l3 3 3-3" />,
  text: <I d="M5 6V4h14v2M12 4v16M9 20h6" />,
  search: <I d="M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM21 21l-5-5" />,
  zoomOut: <I d="M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM21 21l-5-5M8 11h6" />,
  zoomIn: <I d="M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM21 21l-5-5M8 11h6M11 8v6" />,
  fit: <I d="M4 8V4h4M16 4h4v4M20 16v4h-4M8 20H4v-4" />,
  fitPage: <I d="M7 3h10v18H7zM10 7h4M10 11h4M10 15h4" />,
  grid: <I d="M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z" />,
  pages: <I d="M7 3h10v8H7zM7 13h10v8H7z" />,
  stamp: <I d="M6 3h12a1 1 0 0 1 1 1v16a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1zM9 17h6M10 7h4M12 7v6" />,
  sign: <I d="M3 17c3-1 4-8 6-8s0 8 2 8 3-4 4-4 1 3 3 3M3 21h18" />,
  annot: <I d="M4 20h4L19 9l-4-4L4 16zM13.5 6.5l4 4M14 20h6" />,
  recent: <I d="M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 7v5l3 2" />,
  form: <I d="M4 5h16v5H4zM4 14h16v5H4zM7 7.5h5M7 16.5h3" />,
  props: <I d="M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM12 2v3M12 19v3M4.2 4.2l2.1 2.1M17.7 17.7l2.1 2.1M2 12h3M19 12h3M4.2 19.8l2.1-2.1M17.7 6.3l2.1-2.1" />,
};

const ANNOT_TOOL_LABELS: Record<AnnotTool, string> = {
  highlight: "ハイライト",
  underline: "下線",
  strikeout: "取り消し線",
  rect: "矩形",
  ellipse: "楕円",
  line: "直線",
  arrow: "矢印",
  ink: "手書き",
  note: "コメント",
  stamp: "スタンプ…",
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

  /** ページ全体が画面に入る倍率にする（いちばん大きいページに合わせ、今のページを表示し直す） */
  const fitPage = () => {
    const el = document.querySelector(".viewer");
    if (!el || !doc.pages.length) return;
    const sizes = doc.pages.map((p) => pageGeometry(p).size);
    const widest = Math.max(...sizes.map((s) => s.width));
    const tallest = Math.max(...sizes.map((s) => s.height));
    const zoom = Math.min((el.clientWidth - 64) / (widest * PX_PER_PT_AT_100), (el.clientHeight - 48) / (tallest * PX_PER_PT_AT_100));
    useEditor.setState({ zoom: Math.max(0.1, zoom) });
    const active = useEditor.getState().activePageId;
    if (active) requestAnimationFrame(() => requestScroll(active));
  };

  const decorations = doc.decorations ?? {};
  const redactions = redactionCount(doc);
  const recent = useRecent((s) => s.entries);
  const viewMode = useEditor((s) => s.viewMode);
  const dark = useEditor((s) => s.dark);
  const showPages = (mode: ViewMode) => {
    setViewOptions({ viewMode: mode });
    // 見開きは2ページが横に入る倍率まで縮める
    const el = document.querySelector(".viewer");
    if ((mode === "spread" || mode === "spread-cover") && el && doc.pages.length) {
      const widest = Math.max(...doc.pages.slice(0, 10).map((p) => pageGeometry(p).size.width));
      const fit = (el.clientWidth - 64 - 12) / (2 * widest * PX_PER_PT_AT_100);
      if (zoom > fit) useEditor.setState({ zoom: Math.max(0.1, fit) });
    }
    if (view === "grid") setView("pages");
    const id = useEditor.getState().activePageId;
    if (id) requestScroll(id);
  };
  const openDialog = (kind: "pageNumbers" | "headerFooter" | "watermark" | "docProps" | "split" | "exportImages" | "signature" | "compress" | "background" | "redactSearch" | "sanitize" | "ocr" | "certSign" | "verifySignatures") => useEditor.setState({ dialog: { kind } });
  const target = selCount > 1 ? `${selCount}ページ` : "ページ";

  return (
    <div className="toolbar" role="toolbar" aria-label="ツールバー">
      <Group label="ファイル">
        <Btn label="開く" icon={icons.open} onClick={openWithDialog} shortcut="Ctrl+O" testId="open" />
        <Menu
          label="最近使ったファイル"
          icon={icons.recent}
          compact
          disabled={!recent.length}
          testId="recent-menu"
          items={recent.map((e) => ({ label: e.name, onClick: () => void openRecent(e), testId: "menu-recent-item" }))}
        />
        <Btn label="保存" icon={icons.save} onClick={save} disabled={!hasDoc} shortcut="Ctrl+S" testId="save" />
        <Btn label="別名で保存" icon={icons.saveAs} onClick={saveAs} disabled={!hasDoc} shortcut="Ctrl+Shift+S" compact />
      </Group>
      <Group label="取り消し">
        <Btn label="元に戻す" icon={icons.undo} onClick={undo} disabled={!canUndo} shortcut="Ctrl+Z" testId="undo" compact />
        <Btn label="やり直し" icon={icons.redo} onClick={redo} disabled={!canRedo} shortcut="Ctrl+Y" compact />
      </Group>
      <Group label="挿入">
        <Menu
          label="挿入"
          icon={icons.insertPdf}
          disabled={!hasDoc}
          testId="insert-menu"
          items={[
            { label: "PDFを挿入…", onClick: insertPdfWithDialog, testId: "menu-insert-pdf" },
            { label: "空白ページ…", onClick: () => useEditor.setState({ dialog: { kind: "blank" } }), testId: "insert-blank" },
            { label: "画像をページとして挿入…", onClick: insertImagesWithDialog, testId: "menu-insert-images" },
          ]}
        />
      </Group>
      <Group label="ページ">
        <Btn label="削除" title={`${target}を削除`} icon={icons.delete} onClick={deleteSelected} disabled={!hasTarget} shortcut="Delete" testId="delete" />
        <Btn label="左に回転" icon={icons.rotL} onClick={() => rotateSelected(270)} disabled={!hasTarget} shortcut="Ctrl+[" compact />
        <Btn label="右に回転" icon={icons.rotR} onClick={() => rotateSelected(90)} disabled={!hasTarget} shortcut="Ctrl+]" testId="rotate-right" compact />
        <Btn label="置き換え" icon={icons.replace} onClick={replaceSelectedWithDialog} disabled={!hasTarget} testId="replace" />
        <Btn label="複製" icon={icons.dup} onClick={duplicateSelected} disabled={!hasTarget} shortcut="Ctrl+D" testId="duplicate" />
        <Btn label="前へ" icon={icons.up} onClick={() => shiftSelected(-1)} disabled={!hasTarget} shortcut="Alt+↑" compact />
        <Btn label="後ろへ" icon={icons.down} onClick={() => shiftSelected(1)} disabled={!hasTarget} shortcut="Alt+↓" compact />
        <Btn label="サイズ変更" icon={icons.resize} onClick={() => useEditor.setState({ dialog: { kind: "resize" } })} disabled={!hasDoc} testId="resize" />
        <Btn label="切り抜き" icon={icons.crop} onClick={() => useEditor.setState({ dialog: { kind: "crop" } })} disabled={!hasDoc} testId="crop" />
      </Group>
      <Group label="文書">
        <Menu
          label="ページに付加"
          icon={icons.stamp}
          disabled={!hasDoc}
          testId="decorate-menu"
          items={[
            { label: "ページ番号…", onClick: () => openDialog("pageNumbers"), checked: !!decorations.pageNumbers, testId: "menu-page-numbers" },
            { label: "ヘッダーとフッター…", onClick: () => openDialog("headerFooter"), checked: !!decorations.headerFooter, testId: "menu-header-footer" },
            { label: "透かし…", onClick: () => openDialog("watermark"), checked: !!decorations.watermark, testId: "menu-watermark" },
            { label: "背景…", onClick: () => openDialog("background"), checked: !!decorations.background, testId: "menu-background" },
          ]}
        />
        <Menu
          label="書き出し"
          icon={icons.extract}
          disabled={!hasDoc}
          testId="export-menu"
          items={[
            { label: `選んだ${target}を抜き出す…`, onClick: extractSelected, disabled: !hasTarget },
            { label: "PDFを分割…", onClick: () => openDialog("split"), disabled: doc.pages.length < 2, testId: "menu-split" },
            { label: "画像に書き出す…", onClick: () => openDialog("exportImages"), testId: "menu-images" },
            { label: "Word（.docx）に書き出す", onClick: () => void exportOffice("docx"), testId: "menu-word" },
            { label: "Excel（.xlsx）に書き出す", onClick: () => void exportOffice("xlsx"), testId: "menu-excel" },
            { label: "PowerPoint（.pptx）に書き出す", onClick: () => void exportOffice("pptx"), testId: "menu-powerpoint" },
            { label: "圧縮して保存…", onClick: () => openDialog("compress"), testId: "menu-compress" },
          ]}
        />
        <Menu
          label="文書のツール"
          icon={icons.props}
          disabled={!hasDoc}
          pressed={tool === "redact"}
          testId="protect-menu"
          compact
          items={[
            { label: "文書の設定…", onClick: () => openDialog("docProps"), testId: "doc-props" },
            { label: "文字を読み取る（OCR）…", onClick: () => openDialog("ocr"), testId: "menu-ocr" },
            { label: "文字を直接編集", onClick: setEditTextTool, checked: tool === "edit-text", testId: "menu-edit-text" },
            { label: "範囲を指定して墨消し", onClick: setRedactTool, checked: tool === "redact", testId: "menu-redact-area" },
            { label: "検索して墨消し…", onClick: () => openDialog("redactSearch"), testId: "menu-redact-search" },
            { label: `墨消しを適用${redactions ? `（${redactions}か所）` : ""}…`, onClick: () => void applyAllRedactions(), disabled: !redactions, testId: "menu-redact-apply" },
            { label: "墨消しの範囲をすべて外す", onClick: clearAllRedactionMarks, disabled: !redactions, testId: "menu-redact-clear" },
            { label: "情報を削除して保存…", onClick: () => openDialog("sanitize"), testId: "menu-sanitize" },
            { label: "証明書で電子署名…", onClick: () => openDialog("certSign"), testId: "menu-cert-sign" },
            { label: "電子署名を確かめる…", onClick: () => openDialog("verifySignatures"), testId: "menu-verify-signatures" },
          ]}
        />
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
        <Btn label="画像" title="画像を置く" icon={icons.image} onClick={addImageToActivePage} disabled={!hasTarget} compact />
        <Btn label="署名" icon={icons.sign} onClick={() => openDialog("signature")} disabled={!hasTarget} testId="signature" compact />
        <Menu
          label="注釈"
          icon={icons.annot}
          disabled={!hasDoc}
          pressed={isAnnotTool(tool)}
          testId="annot-menu"
          items={[
            ...(Object.keys(ANNOT_TOOL_LABELS) as AnnotTool[]).map((t) => ({
              label: ANNOT_TOOL_LABELS[t],
              checked: tool === t,
              testId: `annot-tool-${t}`,
              onClick: () => {
                if (view === "grid") setView("pages");
                if (t === "stamp") useEditor.setState({ dialog: { kind: "stamp" } });
                else setTool(t);
              },
            })),
            { label: "注釈の一覧", onClick: () => showAnnotationList(), testId: "menu-annot-list" },
            { label: "注釈を確定（フラット化）…", onClick: flattenAllAnnotations, testId: "menu-annot-flatten" },
          ]}
        />
        <Menu
          label="フォーム（入力欄を作る）"
          icon={icons.form}
          compact
          disabled={!hasDoc}
          pressed={isFieldTool(tool)}
          testId="form-menu"
          items={(Object.keys(FIELD_TOOL_TYPES) as FieldTool[]).map((t) => ({
            label: FIELD_TOOL_TYPES[t].label,
            checked: tool === t,
            testId: `form-tool-${t}`,
            onClick: () => {
              if (view === "grid") setView("pages");
              setFieldTool(t);
            },
          }))}
        />
      </Group>
      <div className="toolbar-spacer" />
      <Group label="表示">
        <Btn label="検索" icon={icons.search} onClick={openSearch} disabled={!hasDoc || view === "grid"} shortcut="Ctrl+F" testId="search" compact />
        <Menu
          label="表示"
          icon={view === "grid" ? icons.grid : icons.pages}
          testId="view-menu"
          items={[
            { label: "連続して表示", onClick: () => showPages("continuous"), checked: view === "pages" && viewMode === "continuous", disabled: !hasDoc, testId: "view-continuous" },
            { label: "単ページ", onClick: () => showPages("single"), checked: view === "pages" && viewMode === "single", disabled: !hasDoc, testId: "view-single" },
            { label: "見開き", onClick: () => showPages("spread"), checked: view === "pages" && viewMode === "spread", disabled: !hasDoc, testId: "view-spread" },
            { label: "見開き（表紙は1ページ）", onClick: () => showPages("spread-cover"), checked: view === "pages" && viewMode === "spread-cover", disabled: !hasDoc, testId: "view-spread-cover" },
            { label: "ページ整理（G）", onClick: () => setView(view === "grid" ? "pages" : "grid"), checked: view === "grid", disabled: !hasDoc, testId: "toggle-view" },
            { label: "ダークモード", onClick: () => setViewOptions({ dark: !dark }), checked: dark, testId: "view-dark" },
          ]}
        />
        <Btn label="縮小" icon={icons.zoomOut} onClick={() => useEditor.setState({ zoom: zoomStep(zoom, -1) })} disabled={!hasDoc} shortcut="Ctrl+-" compact />
        <span className="zoom-value" aria-live="polite">
          {Math.round(zoom * 100)}%
        </span>
        <Btn label="拡大" icon={icons.zoomIn} onClick={() => useEditor.setState({ zoom: zoomStep(zoom, 1) })} disabled={!hasDoc} shortcut="Ctrl++" compact />
        <Btn label="幅に合わせる" icon={icons.fit} onClick={fitWidth} disabled={!hasDoc || view === "grid"} testId="fit-width" compact />
        <Btn label="ページ全体" title="ページ全体を表示" icon={icons.fitPage} onClick={fitPage} disabled={!hasDoc || view === "grid"} testId="fit-page" compact />
      </Group>
    </div>
  );
}
