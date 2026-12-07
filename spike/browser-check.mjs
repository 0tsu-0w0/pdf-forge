/**
 * ブラウザ（Chromium = Windows の WebView2 と同系統）で Web 版の技術検証画面を動かす。
 * 実行: pnpm --filter @pdf-forge/web build && node spike/browser-check.mjs
 */
import { createServer } from "node:http";
import { mkdirSync, readFileSync, existsSync } from "node:fs";
import { dirname, extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright");
const here = dirname(fileURLToPath(import.meta.url));
const out = join(here, "out");
mkdirSync(out, { recursive: true });

// ビルド済みの apps/web/dist を配信する（OS によらず動くよう Node だけで実装）
const dist = join(here, "..", "apps", "web", "dist");
if (!existsSync(join(dist, "index.html"))) throw new Error("apps/web/dist がありません。先に pnpm --filter @pdf-forge/web build を実行してください");
const types = { ".html": "text/html", ".js": "text/javascript", ".wasm": "application/wasm", ".css": "text/css" };
const server = createServer((req, res) => {
  const path = normalize(decodeURIComponent(new URL(req.url, "http://x").pathname)).replace(/^([/\\])+/, "");
  const file = join(dist, path || "index.html");
  if (!file.startsWith(dist) || !existsSync(file)) return void res.writeHead(404).end();
  res.writeHead(200, { "content-type": types[extname(file)] ?? "application/octet-stream" }).end(readFileSync(file));
});
await new Promise((r) => server.listen(4173, "127.0.0.1", r));
try {
  const browser = await chromium.launch(process.env.BROWSER_CHANNEL ? { channel: process.env.BROWSER_CHANNEL } : {});
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  page.on("response", (r) => r.status() >= 400 && errors.push(`HTTP ${r.status()}: ${r.url()}`));
  await page.goto("http://127.0.0.1:4173/");
  await page.getByText("準備完了").waitFor({ timeout: 30000 });

  const f = (n) => join(here, "fixtures", n);
  await page.getByTestId("file").setInputFiles([f("jp-100.pdf"), f("letter-3.pdf"), f("landscape-2.pdf"), f("heavy-100.pdf")]);
  await page.getByTestId("status").getByText("205ページ").waitFor({ timeout: 60000 });
  await page.screenshot({ path: join(out, "browser-1-loaded.png") });

  await page.getByRole("button", { name: "全ページを A4 に" }).click();
  await page.getByTestId("log").getByText("全ページを A4 に変更").waitFor({ timeout: 60000 });
  await page.getByRole("button", { name: "先頭ページを削除" }).click();
  await page.getByTestId("status").getByText("204ページ").waitFor({ timeout: 60000 });
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "保存" }).click();
  await download;
  await page.getByTestId("thumbs").scrollIntoViewIfNeeded();
  await page.screenshot({ path: join(out, "browser-2-edited.png") });

  const mem = await page.evaluate(() => performance.memory?.usedJSHeapSize ?? 0);
  console.log((await page.getByTestId("log").innerText()).trim());
  console.log(`JSヒープ（画面スレッド）: ${(mem / 1048576).toFixed(0)}MB`);
  console.log(errors.length ? `コンソールエラー:\n${errors.join("\n")}` : "コンソールエラーなし");
  await browser.close();
} finally {
  server.close();
}
