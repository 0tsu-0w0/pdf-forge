/**
 * 文字の直接編集（C-08）。元ページの文字を行のまとまりごとに書き換える。
 * Worker が元ファイルの写しを作って文字を置き換え、ページをその写しに付け替える（元に戻すで戻せる）。
 */
import { replaceSources, type PageRef } from "@pdf-forge/core";
import type { TextBlock } from "@pdf-forge/engine";
import { pdf } from "../lib/pdf-client";
import { commit, toast, useEditor, withBusy } from "./store";

export function setEditTextTool() {
  const on = useEditor.getState().tool !== "edit-text";
  useEditor.setState({
    tool: on ? "edit-text" : "select",
    selectedAnnotation: null,
    selectedOverlay: null,
    editingOverlay: null,
    selectedField: null,
    editingNote: null,
  });
  if (on) toast("書き換えたい文字をクリックしてください。Enter で確定、Esc で終わります");
}

/** 元ページの文字の行（元ファイル・ページごとに覚えておく。写しに付け替わると別のキーになる） */
const cache = new Map<string, Promise<TextBlock[]>>();
export function loadTextBlocks(sourceId: string, index: number): Promise<TextBlock[]> {
  const key = `${sourceId}:${index}`;
  let p = cache.get(key);
  if (!p) {
    p = pdf.textBlocks(sourceId, index);
    cache.set(key, p);
  }
  return p;
}

/** 行の文字を書き換える。変えたら true */
export async function editTextBlock(page: PageRef, block: TextBlock, text: string): Promise<boolean> {
  if (page.content.kind !== "pdf") return false;
  const next = text.replace(/\s*\r?\n\s*/g, " ");
  if (next === block.text) return false;
  const { sourceId, index } = page.content;
  const name = useEditor.getState().sources[sourceId]?.name ?? "document";
  const source = await withBusy("文字を書き換えています…", () => pdf.editText(sourceId, index, block.objects, next, name));
  if (!source) return false;
  useEditor.setState((s) => ({ sources: { ...s.sources, [source.id]: source } }));
  commit((d) => replaceSources(d, new Map([[sourceId, source.id]])), { activePageId: page.id });
  return true;
}
