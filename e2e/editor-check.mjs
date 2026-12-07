/**
 * 編集画面の通し確認（ビルド済みの apps/web/dist をブラウザで操作する）。
 *
 *   pnpm --filter @pdf-forge/web build
 *   node e2e/editor-check.mjs            # Chromium
 *   BROWSER_CHANNEL=msedge node e2e/editor-check.mjs   # Edge（WebView2 と同じエンジン）
 *
 * 事前に spike/fixtures/generate.py でテスト用 PDF を作っておくこと。
 * 画面写真と保存した PDF は e2e/out に残る。
 */
import { createServer } from "node:http";
import { existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, extname, join, normalize } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(join(root, "package.json"));
const { chromium } = require("playwright");
const pdfjs = await import(pathToFileURL(join(root, "node_modules/pdfjs-dist/legacy/build/pdf.mjs")).href);

const dist = join(root, "apps/web/dist");
const fixtures = join(root, "spike/fixtures");
const out = join(root, "e2e/out");
mkdirSync(out, { recursive: true });

const types = { ".html": "text/html", ".js": "text/javascript", ".wasm": "application/wasm", ".css": "text/css", ".ttf": "font/ttf" };
const server = createServer((req, res) => {
  const p = normalize(decodeURIComponent(new URL(req.url, "http://x").pathname)).replace(/^[/\\]+/, "");
  const f = join(dist, p || "index.html");
  if (!f.startsWith(dist) || !existsSync(f) || statSync(f).isDirectory()) return void res.writeHead(404).end();
  res.writeHead(200, { "content-type": types[extname(f)] ?? "application/octet-stream" }).end(readFileSync(f));
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const url = `http://127.0.0.1:${server.address().port}/?debug`;

const channel = process.env.BROWSER_CHANNEL || undefined;
const browser = await chromium.launch({ channel });
const page = await browser.newPage({ viewport: { width: 1400, height: 900 }, acceptDownloads: true });
const errors = [];
page.on("pageerror", (e) => errors.push(String(e)));
page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
// File System Access API を無効にして、<input type=file> とダウンロードで開く・保存する経路を通す
await page.addInitScript(() => {
  delete window.showOpenFilePicker;
  delete window.showSaveFilePicker;
});

let failed = false;
const check = (cond, label) => {
  console.log(`${cond ? "OK  " : "NG  "} ${label}`);
  if (!cond) failed = true;
};
const shot = async (name) => {
  await page.waitForTimeout(400);
  await page.screenshot({ path: join(out, `${name}.png`) });
};
const pageCount = (n) => page.getByTestId("page-count").getByText(`${n}ページ`, { exact: true }).waitFor({ timeout: 15000 });
const state = () =>
  page.evaluate(() => {
    const s = window.__pdfForge.useEditor.getState();
    return {
      pages: s.history.present.pages.map((p) => ({ rotation: p.rotation, resized: !!p.resize, overlays: p.overlays.map((o) => o.text ?? o.type) })),
      dirty: s.history.present !== s.savedState,
      selection: s.selection.length,
    };
  });

try {
  await page.goto(url);
  await shot("1-home");

  // 開く（2つ選ぶと、順番を決めてから結合する）
  const [chooser] = await Promise.all([page.waitForEvent("filechooser"), page.getByTestId("home-open").click()]);
  await chooser.setFiles([join(fixtures, "landscape-2.pdf"), join(fixtures, "jp-100.pdf")]);
  await page.getByTestId("files-row").nth(1).waitFor();
  check((await page.getByTestId("files-row").count()) === 2, "結合するファイルの一覧が出る");
  await page.getByRole("button", { name: "jp-100.pdf を上へ" }).click();
  await shot("2a-merge-dialog");
  await page.getByTestId("files-ok").click();
  await pageCount(102);
  check(true, "順番を入れ替えて結合して開く（102ページ）");
  await shot("2-opened");

  // 範囲で選んで削除
  await page.getByTestId("range-input").fill("3-5");
  await page.getByTestId("range-input").press("Enter");
  check((await state()).selection === 3, "範囲指定で3ページ選択");
  await page.keyboard.press("Delete");
  await pageCount(99);
  check(true, "Delete キーで選択ページを削除（99ページ）");

  // 先頭ページを右に回転
  await page.getByTestId("thumb").first().click();
  await page.getByTestId("rotate-right").click();
  check((await state()).pages[0].rotation === 90, "右に回転");

  // 複製（Ctrl+D）→ 元に戻す
  await page.keyboard.press("Control+d");
  await pageCount(100);
  await page.getByTestId("undo").click();
  await pageCount(99);
  check(true, "複製と元に戻す");

  // サイズ変更（選択中の1ページを A4・縦横比を保つ）
  await page.getByTestId("resize").click();
  // カスタム用紙の単位：A4 相当の 210mm はインチで 8.27
  const paperSelect = page.locator(".modal select").first();
  await paperSelect.selectOption("custom");
  await page.getByLabel("単位").selectOption("inch");
  const widthInch = await page.getByLabel(/^幅/).inputValue();
  check(widthInch === "8.27", `カスタム用紙の単位をインチにすると 210mm → ${widthInch}`);
  await paperSelect.selectOption("A4");
  await shot("3-resize-dialog");
  await page.getByRole("button", { name: /ページに適用/ }).click();
  check((await state()).pages[0].resized, "サイズ変更");

  // 他の PDF から一部のページだけを、指定した位置に挿入（landscape-2 の 2ページ目を 1ページ目の後ろへ）
  const [chooser2] = await Promise.all([page.waitForEvent("filechooser"), page.getByRole("button", { name: /PDFを挿入/ }).click()]);
  await chooser2.setFiles([join(fixtures, "landscape-2.pdf")]);
  await page.getByTestId("files-range").fill("2");
  await page.getByTestId("files-after").fill("1");
  await shot("3b-insert-dialog");
  await page.getByTestId("files-ok").click();
  await pageCount(100);
  check(true, "他の PDF の2ページ目だけを 1ページ目の後ろに挿入（100ページ）");
  await page.getByTestId("thumb").first().click();

  // テキストを書き込む
  await page.getByTestId("text-tool").click();
  await page.locator(".viewer .page-frame").first().click({ position: { x: 120, y: 100 } });
  await page.locator("textarea").waitFor();
  await page.keyboard.type("テスト書き込み Hello");
  await page.locator(".viewer").click({ position: { x: 8, y: 8 } });
  check(JSON.stringify((await state()).pages[0].overlays) === JSON.stringify(["テスト書き込み Hello"]), "テキストを追加");
  await shot("4-text");

  // 元に戻す → やり直し
  await page.keyboard.press("Control+z");
  check((await state()).pages[0].overlays.length === 0, "元に戻す（テキストが消える）");
  await page.keyboard.press("Control+y");
  check((await state()).pages[0].overlays.length === 1, "やり直し（テキストが戻る）");

  // ページ整理（グリッド表示）
  await page.getByTestId("toggle-view").click();
  await page.locator(".page-list-grid").waitFor();
  await shot("5-grid");
  await page.getByTestId("toggle-view").click();

  // 保存（この経路ではダウンロード）
  const [download] = await Promise.all([page.waitForEvent("download"), page.getByTestId("save").click()]);
  const saved = join(out, "saved.pdf");
  await download.saveAs(saved);
  await page.getByText("PDFをダウンロードしました").waitFor();
  check(!(await state()).dirty, "保存後は未保存マークが消える");
  await shot("6-saved");

  // 保存した PDF を pdf.js で読み直して確かめる
  const doc = await pdfjs.getDocument({
    data: new Uint8Array(readFileSync(saved)),
    standardFontDataUrl: join(root, "node_modules/pdfjs-dist/standard_fonts").replaceAll("\\", "/") + "/",
  }).promise;
  check(doc.numPages === 100, `保存した PDF は 100 ページ（${doc.numPages}）`);
  const p1 = await doc.getPage(1);
  const vp = p1.getViewport({ scale: 1 });
  check(Math.round(vp.width) === 842 && Math.round(vp.height) === 595, `1ページ目は A4 横（${Math.round(vp.width)}×${Math.round(vp.height)}pt）`);
  const text = (await p1.getTextContent()).items.map((i) => i.str).join("");
  check(text.includes("テスト書き込み"), "書き込んだテキストが PDF に入っている");
  const p2 = await doc.getPage(2);
  const v2 = p2.getViewport({ scale: 1 });
  const t2 = (await p2.getTextContent()).items.map((i) => i.str).join("");
  check(v2.width > v2.height && t2.includes("2"), `2ページ目は挿入した横長のページ（${t2.slice(0, 20)}）`);
  const last = await doc.getPage(100);
  const lv = last.getViewport({ scale: 1 });
  check(lv.width > lv.height, "最後のページ（横長の PDF から）は横長のまま");
  await doc.cleanup();

  // 保存の中止：ページを増やして（約1600ページ）書き出しに時間がかかるようにし、途中で中止する
  await page.getByTestId("thumb").first().click();
  for (let i = 0; i < 4; i++) {
    await page.keyboard.press("Control+a");
    await page.keyboard.press("Control+d");
  }
  await pageCount(1600);
  let downloaded = false;
  page.once("download", () => (downloaded = true));
  await page.getByTestId("save").click();
  await page.getByTestId("busy-cancel").click();
  await page.getByText("中止しました").waitFor();
  await shot("7-cancelled");
  check(!downloaded && (await state()).dirty, "保存を途中で中止できる（ダウンロードされず、未保存のまま）");

  check(errors.length === 0, `コンソールにエラーがない${errors.length ? `\n${errors.join("\n")}` : ""}`);
} catch (e) {
  failed = true;
  console.error(e);
  await page.screenshot({ path: join(out, "error.png") }).catch(() => {});
} finally {
  await browser.close();
  server.close();
}

if (failed) {
  console.error("\n失敗した確認があります");
  process.exit(1);
}
console.log("\nすべて OK");
