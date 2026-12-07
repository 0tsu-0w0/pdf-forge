/**
 * 技術検証スクリプト：PDFium(WASM) と qpdf(WASM) で要件の主要操作ができるかを確かめる。
 *
 * 実行: pnpm spike
 * 前提: python3 spike/fixtures/generate.py でテスト用PDFを生成済みであること
 * 出力: spike/out/ に生成PDF・プレビューPNG・結果（results.json）
 */
import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { PNG } from "pngjs";
import { FontSubsetter, PdfiumEngine, type PdfDocument } from "@pdf-forge/engine";

const require = createRequire(import.meta.url);
const here = dirname(fileURLToPath(import.meta.url));
const fixtures = join(here, "fixtures");
const out = join(here, "out");
mkdirSync(out, { recursive: true });

const A4 = { width: 595.28, height: 841.89 };
const results: { name: string; ok: boolean; ms: number; detail: string; known?: boolean }[] = [];

function fixture(name: string): Uint8Array {
  const p = join(fixtures, name);
  if (!existsSync(p)) throw new Error(`${p} がありません。python3 spike/fixtures/generate.py を実行してください`);
  return new Uint8Array(readFileSync(p));
}

function savePng(doc: PdfDocument, page: number, file: string, scale = 0.6) {
  const { width, height, rgba } = doc.render(page, scale);
  const png = new PNG({ width, height });
  png.data = Buffer.from(rgba);
  writeFileSync(join(out, file), PNG.sync.write(png));
}

/** @param knownFailure 既知の失敗（結果には残すが、終了コードには影響させない） */
async function check(name: string, fn: () => string | Promise<string>, knownFailure = false) {
  const t0 = performance.now();
  try {
    const detail = await fn();
    results.push({ name, ok: true, ms: Math.round(performance.now() - t0), detail });
  } catch (e) {
    results.push({ name, ok: false, ms: Math.round(performance.now() - t0), detail: String((e as Error).message ?? e), known: knownFailure });
  }
  const r = results.at(-1)!;
  console.log(`${r.ok ? "OK " : r.known ? "NG*" : "NG "} ${r.name} (${r.ms}ms) ${r.detail}`);
}

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(msg);
}

const fmt = (s: { width: number; height: number }) => `${s.width.toFixed(1)}x${s.height.toFixed(1)}pt`;

// ---- qpdf (WASM) ----
type Qpdf = { callMain(args: string[]): number; FS: { writeFile(p: string, d: Uint8Array): void; readFile(p: string): Uint8Array } };
async function qpdfRun(
  args: string[],
  input?: Uint8Array,
): Promise<{ code: number; stdout: string; read: (p: string) => Uint8Array }> {
  const createModule = (await import("@neslinesli93/qpdf-wasm")).default as unknown as (o: object) => Promise<Qpdf>;
  // Emscripten の既定出力は生成時の console.log を掴むため、一時的に差し替えて出力を集める
  let stdout = "";
  const { log, error } = console;
  console.log = console.error = (...a: unknown[]) => void (stdout += a.join(" ") + "\n");
  try {
    const q = await createModule({
      noInitialRun: true,
      wasmBinary: readFileSync(require.resolve("@neslinesli93/qpdf-wasm/dist/qpdf.wasm")),
    });
    if (input) q.FS.writeFile("/in.pdf", input);
    let code = 0;
    try {
      code = q.callMain(args);
    } catch (e) {
      code = (e as { status?: number }).status ?? 1;
    }
    return { code, stdout, read: (p) => q.FS.readFile(p) };
  } finally {
    console.log = log;
    console.error = error;
  }
}

async function qpdfCheck(bytes: Uint8Array): Promise<string> {
  const r = await qpdfRun(["--check", "/in.pdf"], bytes);
  // 0 = 正常, 3 = 警告あり
  assert(r.code === 0 || r.code === 3, `qpdf --check 失敗 (code=${r.code}): ${r.stdout.slice(0, 300)}`);
  return r.code === 0 ? "qpdf: 問題なし" : "qpdf: 警告あり";
}

// ---- 実行 ----
const t0 = performance.now();
const engine = await PdfiumEngine.create(readFileSync(require.resolve("@embedpdf/pdfium/pdfium.wasm")));
console.log(`PDFium 初期化 ${Math.round(performance.now() - t0)}ms`);

