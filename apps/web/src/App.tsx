import { useEffect, useState } from "react";
import { pageGeometry } from "@pdf-forge/core";
import { Dialogs } from "./components/Dialogs";
import { PageList } from "./components/PageList";
import { Busy, Home, PropertiesPanel, Sidebar, StatusBar, Toasts } from "./components/Panels";
import { SearchBar } from "./components/SearchBar";
import { Toolbar } from "./components/Toolbar";
import { Viewer, zoomStep } from "./components/Viewer";
import { readDroppedFiles } from "./platform";
import {
  clearSelection,
  deleteOverlay,
  deleteSelected,
  duplicateSelected,
  insertFiles,
  moveActive,
  openAsNew,
  openWithDialog,
  rotateSelected,
  save,
  saveAs,
  selectAll,
  shiftSelected,
} from "./state/actions";
import { openSearch, stepHit, useSearch } from "./state/search";
import { deleteAnnotation } from "./state/annotations";
import { deleteField } from "./state/fields";
import { getDoc, redo, undo, useDoc, useEditor, useIsDirty } from "./state/store";

function isTyping(e: KeyboardEvent) {
  const t = e.target as HTMLElement | null;
  return !!t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable);
}

function useShortcuts(setView: (v: "pages" | "grid") => void) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const s = useEditor.getState();
      if (s.busy && !s.dialog) {
        if (e.key === "Escape") s.busy.cancel?.();
        return;
      }
      if (s.dialog) return;
      const mod = e.ctrlKey || e.metaKey;
      const key = e.key.toLowerCase();
      // 入力中でも効くもの
      if (mod && key === "s") {
        e.preventDefault();
        void (e.shiftKey ? saveAs() : save());
        return;
      }
      if (mod && key === "o") {
        e.preventDefault();
        void openWithDialog();
        return;
      }
      if (mod && key === "f" && getDoc().pages.length) {
        e.preventDefault();
        openSearch();
        return;
      }
      if (e.key === "F3" && useSearch.getState().searched) {
        e.preventDefault();
        stepHit(e.shiftKey ? -1 : 1);
        return;
      }
      if (isTyping(e)) return;
      const hasDoc = getDoc().pages.length > 0;
      if (mod && key === "z") {
        e.preventDefault();
        if (e.shiftKey) redo();
        else undo();
      } else if (mod && key === "y") {
        e.preventDefault();
        redo();
      } else if (mod && key === "a" && hasDoc) {
        e.preventDefault();
        selectAll();
      } else if (mod && key === "d" && hasDoc) {
        e.preventDefault();
        duplicateSelected();
      } else if (mod && e.key === "]" && hasDoc) {
        e.preventDefault();
        rotateSelected(90);
      } else if (mod && e.key === "[" && hasDoc) {
        e.preventDefault();
        rotateSelected(270);
      } else if (mod && (e.key === "+" || e.key === "=" || e.key === ";")) {
        e.preventDefault();
        useEditor.setState({ zoom: zoomStep(s.zoom, 1) });
      } else if (mod && e.key === "-") {
        e.preventDefault();
        useEditor.setState({ zoom: zoomStep(s.zoom, -1) });
      } else if ((e.key === "Delete" || e.key === "Backspace") && hasDoc) {
        e.preventDefault();
        if (s.selectedOverlay) deleteOverlay(s.selectedOverlay.pageId, s.selectedOverlay.overlayId);
        else if (s.selectedAnnotation) deleteAnnotation(s.selectedAnnotation.pageId, s.selectedAnnotation.id);
        else if (s.selectedField) deleteField(s.selectedField.pageId, s.selectedField.id);
        else deleteSelected();
      } else if (e.altKey && (e.key === "ArrowUp" || e.key === "ArrowLeft") && hasDoc) {
        e.preventDefault();
        shiftSelected(-1);
      } else if (e.altKey && (e.key === "ArrowDown" || e.key === "ArrowRight") && hasDoc) {
        e.preventDefault();
        shiftSelected(1);
      } else if ((e.key === "ArrowUp" || e.key === "ArrowLeft" || e.key === "PageUp") && hasDoc) {
        e.preventDefault();
        moveActive(-1, e.shiftKey);
      } else if ((e.key === "ArrowDown" || e.key === "ArrowRight" || e.key === "PageDown") && hasDoc) {
        e.preventDefault();
        moveActive(1, e.shiftKey);
      } else if (e.key === "Escape") {
        useEditor.setState({ tool: "select", selectedAnnotation: null, editingNote: null, selectedField: null });
        clearSelection();
      } else if (key === "t" && !mod && hasDoc) {
        useEditor.setState({ tool: s.tool === "text" ? "select" : "text" });
      } else if (key === "g" && !mod && hasDoc) {
        setView(document.querySelector(".page-list-grid") ? "pages" : "grid");
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [setView]);
}

