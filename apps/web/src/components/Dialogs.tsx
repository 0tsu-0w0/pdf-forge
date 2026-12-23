import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  mmToPt,
  orient,
  PAPER_SIZES,
  pageGeometry,
  ptToMm,
  type Align,
  type FitMode,
  type PaperName,
  type Size,
} from "@pdf-forge/core";
import { insertBlank, neighborSize, resizeEachOriented, resizeTargets } from "../state/actions";
import { getDoc, useEditor, type ImageLayout } from "../state/store";
import { AlignGrid, BackgroundDialog, HeaderFooterDialog, PageNumberDialog, WatermarkDialog } from "./DecorationDialogs";
import { BlankPagesDialog } from "./BlankPagesDialog";
import { StampDialog } from "./StampDialog";
import { SignatureDialog } from "./SignatureDialog";
import { CropDialog } from "./CropDialog";
import { DocPropsDialog } from "./DocPropsDialog";
import { CompressDialog, ExportImagesDialog, SplitDialog } from "./ExportDialogs";
import { FilesDialog } from "./FilesDialog";
import { OcrDialog, RedactSearchDialog, SanitizeDialog } from "./ProtectDialogs";
import { CertSignDialog, VerifySignaturesDialog } from "./SignatureDialogs";
import { TargetFieldset, useTargetPages } from "./TargetPages";
import { PageFrame } from "./PageFrame";

export function Modal({ title, children, onClose, footer, wide }: { title: string; children: ReactNode; onClose: () => void; footer: ReactNode; wide?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    const first = ref.current?.querySelector<HTMLElement>("input, select, button");
    first?.focus();
    return () => prev?.focus?.();
  }, []);
  return (
    <div className="modal-backdrop" onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
      <div
        ref={ref}
        className={`modal ${wide ? "modal-wide" : ""}`}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === "Escape") onClose();
        }}
      >
        <h2 className="modal-title">{title}</h2>
        <div className="modal-body">{children}</div>
        <div className="modal-footer">{footer}</div>
      </div>
    </div>
  );
}

const close = () => useEditor.setState({ dialog: null });

export function Dialogs() {
  const dialog = useEditor((s) => s.dialog);
  if (!dialog) return null;
  switch (dialog.kind) {
    case "resize":
      return <ResizeDialog />;
    case "blank":
      return <BlankDialog />;
    case "pageNumbers":
      return <PageNumberDialog />;
    case "headerFooter":
      return <HeaderFooterDialog />;
    case "watermark":
      return <WatermarkDialog />;
    case "background":
      return <BackgroundDialog />;
    case "blankPages":
      return <BlankPagesDialog />;
    case "stamp":
      return <StampDialog />;
    case "exportImages":
      return <ExportImagesDialog />;
    case "compress":
      return <CompressDialog />;
    case "split":
      return <SplitDialog />;
    case "crop":
      return <CropDialog />;
    case "signature":
      return <SignatureDialog />;
    case "redactSearch":
      return <RedactSearchDialog />;
    case "sanitize":
      return <SanitizeDialog />;
    case "ocr":
      return <OcrDialog />;
    case "certSign":
      return <CertSignDialog />;
    case "verifySignatures":
      return <VerifySignaturesDialog />;
    case "docProps":
      return <DocPropsDialog onClose={close} />;
    case "files":
      return <FilesDialog req={dialog} resolve={dialog.resolve} />;
    case "password":
      return <PasswordDialog fileName={dialog.fileName} retry={dialog.retry} resolve={dialog.resolve} />;
    case "imageLayout":
      return <ImageLayoutDialog count={dialog.count} resolve={dialog.resolve} />;
    case "confirm":
      return (
        <Modal
          title={dialog.title}
          onClose={() => dialog.resolve(false)}
          footer={
            <>
              <button onClick={() => dialog.resolve(false)}>キャンセル</button>
              <button className="primary danger" onClick={() => dialog.resolve(true)}>
                {dialog.okLabel}
              </button>
            </>
          }
        >
          <p>{dialog.message}</p>
        </Modal>
      );
  }
}

