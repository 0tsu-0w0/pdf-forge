/**
 * フォームの入力値。値は元ファイルごと・欄の名前ごとに持つ（同じ名前の欄は同じ値）。
 */
import { newId } from "./operations";
import type { DocumentState, FieldDef, FormWidget, NewFieldType } from "./types";

export function setFormValue(state: DocumentState, sourceId: string, name: string, value: string | boolean): DocumentState {
  const forSource = { ...state.formValues?.[sourceId], [name]: value };
  return { ...state, formValues: { ...state.formValues, [sourceId]: forSource } };
}

/** 欄の初期値（開いたときの値）。チェックボックスは true/false、ラジオは選ばれている欄の値 */
export function initialFormValue(widget: FormWidget, all: FormWidget[]): string | boolean {
  if (widget.type === "checkbox") return !!widget.checked;
  if (widget.type === "radio") return all.find((w) => w.name === widget.name && w.page === widget.page && w.checked)?.exportValue ?? all.find((w) => w.name === widget.name && w.checked)?.exportValue ?? "";
  return widget.value;
}

/** 今の値（入力していなければ初期値） */
export function currentFormValue(state: DocumentState, sourceId: string, widget: FormWidget, all: FormWidget[]): string | boolean {
  const v = state.formValues?.[sourceId]?.[widget.name];
  return v !== undefined ? v : initialFormValue(widget, all);
}

/** 入力した値の数 */
export function formValueCount(state: DocumentState): number {
  return Object.values(state.formValues ?? {}).reduce((n, v) => n + Object.keys(v).length, 0);
}

// ---- 入力欄の作成 ----

/** 作った欄の既定の大きさ（pt） */
export const FIELD_SIZES: Record<NewFieldType, { width: number; height: number }> = {
  text: { width: 160, height: 22 },
  checkbox: { width: 14, height: 14 },
  combobox: { width: 140, height: 22 },
  listbox: { width: 140, height: 60 },
};

const FIELD_PREFIX: Record<NewFieldType, string> = { text: "text", checkbox: "check", combobox: "choice", listbox: "list" };

/** 欄の名前に使える文字（PDF の欄の名前として確実に扱える英数字と _ - だけ） */
export const FIELD_NAME_PATTERN = /^[A-Za-z0-9_-]+$/;

/** 文書の中で使われている欄の名前（元ファイルの欄と作った欄） */
export function usedFieldNames(state: DocumentState, sources: Iterable<{ fields?: FormWidget[] }> = []): Set<string> {
  const names = new Set<string>();
  for (const s of sources) for (const f of s.fields ?? []) names.add(f.name);
  for (const p of state.pages) for (const f of p.fields ?? []) names.add(f.name);
  return names;
}

/** 重ならない欄の名前（text1, text2, …） */
export function uniqueFieldName(type: NewFieldType, used: Set<string>): string {
  for (let i = 1; ; i++) {
    const name = `${FIELD_PREFIX[type]}${i}`;
    if (!used.has(name)) return name;
  }
}

/** 欄を作る（左上が (x, y)） */
export function createField(type: NewFieldType, name: string, x: number, y: number, size = FIELD_SIZES[type]): FieldDef {
  return {
    id: newId("f"),
    type,
    name,
    rect: { left: x, top: y, right: x + size.width, bottom: y + size.height },
    ...(type === "combobox" || type === "listbox" ? { options: ["選択肢1", "選択肢2"] } : {}),
    ...(type === "checkbox" ? { value: false } : {}),
  };
}

function mapFields(state: DocumentState, pageId: string, fn: (list: FieldDef[]) => FieldDef[]): DocumentState {
  return { ...state, pages: state.pages.map((p) => (p.id === pageId ? { ...p, fields: fn(p.fields ?? []) } : p)) };
}

export function addField(state: DocumentState, pageId: string, f: FieldDef): DocumentState {
  return mapFields(state, pageId, (list) => [...list, f]);
}

export function updateField(state: DocumentState, pageId: string, id: string, patch: Partial<FieldDef>): DocumentState {
  return mapFields(state, pageId, (list) => list.map((f) => (f.id === id ? { ...f, ...patch } : f)));
}

export function removeField(state: DocumentState, pageId: string, id: string): DocumentState {
  return mapFields(state, pageId, (list) => list.filter((f) => f.id !== id));
}

/** 作った欄の数 */
export function createdFieldCount(state: DocumentState): number {
  return state.pages.reduce((n, p) => n + (p.fields?.length ?? 0), 0);
}

/** 作った欄の文字の値（書き出しで入れる値。名前 → 値）。チェックボックスは作るときにチェックする */
export function createdFieldValues(fields: FieldDef[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const f of fields) if (f.type !== "checkbox" && typeof f.value === "string" && f.value) out[f.name] = f.value;
  return out;
}
