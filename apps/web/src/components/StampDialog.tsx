/**
 * スタンプを選ぶ（A-07）。既定のスタンプ・自作のスタンプ（文字）・画像から選び、ページをクリックして置く。
 * 自作のスタンプはブラウザ（アプリ）内に覚えておく。
 */
import { useState } from "react";
import {
  STAMP_BLUE,
  STAMP_GREEN,
  STAMP_PRESETS,
  STAMP_RED,
  annotationPaths,
  createStamp,
  stampDate,
  stampLines,
  type StampShape,
} from "@pdf-forge/core";
import { loadImageResource } from "../state/actions";
import { toast, useEditor, type StampChoice } from "../state/store";
import { Modal } from "./Dialogs";

const close = () => useEditor.setState({ dialog: null });

type TextStamp = Extract<StampChoice, { label: string }>;

const CUSTOM_KEY = "pdf-forge.stamps";
const MAX_CUSTOM = 20;

function loadCustom(): TextStamp[] {
  try {
    const list = JSON.parse(localStorage.getItem(CUSTOM_KEY) ?? "[]");
    return Array.isArray(list) ? list.filter((s) => typeof s?.label === "string" && typeof s?.color === "string").slice(0, MAX_CUSTOM) : [];
  } catch {
    return [];
  }
}

function saveCustom(list: TextStamp[]) {
  try {
    localStorage.setItem(CUSTOM_KEY, JSON.stringify(list.slice(0, MAX_CUSTOM)));
  } catch {
    // 保存できなくても使える
  }
}

/** スタンプの見本（SVG） */
export function StampPreview({ stamp, height = 36 }: { stamp: TextStamp; height?: number }) {
  const a = createStamp(stamp, 0, 0);
  const r = a.rect;
  const pad = 2;
  return (
    <svg height={height} viewBox={`${r.left - pad} ${r.top - pad} ${r.right - r.left + pad * 2} ${r.bottom - r.top + pad * 2}`} aria-hidden>
      {annotationPaths(a).map((p, i) => (
        <path key={i} d={p.segs.map(([op, ...n]) => `${op}${n.join(" ")}`).join("")} fill="none" stroke={p.stroke?.color} strokeWidth={p.stroke?.width} />
      ))}
      {stampLines(a).map((l, i) => (
        <text key={i} x={l.x} y={l.y} fontSize={l.size} fill={a.color} textAnchor="middle" className="stamp-text">
          {l.text}
        </text>
      ))}
    </svg>
  );
}

const COLORS = [STAMP_RED, STAMP_BLUE, STAMP_GREEN, "#000000"];

/** 選んだスタンプを置く道具にする */
function choose(stamp: StampChoice) {
  useEditor.setState({ dialog: null, stamp, tool: "stamp", selectedAnnotation: null, selectedOverlay: null, selectedField: null });
  toast("スタンプを置く場所をクリックしてください");
}

