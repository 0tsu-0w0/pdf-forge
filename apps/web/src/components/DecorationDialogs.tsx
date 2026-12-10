import { useState } from "react";
import {
  mmToPt,
  ptToMm,
  rangeIndices,
  setDecoration,
  SLOTS,
  type Align,
  type BackgroundSpec,
  type Decorations,
  type HeaderFooterSpec,
  type PageNumberFormat,
  type PageNumberSpec,
  type Slot,
  type WatermarkSpec,
} from "@pdf-forge/core";
import { loadImageResource } from "../state/actions";
import { commit, getDoc, toast, useEditor } from "../state/store";
import { Modal } from "./Dialogs";

const close = () => useEditor.setState({ dialog: null });

export const ALIGN_NAMES = [
  ["左上", "上", "右上"],
  ["左", "中央", "右"],
  ["左下", "下", "右下"],
];

/** 3×3 の配置選択 */
export function AlignGrid({ value, onChange, disabled, label = "配置" }: { value: Align; onChange: (a: Align) => void; disabled?: boolean; label?: string }) {
  return (
    <div className="align-grid" role="radiogroup" aria-label={label}>
      {([0, 0.5, 1] as const).flatMap((y, row) =>
        ([0, 0.5, 1] as const).map((x, col) => {
          const on = value.x === x && value.y === y;
          const name = ALIGN_NAMES[row][col];
          return (
            <button
              key={`${x}-${y}`}
              type="button"
              role="radio"
              aria-checked={on}
              aria-label={name}
              title={name}
              className={`align-cell ${on ? "is-on" : ""}`}
              disabled={disabled}
              onClick={() => onChange({ x, y })}
            />
          );
        }),
      )}
    </div>
  );
}

const SLOT_NAMES: Record<Slot, string> = {
  "top-left": "左上",
  "top-center": "上中央",
  "top-right": "右上",
  "bottom-left": "左下",
  "bottom-center": "下中央",
  "bottom-right": "右下",
};

/** 対象ページ・文字の大きさ・端からの距離・色（共通） */
interface Common {
  range: string;
  fontSize: number;
  marginMm: number;
  color: string;
}

function rangeError(range: string): string | null {
  if (!range.trim()) return null;
  return rangeIndices(range, getDoc().pages.length).length ? null : "ページの範囲が読めません（例: 1-3, 5, 8-）";
}

function CommonFields({ v, set, showFont = true }: { v: Common; set: (p: Partial<Common>) => void; showFont?: boolean }) {
  const err = rangeError(v.range);
  return (
    <>
      <label className="field">
        付けるページ
        <input data-testid="deco-range" value={v.range} placeholder="空欄なら全ページ（例: 2-）" onChange={(e) => set({ range: e.target.value })} />
      </label>
      {err && <p className="error-text small">{err}</p>}
      <div className="field-row">
        {showFont && (
          <label className="field">
            文字の大きさ（pt）
            <input type="number" min={4} max={200} value={v.fontSize} onChange={(e) => set({ fontSize: Number(e.target.value) })} />
          </label>
        )}
        <label className="field">
          用紙の端から（mm）
          <input type="number" min={0} max={100} step={0.5} value={v.marginMm} onChange={(e) => set({ marginMm: Number(e.target.value) })} />
        </label>
        {showFont && (
          <label className="field">
            色
            <input type="color" value={v.color} onChange={(e) => set({ color: e.target.value })} />
          </label>
        )}
      </div>
    </>
  );
}

const validCommon = (v: Common) => !rangeError(v.range) && v.fontSize >= 4 && v.fontSize <= 200 && v.marginMm >= 0 && v.marginMm <= 100;

function apply<K extends keyof Decorations>(key: K, spec: Decorations[K] | undefined, message: string) {
  commit((d) => setDecoration(d, key, spec));
  toast(message);
  close();
}

function Footer({ exists, onRemove, onOk, okDisabled }: { exists: boolean; onRemove: () => void; onOk: () => void; okDisabled: boolean }) {
  return (
    <>
      {exists && (
        <button className="danger" onClick={onRemove} data-testid="deco-remove">
          外す
        </button>
      )}
      <span className="spacer" />
      <button onClick={close}>キャンセル</button>
      <button className="primary" onClick={onOk} disabled={okDisabled} data-testid="deco-ok">
        OK
      </button>
    </>
  );
}

