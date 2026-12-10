import { useState } from "react";
import { formatPageRange, pageGeometry, parsePageRange, ptToMm } from "@pdf-forge/core";
import { deleteOverlay, imagesToPdfWithDialog, openRecent, openWithDialog, patchOverlay, selectByIndices, formatBytes } from "../state/actions";
import { discardPendingSession, restorePendingSession, useAutosave } from "../state/autosave";
import { clearRecent, forgetRecent, useRecent } from "../state/recent";
import { dismissToast, getDoc, useDoc, useEditor, useIsDirty } from "../state/store";
import { OutlinePanel, useDocumentOutline } from "./OutlinePanel";
import { AnnotationList, AnnotationProps } from "./AnnotationPanel";
import { FieldProps } from "./FieldPanel";
import { PageList } from "./PageList";

export function Sidebar() {
  const doc = useDoc();
  const selection = useEditor((s) => s.selection);
  const [text, setText] = useState("");
  const [error, setError] = useState("");
  const indices = doc.pages.map((p, i) => (selection.includes(p.id) ? i : -1)).filter((i) => i >= 0);
  const outline = useDocumentOutline();
  const tab = useEditor((s) => s.sidebarTab);
  const setTab = (t: "pages" | "outline" | "annotations") => useEditor.setState({ sidebarTab: t });
  const annotationCount = doc.pages.reduce((n, p) => n + (p.annotations?.length ?? 0), 0);
  const showOutline = tab === "outline";
  const showAnnotations = tab === "annotations";

  const apply = () => {
    try {
      selectByIndices(parsePageRange(text, getDoc().pages.length));
      setError("");
      setText("");
      // 選択後は Delete などのショートカットがすぐ効くように入力欄から離れる
      (document.activeElement as HTMLElement | null)?.blur();
    } catch (e) {
      setError((e as Error).message);
    }
  };

  return (
    <aside className="sidebar" aria-label="ページ一覧">
      {doc.pages.length > 0 && (
        <div className="sidebar-tabs" role="tablist">
          <button role="tab" aria-selected={!showOutline && !showAnnotations} onClick={() => setTab("pages")}>
            ページ
          </button>
          <button role="tab" aria-selected={showOutline} onClick={() => setTab("outline")} data-testid="tab-outline">
            しおり{outline.length > 0 && <span className="tab-count">{outline.length}</span>}
          </button>
          <button role="tab" aria-selected={showAnnotations} onClick={() => setTab("annotations")} data-testid="tab-annotations">
            注釈{annotationCount > 0 && <span className="tab-count">{annotationCount}</span>}
          </button>
        </div>
      )}
      {showOutline ? (
        <div className="sidebar-list">
          <OutlinePanel />
        </div>
      ) : showAnnotations ? (
        <div className="sidebar-list">
          <AnnotationList />
        </div>
      ) : (
        <>
          <div className="sidebar-head">
            <form
              className="range-select"
              onSubmit={(e) => {
                e.preventDefault();
                apply();
              }}
            >
              <input
                value={text}
                onChange={(e) => setText(e.target.value)}
                placeholder={indices.length ? formatPageRange(indices) : "例：1-3, 5"}
                aria-label="ページ範囲で選択"
                aria-invalid={!!error}
                data-testid="range-input"
              />
              <button type="submit">選択</button>
            </form>
            {error && <p className="error-text small">{error}</p>}
            <button className="link find-blank" onClick={() => useEditor.setState({ dialog: { kind: "blankPages" } })} data-testid="find-blank">
              白紙のページを探す…
            </button>
          </div>
          <div className="sidebar-list">
            <PageList variant="sidebar" />
          </div>
        </>
      )}
    </aside>
  );
}

