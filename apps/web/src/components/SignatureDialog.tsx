/**
 * 署名（画像）：手書き・文字入力・画像から作ってページに置く。作った署名はブラウザ内に保存して再利用できる。
 */
import { useEffect, useRef, useState } from "react";
import { dataUrlToBytes, deleteSignature, loadSignatures, saveSignature, trimCanvas, type SavedSignature } from "../lib/signatures";
import { placeSignature } from "../state/actions";
import { useEditor } from "../state/store";
import { platform } from "../platform";
import { Modal } from "./Dialogs";

type Mode = "draw" | "type" | "image";
const W = 480;
const H = 160;
const FONTS = [
  { label: "明朝", css: "'Yu Mincho', 'Hiragino Mincho ProN', 'Noto Serif JP', serif" },
  { label: "ゴシック", css: "'Noto Sans JP', sans-serif" },
  { label: "筆記体", css: "'Segoe Script', 'Brush Script MT', cursive" },
];

export function SignatureDialog() {
  const close = () => useEditor.setState({ dialog: null });
  const [saved, setSaved] = useState<SavedSignature[]>(loadSignatures);
  const [mode, setMode] = useState<Mode>(saved.length ? "draw" : "draw");
  const [text, setText] = useState("");
  const [font, setFont] = useState(0);
  const [keep, setKeep] = useState(true);
  const [whiteToClear, setWhiteToClear] = useState(true);
  const [image, setImage] = useState<HTMLImageElement | null>(null);
  const [drawn, setDrawn] = useState(false);
  const [color, setColor] = useState("#1a1a1a");
  const canvas = useRef<HTMLCanvasElement>(null);
  const dpr = window.devicePixelRatio || 1;

  const ctx = () => canvas.current?.getContext("2d") ?? null;
  const clear = () => {
    const c = ctx();
    if (c && canvas.current) c.clearRect(0, 0, canvas.current.width, canvas.current.height);
    setDrawn(false);
  };

  // 入力・画像のときは、その内容を下書きの canvas に描く
  useEffect(() => {
    const c = ctx();
    const el = canvas.current;
    if (!c || !el) return;
    if (mode === "draw") return;
    c.clearRect(0, 0, el.width, el.height);
    if (mode === "type" && text.trim()) {
      c.fillStyle = color;
      c.textBaseline = "middle";
      let size = 64 * dpr;
      c.font = `${size}px ${FONTS[font].css}`;
      while (c.measureText(text).width > el.width - 24 * dpr && size > 12) {
        size -= 2;
        c.font = `${size}px ${FONTS[font].css}`;
      }
      c.fillText(text, 12 * dpr, el.height / 2);
    }
    if (mode === "image" && image) {
      const s = Math.min(el.width / image.width, el.height / image.height);
      const w = image.width * s;
      const h = image.height * s;
      c.drawImage(image, (el.width - w) / 2, (el.height - h) / 2, w, h);
      if (whiteToClear) {
        const d = c.getImageData(0, 0, el.width, el.height);
        for (let i = 0; i < d.data.length; i += 4) {
          if (d.data[i] > 225 && d.data[i + 1] > 225 && d.data[i + 2] > 225) d.data[i + 3] = 0;
        }
        c.putImageData(d, 0, 0);
      }
    }
    // canvas への描画だけで、依存は表示内容
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, text, font, image, whiteToClear, color]);

  const onPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (mode !== "draw") return;
    const c = ctx();
    const el = e.currentTarget;
    if (!c) return;
    el.setPointerCapture(e.pointerId);
    const box = el.getBoundingClientRect();
    const at = (ev: { clientX: number; clientY: number }) => [((ev.clientX - box.left) / box.width) * el.width, ((ev.clientY - box.top) / box.height) * el.height] as const;
    let [px, py] = at(e);
    c.strokeStyle = color;
    c.lineCap = "round";
    c.lineJoin = "round";
    const widthFor = (ev: PointerEvent | React.PointerEvent) => (ev.pressure && ev.pointerType === "pen" ? 1.5 + ev.pressure * 3 : 2.8) * dpr;
    c.lineWidth = widthFor(e);
    c.beginPath();
    c.arc(px, py, c.lineWidth / 2, 0, Math.PI * 2);
    c.fillStyle = color;
    c.fill();
    const move = (ev: PointerEvent) => {
      const [x, y] = at(ev);
      c.lineWidth = widthFor(ev);
      c.beginPath();
      c.moveTo(px, py);
      c.quadraticCurveTo(px, py, (px + x) / 2, (py + y) / 2);
      c.lineTo(x, y);
      c.stroke();
      [px, py] = [x, y];
    };
    const up = () => {
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
      setDrawn(true);
    };
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
  };

  const pickImage = async () => {
    const files = await platform.pickImages();
    if (!files.length) return;
    const url = URL.createObjectURL(new Blob([files[0].bytes as BlobPart], { type: files[0].mime }));
    const img = new Image();
    img.onload = () => {
      setImage(img);
      URL.revokeObjectURL(url);
    };
    img.src = url;
  };

  const ready = mode === "draw" ? drawn : mode === "type" ? !!text.trim() : !!image;

  const place = async (dataUrl: string) => {
    close();
    await placeSignature(dataUrlToBytes(dataUrl));
  };

  const placeNew = async () => {
    if (!canvas.current) return;
    const url = trimCanvas(canvas.current);
    if (!url) return;
    if (keep) saveSignature(url);
    await place(url);
  };

  return (
    <Modal
      title="署名"
      onClose={close}
      wide
      footer={
        <>
          <label className="check sig-keep">
            <input type="checkbox" checked={keep} onChange={(e) => setKeep(e.target.checked)} data-testid="sig-keep" />
            この署名を保存して次回も使う
          </label>
          <button onClick={close}>キャンセル</button>
          <button className="primary" disabled={!ready} onClick={placeNew} data-testid="sig-place">
            ページに置く
          </button>
        </>
      }
    >
      {saved.length > 0 && (
        <section className="sig-saved">
          <h4>保存した署名（クリックで置く）</h4>
          <ul>
            {saved.map((s) => (
              <li key={s.id}>
                <button className="sig-thumb" onClick={() => place(s.dataUrl)} title="この署名を置く" data-testid="sig-saved">
                  <img src={s.dataUrl} alt="保存した署名" />
                </button>
                <button
                  className="sig-delete"
                  onClick={() => {
                    deleteSignature(s.id);
                    setSaved(loadSignatures());
                  }}
                  aria-label="この署名を削除"
                  title="削除"
                >
                  ×
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
      <div className="sig-tabs" role="tablist">
        {(
          [
            ["draw", "手書き"],
            ["type", "文字で入力"],
            ["image", "画像から"],
          ] as const
        ).map(([m, label]) => (
          <button
            key={m}
            role="tab"
            aria-selected={mode === m}
            onClick={() => {
              setMode(m);
              clear();
            }}
            data-testid={`sig-mode-${m}`}
          >
            {label}
          </button>
        ))}
      </div>
      {mode === "type" && (
        <div className="sig-row">
          <input value={text} onChange={(e) => setText(e.target.value)} placeholder="氏名を入力" aria-label="署名の文字" data-testid="sig-text" />
          <select value={font} onChange={(e) => setFont(Number(e.target.value))} aria-label="書体">
            {FONTS.map((f, i) => (
              <option key={f.label} value={i}>
                {f.label}
              </option>
            ))}
          </select>
        </div>
      )}
      {mode === "image" && (
        <div className="sig-row">
          <button onClick={pickImage}>画像を選ぶ…</button>
          <label className="check">
            <input type="checkbox" checked={whiteToClear} onChange={(e) => setWhiteToClear(e.target.checked)} />
            白い背景を透明にする
          </label>
        </div>
      )}
      <canvas
        ref={canvas}
        className={`sig-canvas ${mode === "draw" ? "is-draw" : ""}`}
        width={W * dpr}
        height={H * dpr}
        style={{ width: W, height: H }}
        onPointerDown={onPointerDown}
        data-testid="sig-canvas"
      />
      <div className="sig-row">
        <label className="check">
          色
          <input type="color" value={color} onChange={(e) => setColor(e.target.value)} aria-label="署名の色" />
        </label>
        {mode === "draw" && (
          <>
            <span className="hint">枠の中にマウス・ペン・指で書いてください</span>
            <button onClick={clear} disabled={!drawn}>
              消す
            </button>
          </>
        )}
      </div>
      <p className="hint">署名はこのブラウザ（アプリ）の中だけに保存され、外部には送られません。置いたあとはドラッグで動かし、右下の角で大きさを変えられます。</p>
    </Modal>
  );
}