const jp = fixture("jp-100.pdf");
const letter = fixture("letter-3.pdf");
const land = fixture("landscape-2.pdf");
const heavy = fixture("heavy-100.pdf");
const font = new Uint8Array(
  readFileSync(require.resolve("@expo-google-fonts/noto-sans-jp/400Regular/NotoSansJP_400Regular.ttf")),
);

await check("1. 日本語PDFの表示・テキスト抽出", () => {
  const doc = engine.open(jp);
  assert(doc.pageCount === 100, `ページ数=${doc.pageCount}`);
  const text = doc.extractText(0);
  assert(text.includes("吾輩は猫である"), `抽出テキスト: ${text.slice(0, 60)}`);
  savePng(doc, 0, "01-jp-page1.png");
  doc.close();
  return `100ページ、抽出OK「${text.slice(0, 12)}…」`;
});

await check("1b. 描画速度（100ページのサムネイル 幅約120px）", () => {
  const doc = engine.open(jp);
  const t = performance.now();
  for (let i = 0; i < doc.pageCount; i++) doc.render(i, 0.2);
  const ms = performance.now() - t;
  const t2 = performance.now();
  doc.render(0, 2);
  const big = performance.now() - t2;
  doc.close();
  return `サムネイル100枚 ${Math.round(ms)}ms（1枚 ${(ms / 100).toFixed(1)}ms）／ 200%表示1ページ ${Math.round(big)}ms`;
});

await check("2. PDF結合（3ファイル → 105ページ）", async () => {
  const doc = engine.createEmpty();
  for (const b of [jp, letter, land]) {
    const src = engine.open(b);
    doc.importPages(src);
    src.close();
  }
  const bytes = doc.save();
  doc.close();
  writeFileSync(join(out, "02-merged.pdf"), bytes);
  const re = engine.open(bytes);
  assert(re.pageCount === 105, `ページ数=${re.pageCount}`);
  assert(re.extractText(100).includes("Letter"), "結合後の101ページ目が Letter でない");
  re.close();
  return `${(bytes.byteLength / 1024).toFixed(0)}KB / ${await qpdfCheck(bytes)}`;
});

await check("3. 削除・挿入（他PDF/空白）・並べ替え・回転", async () => {
  const doc = engine.open(jp);
  const lt = engine.open(letter);
  for (let i = 59; i >= 50; i--) doc.deletePage(i); // 51〜60ページ目を削除 → 90
  doc.importPages(lt, [1], 10); // 11ページ目に Letter の2ページ目 → 91
  doc.insertBlankPage(0, A4); // 先頭に空白 → 92
  doc.movePages([91], 1); // 最後のページを2番目へ
  doc.setRotation(2, 1); // 3ページ目を90°回転
  const bytes = doc.save();
  doc.close();
  lt.close();
  writeFileSync(join(out, "03-edited.pdf"), bytes);
  const re = engine.open(bytes);
  assert(re.pageCount === 92, `ページ数=${re.pageCount}`);
  assert(re.extractText(0).trim() === "", "先頭が空白ページでない");
  assert(re.extractText(1).includes("第100ページ"), `2ページ目=${re.extractText(1).slice(0, 20)}`);
  assert(re.extractText(12).includes("Letter 2"), `13ページ目=${re.extractText(12).slice(0, 20)}`);
  savePng(re, 2, "03-rotated.png", 0.4);
  re.close();
  return `92ページ / ${await qpdfCheck(bytes)}`;
});

await check("4. ページサイズ変更（Letter・横A4 → 縦A4、縦横比を保って収める）", async () => {
  const results: string[] = [];
  for (const [name, b] of [["letter", letter], ["landscape", land]] as const) {
    const src = engine.open(b);
    const before = src.pageSize(0);
    const doc = src.resized(A4, "fit");
    const bytes = doc.save();
    doc.close();
    src.close();
    writeFileSync(join(out, `04-resized-${name}.pdf`), bytes);
    const re = engine.open(bytes);
    const after = re.pageSize(0);
    assert(Math.abs(after.width - A4.width) < 0.5 && Math.abs(after.height - A4.height) < 0.5, `サイズ=${fmt(after)}`);
    assert(re.extractText(0).length > 0, "サイズ変更後にテキストが抽出できない");
    savePng(re, 0, `04-resized-${name}.png`, 0.4);
    re.close();
    results.push(`${name}: ${fmt(before)}→${fmt(after)}`);
    results.push(await qpdfCheck(bytes));
  }
  return results.join(" / ");
});