export function PropertiesPanel() {
  const doc = useDoc();
  const selectedOverlay = useEditor((s) => s.selectedOverlay);
  const selection = useEditor((s) => s.selection);
  const activePageId = useEditor((s) => s.activePageId);

  const selectedAnnotation = useEditor((s) => s.selectedAnnotation);
  const selectedField = useEditor((s) => s.selectedField);
  const fieldPage = selectedField ? doc.pages.find((p) => p.id === selectedField.pageId) : null;
  const field = fieldPage?.fields?.find((f) => f.id === selectedField!.id);
  const page = selectedOverlay ? doc.pages.find((p) => p.id === selectedOverlay.pageId) : null;
  const overlay = page?.overlays.find((o) => o.id === selectedOverlay!.overlayId);
  const annPage = selectedAnnotation ? doc.pages.find((p) => p.id === selectedAnnotation.pageId) : null;
  const annotation = annPage?.annotations?.find((a) => a.id === selectedAnnotation!.id);
  if (fieldPage && field) return <FieldProps page={fieldPage} field={field} />;
  if (annPage && annotation) return <AnnotationProps page={annPage} annotation={annotation} />;

  if (page && overlay) {
    return (
      <aside className="props" aria-label="プロパティ">
        <h3>{overlay.type === "text" ? "テキスト" : "画像"}</h3>
        {overlay.type === "text" ? (
          <>
            <label className="field">
              文字サイズ（pt）
              <input
                type="number"
                min={4}
                max={200}
                step={1}
                value={Math.round(overlay.fontSize * 10) / 10}
                onChange={(e) => {
                  const v = Number(e.target.value);
                  if (v >= 1) patchOverlay(page.id, overlay.id, { fontSize: v });
                }}
                data-testid="font-size"
              />
            </label>
            <label className="field">
              色
              <input type="color" value={overlay.color} onChange={(e) => patchOverlay(page.id, overlay.id, { color: e.target.value })} />
            </label>
            <button onClick={() => useEditor.setState({ editingOverlay: { pageId: page.id, overlayId: overlay.id } })}>文字を編集</button>
          </>
        ) : (
          <p className="hint">
            {Math.round(ptToMm(overlay.width))}×{Math.round(ptToMm(overlay.height))} mm
            <br />
            右下の角をドラッグして大きさを変えられます。
          </p>
        )}
        <button className="danger" onClick={() => deleteOverlay(page.id, overlay.id)}>
          削除
        </button>
      </aside>
    );
  }

  const active = doc.pages.find((p) => p.id === activePageId);
  if (!active) return <aside className="props" aria-label="プロパティ" />;
  const g = pageGeometry(active);
  const index = doc.pages.indexOf(active);
  return (
    <aside className="props" aria-label="プロパティ">
      <h3>{selection.length > 1 ? `${selection.length}ページを選択中` : `${index + 1}ページ目`}</h3>
      <dl className="page-info">
        <dt>サイズ</dt>
        <dd>
          {Math.round(ptToMm(g.size.width))}×{Math.round(ptToMm(g.size.height))} mm
        </dd>
        <dt>回転</dt>
        <dd>{active.rotation}°</dd>
        <dt>切り抜き</dt>
        <dd>{active.crop ? "あり" : "なし"}</dd>
        <dt>サイズ変更</dt>
        <dd>{active.resize ? { fit: "縦横比を保つ", stretch: "引き伸ばし", none: "拡大縮小なし" }[active.resize.mode] : "なし"}</dd>
        <dt>書き込み</dt>
        <dd>{active.overlays.length}件</dd>
        <dt>注釈</dt>
        <dd>{active.annotations?.length ?? 0}件</dd>
      </dl>
      <p className="hint">
        サムネイルは Ctrl＋クリックで複数選択、Shift＋クリックで範囲選択。ドラッグで並べ替えられます。
      </p>
    </aside>
  );
}

export function StatusBar() {
  const doc = useDoc();
  const fileName = useEditor((s) => s.fileName);
  const selection = useEditor((s) => s.selection.length);
  const dirty = useIsDirty();
  return (
    <footer className="statusbar">
      <span data-testid="file-name">
        {fileName || "無題"}
        {dirty && <span className="dirty" title="保存していない変更があります"> ●</span>}
      </span>
      <span data-testid="page-count">{doc.pages.length}ページ</span>
      {selection > 0 && <span>{selection}ページ選択中</span>}
    </footer>
  );
}

