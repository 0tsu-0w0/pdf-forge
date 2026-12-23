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
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, extname, join, normalize } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(join(root, "package.json"));
const { chromium } = require("playwright");
const { unzipSync } = createRequire(join(root, "apps/web/package.json"))("fflate");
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

  // しおり：一覧から「第2章」をクリックすると 26ページ目へ
  await page.getByTestId("tab-outline").click();
  check((await page.getByTestId("outline-item").count()) === 6, "しおりの一覧が出る（章4つ・節2つ）");
  await page.getByTestId("outline-item").filter({ hasText: "第2章" }).click();
  const activeIndex = await page.evaluate(() => {
    const s = window.__pdfForge.useEditor.getState();
    return s.history.present.pages.findIndex((p) => p.id === s.activePageId);
  });
  check(activeIndex === 25, `しおりで 26ページ目に移動（${activeIndex + 1}）`);
  await shot("2b-outline");
  await page.getByRole("tab", { name: "ページ" }).click();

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
  const widthInch = await page.locator(".modal").getByLabel(/^幅/).inputValue();
  check(widthInch === "8.27", `カスタム用紙の単位をインチにすると 210mm → ${widthInch}`);
  await paperSelect.selectOption("A4");
  await shot("3-resize-dialog");
  await page.getByRole("button", { name: /ページに適用/ }).click();
  check((await state()).pages[0].resized, "サイズ変更");

  // 他の PDF から一部のページだけを、指定した位置に挿入（landscape-2 の 2ページ目を 1ページ目の後ろへ）
  const [chooser2] = await Promise.all([page.waitForEvent("filechooser"), page.getByTestId("insert-menu").click().then(() => page.getByTestId("menu-insert-pdf").click())]);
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
  await page.getByTestId("view-menu").click();
  await page.getByTestId("toggle-view").click();
  await page.locator(".page-list-grid").waitFor();
  await shot("5-grid");
  await page.getByTestId("view-menu").click();
  await page.getByTestId("toggle-view").click();

  // 検索（「吾輩」は日本語の各ページに1つ。3ページ消したので 97件）
  await page.keyboard.press("Control+f");
  await page.getByTestId("search-input").fill("吾輩");
  await page.getByTestId("search-input").press("Enter");
  await page.waitForFunction(() => /件|見つかりません/.test(document.querySelector("[data-testid=search-status]")?.textContent ?? "") && !document.querySelector("[data-testid=search-status] small"), null, { timeout: 30000 });
  const status = await page.getByTestId("search-status").textContent();
  check(/\/ 97件$/.test(status), `文書内を検索してハイライト（${status}）`);
  await page.getByTestId("search-next").click();
  // 次の箇所のページが描かれるまで待つ
  const moved = await page.locator(".search-hit.is-current").waitFor({ timeout: 5000 }).then(() => true, () => false);
  const st2 = await page.getByTestId("search-status").textContent();
  check(moved && st2.startsWith("2 /"), `次の箇所へ移る（${st2}）`);
  await shot("4b-search");
  await page.getByTestId("search-input").press("Escape");
  check((await page.locator(".search-hit").count()) === 0, "検索を閉じるとハイライトが消える");

  // 切り抜き（3ページ目の上を 20mm、左を 10mm 削る）
  await page.getByTestId("thumb").nth(2).click();
  await page.getByTestId("crop").click();
  await page.getByTestId("crop-top").fill("20");
  await page.getByTestId("crop-left").fill("10");
  await shot("4c-crop-dialog");
  await page.getByTestId("crop-ok").click();
  const cropped = await page.evaluate(() => window.__pdfForge.useEditor.getState().history.present.pages[2].crop);
  check(!!cropped && Math.round(cropped.top) === 57 && Math.round(cropped.left) === 28, `切り抜き（${JSON.stringify(cropped)}）`);

  // ページの置き換え（4ページ目を letter-3.pdf の2ページ目に）
  await page.getByTestId("thumb").nth(3).click();
  const [chooser3] = await Promise.all([page.waitForEvent("filechooser"), page.getByTestId("replace").click()]);
  await chooser3.setFiles([join(fixtures, "letter-3.pdf")]);
  await page.getByTestId("files-range").fill("2");
  await shot("4d-replace-dialog");
  await page.getByTestId("files-ok").click();
  await page.getByText("1ページを1ページに置き換えました", { exact: false }).waitFor();
  check((await state()).pages.length === 100, "4ページ目を別の PDF のページに置き換える（100ページのまま）");

  // 注釈（5ページ目＝元の5ページ）。座標は pt で、画面の倍率を掛けて押す
  const annots = () => page.evaluate(() => (window.__pdfForge.useEditor.getState().history.present.pages[4].annotations ?? []).map((a) => ({ type: a.type, kind: a.kind ?? a.shape, text: a.text ?? "", flattened: !!a.flattened })));
  const f5 = page.locator(".viewer .page-frame").nth(4);
  await f5.evaluate((el) => el.scrollIntoView({ block: "start" }));
  await page.waitForTimeout(300);
  const k5 = await page.evaluate(() => (window.__pdfForge.useEditor.getState().zoom * 96) / 72);
  let b5 = await f5.boundingBox();
  const at5 = (x, y) => [b5.x + x * k5, b5.y + y * k5];
  const drag5 = async (tool, [x1, y1], [x2, y2]) => {
    await page.getByTestId("annot-menu").click();
    await page.getByTestId(`annot-tool-${tool}`).click();
    b5 = await f5.boundingBox();
    await page.mouse.move(...at5(x1, y1));
    await page.mouse.down();
    await page.mouse.move(...at5((x1 + x2) / 2, (y1 + y2) / 2), { steps: 3 });
    await page.mouse.move(...at5(x2, y2), { steps: 3 });
    await page.mouse.up();
  };
  // 「01: 吾輩は猫である…」の行（上から約 96pt、左端 50pt）をなぞってハイライト
  await drag5("highlight", [52, 96], [250, 96]);
  await page.waitForFunction(() => (window.__pdfForge.useEditor.getState().history.present.pages[4].annotations ?? []).length === 1, null, { timeout: 5000 }).catch(() => {});
  let an = await annots();
  check(an.length === 1 && an[0].kind === "highlight" && an[0].text.includes("吾輩"), `テキストをなぞってハイライト（${an[0]?.text.slice(0, 12)}）`);
  await drag5("rect", [100, 200], [250, 300]);
  await drag5("arrow", [300, 400], [450, 330]);
  await page.getByTestId("annot-menu").click();
  await page.getByTestId("annot-tool-ink").click();
  await page.mouse.move(...at5(80, 500));
  await page.mouse.down();
  for (let i = 1; i <= 10; i++) await page.mouse.move(...at5(80 + i * 15, 500 + (i % 2) * 20));
  await page.mouse.up();
  await page.getByTestId("annot-menu").click();
  await page.getByTestId("annot-tool-note").click();
  await page.mouse.click(...at5(450, 120));
  await page.getByTestId("note-text").fill("ここを確認");
  await page.keyboard.press("Escape");
  an = await annots();
  check(an.map((a) => a.kind ?? a.type).join(",") === "highlight,rect,arrow,ink,note", `図形・矢印・手書き・コメントを描く（${an.map((a) => a.kind ?? a.type).join(",")}）`);
  check(an[4]?.type === "note" && an[4].text === "ここを確認", "コメントの本文が入る");
  await shot("5-annotations");
  // 矢印を選んで Delete で消し、元に戻す
  await page.getByTestId("tab-annotations").click();
  check((await page.getByTestId("annot-entry").count()) === 5, "注釈の一覧に5件出る");
  await page.getByTestId("annot-entry").filter({ hasText: "矢印" }).click();
  await page.getByTestId("annot-selected").waitFor();
  await page.keyboard.press("Delete");
  check((await annots()).length === 4, "選んだ注釈を Delete で消す");
  await page.keyboard.press("Control+z");
  check((await annots()).length === 5, "元に戻すで注釈が戻る");
  // 確定（フラット化）→ 取り消し
  await page.getByTestId("annot-flatten").click();
  await page.locator(".modal").getByRole("button", { name: "確定" }).click();
  check((await annots()).every((a) => a.flattened), "注釈を確定（フラット化）する");
  await shot("5-annotations-flattened");
  await page.keyboard.press("Control+z");
  check((await annots()).every((a) => !a.flattened), "確定を元に戻す");
  await page.getByRole("tab", { name: "ページ" }).click();

  // ページ番号（「1 / 100」の書式）
  await page.getByTestId("decorate-menu").click();
  await page.getByTestId("menu-page-numbers").click();
  await page.getByTestId("pn-format").selectOption("n/total");
  await shot("5a-page-numbers");
  await page.getByTestId("deco-ok").click();
  // ヘッダー（上中央）と透かし
  await page.getByTestId("decorate-menu").click();
  await page.getByTestId("menu-header-footer").click();
  await page.getByTestId("hf-top-center").fill("社内資料 p.{page}");
  await page.getByTestId("deco-ok").click();
  await page.getByTestId("decorate-menu").click();
  await page.getByTestId("menu-watermark").click();
  await page.getByTestId("wm-text").fill("DRAFT");
  await page.getByTestId("deco-ok").click();
  const deco = await page.evaluate(() => Object.keys(window.__pdfForge.useEditor.getState().history.present.decorations ?? {}).sort().join(","));
  check(deco === "headerFooter,pageNumbers,watermark", `ページ番号・ヘッダー・透かしを付ける（${deco}）`);
  check((await page.locator(".decoration-layer text").filter({ hasText: "DRAFT" }).count()) > 0, "画面上でも透かしが見える");
  await shot("5b-decorated");

  // 文書の設定（タイトルとパスワード、印刷を禁止）
  await page.getByTestId("protect-menu").click();
  await page.getByTestId("doc-props").click();
  await page.getByTestId("docprops-title").fill("E2E テスト文書");
  await page.getByTestId("docprops-protect").check();
  await page.getByTestId("docprops-password").fill("pw123");
  await page.getByTestId("docprops-password2").fill("pw123");
  await page.getByTestId("docprops-allow-print").uncheck();
  await shot("5c-doc-props");
  await page.getByTestId("docprops-ok").click();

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
    password: "pw123",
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
  check(t2.includes("2 / 100") && t2.includes("社内資料 p.2") && t2.includes("DRAFT"), "ページ番号・ヘッダー・透かしが PDF に入っている");
  const p3 = (await doc.getPage(3)).getViewport({ scale: 1 });
  check(Math.round(p3.width) === 567 && Math.round(p3.height) === 785, `3ページ目は切り抜いた大きさ（${Math.round(p3.width)}×${Math.round(p3.height)}pt）`);
  const p4 = await doc.getPage(4);
  const v4 = p4.getViewport({ scale: 1 });
  const t4 = (await p4.getTextContent()).items.map((i) => i.str).join("");
  check(Math.round(v4.width) === 612 && t4.includes("Letter 2"), `4ページ目は置き換えた Letter のページ（${t4.slice(0, 16)}）`);
  const a5 = (await (await doc.getPage(5)).getAnnotations()).map((a) => a.subtype).sort().join(",");
  check(a5 === "Highlight,Ink,Ink,Square,Text", `注釈が PDF の注釈として入っている（${a5}）`);
  const outline = await doc.getOutline();
  const titles = (outline ?? []).map((o) => o.title).join(",");
  check(titles === "第1章,第2章,第3章,第4章" && outline[0].items.length === 2, `しおりを引き継いで保存（${titles}）`);
  const meta = await doc.getMetadata();
  check(meta.info.Title === "E2E テスト文書", `タイトルが入っている（${meta.info.Title}）`);
  const perms = await doc.getPermissions();
  check(!!perms && ![...perms].includes(pdfjs.PermissionFlag.PRINT), "パスワード付きで、印刷が禁止されている");
  const last = await doc.getPage(100);
  const lv = last.getViewport({ scale: 1 });
  check(lv.width > lv.height, "最後のページ（横長の PDF から）は横長のまま");
  await doc.cleanup();

  // 分割（50ページずつ → 2つの PDF を ZIP で）
  await page.getByTestId("export-menu").click();
  await page.getByTestId("menu-split").click();
  await page.getByTestId("split-every").fill("50");
  await shot("6a-split-dialog");
  const [zipDl] = await Promise.all([page.waitForEvent("download"), page.getByTestId("split-ok").click()]);
  const zip = unzipSync(new Uint8Array(readFileSync(await zipDl.path())));
  const names = Object.keys(zip).sort();
  check(names.length === 2 && names[0].endsWith("_001-050.pdf") && names[1].endsWith("_051-100.pdf"), `50ページずつに分割して ZIP で書き出す（${names.join(", ")}）`);
  const part2 = await pdfjs.getDocument({ data: zip[names[1]], password: "pw123" }).promise;
  check(part2.numPages === 50 && (await part2.getMetadata()).info.Title === "E2E テスト文書", "分割した PDF にもパスワードと文書情報が付く");
  await part2.cleanup();

  // しおりで分割（章ごとに4つ）
  await page.getByTestId("export-menu").click();
  await page.getByTestId("menu-split").click();
  await page.getByTestId("split-mode-bookmark").check();
  const [bmDl] = await Promise.all([page.waitForEvent("download"), page.getByTestId("split-ok").click()]);
  const bmZip = unzipSync(new Uint8Array(readFileSync(await bmDl.path())));
  check(Object.keys(bmZip).length === 4, `しおり（章）ごとに4つに分割（${Object.keys(bmZip).sort().join(", ")}）`);

  // 画像に書き出す（2ページを PNG で → ZIP、1ページを JPEG で → そのまま）
  await page.getByTestId("export-menu").click();
  await page.getByTestId("menu-images").click();
  await page.getByTestId("images-dpi").selectOption("72");
  await page.getByTestId("images-range").fill("1-2");
  await shot("6b-images-dialog");
  const [imgZipDl] = await Promise.all([page.waitForEvent("download"), page.getByTestId("images-ok").click()]);
  const imgs = unzipSync(new Uint8Array(readFileSync(await imgZipDl.path())));
  const pngs = Object.keys(imgs).sort();
  const png0 = imgs[pngs[0]];
  const pngW = png0 ? new DataView(png0.buffer, png0.byteOffset).getUint32(16) : 0;
  check(pngs.length === 2 && pngs[0].endsWith("_001.png") && pngW === 842, `2ページを PNG（72dpi、幅 ${pngW}px）にして ZIP で書き出す`);
  await page.getByTestId("export-menu").click();
  await page.getByTestId("menu-images").click();
  await page.getByTestId("images-format").selectOption("jpeg");
  await page.getByTestId("images-range").fill("3");
  const [jpgDl] = await Promise.all([page.waitForEvent("download"), page.getByTestId("images-ok").click()]);
  const jpg = readFileSync(await jpgDl.path());
  check(jpg[0] === 0xff && jpg[1] === 0xd8, "1ページだけなら JPEG をそのまま書き出す");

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

  // フォーム入力と署名（form-1.pdf を開き直す）
  const [chooserF] = await Promise.all([page.waitForEvent("filechooser"), page.getByTestId("open").click()]);
  await chooserF.setFiles([join(fixtures, "form-1.pdf")]);
  await page.locator(".modal").getByRole("button", { name: "破棄して続ける" }).click();
  await pageCount(1);
  await page.locator(".form-layer [data-field]").first().waitFor();
  check((await page.locator(".form-layer [data-field]").count()) === 7, "フォームの入力欄が7つ出る");
  await page.locator('[data-field="name"]').fill("山田 太郎");
  await page.locator('[data-field="name"]').press("Enter");
  await page.locator('[data-field="memo"]').fill("確認済み");
  await page.locator('[data-field="agree"]').check();
  await page.locator('[data-field="plan"]').nth(2).check();
  await page.locator('[data-field="region"]').selectOption("Osaka");
  const fv = await page.evaluate(() => JSON.stringify(Object.values(window.__pdfForge.useEditor.getState().history.present.formValues ?? {})[0] ?? {}));
  check(fv === JSON.stringify({ name: "山田 太郎", memo: "確認済み", agree: true, plan: "C", region: "Osaka" }), `フォームに入力する（${fv}）`);
  // 署名：手書きで作って置く（ブラウザ内に保存される）
  await page.getByTestId("signature").click();
  const sc = await page.getByTestId("sig-canvas").boundingBox();
  await page.mouse.move(sc.x + 40, sc.y + 100);
  await page.mouse.down();
  for (let i = 1; i <= 24; i++) await page.mouse.move(sc.x + 40 + i * 14, sc.y + 100 + Math.sin(i / 2) * 30);
  await page.mouse.up();
  await shot("8a-signature-dialog");
  await page.getByTestId("sig-place").click();
  await page.locator(".overlay-image").first().waitFor();
  check((await page.evaluate(() => window.__pdfForge.useEditor.getState().history.present.pages[0].overlays.filter((o) => o.type === "image").length)) === 1, "手書きの署名をページに置く");
  await page.getByTestId("signature").click();
  check((await page.getByTestId("sig-saved").count()) === 1, "作った署名が保存され、次回の一覧に出る");
  await page.getByTestId("sig-saved").first().click();
  await page.waitForFunction(() => window.__pdfForge.useEditor.getState().history.present.pages[0].overlays.length === 2);
  await shot("8b-form-signed");
  const [formDl] = await Promise.all([page.waitForEvent("download"), page.getByTestId("save").click()]);
  const formDoc = await pdfjs.getDocument({
    data: new Uint8Array(readFileSync(await formDl.path())),
    standardFontDataUrl: join(root, "node_modules/pdfjs-dist/standard_fonts").replaceAll("\\", "/") + "/",
  }).promise;
  const fp = await formDoc.getPage(1);
  const widgets = Object.fromEntries((await fp.getAnnotations()).filter((a) => a.fieldName).map((a) => [a.fieldName + (a.buttonValue ? `:${a.buttonValue}` : ""), a.fieldValue]));
  check(widgets.name === "山田 太郎" && String(widgets.region) === "Osaka" && widgets.agree === "Yes" && widgets["plan:C"] === "C", `保存した PDF のフォームに値が入っている（${JSON.stringify(widgets)}）`);
  const ftext = (await fp.getTextContent()).items.map((i) => i.str).join("");
  check(ftext.includes("山田") && ftext.includes("確認済み"), "日本語の入力値はページの文字としても入っている");
  const ops = await fp.getOperatorList();
  check(ops.fnArray.filter((f) => f === pdfjs.OPS.paintImageXObject).length >= 2, "署名の画像が PDF に入っている");
  await formDoc.cleanup();

  // 作業の自動退避：保存していない変更は、タブを閉じても（再読み込みしても）復元できる
  await page.getByTestId("rotate-right").click();
  await page.evaluate(() => window.__pdfForge.flushAutosave());
  await page.reload();
  await page.getByTestId("restore-banner").waitFor();
  await shot("9a-restore-banner");
  check((await page.getByTestId("restore-banner").textContent()).includes("form-1"), "再読み込みすると、前回の作業の復元を案内する");
  const recentNames = await page.locator('[data-testid="recent-item"] .recent-name').allTextContents();
  check(recentNames.join(",") === "form-1.pdf,landscape-2.pdf,jp-100.pdf", `最近使ったファイルの一覧（${recentNames.join(",")}）`);
  await page.getByTestId("restore-ok").click();
  await pageCount(1);
  const restored = await page.evaluate(() => {
    const s = window.__pdfForge.useEditor.getState();
    const p = s.history.present.pages[0];
    return { rotation: p.rotation, images: p.overlays.filter((o) => o.type === "image").length, name: Object.values(s.history.present.formValues ?? {})[0]?.name, dirty: s.history.present !== s.savedState };
  });
  check(restored.rotation === 90 && restored.images === 2 && restored.name === "山田 太郎" && restored.dirty, `回転・署名・フォームの値を未保存のまま復元する（${JSON.stringify(restored)}）`);
  await page.locator(".overlay-image").first().waitFor();
  check(true, "復元した署名の画像が表示される");

  // 圧縮して保存（画像の多い PDF を「強」で）
  const [chooserH] = await Promise.all([page.waitForEvent("filechooser"), page.getByTestId("open").click()]);
  await chooserH.setFiles([join(fixtures, "heavy-100.pdf")]);
  await page.locator(".modal").getByRole("button", { name: "破棄して続ける" }).click();
  await pageCount(100);
  await page.getByTestId("export-menu").click();
  await page.getByTestId("menu-compress").click();
  await page.getByTestId("compress-high").check();
  await shot("9b-compress-dialog");
  const [cDl] = await Promise.all([page.waitForEvent("download", { timeout: 180000 }), page.getByTestId("compress-ok").click()]);
  const cBytes = new Uint8Array(readFileSync(await cDl.path()));
  const original = statSync(join(fixtures, "heavy-100.pdf")).size;
  check(cBytes.byteLength < original * 0.8, `強で圧縮すると小さくなる（${(original / 1e6).toFixed(1)}MB → ${(cBytes.byteLength / 1e6).toFixed(1)}MB）`);
  const cDoc = await pdfjs.getDocument({
    data: cBytes,
    standardFontDataUrl: join(root, "node_modules/pdfjs-dist/standard_fonts").replaceAll("\\", "/") + "/",
  }).promise;
  const c1 = (await (await cDoc.getPage(1)).getTextContent()).items.map((i) => i.str).join("");
  check(cDoc.numPages === 100 && c1.includes("画像ページ 1"), `圧縮しても 100ページ・文字はそのまま（${c1.slice(0, 10)}）`);
  await cDoc.cleanup();
  check(!(await state()).dirty && (await page.locator(".toast").filter({ hasText: "削減" }).count()) === 1, "圧縮しても今の文書は変わらず、削減量を知らせる");

  // 最近使ったファイルから開き直す
  await page.getByTestId("recent-menu").click();
  await page.getByTestId("menu-recent-item").filter({ hasText: "form-1.pdf" }).click();
  await pageCount(1);
  await page.locator(".form-layer [data-field]").first().waitFor();
  check((await page.locator(".form-layer [data-field]").count()) === 7, "最近使ったファイルから開き直す（入力欄も出る）");

  // 白紙ページの検出と削除（blank-6.pdf：2・4・6ページ目が白紙）
  const [chooserB] = await Promise.all([page.waitForEvent("filechooser"), page.getByTestId("open").click()]);
  await chooserB.setFiles([join(fixtures, "blank-6.pdf")]);
  await pageCount(6);
  await page.getByTestId("find-blank").click();
  await page.getByTestId("blank-run").click();
  await page.getByTestId("blank-list").waitFor();
  const blanks = (await page.locator(".blank-list li span").allTextContents()).map((t) => t.trim());
  await shot("10a-blank-pages");
  check(blanks.join(",") === "2ページ,4ページ,6ページ", `白紙のページを見つける（端の影・汚れは無視）（${blanks.join(",")}）`);
  await page.getByTestId("blank-delete").click();
  await pageCount(3);
  check(true, "見つけた白紙のページをまとめて削除する（3ページ）");

  // しおりの編集：2つ足して、名前を付け、2つ目を1つ目の下に入れる
  await page.getByTestId("tab-outline").click();
  await page.getByTestId("outline-add").click();
  await page.getByTestId("outline-rename-input").fill("はじめに");
  await page.keyboard.press("Enter");
  await page.evaluate(() => {
    const s = window.__pdfForge.useEditor.getState();
    window.__pdfForge.useEditor.setState({ activePageId: s.history.present.pages[2].id });
  });
  await page.getByTestId("outline-add").click();
  await page.getByTestId("outline-rename-input").fill("まとめ");
  await page.keyboard.press("Enter");
  await page.getByTestId("outline-indent").click();
  await shot("10b-outline-edit");
  const ol = await page.evaluate(() => {
    const s = window.__pdfForge.useEditor.getState();
    const idx = new Map(s.history.present.pages.map((p, i) => [p.id, i]));
    const walk = (l) => l.map((n) => [n.title, idx.get(n.pageId), walk(n.children)]);
    return JSON.stringify(walk(s.history.present.outline ?? []));
  });
  check(ol === JSON.stringify([["はじめに", 0, [["まとめ", 2, []]]]]), `しおりを追加・名前変更・階層を下げる（${ol}）`);

  // 背景（色）
  await page.getByTestId("decorate-menu").click();
  await page.getByTestId("menu-background").click();
  await page.getByTestId("bg-color").fill("#e3f2fd");
  await page.getByTestId("deco-ok").click();
  await page.getByTestId("background-layer").first().waitFor();
  check(true, "背景の色を付け、画面でページの下に見える");

  // 表示モード：見開き・単ページ・ダークモード
  await page.getByTestId("view-menu").click();
  await page.getByTestId("view-spread").click();
  const rowSizes = await page.locator(".viewer-row").evaluateAll((rows) => rows.map((r) => r.querySelectorAll(".viewer-page").length).join(","));
  check(rowSizes === "2,1", `見開きで2ページずつ並ぶ（${rowSizes}）`);
  await page.getByTestId("view-menu").click();
  await page.getByTestId("view-single").click();
  while (await page.getByTestId("page-prev").isEnabled()) await page.getByTestId("page-prev").click();
  await page.getByTestId("page-next").click();
  const single = await page.locator(".viewer .viewer-page-number").allTextContents();
  check(single.length === 1 && single[0].trim() === "2 / 3", `単ページで1ページずつ送る（${single.join(",")}）`);
  await page.getByTestId("view-menu").click();
  await page.getByTestId("view-dark").click();
  await shot("10c-dark-single");
  check(await page.evaluate(() => document.documentElement.classList.contains("theme-dark")), "ダークモードにする");
  await page.getByTestId("view-menu").click();
  await page.getByTestId("view-dark").click();
  await page.getByTestId("view-menu").click();
  await page.getByTestId("view-continuous").click();

  // 保存した PDF：3ページ・編集したしおり
  const [bDl] = await Promise.all([page.waitForEvent("download"), page.getByTestId("save").click()]);
  const bDoc = await pdfjs.getDocument({ data: new Uint8Array(readFileSync(await bDl.path())) }).promise;
  const bOutline = await bDoc.getOutline();
  check(bDoc.numPages === 3 && bOutline?.[0]?.title === "はじめに" && bOutline[0].items[0]?.title === "まとめ", `保存した PDF に編集したしおりが入る（${bOutline?.map((o) => o.title).join(",")}）`);
  const bOps = await (await bDoc.getPage(1)).getOperatorList();
  const firstFill = bOps.fnArray.findIndex((f) => f === pdfjs.OPS.fill || f === pdfjs.OPS.eoFill || f === pdfjs.OPS.constructPath);
  const firstText = bOps.fnArray.findIndex((f) => f === pdfjs.OPS.showText);
  check(firstFill >= 0 && firstFill < firstText, "背景はページの文字より先（下）に描かれる");
  await bDoc.cleanup();

  // スタンプ（既定・自作）と入力欄の作成
  const sFrame = page.locator(".viewer .page-frame").first();
  await sFrame.scrollIntoViewIfNeeded();
  const clickAt = async (x, y) => {
    const b = await sFrame.boundingBox();
    await page.mouse.click(b.x + x, b.y + y);
  };
  await page.getByTestId("annot-menu").click();
  await page.getByTestId("annot-tool-stamp").click();
  await page.getByTestId("stamp-preset").first().click();
  await clickAt(150, 120);
  await page.getByTestId("stamp-bigger").click();
  await page.getByTestId("annot-menu").click();
  await page.getByTestId("annot-tool-stamp").click();
  await page.getByTestId("stamp-label").fill("検印");
  await page.getByTestId("stamp-shape").selectOption("round");
  await page.getByTestId("stamp-save").click();
  await clickAt(320, 120);
  check((await page.locator(".viewer [data-annot-type=stamp]").count()) === 2, "スタンプを2つ置く（既定・自作）");
  await page.getByTestId("annot-menu").click();
  await page.getByTestId("annot-tool-stamp").click();
  check((await page.getByTestId("stamp-custom").count()) === 1, "自作のスタンプが一覧に残る");
  await page.locator(".modal").getByText("閉じる").click();

  await page.getByTestId("form-menu").click();
  await page.getByTestId("form-tool-field-text").click();
  await clickAt(60, 220);
  await page.getByTestId("field-value").fill("山田");
  await page.getByTestId("form-menu").click();
  await page.getByTestId("form-tool-field-checkbox").click();
  await clickAt(60, 270);
  await page.getByTestId("field-value").check();
  await page.getByTestId("form-menu").click();
  await page.getByTestId("form-tool-field-combobox").click();
  await clickAt(60, 310);
  await page.getByTestId("field-name").fill("text1");
  await page.getByTestId("field-name").press("Enter");
  check(await page.getByText("同じ名前の欄があります").isVisible(), "同じ名前の欄は付けられない");
  await page.getByTestId("field-name").fill("size");
  await page.getByTestId("field-name").press("Enter");
  await page.getByTestId("field-options").fill("S\nM\nL");
  await page.getByTestId("field-name").click();
  await page.getByTestId("field-value").selectOption("M");
  // 動かす
  const fBox = await page.locator("[data-testid=created-field][data-name=size]").boundingBox();
  await page.mouse.move(fBox.x + 20, fBox.y + 10);
  await page.mouse.down();
  await page.mouse.move(fBox.x + 60, fBox.y + 30, { steps: 4 });
  await page.mouse.up();
  const fBox2 = await page.locator("[data-testid=created-field][data-name=size]").boundingBox();
  check(Math.abs(fBox2.x - fBox.x - 40) < 2 && Math.abs(fBox2.y - fBox.y - 20) < 2, "作った欄をドラッグで動かす");
  await shot("11-stamps-fields");

  const [sDl] = await Promise.all([page.waitForEvent("download"), page.getByTestId("save").click()]);
  const sDoc = await pdfjs.getDocument({ data: new Uint8Array(readFileSync(await sDl.path())) }).promise;
  const sAnnots = await (await sDoc.getPage(1)).getAnnotations();
  const stamps = sAnnots.filter((a) => a.subtype === "Stamp");
  check(stamps.length === 2 && stamps.some((a) => (a.contentsObj?.str ?? "").includes("承認")), `保存した PDF にスタンプの注釈が入る（${stamps.length}個）`);
  const sWidgets = Object.fromEntries(sAnnots.filter((a) => a.subtype === "Widget").map((a) => [a.fieldName, a]));
  check(sWidgets.text1?.fieldType === "Tx" && sWidgets.text1.fieldValue === "山田", `保存した PDF にテキスト欄が入る（${sWidgets.text1?.fieldValue}）`);
  check(sWidgets.check1?.fieldType === "Btn" && sWidgets.check1.fieldValue === "Yes", `チェックボックスがチェックされている（${sWidgets.check1?.fieldValue}）`);
  check(sWidgets.size?.fieldType === "Ch" && sWidgets.size.fieldValue?.[0] === "M" && sWidgets.size.options?.length === 3, `ドロップダウンの選択肢と値（${JSON.stringify(sWidgets.size?.fieldValue)}）`);
  await sDoc.cleanup();

  // 墨消し：検索して範囲を付ける・ドラッグで範囲を付ける・× で外す・適用する
  const lineCount = async (bytes, n) => {
    const d = await pdfjs.getDocument({ data: bytes }).promise;
    const text = (await (await d.getPage(n)).getTextContent()).items.map((i) => i.str).join("");
    await d.cleanup();
    return text;
  };
  await page.getByTestId("protect-menu").click();
  await page.getByTestId("menu-redact-search").click();
  await page.getByTestId("redact-search-input").fill("1ページ目 の 3 行目");
  await page.getByTestId("redact-search-ok").click();
  await page.getByTestId("redact-mark").first().waitFor();
  check((await page.getByTestId("redact-mark").count()) === 1, "検索した箇所に墨消しの範囲を付ける");
  await page.getByTestId("protect-menu").click();
  await page.getByTestId("menu-redact-area").click();
  const rBox = await sFrame.boundingBox();
  const dragArea = async () => {
    await page.mouse.move(rBox.x + rBox.width * 0.1, rBox.y + rBox.height * 0.6);
    await page.mouse.down();
    await page.mouse.move(rBox.x + rBox.width * 0.9, rBox.y + rBox.height * 0.7, { steps: 5 });
    await page.mouse.up();
  };
  await dragArea();
  check((await page.getByTestId("redact-mark").count()) === 2, "ドラッグした範囲に墨消しの範囲を付ける");
  await page.locator(".redact-mark-remove").last().click();
  check((await page.getByTestId("redact-mark").count()) === 1, "× で範囲を外す");
  await dragArea();
  await page.keyboard.press("Escape");
  await shot("12-redaction-marks");
  await page.getByTestId("protect-menu").click();
  await page.getByTestId("menu-redact-apply").click();
  await page.locator(".modal").getByRole("button", { name: "適用", exact: true }).click();
  await page.getByText(/か所を墨消ししました/).waitFor();
  check((await page.getByTestId("redact-mark").count()) === 0, "墨消しを適用すると範囲の印が消える");
  await shot("12b-redacted");
  const [rDl] = await Promise.all([page.waitForEvent("download"), page.getByTestId("save").click()]);
  const rText = await lineCount(new Uint8Array(readFileSync(await rDl.path())), 1);
  const lines = (rText.match(/行目/g) ?? []).length;
  check(!rText.includes("の 3 行目") && rText.includes("の 2 行目") && lines <= 17, `保存した PDF から墨消しした文字がなくなる（残り ${lines} 行）`);

  // 情報を削除して保存（元の文書情報が残らない）
  await page.getByTestId("protect-menu").click();
  await page.getByTestId("menu-sanitize").click();
  const [zDl] = await Promise.all([page.waitForEvent("download"), page.getByTestId("sanitize-ok").click()]);
  const zDoc = await pdfjs.getDocument({ data: new Uint8Array(readFileSync(await zDl.path())) }).promise;
  const zInfo = (await zDoc.getMetadata()).info;
  check(!zInfo.Title && !zInfo.Author && !/ReportLab/i.test(zInfo.Producer ?? "") && zDoc.numPages === 3, `情報を削除して保存する（Producer: ${zInfo.Producer ?? "なし"}）`);
  await zDoc.cleanup();

  // OCR：文字のない（画像だけの）PDF の文字を読み取り、検索・保存できるようにする
  const [chooserO] = await Promise.all([page.waitForEvent("filechooser"), page.getByTestId("open").click()]);
  await chooserO.setFiles([join(fixtures, "scan-2.pdf")]);
  await pageCount(2);
  await page.getByTestId("protect-menu").click();
  await page.getByTestId("menu-ocr").click();
  await page.locator(".modal input[type=radio]").first().check();
  await page.getByTestId("ocr-ok").click();
  await page.getByText(/ページの文字を読み取りました/).waitFor({ timeout: 180000 });
  await page.keyboard.press("Control+f");
  // 検索欄が出てから入力する（早すぎると文字が欄に入らないことがある）
  await page.getByTestId("search-input").fill("合計金額");
  await page.getByTestId("search-input").press("Enter");
  await page.locator(".search-hit").first().waitFor();
  await shot("13-ocr-search");
  await page.keyboard.press("Escape");
  const [oDl] = await Promise.all([page.waitForEvent("download"), page.getByTestId("save").click()]);
  const oText = [await lineCount(new Uint8Array(readFileSync(await oDl.path())), 1), await lineCount(new Uint8Array(readFileSync(await oDl.path())), 2)];
  check(oText[0].includes("合計金額") && oText[0].includes("Invoice") && oText[1].includes("議事録"), `読み取った文字が保存した PDF に入る（${oText[0].slice(0, 20)}…）`);

  // 証明書で電子署名し、署名した PDF を開き直して確かめる
  const forge = createRequire(join(root, "packages/engine/package.json"))("node-forge");
  const keys = forge.pki.rsa.generateKeyPair(2048);
  const cert = forge.pki.createCertificate();
  cert.publicKey = keys.publicKey;
  cert.serialNumber = "01";
  cert.validity.notBefore = new Date(Date.now() - 86400000);
  cert.validity.notAfter = new Date(Date.now() + 365 * 86400000);
  const certAttrs = [{ name: "commonName", value: "E2E Signer" }];
  cert.setSubject(certAttrs);
  cert.setIssuer(certAttrs);
  cert.sign(keys.privateKey, forge.md.sha256.create());
  const p12 = Buffer.from(forge.asn1.toDer(forge.pkcs12.toPkcs12Asn1(keys.privateKey, [cert], "secret", { algorithm: "aes256" })).getBytes(), "binary");
  await page.getByTestId("protect-menu").click();
  await page.getByTestId("menu-cert-sign").click();
  await page.getByTestId("certsign-file").setInputFiles({ name: "e2e.p12", mimeType: "application/x-pkcs12", buffer: p12 });
  await page.getByTestId("certsign-password").fill("wrong");
  await page.getByTestId("certsign-ok").click();
  await page.getByTestId("certsign-error").waitFor();
  check(true, "証明書のパスワードが違うとダイアログに表示する");
  await page.getByTestId("certsign-password").fill("secret");
  await page.locator(".modal").getByPlaceholder("例：承認しました").fill("E2E の確認");
  await shot("14-cert-sign");
  const [gDl] = await Promise.all([page.waitForEvent("download", { timeout: 60000 }), page.getByTestId("certsign-ok").click()]);
  const signed = readFileSync(await gDl.path());
  writeFileSync(join(out, "signed.pdf"), signed);
  check(signed.includes("/ByteRange") && signed.includes("adbe.pkcs7.detached"), `電子署名した PDF を保存する（${signed.length} バイト）`);
  const [chooserG] = await Promise.all([page.waitForEvent("filechooser"), page.getByTestId("open").click()]);
  await chooserG.setFiles([{ name: "signed.pdf", mimeType: "application/pdf", buffer: signed }]);
  await pageCount(2);
  await page.getByTestId("protect-menu").click();
  await page.getByTestId("menu-verify-signatures").click();
  const item = page.getByTestId("verify-item").first();
  await item.waitFor({ timeout: 30000 });
  const itemText = await item.innerText();
  check(itemText.includes("署名は有効です") && itemText.includes("E2E Signer") && itemText.includes("E2E の確認"), "署名した PDF を開いて署名が有効だと確かめる");
  await shot("15-verify-signatures");
  await page.keyboard.press("Escape");

  // 文字の直接編集：元の文字を書き換え、元に戻す・やり直す
  const [chooserT] = await Promise.all([page.waitForEvent("filechooser"), page.getByTestId("open").click()]);
  await chooserT.setFiles([join(fixtures, "letter-3.pdf")]);
  await pageCount(3);
  await page.getByTestId("protect-menu").click();
  await page.getByTestId("menu-edit-text").click();
  const block = page.locator(".viewer-page").first().getByTestId("text-edit-block").first();
  await block.click();
  const textInput = page.getByTestId("text-edit-input");
  check((await textInput.inputValue()) === "Letter 1ページ目", "クリックした文字を書き換え欄に出す");
  await textInput.fill("書き換えた見出し");
  await textInput.press("Enter");
  await page.locator(".viewer-page").first().getByTestId("text-edit-block").first().waitFor();
  await page.waitForFunction(() => document.querySelector(".viewer-page [data-testid=text-edit-block]")?.getAttribute("title")?.startsWith("書き換えた見出し"), null, { timeout: 15000 });
  await shot("16-edit-text");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Control+z");
  await page.keyboard.press("Control+y");
  const [tDl] = await Promise.all([page.waitForEvent("download"), page.getByTestId("save").click()]);
  const tText = await lineCount(new Uint8Array(readFileSync(await tDl.path())), 1);
  check(tText.includes("書き換えた見出し") && !tText.includes("Letter 1"), `書き換えた文字が保存した PDF に入る（${tText.slice(0, 20)}）`);

  // Word（.docx）に書き出す
  await page.getByTestId("export-menu").click();
  const [wDl] = await Promise.all([page.waitForEvent("download", { timeout: 60000 }), page.getByTestId("menu-word").click()]);
  const docx = unzipSync(new Uint8Array(readFileSync(await wDl.path())));
  const wordXml = new TextDecoder().decode(docx["word/document.xml"]);
  check(wordXml.includes("書き換えた見出し") && wordXml.includes("Letter 3") && (wordXml.match(/<w:sectPr>/g) ?? []).length === 3, "Word に書き出す（3ページ・文字が入る）");

  // Excel・PowerPoint に書き出す
  await page.getByTestId("export-menu").click();
  const [xDl] = await Promise.all([page.waitForEvent("download", { timeout: 60000 }), page.getByTestId("menu-excel").click()]);
  const xlsx = unzipSync(new Uint8Array(readFileSync(await xDl.path())));
  const xWorkbook = new TextDecoder().decode(xlsx["xl/workbook.xml"]);
  const xSheet1 = new TextDecoder().decode(xlsx["xl/worksheets/sheet1.xml"]);
  check((xWorkbook.match(/<sheet /g) ?? []).length === 3 && xSheet1.includes("書き換えた見出し"), "Excel に書き出す（ページごとのシートに文字が入る）");
  await page.getByTestId("export-menu").click();
  const [pDl] = await Promise.all([page.waitForEvent("download", { timeout: 60000 }), page.getByTestId("menu-powerpoint").click()]);
  const pptx = unzipSync(new Uint8Array(readFileSync(await pDl.path())));
  const pSlide1 = new TextDecoder().decode(pptx["ppt/slides/slide1.xml"]);
  check(Object.keys(pptx).filter((f) => /^ppt\/slides\/slide\d+\.xml$/.test(f)).length === 3 && pSlide1.includes("書き換えた見出し") && !!pptx["ppt/media/page1.png"], "PowerPoint に書き出す（ページごとのスライドに背景と文字）");

  // Office 文書：ブラウザー版では開き方を案内する
  const wordBytes = readFileSync(await wDl.path());
  const [chooserW] = await Promise.all([page.waitForEvent("filechooser"), page.getByTestId("open").click()]);
  await chooserW.setFiles([{ name: "報告書.docx", mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", buffer: wordBytes }]);
  await page.getByText(/デスクトップ版で PDF に変換して開けます/).waitFor();
  check(true, "ブラウザー版で Office 文書を開くと、デスクトップ版で変換できると案内する");

  // Office 文書：デスクトップ版（Tauri の呼び出しを模擬）では PDF に変換して開く
  {
    const desk = await browser.newPage({ viewport: { width: 1400, height: 900 } });
    desk.on("pageerror", (e) => errors.push(String(e)));
    const calls = [];
    await desk.exposeFunction("__e2eCall", (cmd, info) => void calls.push({ cmd, ...info }));
    await desk.exposeFunction("__e2eFile", (path) => [...(path.endsWith(".docx") ? wordBytes : readFileSync(join(fixtures, "letter-3.pdf")))]);
    await desk.addInitScript(() => {
      let cb = 1;
      window.__TAURI_INTERNALS__ = {
        metadata: { currentWindow: { label: "main" }, currentWebview: { windowLabel: "main", label: "main" } },
        transformCallback: () => cb++,
        unregisterCallback: () => {},
        convertFileSrc: (p) => p,
        invoke: async (cmd, args, options) => {
          if (cmd === "plugin:dialog|open") return ["C:\\docs\\報告書.docx"];
          if (cmd === "plugin:dialog|save") {
            await window.__e2eCall(cmd, { defaultPath: args?.options?.defaultPath });
            return null; // キャンセル
          }
          if (cmd === "plugin:fs|read_file") return window.__e2eFile(args.path);
          if (cmd === "convert_office_to_pdf") {
            await window.__e2eCall(cmd, { ext: options?.headers?.["x-file-ext"], size: args.byteLength });
            return new Uint8Array(await window.__e2eFile("converted.pdf")).buffer;
          }
          return null;
        },
      };
    });
    await desk.goto(url);
    await desk.getByTestId("home-open").click();
    await desk.getByTestId("page-count").getByText("3ページ", { exact: true }).waitFor({ timeout: 15000 });
    const conv = calls.find((c) => c.cmd === "convert_office_to_pdf");
    check(conv?.ext === "docx" && conv.size === wordBytes.length && (await desk.title()).includes("報告書"), `デスクトップ版では Office 文書を PDF に変換して開く（${conv?.ext}, ${conv?.size} バイト）`);
    // 変換した文書は元の文書に上書きせず、保存ダイアログを元の文書のフォルダーで開く
    await desk.getByTestId("save").click();
    for (let i = 0; i < 50 && !calls.some((c) => c.cmd === "plugin:dialog|save"); i++) await desk.waitForTimeout(100);
    const saveCall = calls.find((c) => c.cmd === "plugin:dialog|save");
    check(saveCall?.defaultPath === "C:\\docs\\報告書.pdf", `変換した文書の保存ダイアログは元の文書のフォルダーで開く（${saveCall?.defaultPath}）`);
    await desk.close();
  }

  // ページ全体を表示・画像から PDF（用紙サイズ・余白を選ぶ）
  {
    const mvp = await browser.newPage({ viewport: { width: 1400, height: 900 }, acceptDownloads: true });
    mvp.on("pageerror", (e) => errors.push(String(e)));
    await mvp.addInitScript(() => {
      delete window.showOpenFilePicker;
      delete window.showSaveFilePicker;
    });
    await mvp.goto(url);
    // 画像はブラウザーの canvas で作る（400×300 と 300×500 の PNG）
    const makePng = (w, h, color) =>
      mvp.evaluate(
        ([w, h, color]) => {
          const c = document.createElement("canvas");
          c.width = w;
          c.height = h;
          const g = c.getContext("2d");
          g.fillStyle = color;
          g.fillRect(0, 0, w, h);
          return c.toDataURL("image/png").split(",")[1];
        },
        [w, h, color],
      );
    const wide = Buffer.from(await makePng(400, 300, "#c00"), "base64");
    const tall = Buffer.from(await makePng(300, 500, "#00c"), "base64");
    const savePdf = async (name) => {
      const [dl] = await Promise.all([mvp.waitForEvent("download"), mvp.getByTestId("save").click()]);
      const path = join(out, name);
      await dl.saveAs(path);
      const d = await pdfjs.getDocument({ data: new Uint8Array(readFileSync(path)) }).promise;
      const sizes = [];
      for (let i = 1; i <= d.numPages; i++) {
        const v = (await d.getPage(i)).getViewport({ scale: 1 });
        sizes.push(`${Math.round(v.width)}×${Math.round(v.height)}`);
      }
      return sizes.join(",");
    };

    // A5・縦・余白 10mm で2枚 → どちらも A5 縦のページ
    const [ch1] = await Promise.all([mvp.waitForEvent("filechooser"), mvp.getByRole("button", { name: /画像からPDFを作成/ }).click()]);
    await ch1.setFiles([
      { name: "wide.png", mimeType: "image/png", buffer: wide },
      { name: "tall.png", mimeType: "image/png", buffer: tall },
    ]);
    await mvp.getByTestId("imglayout-paper").selectOption("A5");
    await mvp.getByTestId("imglayout-portrait").check();
    await mvp.getByTestId("imglayout-margin").fill("10");
    await mvp.getByTestId("imglayout-ok").click();
    await mvp.getByTestId("files-ok").click();
    await mvp.getByTestId("page-count").getByText("2ページ", { exact: true }).waitFor();
    const a5 = await savePdf("images-a5.pdf");
    check(a5 === "420×595,420×595", `画像から PDF：用紙サイズ・向き・余白を選んで作る（A5 縦：${a5}）`);

    // 画像と同じ大きさ・余白 5mm で1枚 → 400×300px（300×225pt）＋余白 14pt ずつ
    // 読み込み直してホーム画面から（開いている文書は作業の退避に残るだけ）
    await mvp.reload();
    const [ch2] = await Promise.all([mvp.waitForEvent("filechooser"), mvp.getByRole("button", { name: /画像からPDFを作成/ }).click()]);
    await ch2.setFiles([{ name: "wide.png", mimeType: "image/png", buffer: wide }]);
    await mvp.getByTestId("imglayout-paper").selectOption("image");
    await mvp.getByTestId("imglayout-margin").fill("5");
    await mvp.getByTestId("imglayout-ok").click();
    await mvp.getByTestId("page-count").getByText("1ページ", { exact: true }).waitFor();
    const fit = await savePdf("images-fit.pdf");
    check(fit === "328×253", `画像から PDF：画像と同じ大きさ＋余白（${fit}）`);

    // ページ全体を表示：縦長の Letter を開いて押すと、1ページがまるごと画面の高さに入る
    const [ch3] = await Promise.all([mvp.waitForEvent("filechooser"), mvp.getByTestId("open").click()]);
    await ch3.setFiles(join(fixtures, "letter-3.pdf"));
    // 保存したあとなので、破棄の確認は出ない
    await mvp.getByTestId("page-count").getByText("3ページ", { exact: true }).waitFor();
    await mvp.getByTestId("fit-width").click();
    const before = await mvp.locator(".zoom-value").innerText();
    await mvp.getByTestId("fit-page").click();
    await mvp.waitForTimeout(500);
    const after = await mvp.locator(".zoom-value").innerText();
    const box = await mvp.locator(".viewer .page-frame").first().boundingBox();
    const viewerH = await mvp.locator(".viewer").evaluate((el) => el.clientHeight);
    check(after !== before && box && box.height <= viewerH && box.height > viewerH * 0.8, `ページ全体を表示（${before} → ${after}、ページの高さ ${Math.round(box?.height ?? 0)}px / 画面 ${viewerH}px）`);
    await mvp.close();
  }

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
