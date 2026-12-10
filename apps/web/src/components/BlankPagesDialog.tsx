/**
 * 白紙ページの検出と一括削除（P-14）。
 * ページを小さく描いてインクの割合を数え、白紙らしいページを削除の候補として出す。選んだものだけ消す。
 */
import { useState } from "react";
import * as Comlink from "comlink";
import { deletePages, isBlankRatio, type BlankSensitivity, type PageRef } from "@pdf-forge/core";
import { pdf } from "../lib/pdf-client";
import { commit, getDoc, toast, useEditor } from "../state/store";
import { Modal } from "./Dialogs";
import { PageFrame } from "./PageFrame";

const close = () => useEditor.setState({ dialog: null });

/** 書き込み・注釈・入力欄のあるページは白紙にしない */
const hasMarks = (p: PageRef) => p.overlays.length > 0 || (p.annotations?.length ?? 0) > 0 || (p.fields?.length ?? 0) > 0;

/** 各ページのインクの割合（空白ページは 0、書き込みなどがあれば 1） */
async function measure(pages: PageRef[], onProgress: (done: number, total: number) => void): Promise<number[]> {
  const targets = pages.map((p, i) => ({ p, i })).filter(({ p }) => p.content.kind === "pdf" && !hasMarks(p));
  const ratios: number[] = pages.map((p) => (hasMarks(p) ? 1 : 0));
  const r = await pdf.inkRatios(
    targets.map(({ p }) => (p.content.kind === "pdf" ? { sourceId: p.content.sourceId, index: p.content.index } : { sourceId: "", index: 0 })),
    Comlink.proxy(onProgress),
  );
  targets.forEach(({ i }, k) => (ratios[i] = r[k]));
  return ratios;
}

export function BlankPagesDialog() {
  const [sensitivity, setSensitivity] = useState<BlankSensitivity>("normal");
  const [ratios, setRatios] = useState<number[] | null>(null);
  const [checked, setChecked] = useState<Set<string>>(new Set());
  /** 探している間の進み具合（0〜1）。探していなければ null */
  const [progress, setProgress] = useState<number | null>(null);
  const pages = getDoc().pages;
  const candidates = ratios ? pages.filter((_, i) => isBlankRatio(ratios[i], sensitivity)) : [];

  const run = async () => {
    setProgress(0);
    let r: number[];
    try {
      r = await measure(pages, (d, t) => setProgress(d / t));
    } catch (e) {
      toast((e as Error).message, "error");
      return;
    } finally {
      setProgress(null);
    }
    setRatios(r);
    setChecked(new Set(pages.filter((_, i) => isBlankRatio(r[i], sensitivity)).map((p) => p.id)));
  };
  const changeSensitivity = (s: BlankSensitivity) => {
    setSensitivity(s);
    if (ratios) setChecked(new Set(pages.filter((_, i) => isBlankRatio(ratios[i], s)).map((p) => p.id)));
  };
  const remove = () => {
    const ids = candidates.filter((p) => checked.has(p.id)).map((p) => p.id);
    if (!ids.length) return;
    if (ids.length === pages.length) return toast("すべてのページは削除できません", "error");
    commit((d) => deletePages(d, ids), { selection: [] });
    toast(`白紙のページを${ids.length}ページ削除しました（Ctrl+Z で元に戻せます）`);
    close();
  };
  const toggle = (id: string) =>
    setChecked((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });

  const count = candidates.filter((p) => checked.has(p.id)).length;
  return (
    <Modal
      title="白紙のページを探す"
      onClose={close}
      footer={
        <>
          <span className="spacer" />
          <button onClick={close}>閉じる</button>
          {ratios ? (
            <button className="primary danger" onClick={remove} disabled={!count} data-testid="blank-delete">
              {count}ページを削除
            </button>
          ) : (
            <button className="primary" onClick={() => void run()} disabled={progress !== null} data-testid="blank-run">
              {progress === null ? "探す" : `探しています… ${Math.round(progress * 100)}%`}
            </button>
          )}
        </>
      }
    >
      <p className="hint">スキャンした文書などから、何も書かれていないページを探します。端の影や小さな汚れは無視します。書き込みや注釈のあるページは対象外です。</p>
      <label className="field">
        判定の厳しさ
        <select value={sensitivity} onChange={(e) => changeSensitivity(e.target.value as BlankSensitivity)} data-testid="blank-sensitivity">
          <option value="strict">厳しい（ほぼ真っ白なページだけ）</option>
          <option value="normal">ふつう</option>
          <option value="loose">ゆるい（汚れの多いスキャンも白紙とみなす）</option>
        </select>
      </label>
      {ratios &&
        (candidates.length ? (
          <>
            <p>
              {candidates.length}ページ見つかりました。削除するページを選んでください。
            </p>
            <ul className="blank-list" data-testid="blank-list">
              {candidates.map((p) => {
                const i = pages.indexOf(p);
                return (
                  <li key={p.id}>
                    <label>
                      <PageFrame page={p} pxPerPt={90 / Math.max(p.content.size.width, p.content.size.height)} className="blank-thumb" />
                      <span>
                        <input type="checkbox" checked={checked.has(p.id)} onChange={() => toggle(p.id)} data-testid="blank-check" /> {i + 1}ページ
                      </span>
                    </label>
                  </li>
                );
              })}
            </ul>
          </>
        ) : (
          <p data-testid="blank-none">白紙のページは見つかりませんでした。</p>
        ))}
    </Modal>
  );
}