function PasswordDialog({ fileName, retry, resolve }: { fileName: string; retry: boolean; resolve: (pw: string | null) => void }) {
  const [pw, setPw] = useState("");
  return (
    <Modal
      title="パスワードが必要です"
      onClose={() => resolve(null)}
      footer={
        <>
          <button onClick={() => resolve(null)}>キャンセル</button>
          <button className="primary" onClick={() => resolve(pw)} disabled={!pw}>
            開く
          </button>
        </>
      }
    >
      <p>
        「{fileName}」はパスワードで保護されています。
        {retry && <strong className="error-text">パスワードが違います。</strong>}
      </p>
      <label className="field">
        パスワード
        <input type="password" value={pw} onChange={(e) => setPw(e.target.value)} onKeyDown={(e) => e.key === "Enter" && pw && resolve(pw)} autoComplete="off" />
      </label>
    </Modal>
  );
}

/** 前回選んだ用紙（同じ画面を開いている間は覚えておく） */
let lastImageLayout: ImageLayout = { paper: "A4", orientation: "auto", marginMm: 0 };

/** 画像から PDF を作るときの用紙サイズ・向き・余白（C-01） */
function ImageLayoutDialog({ count, resolve }: { count: number; resolve: (layout: ImageLayout | null) => void }) {
  const [layout, setLayout] = useState<ImageLayout>(lastImageLayout);
  const set = (patch: Partial<ImageLayout>) => setLayout((l) => ({ ...l, ...patch }));
  const marginOk = Number.isFinite(layout.marginMm) && layout.marginMm >= 0 && layout.marginMm <= 50;
  const ok = () => {
    if (!marginOk) return;
    lastImageLayout = layout;
    resolve(layout);
  };
  return (
    <Modal
      title="画像から PDF を作成"
      onClose={() => resolve(null)}
      footer={
        <>
          <button onClick={() => resolve(null)}>キャンセル</button>
          <button className="primary" onClick={ok} disabled={!marginOk} data-testid="imglayout-ok">
            作成
          </button>
        </>
      }
    >
      <p className="hint">{count}枚の画像を、1枚1ページの PDF にします。画像は縦横比を保って、余白の内側の中央に収めます。</p>
      <label className="field">
        用紙サイズ
        <select value={layout.paper} onChange={(e) => set({ paper: e.target.value as ImageLayout["paper"] })} data-testid="imglayout-paper">
          <option value="image">画像と同じ大きさ</option>
          {PAPERS.map((p) => (
            <option key={p} value={p}>
              {p}
            </option>
          ))}
        </select>
      </label>
      {layout.paper !== "image" && (
        <div className="field-row" role="radiogroup" aria-label="向き">
          {(
            [
              ["auto", "画像に合わせる"],
              ["portrait", "縦"],
              ["landscape", "横"],
            ] as const
          ).map(([v, label]) => (
            <label key={v}>
              <input type="radio" checked={layout.orientation === v} onChange={() => set({ orientation: v })} data-testid={`imglayout-${v}`} /> {label}
            </label>
          ))}
        </div>
      )}
      <label className="field">
        余白（mm、上下左右）
        <input
          type="number"
          min={0}
          max={50}
          step={1}
          value={Number.isFinite(layout.marginMm) ? layout.marginMm : ""}
          onChange={(e) => set({ marginMm: e.target.value === "" ? NaN : Number(e.target.value) })}
          onKeyDown={(e) => e.key === "Enter" && ok()}
          data-testid="imglayout-margin"
        />
      </label>
      {!marginOk && <p className="error-text">余白は 0〜50 mm で入れてください。</p>}
    </Modal>
  );
}

type PaperChoice = PaperName | "custom";
type CustomUnit = "mm" | "inch" | "pt";
const UNIT_SPECS: Record<CustomUnit, { label: string; min: number; max: number; step: number; decimals: number }> = {
  mm: { label: "mm", min: 10, max: 5000, step: 1, decimals: 1 },
  inch: { label: "インチ", min: 0.5, max: 200, step: 0.01, decimals: 2 },
  pt: { label: "pt", min: 30, max: 14400, step: 1, decimals: 1 },
};
function unitToPt(v: number, unit: CustomUnit): number {
  return unit === "mm" ? mmToPt(v) : unit === "inch" ? v * 72 : v;
}
function ptToUnit(pt: number, unit: CustomUnit): number {
  const v = unit === "mm" ? ptToMm(pt) : unit === "inch" ? pt / 72 : pt;
  const f = 10 ** UNIT_SPECS[unit].decimals;
  return Math.round(v * f) / f;
}
const PAPERS = Object.keys(PAPER_SIZES) as PaperName[];