/** OS からのファイルのドラッグ＆ドロップ */
function useFileDrop() {
  const [over, setOver] = useState(false);
  useEffect(() => {
    let depth = 0;
    const hasFiles = (e: DragEvent) => !!e.dataTransfer && [...e.dataTransfer.types].includes("Files");
    const enter = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      depth++;
      setOver(true);
    };
    const leave = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      depth = Math.max(0, depth - 1);
      if (!depth) setOver(false);
    };
    const overFn = (e: DragEvent) => {
      if (hasFiles(e)) e.preventDefault();
    };
    const drop = async (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      depth = 0;
      setOver(false);
      const files = await readDroppedFiles(e.dataTransfer!.files);
      if (!getDoc().pages.length) await openAsNew(files);
      else await insertFiles(files);
    };
    window.addEventListener("dragenter", enter);
    window.addEventListener("dragleave", leave);
    window.addEventListener("dragover", overFn);
    window.addEventListener("drop", drop);
    return () => {
      window.removeEventListener("dragenter", enter);
      window.removeEventListener("dragleave", leave);
      window.removeEventListener("dragover", overFn);
      window.removeEventListener("drop", drop);
    };
  }, []);
  return over;
}

export function App() {
  const doc = useDoc();
  const [view, setView] = useState<"pages" | "grid">("pages");
  const dirty = useIsDirty();
  const fileName = useEditor((s) => s.fileName);
  const hasDoc = doc.pages.length > 0;
  const dropping = useFileDrop();
  useShortcuts(setView);

  const dark = useEditor((s) => s.dark);
  useEffect(() => {
    document.documentElement.classList.toggle("theme-dark", dark);
  }, [dark]);

  useEffect(() => {
    document.title = `${dirty ? "● " : ""}${fileName ? `${fileName} - ` : ""}pdf-forge`;
  }, [dirty, fileName]);

  // 未保存のまま閉じようとしたら確認（ブラウザ）
  useEffect(() => {
    const fn = (e: BeforeUnloadEvent) => {
      if (dirty) e.preventDefault();
    };
    window.addEventListener("beforeunload", fn);
    return () => window.removeEventListener("beforeunload", fn);
  }, [dirty]);

  // 開いた直後は幅に合わせる（大きすぎる場合は 150% まで）
  const session = useEditor((s) => s.session);
  useEffect(() => {
    if (!session) return;
    requestAnimationFrame(() => {
      const el = document.querySelector(".viewer");
      const pages = getDoc().pages.slice(0, 5);
      if (!el || !pages.length) return;
      const widest = Math.max(...pages.map((p) => pageGeometry(p).size.width));
      useEditor.setState({ zoom: Math.min(1.5, Math.max(0.25, (el.clientWidth - 64) / (widest * (96 / 72)))) });
    });
  }, [session]);

  return (
    <div className="app">
      <Toolbar view={view} setView={setView} />
      <div className="workspace">
        {hasDoc ? (
          <>
            {view === "pages" && <Sidebar />}
            <main className="main" aria-label={view === "pages" ? "本文" : "ページ整理"}>
              {view === "pages" && <SearchBar />}
              {view === "pages" ? (
                <Viewer />
              ) : (
                <div className="grid-view">
                  <PageList variant="grid" />
                </div>
              )}
            </main>
            {view === "pages" && <PropertiesPanel />}
          </>
        ) : (
          <main className="main">
            <Home />
          </main>
        )}
      </div>
      <StatusBar />
      {dropping && (
        <div className="drop-overlay">
          <div>{hasDoc ? "ドロップしたファイルを、選択中のページの後ろに追加します" : "ドロップしたファイルを開きます"}</div>
        </div>
      )}
      <Dialogs />
      <Busy />
      <Toasts />
    </div>
  );
}
