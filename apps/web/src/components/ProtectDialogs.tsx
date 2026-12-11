/** 墨消し（検索）・情報の削除・OCR のダイアログ */
import { useState } from "react";
import type { SanitizeOptions } from "@pdf-forge/engine";
import { sanitizeAndSave } from "../state/actions";
import { markSearchMatches } from "../state/redaction";
import { runOcr } from "../state/ocr";
import type { OcrLanguage } from "../lib/ocr";
import { TargetFieldset, useTargetPages } from "./TargetPages";
import { toast, useEditor } from "../state/store";
import { Modal } from "./Dialogs";

const close = () => useEditor.setState({ dialog: null });

export function RedactSearchDialog() {
  const [query, setQuery] = useState("");
  const [matchCase, setMatchCase] = useState(false);
  const submit = async () => {
    if (!query.trim()) return;
    close();
    const n = await markSearchMatches(query, matchCase);
    toast(n ? `${n}か所に墨消しの範囲を付けました。確かめてから「墨消しを適用」を選んでください` : `「${query.trim()}」は見つかりませんでした`, n ? "info" : "error");
  };
  return (
    <Modal
      title="検索して墨消し"
      onClose={close}
      footer={
        <>
          <span className="spacer" />
          <button onClick={close}>キャンセル</button>
          <button className="primary" onClick={() => void submit()} disabled={!query.trim()} data-testid="redact-search-ok">
            範囲を付ける
          </button>
        </>
      }
    >
      <p className="hint">見つかった箇所すべてに墨消しの範囲を付けます。まだ消えません。範囲を確かめて、不要なものは × で外してから適用してください。</p>
      <label className="field">
        探す文字列
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && void submit()}
          placeholder="例：氏名、電話番号"
          data-testid="redact-search-input"
        />
      </label>
      <label className="field-row">
        <input type="checkbox" checked={matchCase} onChange={(e) => setMatchCase(e.target.checked)} />
        大文字と小文字を区別する
      </label>
    </Modal>
  );
}

const ITEMS: { key: keyof SanitizeOptions; label: string; note: string }[] = [
  { key: "metadata", label: "メタデータ", note: "作成者・タイトル・作成アプリなどの文書情報と XMP メタデータ" },
  { key: "hiddenLayers", label: "非表示のレイヤー", note: "画面に出ていないレイヤーの文字や図形" },
  { key: "attachments", label: "添付ファイル", note: "文書や注釈に添付されたファイル" },
  { key: "javascript", label: "JavaScript", note: "開いたときやボタンを押したときに動くスクリプト" },
];

export function SanitizeDialog() {
  const [opts, setOpts] = useState<SanitizeOptions>({ metadata: true, hiddenLayers: true, attachments: true, javascript: true });
  const any = ITEMS.some((i) => opts[i.key]);
  const submit = () => {
    close();
    void sanitizeAndSave(opts);
  };
  return (
    <Modal
      title="情報を削除して保存"
      onClose={close}
      footer={
        <>
          <span className="spacer" />
          <button onClick={close}>キャンセル</button>
          <button className="primary" onClick={submit} disabled={!any} data-testid="sanitize-ok">
            削除して保存
          </button>
        </>
      }
    >
      <p className="hint">見えにくい情報を取り除いて、別のファイルとして保存します。今の文書は変わりません。</p>
      <div className="radio-list">
        {ITEMS.map((i) => (
          <label key={i.key} className="radio-row">
            <input type="checkbox" checked={!!opts[i.key]} onChange={(e) => setOpts({ ...opts, [i.key]: e.target.checked })} data-testid={`sanitize-${i.key}`} />
            <span>
              <strong>{i.label}</strong>
              <span className="hint">{i.note}</span>
            </span>
          </label>
        ))}
      </div>
    </Modal>
  );
}

export function OcrDialog() {
  const t = useTargetPages();
  const [lang, setLang] = useState<OcrLanguage>("jpn+eng");
  const [skipText, setSkipText] = useState(true);
  const submit = () => {
    if (t.error || !t.ids.length) return;
    close();
    void runOcr(t.ids, { lang, skipText });
  };
  return (
    <Modal
      title="文字を読み取る（OCR）"
      onClose={close}
      footer={
        <>
          <span className="spacer" />
          <button onClick={close}>キャンセル</button>
          <button className="primary" onClick={submit} disabled={!!t.error || !t.ids.length} data-testid="ocr-ok">
            読み取る
          </button>
        </>
      }
    >
      <p className="hint">スキャンした PDF などの文字を読み取り、見えない文字の層をページに付けます。見た目は変わらず、検索や文字のコピーができるようになります。1ページに数秒〜十数秒かかります。</p>
      <TargetFieldset t={t} />
      <label className="field">
        言語
        <select value={lang} onChange={(e) => setLang(e.target.value as OcrLanguage)} data-testid="ocr-lang">
          <option value="jpn+eng">日本語と英語</option>
          <option value="eng">英語だけ</option>
        </select>
      </label>
      <label className="field-row">
        <input type="checkbox" checked={skipText} onChange={(e) => setSkipText(e.target.checked)} data-testid="ocr-skip-text" />
        文字がすでにあるページは飛ばす
      </label>
    </Modal>
  );
}