function BlankDialog() {
  const near = useMemo(neighborSize, []);
  const [choice, setChoice] = useState<"near" | PaperName>("near");
  const [orientation, setOrientation] = useState<"portrait" | "landscape">("portrait");
  const size: Size = choice === "near" ? near : orient(PAPER_SIZES[choice], orientation);
  return (
    <Modal
      title="空白ページを挿入"
      onClose={close}
      footer={
        <>
          <button onClick={close}>キャンセル</button>
          <button
            className="primary"
            onClick={() => {
              insertBlank(size);
              close();
            }}
          >
            挿入
          </button>
        </>
      }
    >
      <p className="hint">選択中のページの後ろに入ります。</p>
      <label className="field">
        用紙サイズ
        <select value={choice} onChange={(e) => setChoice(e.target.value as typeof choice)}>
          <option value="near">前のページと同じ（{Math.round(ptToMm(near.width))}×{Math.round(ptToMm(near.height))} mm）</option>
          {PAPERS.map((p) => (
            <option key={p} value={p}>
              {p}
            </option>
          ))}
        </select>
      </label>
      {choice !== "near" && (
        <div className="field-row" role="radiogroup" aria-label="向き">
          <label>
            <input type="radio" checked={orientation === "portrait"} onChange={() => setOrientation("portrait")} /> 縦
          </label>
          <label>
            <input type="radio" checked={orientation === "landscape"} onChange={() => setOrientation("landscape")} /> 横
          </label>
        </div>
      )}
    </Modal>
  );
}

