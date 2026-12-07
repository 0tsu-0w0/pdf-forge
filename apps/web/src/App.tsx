import { useEffect, useRef, useState } from "react";
import * as Comlink from "comlink";
import type { Thumb, WorkerApi } from "./worker";

const worker = Comlink.wrap<WorkerApi>(new Worker(new URL("./worker.ts", import.meta.url), { type: "module" }));

function ThumbCanvas({ thumb }: { thumb: Thumb }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    ref.current?.getContext("2d")?.drawImage(thumb.bitmap, 0, 0);
  }, [thumb]);
  return <canvas ref={ref} width={thumb.width} height={thumb.height} style={{ border: "1px solid #ccc", display: "block" }} />;
}

export function App() {
  const [status, setStatus] = useState("PDFium を読み込み中…");
  const [thumbs, setThumbs] = useState<Thumb[]>([]);
  const [log, setLog] = useState<string[]>([]);

  const note = (s: string) => setLog((l) => [...l, s]);

  useEffect(() => {
    worker.init().then((ms) => {
      setStatus("準備完了");
      note(`PDFium 初期化 ${Math.round(ms)}ms`);
    });
  }, []);

  async function refresh(label: string, t0: number) {
    const t = await worker.thumbnails(0.2);
    setThumbs(t);
    note(`${label}: ${t.length}ページ / ${Math.round(performance.now() - t0)}ms`);
    setStatus(`${t.length}ページ`);
  }

  async function onFiles(files: FileList | null) {
    if (!files?.length) return;
    const t0 = performance.now();
    const buffers = await Promise.all([...files].map((f) => f.arrayBuffer()));
    await worker.append(Comlink.transfer(buffers, buffers));
    await refresh(`読み込み・結合＋サムネイル（${files.length}ファイル）`, t0);
  }

  async function run(label: string, fn: () => Promise<unknown>) {
    const t0 = performance.now();
    await fn();
    await refresh(label, t0);
  }

  async function download() {
    const t0 = performance.now();
    const bytes = await worker.save();
    note(`保存 ${(bytes.byteLength / 1024).toFixed(0)}KB / ${Math.round(performance.now() - t0)}ms`);
    const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: "application/pdf" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = "pdf-forge-output.pdf";
    a.click();
    URL.revokeObjectURL(url);
  }

  return (
    <main style={{ fontFamily: "system-ui, sans-serif", padding: 16 }}>
      <h1 style={{ fontSize: 20 }}>pdf-forge 技術検証</h1>
      <p data-testid="status">{status}</p>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 12 }}>
        <input data-testid="file" type="file" accept="application/pdf" multiple onChange={(e) => onFiles(e.target.files)} />
        <button disabled={!thumbs.length} onClick={() => run("先頭ページを削除", () => worker.deletePage(0))}>
          先頭ページを削除
        </button>
        <button disabled={!thumbs.length} onClick={() => run("全ページを A4 に変更", () => worker.resizeAllToA4())}>
          全ページを A4 に
        </button>
        <button disabled={!thumbs.length} onClick={download}>
          保存
        </button>
        <button onClick={() => worker.reset().then(() => (setThumbs([]), setStatus("準備完了")))}>クリア</button>
      </div>
      <ul data-testid="log" style={{ fontSize: 13, color: "#444" }}>
        {log.map((l, i) => (
          <li key={i}>{l}</li>
        ))}
      </ul>
      <div data-testid="thumbs" style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
        {thumbs.map((t) => (
          <figure key={`${t.index}-${t.width}x${t.height}`} style={{ margin: 0, textAlign: "center", fontSize: 11 }}>
            <ThumbCanvas thumb={t} />
            {t.index + 1}
          </figure>
        ))}
      </div>
    </main>
  );
}
