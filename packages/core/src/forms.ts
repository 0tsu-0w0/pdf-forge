/**
 * フォームの入力値。値は元ファイルごと・欄の名前ごとに持つ（同じ名前の欄は同じ値）。
 */
import type { DocumentState, FormWidget } from "./types";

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