await check("5. 日本語テキストの追加（Noto Sans JP 埋め込み）", async () => {
  const doc = engine.open(land);
  const before = land.byteLength;
  const f = doc.loadFont(font);
  doc.addText(0, f, "追加した日本語テキスト：承認済み 2026年12月7日", 60, 80, 24);
  const bytes = doc.save();
  doc.close();
  writeFileSync(join(out, "05-text-added.pdf"), bytes);
  const re = engine.open(bytes);
  const text = re.extractText(0);
  assert(text.includes("承認済み"), `抽出テキスト: ${text}`);
  savePng(re, 0, "05-text-added.png", 0.6);
  re.close();
  return `ファイルサイズ ${(before / 1024).toFixed(0)}KB → ${(bytes.byteLength / 1024).toFixed(0)}KB（フォント全体 ${(font.byteLength / 1024).toFixed(0)}KB）/ ${await qpdfCheck(bytes)}`;
});

await check("5b. 日本語テキストの追加（使用文字だけにサブセット化して埋め込み）", async () => {
  const subsetter = await FontSubsetter.create(readFileSync(require.resolve("harfbuzzjs/dist/harfbuzz-subset.wasm")));
  const text = "追加した日本語テキスト：承認済み 2026年12月7日";
  const t = performance.now();
  const sub = subsetter.subset(font, text);
  const subsetMs = performance.now() - t;
  const doc = engine.open(land);
  const f = doc.loadFont(sub);
  doc.addText(0, f, text, 60, 80, 24);
  const bytes = doc.save();
  doc.close();
  writeFileSync(join(out, "05b-text-subset.pdf"), bytes);
  const re = engine.open(bytes);
  assert(re.extractText(0).includes("承認済み"), `抽出テキスト: ${re.extractText(0)}`);
  savePng(re, 0, "05b-text-subset.png", 0.6);
  re.close();
  return `フォント ${(font.byteLength / 1024).toFixed(0)}KB → ${(sub.byteLength / 1024).toFixed(1)}KB（${Math.round(subsetMs)}ms）/ PDF ${(land.byteLength / 1024).toFixed(0)}KB → ${(bytes.byteLength / 1024).toFixed(0)}KB / ${await qpdfCheck(bytes)}`;
});

await check("6. 墨消し（1ページ目の見出しを削除）", async () => {
  const doc = engine.open(jp);
  const { height } = doc.pageSize(0);
  const changed = doc.redactRect(0, { left: 40, bottom: height - 70, right: 560, top: height - 40 });
  assert(changed, "変更なし");
  const bytes = doc.save();
  doc.close();
  writeFileSync(join(out, "06-redacted.pdf"), bytes);
  const re = engine.open(bytes);
  const text = re.extractText(0);
  assert(!text.includes("日本語の見出し"), "墨消し後も見出しの文字が残っている");
  assert(text.includes("吾輩"), "本文まで消えている");
  savePng(re, 0, "06-redacted.png", 0.6);
  re.close();
  return `見出しの文字データが消えたことを確認 / ${await qpdfCheck(bytes)}`;
});

await check("7. パスワード保護（暗号化して保存）", async () => {
  const doc = engine.open(letter);
  assert(doc.setEncryption("user-pass", "owner-pass"), "EPDF_SetEncryption が失敗");
  const bytes = doc.save();
  doc.close();
  writeFileSync(join(out, "07-encrypted.pdf"), bytes);
  let blocked = false;
  try {
    engine.open(bytes).close();
  } catch {
    blocked = true;
  }
  assert(blocked, "パスワードなしで開けてしまう");
  const re = engine.open(bytes, "user-pass");
  assert(re.pageCount === 3, "パスワード付きで開けない");
  re.close();
  const info = await qpdfRun(["--show-encryption", "--password=user-pass", "/in.pdf"], bytes);
  const method = info.stdout.match(/stream encryption method: (\S+)/)?.[1] ?? "不明";
  const extract = info.stdout.match(/extract for any purpose: (\S+)/)?.[1] ?? "不明";
  return `パスワードなしでは開けない・ありで開ける / 暗号方式=${method}（AESv3＝AES-256）/ コピー許可=${extract}`;
});

