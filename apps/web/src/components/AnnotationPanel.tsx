/**
 * 注釈の一覧（左のタブ）と、選んだ注釈のプロパティ（右）。
 */
import { annotationLabel, contentPtPerDisplayPt, documentAnnotations, type Annotation, type PageRef, type StampAnnotation } from "@pdf-forge/core";
import { deleteAnnotation, flattenAllAnnotations, focusAnnotation, patchAnnotation } from "../state/annotations";
import { useDoc, useEditor } from "../state/store";

function summary(a: Annotation): string {
  if (a.type === "note") return a.text || "（本文なし）";
  if (a.type === "markup") return a.text ?? "";
  if (a.type === "stamp") return [a.label, a.sub].filter(Boolean).join(" ");
  return "";
}

export function AnnotationList() {
  const doc = useDoc();
  const selected = useEditor((s) => s.selectedAnnotation?.id);
  const entries = documentAnnotations(doc);
  const open = entries.filter((e) => !e.annotation.flattened).length;
  if (!entries.length) {
    return (
      <p className="hint annot-empty">
        注釈はまだありません。ツールバーの「注釈」から、ハイライト・図形・手書き・コメントを選んでページに描けます。
      </p>
    );
  }
  return (
    <div className="annot-list" data-testid="annot-list">
      <ul>
        {entries.map(({ pageId, pageIndex, annotation: a }) => (
          <li key={a.id}>
            <button
              className={`annot-entry ${selected === a.id ? "is-selected" : ""} ${a.flattened ? "is-flattened" : ""}`}
              onClick={() => focusAnnotation(pageId, a.id)}
              data-testid="annot-entry"
            >
              <span className="annot-swatch" style={{ background: a.color }} aria-hidden />
              <span className="annot-entry-main">
                <span className="annot-entry-head">
                  {annotationLabel(a)}
                  <span className="annot-entry-page">{pageIndex + 1}ページ</span>
                  {a.flattened && <span className="annot-entry-flat">確定済み</span>}
                </span>
                {summary(a) && <span className="annot-entry-text">{summary(a)}</span>}
              </span>
            </button>
          </li>
        ))}
      </ul>
      <div className="annot-list-foot">
        <button onClick={flattenAllAnnotations} disabled={!open} title="注釈をページに焼き込み、編集できないようにします（フラット化）" data-testid="annot-flatten">
          注釈を確定…
        </button>
      </div>
    </div>
  );
}

export function AnnotationProps({ page, annotation: a }: { page: PageRef; annotation: Annotation }) {
  // 太さは画面の見た目（表示上の pt）で見せる
  const unit = contentPtPerDisplayPt(page);
  return (
    <aside className="props" aria-label="プロパティ">
      <h3>{annotationLabel(a)}</h3>
      <label className="field">
        色
        <input type="color" value={a.color} onChange={(e) => patchAnnotation(page.id, a.id, { color: e.target.value })} data-testid="annot-color" />
      </label>
      {(a.type === "shape" || a.type === "ink") && (
        <label className="field">
          線の太さ（pt）
          <input
            type="number"
            min={0.5}
            max={20}
            step={0.5}
            value={Math.round((a.width / unit) * 10) / 10}
            onChange={(e) => {
              const v = Number(e.target.value);
              if (v > 0) patchAnnotation(page.id, a.id, { width: v * unit });
            }}
            data-testid="annot-width"
          />
        </label>
      )}
      {a.type === "note" && (
        <>
          <p className="annot-note-text">{a.text || "（本文なし）"}</p>
          <button onClick={() => useEditor.setState({ editingNote: { pageId: page.id, id: a.id } })}>本文を編集</button>
        </>
      )}
      {a.type === "markup" && a.text && <p className="annot-note-text">{a.text}</p>}
      {a.type === "stamp" && <StampProps page={page} stamp={a} />}
      <p className="hint">ドラッグで移動できます。Delete キーで削除します。</p>
      <button className="danger" onClick={() => deleteAnnotation(page.id, a.id)} data-testid="annot-delete">
        削除
      </button>
    </aside>
  );
}

/** スタンプの大きさ・文字 */
function StampProps({ page, stamp: a }: { page: PageRef; stamp: StampAnnotation }) {
  const resize = (f: number) => {
    const r = a.rect;
    const cx = (r.left + r.right) / 2;
    const cy = (r.top + r.bottom) / 2;
    const w = ((r.right - r.left) * f) / 2;
    const h = ((r.bottom - r.top) * f) / 2;
    if (w * 2 < 8 || w * 2 > 2000) return;
    patchAnnotation(page.id, a.id, { rect: { left: cx - w, right: cx + w, top: cy - h, bottom: cy + h } });
  };
  return (
    <>
      {!a.imageId && (
        <>
          <label className="field">
            文字
            <input value={a.label} maxLength={12} onChange={(e) => e.target.value.trim() && patchAnnotation(page.id, a.id, { label: e.target.value })} data-testid="stamp-prop-label" />
          </label>
          <label className="field">
            2行目
            <input value={a.sub ?? ""} maxLength={24} onChange={(e) => patchAnnotation(page.id, a.id, { sub: e.target.value || undefined })} data-testid="stamp-prop-sub" />
          </label>
        </>
      )}
      <div className="field-row">
        大きさ
        <button type="button" onClick={() => resize(1 / 1.2)} data-testid="stamp-smaller">
          小さく
        </button>
        <button type="button" onClick={() => resize(1.2)} data-testid="stamp-bigger">
          大きく
        </button>
      </div>
    </>
  );
}