function ResizeDialog() {
  const t = useTargetPages();
  const [paper, setPaper] = useState<PaperChoice>("A4");
  const [customW, setCustomW] = useState(210);
  const [customH, setCustomH] = useState(297);
  const [customUnit, setCustomUnit] = useState<CustomUnit>("mm");
  const [orientation, setOrientation] = useState<"auto" | "portrait" | "landscape">("auto");
  const [mode, setMode] = useState<FitMode>("fit");
  const [margin, setMargin] = useState({ top: 0, right: 0, bottom: 0, left: 0 });
  const [align, setAlign] = useState<Align>({ x: 0.5, y: 0.5 });

  const { indices, ids, error: rangeError } = t;
  const pages = getDoc().pages;
  const base: Size =
    paper === "custom" ? { width: unitToPt(customW, customUnit), height: unitToPt(customH, customUnit) } : PAPER_SIZES[paper];
  const unitSpec = UNIT_SPECS[customUnit];
  const changeUnit = (next: CustomUnit) => {
    const w = ptToUnit(unitToPt(customW, customUnit), next);
    const h = ptToUnit(unitToPt(customH, customUnit), next);
    setCustomW(w);
    setCustomH(h);
    setCustomUnit(next);
  };
  const margins = { top: mmToPt(margin.top), right: mmToPt(margin.right), bottom: mmToPt(margin.bottom), left: mmToPt(margin.left) };

  const previewPage = pages[indices[0]];
  const previewSize = previewPage
    ? orientation === "auto"
      ? orient(base, pageGeometry({ ...previewPage, resize: null }).size.width > pageGeometry({ ...previewPage, resize: null }).size.height ? "landscape" : "portrait")
      : orient(base, orientation)
    : base;
  const spec = { mode, margins, align };
  const preview = previewPage && { ...previewPage, resize: { ...previewSize, ...spec } };
  const pk = preview ? 180 / Math.max(previewSize.width, previewSize.height) : 1;

  const apply = () => {
    if (!ids.length) return;
    if (orientation === "auto") resizeEachOriented(ids, base, spec);
    else resizeTargets(ids, { ...orient(base, orientation), ...spec });
    close();
  };

  return (
    <Modal
      wide
      title="ページサイズの変更"
      onClose={close}
      footer={
        <>
          <button
            onClick={() => {
              resizeTargets(ids, null);
              close();
            }}
            disabled={!ids.length}
            title="対象ページのサイズ変更を取り消して元のサイズに戻します"
          >
            元のサイズに戻す
          </button>
          <span className="spacer" />
          <button onClick={close}>キャンセル</button>
          <button className="primary" onClick={apply} disabled={!ids.length || !!rangeError}>
            {ids.length}ページに適用
          </button>
        </>
      }
    >
      <div className="resize-layout">
        <div className="resize-form">
          <TargetFieldset t={t} />

          <fieldset>
            <legend>用紙</legend>
            <label className="field">
              サイズ
              <select value={paper} onChange={(e) => setPaper(e.target.value as PaperChoice)}>
                {PAPERS.map((p) => (
                  <option key={p} value={p}>
                    {p}（{Math.round(ptToMm(PAPER_SIZES[p].width))}×{Math.round(ptToMm(PAPER_SIZES[p].height))} mm）
                  </option>
                ))}
                <option value="custom">カスタム</option>
              </select>
            </label>
            {paper === "custom" && (
              <div className="field-row">
                <label className="field">
                  幅（{unitSpec.label}）
                  <input type="number" min={unitSpec.min} max={unitSpec.max} step={unitSpec.step} value={customW} onChange={(e) => setCustomW(Number(e.target.value))} />
                </label>
                <label className="field">
                  高さ（{unitSpec.label}）
                  <input type="number" min={unitSpec.min} max={unitSpec.max} step={unitSpec.step} value={customH} onChange={(e) => setCustomH(Number(e.target.value))} />
                </label>
                <label className="field">
                  単位
                  <select aria-label="単位" value={customUnit} onChange={(e) => changeUnit(e.target.value as CustomUnit)}>
                    <option value="mm">mm</option>
                    <option value="inch">インチ</option>
                    <option value="pt">pt</option>
                  </select>
                </label>
              </div>
            )}
            <div className="field-row" role="radiogroup" aria-label="向き">
              <label>
                <input type="radio" checked={orientation === "auto"} onChange={() => setOrientation("auto")} /> 元のページに合わせる
              </label>
              <label>
                <input type="radio" checked={orientation === "portrait"} onChange={() => setOrientation("portrait")} /> 縦
              </label>
              <label>
                <input type="radio" checked={orientation === "landscape"} onChange={() => setOrientation("landscape")} /> 横
              </label>
            </div>
          </fieldset>

          <fieldset>
            <legend>中身の扱い</legend>
            <label>
              <input type="radio" checked={mode === "fit"} onChange={() => setMode("fit")} /> 縦横比を保って収める
            </label>
            <label>
              <input type="radio" checked={mode === "stretch"} onChange={() => setMode("stretch")} /> 用紙いっぱいに引き伸ばす
            </label>
            <label>
              <input type="radio" checked={mode === "none"} onChange={() => setMode("none")} /> 拡大縮小しない（はみ出した部分は切れる）
            </label>
            <div className="align-row">
              <span className={mode === "stretch" ? "muted" : undefined}>配置</span>
              <AlignGrid value={align} onChange={setAlign} disabled={mode === "stretch"} />
            </div>
          </fieldset>

          <fieldset>
            <legend>余白（mm）</legend>
            <div className="field-row margins">
              {(["top", "bottom", "left", "right"] as const).map((side) => (
                <label key={side} className="field">
                  {{ top: "上", bottom: "下", left: "左", right: "右" }[side]}
                  <input
                    type="number"
                    min={0}
                    max={200}
                    value={margin[side]}
                    onChange={(e) => setMargin({ ...margin, [side]: Math.max(0, Number(e.target.value)) })}
                  />
                </label>
              ))}
            </div>
          </fieldset>
        </div>

        <div className="resize-preview" aria-label="プレビュー">
          {preview ? (
            <>
              <div className="resize-preview-box">
                <PageFrame page={preview} pxPerPt={pk} className="with-margin-guide" />
              </div>
              <p className="hint">
                {Math.round(ptToMm(previewSize.width))}×{Math.round(ptToMm(previewSize.height))} mm（{indices[0] + 1}ページ目）
              </p>
            </>
          ) : (
            <p className="hint">対象のページがありません</p>
          )}
        </div>
      </div>
    </Modal>
  );
}
