/**
 * 作った入力欄のプロパティ（名前・必須・複数行・選択肢・最初の値）。
 */
import { useEffect, useState } from "react";
import { FIELD_NAME_PATTERN, type FieldDef, type PageRef } from "@pdf-forge/core";
import { FIELD_TYPE_LABELS, deleteField, fieldNamesInUse, patchField } from "../state/fields";

export function FieldProps({ page, field: f }: { page: PageRef; field: FieldDef }) {
  const [name, setName] = useState(f.name);
  const [options, setOptions] = useState((f.options ?? []).join("\n"));
  useEffect(() => setName(f.name), [f.name]);
  useEffect(() => setOptions((f.options ?? []).join("\n")), [f.options]);

  const used = fieldNamesInUse();
  used.delete(f.name);
  const nameError = !name ? "名前を入れてください" : !FIELD_NAME_PATTERN.test(name) ? "半角の英数字・_・- だけ使えます" : used.has(name) ? "同じ名前の欄があります" : "";
  const commitName = () => {
    // 使えない名前のときは、入力をそのまま残して理由を見せる（欄の名前は変えない）
    if (!nameError && name !== f.name) patchField(page.id, f.id, { name });
  };
  const commitOptions = () => {
    const list = [...new Set(options.split("\n").map((s) => s.trim()).filter(Boolean))];
    if (!list.length) return setOptions((f.options ?? []).join("\n"));
    if (list.join("\n") === (f.options ?? []).join("\n")) return;
    // 最初の値が選択肢から消えたら外す
    patchField(page.id, f.id, { options: list, ...(typeof f.value === "string" && !list.includes(f.value) ? { value: undefined } : {}) });
  };
  const choice = f.type === "combobox" || f.type === "listbox";

  return (
    <aside className="props" aria-label="プロパティ">
      <h3>入力欄（{f.type === "text" && f.multiline ? "複数行のテキスト欄" : FIELD_TYPE_LABELS[f.type]}）</h3>
      <label className="field">
        名前
        <input
          value={name}
          onChange={(e) => setName(e.target.value)}
          onBlur={commitName}
          onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()}
          aria-invalid={!!nameError}
          data-testid="field-name"
        />
      </label>
      {nameError && <p className="error">{nameError}</p>}
      {f.type === "text" && (
        <label className="check">
          <input type="checkbox" checked={!!f.multiline} onChange={(e) => patchField(page.id, f.id, { multiline: e.target.checked || undefined })} data-testid="field-multiline" /> 複数行
        </label>
      )}
      <label className="check">
        <input type="checkbox" checked={!!f.required} onChange={(e) => patchField(page.id, f.id, { required: e.target.checked || undefined })} data-testid="field-required" /> 入力を必須にする
      </label>
      {choice && (
        <label className="field">
          選択肢（1行に1つ）
          <textarea rows={4} value={options} onChange={(e) => setOptions(e.target.value)} onBlur={commitOptions} data-testid="field-options" />
        </label>
      )}
      {f.type === "text" && (
        <label className="field">
          最初の値
          <input value={typeof f.value === "string" ? f.value : ""} onChange={(e) => patchField(page.id, f.id, { value: e.target.value || undefined })} data-testid="field-value" />
        </label>
      )}
      {f.type === "checkbox" && (
        <label className="check">
          <input type="checkbox" checked={f.value === true} onChange={(e) => patchField(page.id, f.id, { value: e.target.checked })} data-testid="field-value" /> 最初からチェックする
        </label>
      )}
      {choice && (
        <label className="field">
          最初の値
          <select value={typeof f.value === "string" ? f.value : ""} onChange={(e) => patchField(page.id, f.id, { value: e.target.value || undefined })} data-testid="field-value">
            <option value="">（なし）</option>
            {(f.options ?? []).map((o) => (
              <option key={o} value={o}>
                {o}
              </option>
            ))}
          </select>
        </label>
      )}
      <p className="hint">保存すると、ほかのアプリでも入力できる PDF の入力欄になります。ドラッグで移動、右下の角で大きさを変えられます。Delete キーで削除します。</p>
      <button className="danger" onClick={() => deleteField(page.id, f.id)} data-testid="field-delete">
        削除
      </button>
    </aside>
  );
}