export function PageNumberDialog() {
  const cur = getDoc().decorations?.pageNumbers;
  const [position, setPosition] = useState<Slot>(cur?.position ?? "bottom-center");
  const [format, setFormat] = useState<PageNumberFormat>(cur?.format ?? "n");
  const [start, setStart] = useState(cur?.start ?? 1);
  const [c, setC] = useState<Common>({ range: cur?.range ?? "", fontSize: cur?.fontSize ?? 10, marginMm: Math.round(ptToMm(cur?.margin ?? mmToPt(10)) * 10) / 10, color: cur?.color ?? "#000000" });
  const ok = validCommon(c) && Number.isInteger(start) && start >= 0;
  const submit = () => {
    const spec: PageNumberSpec = { position, format, start, range: c.range.trim(), fontSize: c.fontSize, margin: mmToPt(c.marginMm), color: c.color };
    apply("pageNumbers", spec, "ページ番号を付けました");
  };
  return (
    <Modal title="ページ番号" onClose={close} footer={<Footer exists={!!cur} onRemove={() => apply("pageNumbers", undefined, "ページ番号を外しました")} onOk={submit} okDisabled={!ok} />}>
      <div className="field-row">
        <label className="field">
          位置
          <select data-testid="pn-position" value={position} onChange={(e) => setPosition(e.target.value as Slot)}>
            {SLOTS.map((s) => (
              <option key={s} value={s}>
                {SLOT_NAMES[s]}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          書式
          <select data-testid="pn-format" value={format} onChange={(e) => setFormat(e.target.value as PageNumberFormat)}>
            <option value="n">1</option>
            <option value="n/total">1 / 10</option>
            <option value="-n-">- 1 -</option>
          </select>
        </label>
        <label className="field">
          最初の番号
          <input data-testid="pn-start" type="number" min={0} value={start} onChange={(e) => setStart(Number(e.target.value))} />
        </label>
      </div>
      <CommonFields v={c} set={(p) => setC({ ...c, ...p })} />
      <p className="hint small">番号は付けるページの中で数えます。表紙を飛ばすなら、付けるページを「2-」にします。</p>
    </Modal>
  );
}

export function HeaderFooterDialog() {
  const cur = getDoc().decorations?.headerFooter;
  const [texts, setTexts] = useState<Partial<Record<Slot, string>>>(cur?.texts ?? {});
  const [c, setC] = useState<Common>({ range: cur?.range ?? "", fontSize: cur?.fontSize ?? 9, marginMm: Math.round(ptToMm(cur?.margin ?? mmToPt(10)) * 10) / 10, color: cur?.color ?? "#000000" });
  const hasText = SLOTS.some((s) => texts[s]?.trim());
  const submit = () => {
    const clean: Partial<Record<Slot, string>> = {};
    for (const s of SLOTS) if (texts[s]?.trim()) clean[s] = texts[s];
    const spec: HeaderFooterSpec = { texts: clean, range: c.range.trim(), fontSize: c.fontSize, margin: mmToPt(c.marginMm), color: c.color };
    apply("headerFooter", spec, "ヘッダーとフッターを付けました");
  };
  const row = (slots: Slot[]) => (
    <div className="field-row">
      {slots.map((s) => (
        <label key={s} className="field">
          {SLOT_NAMES[s]}
          <input data-testid={`hf-${s}`} value={texts[s] ?? ""} onChange={(e) => setTexts({ ...texts, [s]: e.target.value })} />
        </label>
      ))}
    </div>
  );
  return (
    <Modal
      wide
      title="ヘッダーとフッター"
      onClose={close}
      footer={<Footer exists={!!cur} onRemove={() => apply("headerFooter", undefined, "ヘッダーとフッターを外しました")} onOk={submit} okDisabled={!validCommon(c) || !hasText} />}
    >
      <fieldset>
        <legend>ヘッダー（上）</legend>
        {row(["top-left", "top-center", "top-right"])}
      </fieldset>
      <fieldset>
        <legend>フッター（下）</legend>
        {row(["bottom-left", "bottom-center", "bottom-right"])}
      </fieldset>
      <p className="hint small">{"{page} はページ番号、{total} は総ページ数、{date} は保存した日付、{file} はファイル名に置き換わります。"}</p>
      <CommonFields v={c} set={(p) => setC({ ...c, ...p })} />
    </Modal>
  );
}

export function WatermarkDialog() {
  const cur = getDoc().decorations?.watermark;
  const curText = cur?.content.kind === "text" ? cur.content : undefined;
  const curImage = cur?.content.kind === "image" ? cur.content : undefined;
  const [kind, setKind] = useState<"text" | "image">(cur?.content.kind ?? "text");
  const [text, setText] = useState(curText?.text ?? "社外秘");
  const [image, setImage] = useState(curImage);
  const [opacity, setOpacity] = useState(Math.round((cur?.opacity ?? 0.3) * 100));
  const [angle, setAngle] = useState(cur?.angle ?? 45);
  const [align, setAlign] = useState<Align>(cur?.align ?? { x: 0.5, y: 0.5 });
  const [c, setC] = useState<Common>({ range: cur?.range ?? "", fontSize: curText?.fontSize ?? 60, marginMm: Math.round(ptToMm(cur?.margin ?? mmToPt(15)) * 10) / 10, color: curText?.color ?? "#ff0000" });
  /** 画像の幅（pt）。高さは縦横比から */
  const [imageWidth, setImageWidth] = useState(curImage?.width ?? 200);

  const pickImage = async () => {
    const info = await loadImageResource();
    if (info) setImage({ kind: "image", imageId: info.id, width: imageWidth, height: (imageWidth * info.height) / info.width });
  };

  const contentOk = kind === "text" ? !!text.trim() : !!image;
  const ok = validCommon(c) && contentOk && opacity >= 1 && opacity <= 100 && imageWidth > 0;
  const submit = () => {
    const content: WatermarkSpec["content"] =
      kind === "text" ? { kind: "text", text, fontSize: c.fontSize, color: c.color } : { ...image!, width: imageWidth, height: (imageWidth * image!.height) / image!.width };
    const spec: WatermarkSpec = { content, opacity: opacity / 100, angle, align, margin: mmToPt(c.marginMm), range: c.range.trim() };
    apply("watermark", spec, "透かしを付けました");
  };

  return (
    <Modal title="透かし" onClose={close} footer={<Footer exists={!!cur} onRemove={() => apply("watermark", undefined, "透かしを外しました")} onOk={submit} okDisabled={!ok} />}>
      <fieldset>
        <legend>内容</legend>
        <label>
          <input type="radio" checked={kind === "text"} onChange={() => setKind("text")} /> 文字
        </label>{" "}
        <label>
          <input type="radio" data-testid="wm-kind-image" checked={kind === "image"} onChange={() => setKind("image")} /> 画像
        </label>
        {kind === "text" ? (
          <label className="field">
            文字
            <input data-testid="wm-text" value={text} onChange={(e) => setText(e.target.value)} />
          </label>
        ) : (
          <div className="field-row">
            <button type="button" onClick={pickImage} data-testid="wm-pick-image">
              {image ? "画像を変える…" : "画像を選ぶ…"}
            </button>
            <label className="field">
              幅（mm）
              <input type="number" min={5} max={1000} value={Math.round(ptToMm(imageWidth))} onChange={(e) => setImageWidth(mmToPt(Number(e.target.value)))} />
            </label>
          </div>
        )}
      </fieldset>
      <fieldset>
        <legend>見え方</legend>
        <div className="field-row">
          <label className="field">
            不透明度（%）
            <input data-testid="wm-opacity" type="number" min={1} max={100} value={opacity} onChange={(e) => setOpacity(Number(e.target.value))} />
          </label>
          <label className="field">
            角度（度）
            <input data-testid="wm-angle" type="number" min={-180} max={180} value={angle} onChange={(e) => setAngle(Number(e.target.value))} />
          </label>
        </div>
        <div className="align-row">
          <span>配置</span>
          <AlignGrid value={align} onChange={setAlign} />
        </div>
      </fieldset>
      <CommonFields v={c} set={(p) => setC({ ...c, ...p })} showFont={kind === "text"} />
    </Modal>
  );
}

const BG_COLORS = ["#fff8e1", "#e3f2fd", "#e8f5e9", "#fce4ec", "#f5f5f5", "#fffde7"];

export function BackgroundDialog() {
  const cur = getDoc().decorations?.background;
  const curImage = cur?.content.kind === "image" ? cur.content : undefined;
  const [kind, setKind] = useState<"color" | "image">(cur?.content.kind ?? "color");
  const [color, setColor] = useState(cur?.content.kind === "color" ? cur.content.color : BG_COLORS[0]);
  const [image, setImage] = useState(curImage);
  const [fit, setFit] = useState<"stretch" | "fit" | "cover">(curImage?.fit ?? "cover");
  const [opacity, setOpacity] = useState(Math.round((cur?.opacity ?? 1) * 100));
  const [range, setRange] = useState(cur?.range ?? "");
  const err = rangeError(range);

  const pickImage = async () => {
    const info = await loadImageResource();
    if (info) setImage({ kind: "image", imageId: info.id, width: info.width, height: info.height, fit });
  };
  const ok = !err && opacity >= 1 && opacity <= 100 && (kind === "color" ? /^#[0-9a-f]{6}$/i.test(color) : !!image);
  const submit = () => {
    const content: BackgroundSpec["content"] = kind === "color" ? { kind: "color", color } : { ...image!, fit };
    apply("background", { content, opacity: opacity / 100, range: range.trim() }, "背景を付けました");
  };

  return (
    <Modal title="背景" onClose={close} footer={<Footer exists={!!cur} onRemove={() => apply("background", undefined, "背景を外しました")} onOk={submit} okDisabled={!ok} />}>
      <p className="hint">ページの内容の下に色や画像を敷きます。スキャンした PDF など、ページ全体が白で塗られているものでは隠れて見えません。</p>
      <fieldset>
        <legend>内容</legend>
        <label>
          <input type="radio" checked={kind === "color"} onChange={() => setKind("color")} data-testid="bg-kind-color" /> 色
        </label>{" "}
        <label>
          <input type="radio" checked={kind === "image"} onChange={() => setKind("image")} data-testid="bg-kind-image" /> 画像
        </label>
        {kind === "color" ? (
          <div className="field-row bg-colors">
            {BG_COLORS.map((c) => (
              <button key={c} type="button" className={`swatch ${c === color ? "is-on" : ""}`} style={{ background: c }} onClick={() => setColor(c)} aria-label={c} aria-pressed={c === color} />
            ))}
            <label className="field">
              色
              <input type="color" value={color} onChange={(e) => setColor(e.target.value)} data-testid="bg-color" />
            </label>
          </div>
        ) : (
          <div className="field-row">
            <button type="button" onClick={pickImage} data-testid="bg-pick-image">
              {image ? "画像を変える…" : "画像を選ぶ…"}
            </button>
            <label className="field">
              合わせ方
              <select value={fit} onChange={(e) => setFit(e.target.value as typeof fit)} data-testid="bg-fit">
                <option value="cover">全体を覆う（はみ出す分は切れる）</option>
                <option value="fit">全体が入るように</option>
                <option value="stretch">引き伸ばす</option>
              </select>
            </label>
          </div>
        )}
      </fieldset>
      <div className="field-row">
        <label className="field">
          不透明度（%）
          <input type="number" min={1} max={100} value={opacity} onChange={(e) => setOpacity(Number(e.target.value))} data-testid="bg-opacity" />
        </label>
        <label className="field">
          付けるページ
          <input value={range} placeholder="空欄なら全ページ（例: 2-）" onChange={(e) => setRange(e.target.value)} aria-invalid={!!err} data-testid="bg-range" />
        </label>
      </div>
      {err && <p className="error-text small">{err}</p>}
    </Modal>
  );
}
