/**
 * 複数のファイルを開く・挿入するときに、順番・使うページ・挿入位置を選んでもらうダイアログ。
 */
import { useState } from "react";
import { parsePageRange } from "@pdf-forge/core";
import type { FileItem, FilesRequest, FilesResult } from "../state/store";
import { Modal } from "./Dialogs";

type Row = FileItem & { range: string };
type Position = "start" | "end" | "after";

export function FilesDialog({ req, resolve }: { req: FilesRequest; resolve: (r: FilesResult | null) => void }) {
  const [rows, setRows] = useState<Row[]>(() =>
    req.items.map((i) => ({ ...i, range: req.items.length === 1 && i.kind === "pdf" ? (req.defaultRange ?? "") : "" })),
  );
  const [position, setPosition] = useState<Position>(
    req.defaultAt === 0 ? "start" : req.defaultAt >= req.docPages ? "end" : "after",
  );
  const [afterPage, setAfterPage] = useState(String(req.defaultAt));
  const insert = req.mode === "insert";
  const replace = req.mode === "replace" ? req.replace : undefined;

  // 各ファイルの使うページ（空欄なら全ページ）
  const parsed = rows.map((r) => {
    if (r.kind !== "pdf" || !r.range.trim()) return { pages: null as number[] | null, error: "" };
    try {
      return { pages: parsePageRange(r.range, r.pageCount), error: "" };
    } catch (e) {
      return { pages: null, error: (e as Error).message };
    }
  });
  const total = rows.reduce((n, r, i) => n + (parsed[i].pages?.length ?? r.pageCount), 0);

  const after = Number(afterPage.replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0)));
  const afterError =
    insert && position === "after" && !(Number.isInteger(after) && after >= 0 && after <= req.docPages)
      ? `0〜${req.docPages} の数字を入れてください`
      : "";
  const at = position === "start" ? 0 : position === "end" ? req.docPages : after;

  const hasError = parsed.some((p) => p.error) || !!afterError;
  const ok = () => {
    if (hasError || !rows.length || !total) return;
    resolve({ items: rows.map((r, i) => ({ key: r.key, pages: parsed[i].pages })), at });
  };

  const move = (i: number, d: -1 | 1) =>
    setRows((rs) => {
      const j = i + d;
      if (j < 0 || j >= rs.length) return rs;
      const next = [...rs];
      [next[i], next[j]] = [next[j], next[i]];
      return next;
    });

  return (
    <Modal
      wide
      title={replace ? "置き換えるページ" : insert ? "挿入するファイル" : "結合するファイル"}
      onClose={() => resolve(null)}
      footer={
        <>
          <span className="files-total">合計 {total}ページ</span>
          <span className="spacer" />
          <button onClick={() => resolve(null)}>キャンセル</button>
          <button className="primary" onClick={ok} disabled={hasError || !rows.length || !total} data-testid="files-ok">
            {replace ? "置き換える" : insert ? "挿入" : "結合して開く"}
          </button>
        </>
      }
    >
      {replace && (
        <p className="hint" data-testid="replace-summary">
          今の文書の {replace.label} ページ目（{replace.count}ページ）を、ここで選んだ {total}ページと入れ替えます。
          {total !== replace.count && <strong className="warn-text">（ページ数が変わります）</strong>}
        </p>
      )}
      <p className="hint">
        {insert ? "上から順に挿入します。" : replace ? "上から順に入れます。" : "上から順につなげます。"}
        ページ範囲を空欄にすると全ページを使います（例：<code>1-3, 8-</code>）。
      </p>
      <ol className="files-list" aria-label="ファイル">
        {rows.map((r, i) => (
          <li key={r.key} className="files-row" data-testid="files-row">
            <span className="files-no">{i + 1}</span>
            <span className="files-name" title={r.name}>
              {r.name}
              <small>{r.kind === "pdf" ? `PDF・${r.pageCount}ページ` : "画像"}</small>
            </span>
            {r.kind === "pdf" ? (
              <span className="files-range">
                <input
                  value={r.range}
                  onChange={(e) => setRows((rs) => rs.map((x) => (x.key === r.key ? { ...x, range: e.target.value } : x)))}
                  onKeyDown={(e) => e.key === "Enter" && ok()}
                  placeholder={`すべて（1-${r.pageCount}）`}
                  aria-label={`${r.name} のページ範囲`}
                  aria-invalid={!!parsed[i].error}
                  data-testid="files-range"
                />
                {parsed[i].error && <span className="error-text small">{parsed[i].error}</span>}
              </span>
            ) : (
              <span className="files-range" />
            )}
            <span className="files-actions">
              <button onClick={() => move(i, -1)} disabled={i === 0} aria-label={`${r.name} を上へ`} title="上へ">
                ↑
              </button>
              <button onClick={() => move(i, 1)} disabled={i === rows.length - 1} aria-label={`${r.name} を下へ`} title="下へ">
                ↓
              </button>
              <button
                onClick={() => setRows((rs) => rs.filter((x) => x.key !== r.key))}
                aria-label={`${r.name} を外す`}
                title="外す"
              >
                ×
              </button>
            </span>
          </li>
        ))}
      </ol>
      {!rows.length && <p className="error-text">ファイルがありません。</p>}

      {insert && (
        <fieldset>
          <legend>挿入する位置</legend>
          <label>
            <input type="radio" checked={position === "start"} onChange={() => setPosition("start")} /> 先頭
          </label>
          <label>
            <input type="radio" checked={position === "end"} onChange={() => setPosition("end")} /> 末尾（{req.docPages}ページ目の後ろ）
          </label>
          <label className="inline">
            <input type="radio" checked={position === "after"} onChange={() => setPosition("after")} />
            <input
              className="files-after"
              value={afterPage}
              onChange={(e) => {
                setAfterPage(e.target.value);
                setPosition("after");
              }}
              inputMode="numeric"
              aria-label="このページの後ろに挿入"
              aria-invalid={!!afterError}
              data-testid="files-after"
            />
            ページ目の後ろ
          </label>
          {afterError && <p className="error-text small">{afterError}</p>}
        </fieldset>
      )}
    </Modal>
  );
}
