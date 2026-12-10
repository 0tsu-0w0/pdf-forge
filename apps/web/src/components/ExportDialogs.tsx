import { useState } from "react";
import { formatPageRange, outlineSplitStarts, pageGeometry, rangeIndices, splitParts } from "@pdf-forge/core";
import { compressAndSave, exportImages, splitDocumentToFiles } from "../state/actions";
import type { CompressionLevel } from "@pdf-forge/engine";
import { getDoc, useEditor } from "../state/store";
import { Modal } from "./Dialogs";
import { useDocumentOutline } from "./OutlinePanel";

const close = () => useEditor.setState({ dialog: null });

/** 選択中のページ（2ページ以上）を範囲の文字列に。なければ空欄（全ページ） */
function selectedRange(): string {
  const { selection } = useEditor.getState();
  if (selection.length < 2) return "";
  const pages = getDoc().pages;
  return formatPageRange(selection.map((id) => pages.findIndex((p) => p.id === id)).filter((i) => i >= 0));
}

/** OffscreenCanvas の辺の長さの上限（ブラウザーの多くが 16384〜32767px） */
const MAX_SIDE = 16000;

export function ExportImagesDialog() {
  const [format, setFormat] = useState<"png" | "jpeg">("png");
  const [dpi, setDpi] = useState(150);
  const [quality, setQuality] = useState(85);
  const [range, setRange] = useState(selectedRange);
  const pages = getDoc().pages;
  const indices = rangeIndices(range, pages.length);
  const largest = Math.max(0, ...indices.map((i) => Math.max(pageGeometry(pages[i]).size.width, pageGeometry(pages[i]).size.height)));
  const tooLarge = (largest * dpi) / 72 > MAX_SIDE;
  const ok = indices.length > 0 && dpi >= 36 && dpi <= 600 && !tooLarge && quality >= 10 && quality <= 100;

  const submit = () => {
    close();
    void exportImages({ format, dpi, quality: quality / 100, pages: indices });
  };

  return (
    <Modal
      title="画像に書き出す"
      onClose={close}
      footer={
        <>
          <span className="spacer" />
          <button onClick={close}>キャンセル</button>
          <button className="primary" onClick={submit} disabled={!ok} data-testid="images-ok">
            書き出す
          </button>
        </>
      }
    >
      <div className="field-row">
        <label className="field">
          形式
          <select data-testid="images-format" value={format} onChange={(e) => setFormat(e.target.value as "png" | "jpeg")}>
            <option value="png">PNG（文字や図がくっきり）</option>
            <option value="jpeg">JPEG（写真向き・小さい）</option>
          </select>
        </label>
        <label className="field">
          解像度（dpi）
          <select data-testid="images-dpi" value={[72, 96, 150, 200, 300, 600].includes(dpi) ? dpi : "custom"} onChange={(e) => e.target.value !== "custom" && setDpi(Number(e.target.value))}>
            <option value={72}>72（画面）</option>
            <option value={96}>96</option>
            <option value={150}>150（標準）</option>
            <option value={200}>200</option>
            <option value={300}>300（印刷）</option>
            <option value={600}>600</option>
          </select>
        </label>
        {format === "jpeg" && (
          <label className="field">
            画質（%）
            <input type="number" min={10} max={100} value={quality} onChange={(e) => setQuality(Number(e.target.value))} />
          </label>
        )}
      </div>
      <label className="field">
        書き出すページ
        <input data-testid="images-range" value={range} placeholder="空欄なら全ページ（例: 1-3, 5）" onChange={(e) => setRange(e.target.value)} />
      </label>
      {!indices.length && <p className="error-text small">ページの範囲が読めません（例: 1-3, 5, 8-）</p>}
      {tooLarge && <p className="error-text small">ページが大きすぎます。解像度を下げてください。</p>}
      {indices.length > 0 && (
        <p className="hint small">
          {indices.length === 1 ? "1枚の画像を書き出します。" : `${indices.length}枚の画像を ZIP にまとめて書き出します。`}
          ページ番号・透かし・書き込みも画像に入ります。
        </p>
      )}
    </Modal>
  );
}

