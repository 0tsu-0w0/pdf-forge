/**
 * OCR（tesseract.js）。Worker・本体・学習データはアプリに同梱したもの（ocr/）を使い、ネットには取りに行かない。
 * 画像はページを描いた PNG。結果は行ごとの文字と範囲（画像の画素、左上原点）。
 */
import { createWorker, type Worker } from "tesseract.js";

export type OcrLanguage = "jpn+eng" | "eng";

export interface OcrLine {
  text: string;
  /** 画像の画素（左上原点） */
  bbox: { x0: number; y0: number; x1: number; y1: number };
}

const CJK = "\\u3000-\\u30ff\\u3400-\\u9fff\\uf900-\\ufaff\\uff00-\\uffef";
// 日本語の文字どうし、日本語と数字のあいだの空白（OCR が入れるもの）
const CJK_GAP = new RegExp(`(?<=[${CJK}])\\s+(?=[${CJK}0-9])|(?<=[0-9])\\s+(?=[${CJK}])`, "g");

/** 日本語の文字のあいだ・日本語と数字のあいだに入る空白を詰める */
export function tidyOcrText(text: string): string {
  return text.replace(/\s+/g, " ").trim().replace(CJK_GAP, "");
}

let current: { lang: OcrLanguage; worker: Promise<Worker> } | null = null;

const base = () => new URL("ocr/", document.baseURI).href;

function simdSupported(): boolean {
  // SIMD 命令を含む最小の Wasm モジュール
  return WebAssembly.validate(
    new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 10, 1, 8, 0, 65, 0, 253, 15, 253, 98, 11]),
  );
}

function getWorker(lang: OcrLanguage): Promise<Worker> {
  if (current?.lang === lang) return current.worker;
  void current?.worker.then((w) => w.terminate()).catch(() => {});
  const worker = createWorker(lang.split("+"), 1, {
    workerPath: `${base()}worker.min.js`,
    corePath: `${base()}${simdSupported() ? "tesseract-core-simd-lstm.wasm.js" : "tesseract-core-lstm.wasm.js"}`,
    langPath: base().replace(/\/$/, ""),
    gzip: true,
    cacheMethod: "none",
    workerBlobURL: false,
    logger: (m) => {
      if (m.status === "recognizing text") onProgressRef.fn?.(m.progress);
    },
  });
  current = { lang, worker };
  worker.catch(() => {
    if (current?.worker === worker) current = null;
  });
  return worker;
}

/** 進み具合の知らせ先（Worker は使い回すので、そのときの呼び出し元に知らせる） */
const onProgressRef: { fn?: (p: number) => void } = {};

/** 画像（PNG）から文字を読み取る */
export async function recognize(png: Uint8Array, lang: OcrLanguage, onProgress?: (p: number) => void): Promise<OcrLine[]> {
  const worker = await getWorker(lang);
  onProgressRef.fn = onProgress;
  try {
    const { data } = await worker.recognize(new Blob([png as BlobPart], { type: "image/png" }), {}, { blocks: true, text: false });
    const lines: OcrLine[] = [];
    for (const b of data.blocks ?? [])
      for (const p of b.paragraphs)
        for (const l of p.lines) {
          const text = tidyOcrText(l.text);
          if (text && l.confidence >= 20) lines.push({ text, bbox: l.bbox });
        }
    return lines;
  } finally {
    onProgressRef.fn = undefined;
  }
}

/** 使い終わったら Worker を止める（メモリを返す） */
export function releaseOcr() {
  const c = current;
  current = null;
  void c?.worker.then((w) => w.terminate()).catch(() => {});
}
