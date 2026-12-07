/**
 * 取り消し・やり直し。DocumentState は小さな不変データなので、状態をまるごと積む。
 */
import type { DocumentState } from "./types";

export interface History {
  past: DocumentState[];
  present: DocumentState;
  future: DocumentState[];
}

export const HISTORY_LIMIT = 200;

export function createHistory(initial: DocumentState): History {
  return { past: [], present: initial, future: [] };
}

export function commit(h: History, next: DocumentState): History {
  if (next === h.present) return h;
  const past = [...h.past, h.present];
  if (past.length > HISTORY_LIMIT) past.shift();
  return { past, present: next, future: [] };
}

/** 直前の変更に含めてしまう（履歴を増やさずに今の状態を差し替える） */
export function amend(h: History, next: DocumentState): History {
  if (next === h.present) return h;
  return { past: h.past, present: next, future: [] };
}

/** 直前の変更をなかったことにする（やり直しもできない） */
export function discard(h: History): History {
  if (!h.past.length) return h;
  return { past: h.past.slice(0, -1), present: h.past[h.past.length - 1], future: [] };
}

export function undo(h: History): History {
  if (!h.past.length) return h;
  return { past: h.past.slice(0, -1), present: h.past[h.past.length - 1], future: [h.present, ...h.future] };
}

export function redo(h: History): History {
  if (!h.future.length) return h;
  return { past: [...h.past, h.present], present: h.future[0], future: h.future.slice(1) };
}

export const canUndo = (h: History) => h.past.length > 0;
export const canRedo = (h: History) => h.future.length > 0;