await check("8. 性能（画像入り100ページ・約22MB を読み込み→結合→保存）", async () => {
  const t1 = performance.now();
  const doc = engine.open(heavy);
  const open = performance.now() - t1;
  const t2 = performance.now();
  doc.render(0, 1.5);
  const render = performance.now() - t2;
  const t3 = performance.now();
  const src = engine.open(jp);
  doc.importPages(src);
  const bytes = doc.save();
  const save = performance.now() - t3;
  src.close();
  doc.close();
  const mem = process.memoryUsage();
  return `読込 ${Math.round(open)}ms / 1ページ描画 ${Math.round(render)}ms / 結合+保存 ${Math.round(save)}ms（${(bytes.byteLength / 1048576).toFixed(1)}MB）/ プロセスメモリ ${(mem.rss / 1048576).toFixed(0)}MB`;
});

function brokenXref(src: Uint8Array): Uint8Array {
  // startxref の数値（xref の位置）を、桁数を変えずに誤った値にする
  const s = Buffer.from(src).toString("latin1");
  const m = s.match(/startxref\s+(\d+)\s+%%EOF\s*$/);
  assert(m, "startxref が見つからない");
  const wrong = String(Math.floor(Number(m[1]) / 2)).padStart(m[1].length, "0");
  return new Uint8Array(Buffer.from(s.slice(0, m.index) + m[0].replace(m[1], wrong), "latin1"));
}

await check("9a. 壊れたPDF（xref の位置が誤り）を PDFium で開く", () => {
  const re = engine.open(brokenXref(letter));
  const pages = re.pageCount;
  const text = re.extractText(2);
  re.close();
  assert(pages === 3 && text.includes("Letter 3"), `ページ数=${pages}`);
  return "PDFium が自前で相互参照表を再構築して3ページとも開けた";
});

await check("9b. 壊れたPDFを qpdf(WASM) で修復", async () => {
  const r = await qpdfRun(["/in.pdf", "/out.pdf"], brokenXref(letter));
  assert(r.code === 0 || r.code === 3, `qpdf 修復失敗 code=${r.code}: ${r.stdout.trim().slice(0, 200)}`);
  return `修復成功（code=${r.code}）`;
}, true);

await check("10. 出力PDFを別実装（pdf.js）で開けるか", async () => {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const files: [string, number, string][] = [
    ["02-merged.pdf", 105, "吾輩"],
    ["03-edited.pdf", 92, "吾輩"],
    ["04-resized-letter.pdf", 3, "Letter"],
    ["04-resized-landscape.pdf", 2, "横向き"],
    ["05b-text-subset.pdf", 2, "承認済み"],
    ["06-redacted.pdf", 100, "吾輩"],
  ];
  for (const [file, pages, needle] of files) {
    const data = new Uint8Array(readFileSync(join(out, file)));
    const doc = await pdfjs.getDocument({ data, verbosity: 0 }).promise;
    assert(doc.numPages === pages, `${file}: ページ数=${doc.numPages}`);
    let found = false;
    for (let i = 1; i <= Math.min(doc.numPages, 3) && !found; i++) {
      const tc = await (await doc.getPage(i)).getTextContent();
      found = tc.items.map((it) => ("str" in it ? it.str : "")).join("").includes(needle);
    }
    assert(found, `${file}: 「${needle}」が抽出できない`);
    await doc.cleanup();
  }
  return `${files.length}ファイルすべて pdf.js で開けてテキストも一致`;
});

writeFileSync(join(out, "results.json"), JSON.stringify(results, null, 2));
const ng = results.filter((r) => !r.ok).length;
const unexpected = results.filter((r) => !r.ok && !r.known).length;
console.log(`\n${results.length - ng}/${results.length} 項目 OK（NG* は既知の失敗）`);
process.exit(unexpected ? 1 : 0);
