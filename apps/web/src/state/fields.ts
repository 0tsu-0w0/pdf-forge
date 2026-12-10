/**
 * 入力欄の作成（S-03）の操作（画面から呼ぶもの）。
 */
import {
  addField,
  createField,
  removeField,
  uniqueFieldName,
  updateField,
  usedFieldNames,
  type AnnotRect,
  type FieldDef,
  type NewFieldType,
} from "@pdf-forge/core";
import { commit, getDoc, useEditor, type FieldTool } from "./store";

export const FIELD_TOOL_TYPES: Record<FieldTool, { type: NewFieldType; multiline?: boolean; label: string }> = {
  "field-text": { type: "text", label: "テキスト欄" },
  "field-multiline": { type: "text", multiline: true, label: "複数行のテキスト欄" },
  "field-checkbox": { type: "checkbox", label: "チェックボックス" },
  "field-combobox": { type: "combobox", label: "ドロップダウン" },
  "field-listbox": { type: "listbox", label: "リスト" },
};

export const FIELD_TYPE_LABELS: Record<NewFieldType, string> = {
  text: "テキスト欄",
  checkbox: "チェックボックス",
  combobox: "ドロップダウン",
  listbox: "リスト",
};

/** 文書の中で使われている欄の名前（元ファイルの欄を含む） */
export function fieldNamesInUse(): Set<string> {
  return usedFieldNames(getDoc(), Object.values(useEditor.getState().sources));
}

export function setFieldTool(tool: FieldTool) {
  useEditor.setState((s) => ({
    tool: s.tool === tool ? "select" : tool,
    selectedField: null,
    selectedAnnotation: null,
    selectedOverlay: null,
    editingOverlay: null,
    editingNote: null,
  }));
}

/** 欄を置く。rect は元ページの座標 */
export function placeField(pageId: string, tool: FieldTool, rect: AnnotRect) {
  const t = FIELD_TOOL_TYPES[tool];
  const base = createField(t.type, uniqueFieldName(t.type, fieldNamesInUse()), rect.left, rect.top, { width: rect.right - rect.left, height: rect.bottom - rect.top });
  const f: FieldDef = { ...base, ...(t.multiline ? { multiline: true } : {}) };
  commit((d) => addField(d, pageId, f), { selectedField: { pageId, id: f.id }, activePageId: pageId, tool: "select" });
}

export function selectField(pageId: string, id: string) {
  useEditor.setState({ selectedField: { pageId, id }, activePageId: pageId, selectedAnnotation: null, selectedOverlay: null, editingOverlay: null, editingNote: null });
}

export function patchField(pageId: string, id: string, patch: Partial<FieldDef>) {
  commit((d) => updateField(d, pageId, id, patch));
}

export function deleteField(pageId: string, id: string) {
  commit((d) => removeField(d, pageId, id), { selectedField: null });
}