export function StampDialog() {
  const [withDate, setWithDate] = useState(true);
  const [custom, setCustom] = useState(loadCustom);
  const [label, setLabel] = useState("");
  const [sub, setSub] = useState("");
  const [color, setColor] = useState(STAMP_RED);
  const [shape, setShape] = useState<StampShape>("box");
  const today = stampDate();
  const draft: TextStamp = { label: label.trim(), ...(sub.trim() ? { sub: sub.trim() } : {}), color, shape };

  const fromImage = async () => {
    const info = await loadImageResource();
    if (info) choose({ imageId: info.id, name: "画像のスタンプ", aspect: info.width / info.height });
  };
  const saveDraft = () => {
    const next = [draft, ...custom.filter((c) => !(c.label === draft.label && c.sub === draft.sub && c.color === draft.color && c.shape === draft.shape))];
    setCustom(next);
    saveCustom(next);
    choose(draft);
  };
  const removeCustom = (i: number) => {
    const next = custom.filter((_, j) => j !== i);
    setCustom(next);
    saveCustom(next);
  };

  return (
    <Modal
      title="スタンプ"
      onClose={close}
      wide
      footer={
        <button type="button" onClick={close}>
          閉じる
        </button>
      }
    >
      <p className="hint">選んだあと、ページをクリックした所に置きます。置いたスタンプはドラッグで動かせ、右のパネルで大きさ・文字・色を変えられます。</p>
      <fieldset>
        <legend>既定のスタンプ</legend>
        <label className="check">
          <input type="checkbox" checked={withDate} onChange={(e) => setWithDate(e.target.checked)} data-testid="stamp-date" /> 日付を入れる（{today}）
        </label>
        <div className="stamp-grid">
          {STAMP_PRESETS.map((p) => {
            const s: TextStamp = { label: p.label, color: p.color, shape: p.shape, ...(withDate && p.date ? { sub: today } : {}) };
            return (
              <button key={p.label} type="button" className="stamp-choice" onClick={() => choose(s)} title={p.label} data-testid="stamp-preset">
                <StampPreview stamp={s} />
              </button>
            );
          })}
        </div>
      </fieldset>
      {custom.length > 0 && (
        <fieldset>
          <legend>自作のスタンプ</legend>
          <div className="stamp-grid">
            {custom.map((s, i) => (
              <span key={i} className="stamp-custom">
                <button type="button" className="stamp-choice" onClick={() => choose(s)} title={s.label} data-testid="stamp-custom">
                  <StampPreview stamp={s} />
                </button>
                <button type="button" className="stamp-remove" onClick={() => removeCustom(i)} aria-label={`${s.label}を一覧から削除`} title="一覧から削除">
                  ×
                </button>
              </span>
            ))}
          </div>
        </fieldset>
      )}
      <fieldset>
        <legend>スタンプを作る</legend>
        <div className="field-row">
          <label className="field">
            文字
            <input value={label} onChange={(e) => setLabel(e.target.value)} maxLength={12} placeholder="例：検印" data-testid="stamp-label" />
          </label>
          <label className="field">
            2行目（省略可）
            <input value={sub} onChange={(e) => setSub(e.target.value)} maxLength={24} placeholder="日付・名前など" data-testid="stamp-sub" />
          </label>
          <button type="button" onClick={() => setSub(today)}>
            今日の日付
          </button>
        </div>
        <div className="field-row">
          <span className="field">
            色
            <span className="bg-colors">
              {COLORS.map((c) => (
                <button key={c} type="button" className={`swatch ${c === color ? "is-on" : ""}`} style={{ background: c }} onClick={() => setColor(c)} aria-label={c} aria-pressed={c === color} />
              ))}
              <input type="color" value={color} onChange={(e) => setColor(e.target.value)} aria-label="色を選ぶ" />
            </span>
          </span>
          <label className="field">
            形
            <select value={shape} onChange={(e) => setShape(e.target.value as StampShape)} data-testid="stamp-shape">
              <option value="box">角</option>
              <option value="round">丸</option>
            </select>
          </label>
        </div>
        {draft.label && (
          <div className="stamp-draft">
            <StampPreview stamp={draft} height={48} />
          </div>
        )}
        <div className="field-row">
          <button type="button" onClick={() => choose(draft)} disabled={!draft.label} data-testid="stamp-use">
            このスタンプを使う
          </button>
          <button type="button" onClick={saveDraft} disabled={!draft.label} data-testid="stamp-save">
            一覧に保存して使う
          </button>
        </div>
      </fieldset>
      <fieldset>
        <legend>画像から</legend>
        <p className="hint">印影などの画像（PNG・JPEG）をスタンプとして置きます。透明部分のある PNG がおすすめです。</p>
        <button type="button" onClick={fromImage} data-testid="stamp-image">
          画像を選ぶ…
        </button>
      </fieldset>
    </Modal>
  );
}