export function SplitDialog() {
  const pageCount = getDoc().pages.length;
  const outline = useDocumentOutline();
  const bookmarkStarts = outlineSplitStarts(outline);
  const [mode, setMode] = useState<"every" | "at" | "bookmark">("every");
  const [n, setN] = useState(Math.max(1, Math.min(10, Math.ceil(pageCount / 2))));
  const [at, setAt] = useState("");
  let parts: number[][] = [];
  let error: string | null = null;
  try {
    parts = splitParts(
      pageCount,
      mode === "every" ? { mode, n } : mode === "at" ? { mode, at } : { mode: "at", at: bookmarkStarts.map((i) => i + 1).join(",") },
    );
  } catch (e) {
    error = mode === "at" && !at.trim() ? null : (e as Error).message;
  }
  const ok = parts.length >= 2;

  const submit = () => {
    close();
    void splitDocumentToFiles(parts);
  };

  return (
    <Modal
      title="PDFを分割"
      onClose={close}
      footer={
        <>
          <span className="spacer" />
          <button onClick={close}>キャンセル</button>
          <button className="primary" onClick={submit} disabled={!ok} data-testid="split-ok">
            分割して書き出す
          </button>
        </>
      }
    >
      <fieldset>
        <legend>分け方</legend>
        <label>
          <input type="radio" checked={mode === "every"} onChange={() => setMode("every")} /> ページ数で分ける
        </label>
        {mode === "every" && (
          <label className="field indent">
            1つのファイルのページ数
            <input data-testid="split-every" type="number" min={1} max={pageCount} value={n} onChange={(e) => setN(Number(e.target.value))} />
          </label>
        )}
        <label>
          <input type="radio" data-testid="split-mode-at" checked={mode === "at"} onChange={() => setMode("at")} /> 指定したページから新しいファイルにする
        </label>
        {mode === "at" && (
          <label className="field indent">
            新しいファイルの最初のページ
            <input data-testid="split-at" value={at} placeholder="例: 5, 12" onChange={(e) => setAt(e.target.value)} />
          </label>
        )}
        <label title={outline.length ? undefined : "この文書にはしおりがありません"}>
          <input
            type="radio"
            data-testid="split-mode-bookmark"
            checked={mode === "bookmark"}
            disabled={!bookmarkStarts.length}
            onChange={() => setMode("bookmark")}
          />{" "}
          しおりで分ける（一番上の階層のしおりごと）
        </label>
      </fieldset>
      {error && <p className="error-text small">{error}</p>}
      {ok && (
        <p className="hint small" data-testid="split-summary">
          {parts.length}個のファイルに分けます（{parts.slice(0, 4).map((p) => (p.length === 1 ? `${p[0] + 1}` : `${p[0] + 1}-${p[p.length - 1] + 1}`)).join(" / ")}
          {parts.length > 4 ? " / …" : ""}）。ZIP にまとめて書き出します。
        </p>
      )}
      {!error && parts.length === 1 && <p className="hint small">これでは分割されません（1つのファイルのままです）。</p>}
    </Modal>
  );
}

const LEVELS: { value: CompressionLevel; label: string; note: string }[] = [
  { value: "high", label: "強", note: "画像を 100dpi まで縮め、JPEG の画質も下げる。画面で読むだけなら十分" },
  { value: "medium", label: "中", note: "画像を 150dpi まで縮める。画面でも印刷でもおおむねきれい" },
  { value: "low", label: "弱", note: "220dpi を超える画像だけ縮める。見た目はほとんど変わらない" },
];

export function CompressDialog() {
  const [level, setLevel] = useState<CompressionLevel>("medium");
  const submit = () => {
    close();
    void compressAndSave(level);
  };
  return (
    <Modal
      title="圧縮して保存"
      onClose={close}
      footer={
        <>
          <span className="spacer" />
          <button onClick={close}>キャンセル</button>
          <button className="primary" onClick={submit} data-testid="compress-ok">
            圧縮して保存
          </button>
        </>
      }
    >
      <p className="hint">画像を縮めて JPEG にし、使われていないデータを取り除きます。今の文書は変わらず、別のファイルとして保存します。</p>
      <div className="radio-list" role="radiogroup" aria-label="圧縮の強さ">
        {LEVELS.map((l) => (
          <label key={l.value} className="radio-row">
            <input type="radio" name="compress-level" value={l.value} checked={level === l.value} onChange={() => setLevel(l.value)} data-testid={`compress-${l.value}`} />
            <span>
              <strong>{l.label}</strong>
              <span className="hint">{l.note}</span>
            </span>
          </label>
        ))}
      </div>
    </Modal>
  );
}