export function Home() {
  return (
    <div className="home">
      <div className="home-inner">
        <RestoreBanner />
        <h1>pdf-forge</h1>
        <p className="home-lead">PDFの結合・ページの削除や並べ替え・サイズ変更・書き込みを、手元だけで行えます。ファイルは外部に送信されません。</p>
        <div className="home-actions">
          <button className="primary big" onClick={openWithDialog} data-testid="home-open">
            PDFを開く
          </button>
          <button className="big" onClick={openWithDialog}>
            複数のPDFを結合
            <small>開くときに複数選ぶと、順番につながります</small>
          </button>
          <button className="big" onClick={imagesToPdfWithDialog}>
            画像からPDFを作成
            <small>JPEG・PNG などを1枚1ページに</small>
          </button>
        </div>
        <p className="home-drop">ここに PDF や画像をドラッグ＆ドロップしても開けます</p>
        <RecentFiles />
      </div>
    </div>
  );
}

/** 日時の表示（例 12/10 14:05） */
export function formatWhen(ms: number): string {
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getMonth() + 1}/${d.getDate()} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** 前回保存せずに閉じた作業の案内 */
function RestoreBanner() {
  const pending = useAutosave((s) => s.pending);
  if (!pending) return null;
  return (
    <div className="restore-banner" role="region" aria-label="前回の作業" data-testid="restore-banner">
      <div>
        <strong>保存していない前回の作業があります</strong>
        <span className="hint">
          {pending.fileName || "無題"}（{pending.pageCount}ページ・{formatWhen(pending.savedAt)}）
        </span>
      </div>
      <button className="primary" onClick={() => void restorePendingSession()} data-testid="restore-ok">
        復元する
      </button>
      <button onClick={() => void discardPendingSession()} data-testid="restore-discard">
        破棄
      </button>
    </div>
  );
}

function RecentFiles() {
  const entries = useRecent((s) => s.entries);
  if (!entries.length) return null;
  return (
    <section className="recent" aria-label="最近使ったファイル">
      <div className="recent-head">
        <h2>最近使ったファイル</h2>
        <button className="link" onClick={() => void clearRecent()} data-testid="recent-clear">
          一覧を消す
        </button>
      </div>
      <ul data-testid="recent-list">
        {entries.map((e) => (
          <li key={e.id}>
            <button className="recent-item" onClick={() => void openRecent(e)} title={`${e.name} を開く`} data-testid="recent-item">
              <span className="recent-name">{e.name}</span>
              <span className="hint">
                {formatBytes(e.size)}・{formatWhen(e.openedAt)}
              </span>
            </button>
            <button className="recent-remove" onClick={() => void forgetRecent(e.id)} aria-label={`${e.name} を一覧から外す`} title="一覧から外す" data-testid="recent-remove">
              ×
            </button>
          </li>
        ))}
      </ul>
      <p className="hint">一覧とファイルの中身はこのブラウザの中にだけ保存されます。</p>
    </section>
  );
}

export function Toasts() {
  const toasts = useEditor((s) => s.toasts);
  return (
    <div className="toasts" role="status" aria-live="polite">
      {toasts.map((t) => (
        <div key={t.id} className={`toast toast-${t.kind}`} role={t.kind === "error" ? "alert" : undefined}>
          <span>{t.text}</span>
          <button className="toast-close" onClick={() => dismissToast(t.id)} aria-label="閉じる">
            ×
          </button>
        </div>
      ))}
    </div>
  );
}

export function Busy() {
  const busy = useEditor((s) => s.busy);
  // 処理の途中でダイアログ（パスワード・ファイルの順番など）を出しているときは隠す
  const dialog = useEditor((s) => s.dialog);
  if (!busy || dialog) return null;
  const pct = busy.progress === null ? null : Math.round(busy.progress * 100);
  return (
    <div className="busy" role="alert" aria-busy="true">
      <div className="busy-box">
        <div className="busy-line">
          {pct === null && <div className="spinner" aria-hidden />}
          <span>{busy.message}</span>
          {pct !== null && <span className="busy-pct">{pct}%</span>}
        </div>
        {pct !== null && (
          <div className="progress" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}>
            <div className="progress-bar" style={{ width: `${pct}%` }} />
          </div>
        )}
        {busy.cancel && (
          <button className="busy-cancel" onClick={busy.cancel} data-testid="busy-cancel">
            中止
          </button>
        )}
      </div>
    </div>
  );
}
