import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";

/**
 * OCR（tesseract.js）の Worker・本体・学習データを ocr/ に決まった名前で置く。
 * tesseract.js は学習データを「フォルダ/言語.traineddata.gz」で読むので、ハッシュ付きの名前にはできない。
 * CDN からは読まない（すべて手元で動かすため）。
 */
const OCR_FILES: Record<string, string> = {
  "worker.min.js": "tesseract.js/dist/worker.min.js",
  "tesseract-core-simd-lstm.wasm.js": "tesseract.js-core/tesseract-core-simd-lstm.wasm.js",
  "tesseract-core-lstm.wasm.js": "tesseract.js-core/tesseract-core-lstm.wasm.js",
  "jpn.traineddata.gz": "@tesseract.js-data/jpn/4.0.0_best_int/jpn.traineddata.gz",
  "eng.traineddata.gz": "@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz",
};
const ocrFile = (name: string) => readFileSync(fileURLToPath(new URL(`./node_modules/${OCR_FILES[name]}`, import.meta.url)));

function ocrAssets(): Plugin {
  return {
    name: "ocr-assets",
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const m = /\/ocr\/([^/?]+)/.exec(req.url ?? "");
        if (!m || !OCR_FILES[m[1]]) return next();
        res.setHeader("Content-Type", m[1].endsWith(".js") ? "text/javascript" : "application/octet-stream");
        res.end(ocrFile(m[1]));
      });
    },
    generateBundle() {
      for (const name of Object.keys(OCR_FILES)) this.emitFile({ type: "asset", fileName: `ocr/${name}`, source: ocrFile(name) });
    },
  };
}

export default defineConfig({
  plugins: [react(), ocrAssets()],
  // Tauri から読み込むため相対パスで出力する
  base: "./",
  worker: { format: "es" },
  server: { port: 5173, strictPort: true },
  build: { target: "es2022" },
});
