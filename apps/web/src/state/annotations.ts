/**
 * 注釈の操作（画面から呼ぶもの）。
 */
import {
  addAnnotation,
  documentAnnotations,
  flattenAnnotations,
  removeAnnotation,
  translateAnnotation,
  updateAnnotation,
  type Annotation,
} from "@pdf-forge/core";
import { commit, confirmDialog, getDoc, requestScroll, toast, useEditor, type Tool } from "./store";

export function setTool(tool: Tool) {
  useEditor.setState((s) => ({
    tool: s.tool === tool && tool !== "select" ? "select" : tool,
    selectedAnnotation: null,
    editingNote: null,
    selectedOverlay: null,
    editingOverlay: null,
    selectedField: null,
  }));
}

export function createAnnotation(pageId: string, a: Annotation) {
  commit((d) => addAnnotation(d, pageId, a), {
    selectedAnnotation: { pageId, id: a.id },
    activePageId: pageId,
    editingNote: a.type === "note" ? { pageId, id: a.id } : null,
  });
}

export function selectAnnotation(pageId: string, id: string) {
  useEditor.setState({ selectedAnnotation: { pageId, id }, activePageId: pageId, selectedOverlay: null, editingOverlay: null, selectedField: null });
}

export function moveAnnotation(pageId: string, id: string, du: number, dv: number) {
  commit((d) => updateAnnotation(d, pageId, id, (a) => translateAnnotation(a, du, dv)));
}

export function patchAnnotation(pageId: string, id: string, patch: Partial<Annotation>) {
  commit((d) => updateAnnotation(d, pageId, id, (a) => ({ ...a, ...patch }) as Annotation));
}

export function deleteAnnotation(pageId: string, id: string) {
  commit((d) => removeAnnotation(d, pageId, id), { selectedAnnotation: null, editingNote: null });
}

/** 一覧から選んだ注釈を表示する */
export function focusAnnotation(pageId: string, id: string) {
  const a = getDoc().pages.find((p) => p.id === pageId)?.annotations?.find((x) => x.id === id);
  if (!a) return;
  useEditor.setState({ tool: "select" });
  if (!a.flattened) selectAnnotation(pageId, id);
  else useEditor.setState({ activePageId: pageId });
  requestScroll(pageId);
}

/** すべての注釈を確定する（取り消しはできる） */
export async function flattenAllAnnotations() {
  const n = documentAnnotations(getDoc()).filter((e) => !e.annotation.flattened).length;
  if (!n) return toast("確定する注釈がありません");
  const ok = await confirmDialog(
    "注釈を確定",
    `${n}個の注釈をページに焼き込みます。保存したPDFでは注釈として編集できなくなり、この画面でも動かせなくなります（元に戻すで取り消せます）。`,
    "確定",
  );
  if (!ok) return;
  commit((d) => flattenAnnotations(d), { selectedAnnotation: null, editingNote: null });
  toast(`${n}個の注釈を確定しました`);
}

export function showAnnotationList() {
  useEditor.setState({ sidebarTab: "annotations" });
}
