/**
 * 元の PDF のフォームの入力欄。ページの上に HTML の入力欄を重ねる。
 * 値は文書（DocumentState.formValues）に入れ、保存時に PDF のフォームに書き込む。
 */
import { useEffect, useState } from "react";
import { contentToDisplay, currentFormValue, setFormValue, type FormWidget, type PageRef } from "@pdf-forge/core";
import { commit, useDoc, useEditor } from "../state/store";

const setValue = (sourceId: string, name: string, value: string | boolean) => commit((d) => setFormValue(d, sourceId, name, value));

export function FormLayer({ page, pxPerPt: k }: { page: PageRef; pxPerPt: number }) {
  const content = page.content;
  const source = useEditor((s) => (content.kind === "pdf" ? s.sources[content.sourceId] : undefined));
  const doc = useDoc();
  if (content.kind !== "pdf" || !source?.fields?.length) return null;
  const all = source.fields;
  const widgets = all.filter((w) => w.page === content.index && w.type !== "pushbutton" && w.type !== "signature" && w.type !== "unknown");
  if (!widgets.length) return null;
  return (
    <div className="form-layer">
      {widgets.map((w, i) => {
        const [x0, y0] = contentToDisplay(page, w.rect.left, w.rect.top);
        const [x1, y1] = contentToDisplay(page, w.rect.right, w.rect.bottom);
        const style: React.CSSProperties = {
          left: Math.min(x0, x1) * k,
          top: Math.min(y0, y1) * k,
          width: Math.abs(x1 - x0) * k,
          height: Math.abs(y1 - y0) * k,
        };
        const value = currentFormValue(doc, content.sourceId, w, all);
        return <Field key={`${w.name}-${i}`} widget={w} value={value} style={style} k={k} sourceId={content.sourceId} pageId={page.id} />;
      })}
    </div>
  );
}

function Field({ widget: w, value, style, k, sourceId, pageId }: {
  widget: FormWidget;
  value: string | boolean;
  style: React.CSSProperties;
  k: number;
  sourceId: string;
  pageId: string;
}) {
  const height = Number(style.height);
  const fontSize = Math.max(8, Math.min(w.multiline ? 12 * k : height * 0.6, 14 * k));
  const common = {
    className: `form-field form-${w.type}`,
    disabled: w.readOnly,
    title: w.name,
    "data-field": w.name,
    onPointerDown: (e: React.PointerEvent) => e.stopPropagation(),
    onKeyDown: (e: React.KeyboardEvent) => e.stopPropagation(),
  };
  if (w.type === "text") return <TextField {...common} widget={w} value={String(value)} style={{ ...style, fontSize }} sourceId={sourceId} />;
  if (w.type === "checkbox" || w.type === "radio") {
    const checked = w.type === "checkbox" ? value === true || (typeof value === "string" && value !== "" && value === w.exportValue) : value === w.exportValue;
    return (
      <label className="form-check" style={style} onPointerDown={common.onPointerDown} title={w.name}>
        <input
          {...common}
          type={w.type}
          name={`${sourceId}:${pageId}:${w.name}`}
          checked={checked}
          onChange={(e) => setValue(sourceId, w.name, w.type === "checkbox" ? e.target.checked : (w.exportValue ?? ""))}
          aria-label={w.name}
        />
      </label>
    );
  }
  return (
    <select {...common} style={{ ...style, fontSize }} value={String(value)} onChange={(e) => setValue(sourceId, w.name, e.target.value)} aria-label={w.name} multiple={false}>
      {!w.options?.includes(String(value)) && <option value={String(value)}>{String(value)}</option>}
      {w.options?.map((o) => (
        <option key={o} value={o}>
          {o}
        </option>
      ))}
    </select>
  );
}

/** 入力中は画面だけで持ち、確定したとき（フォーカスが外れた・Enter）に1回だけ履歴に積む */
function TextField({ widget: w, value, style, sourceId, ...rest }: {
  widget: FormWidget;
  value: string;
  style: React.CSSProperties;
  sourceId: string;
  className: string;
  disabled?: boolean;
  title: string;
  onPointerDown: (e: React.PointerEvent) => void;
  onKeyDown: (e: React.KeyboardEvent) => void;
}) {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  const done = () => {
    if (draft !== value) setValue(sourceId, w.name, draft);
  };
  const props = {
    ...rest,
    style,
    value: draft,
    onBlur: done,
    "aria-label": w.name,
  };
  if (w.multiline) return <textarea {...props} onChange={(e) => setDraft(e.target.value)} />;
  return (
    <input
      {...props}
      type={w.password ? "password" : "text"}
      onChange={(e) => setDraft(e.target.value)}
      onKeyDown={(e) => {
        rest.onKeyDown(e);
        if (e.key === "Enter") (e.target as HTMLInputElement).blur();
      }}
    />
  );
}
