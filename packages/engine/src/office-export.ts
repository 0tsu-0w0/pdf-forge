/**
 * PDF → Excel（.xlsx）・PowerPoint（.pptx）の書き出し（C-07）。
 *
 * - Excel：ページごとにシートを作り、文字の行を表の行に、文字の左端の位置を列に分けて入れる（数字は数値のセルにする）
 * - PowerPoint：ページごとにスライドを作り、文字を除いたページの画像を背景に置いて、その上に文字を編集できるテキストボックスで置く
 */
import { strToU8, zipSync } from "fflate";
import { encodePng } from "./docx";
import type { PdfDocument, TextBlock } from "./pdfium-engine";

const esc = (s: string) =>
  s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f￾￿]/g, "");
const XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n`;
const hex = ([r, g, b]: [number, number, number]) => [r, g, b].map((c) => c.toString(16).padStart(2, "0")).join("").toUpperCase();
const isBold = (fontName: string) => /bold|black|heavy|w[6-9]/i.test(fontName);
const coreXml = (title: string) =>
  `${XML}<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>${esc(title)}</dc:title></cp:coreProperties>`;
const CORE_REL = `<Relationship Id="rIdCore" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>`;
const CORE_TYPE = `<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>`;

// ---------- Excel ----------

export interface SheetCell {
  text: string;
  bold?: boolean;
}

export interface SheetData {
  name: string;
  /** 行ごとのセル（null は空のセル） */
  rows: (SheetCell | null)[][];
  /** 列の幅（pt） */
  widths: number[];
}

const NUMBER = /^[-+]?(\d{1,3}(,\d{3})+|\d+)(\.\d+)?$/;

/** 列番号（0 始まり）→ A, B, …, Z, AA … */
export function columnName(i: number): string {
  let s = "";
  for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
}

/**
 * ページの文字の行を表にする。高さが重なる行を1行にまとめ、列は「表の行」（いちばん多い個数の文字が横に並ぶ行）の
 * 並び順と中心の位置から決める（右寄せの数字なども同じ列に入る）。行の間が大きく空いていれば空の行を1つ入れる
 */
export function blocksToTable(blocks: Pick<TextBlock, "text" | "rect" | "fontSize" | "fontName">[]): { rows: (SheetCell | null)[][]; widths: number[] } {
  type Item = Pick<TextBlock, "text" | "rect" | "fontSize" | "fontName">;
  const items = blocks.filter((b) => b.text.trim()).sort((a, b) => a.rect.top - b.rect.top || a.rect.left - b.rect.left);
  if (!items.length) return { rows: [], widths: [] };
  const size = items.map((b) => b.fontSize).sort((a, b) => a - b)[Math.floor(items.length / 2)];
  // 行：高さが重なり、横に重ならないもの
  const groups: { top: number; bottom: number; items: Item[] }[] = [];
  for (const b of items) {
    const g = groups[groups.length - 1];
    const mid = (b.rect.top + b.rect.bottom) / 2;
    if (g && mid > g.top && mid < g.bottom && g.items.every((x) => b.rect.left >= x.rect.right - 1 || b.rect.right <= x.rect.left + 1)) {
      g.items.push(b);
      g.bottom = Math.max(g.bottom, b.rect.bottom);
      continue;
    }
    groups.push({ top: b.rect.top, bottom: b.rect.bottom, items: [b] });
  }
  for (const g of groups) g.items.sort((a, c) => a.rect.left - c.rect.left);
  // 列：いちばん多い個数（同じなら多いほう）で並ぶ行から、列ごとの中心・左端・右端を求める
  const counts = new Map<number, number>();
  for (const g of groups) if (g.items.length > 1) counts.set(g.items.length, (counts.get(g.items.length) ?? 0) + 1);
  const n = [...counts.entries()].sort((a, b) => b[1] - a[1] || b[0] - a[0])[0]?.[0] ?? 1;
  const center = (b: Item) => (b.rect.left + b.rect.right) / 2;
  const cols = Array.from({ length: n }, (_, k) => {
    const xs = groups.filter((g) => g.items.length === n).map((g) => g.items[k]);
    return xs.length
      ? { center: xs.reduce((t, b) => t + center(b), 0) / xs.length, left: Math.min(...xs.map((b) => b.rect.left)), right: Math.max(...xs.map((b) => b.rect.right)) }
      : { center: 0, left: Infinity, right: -Infinity };
  });
  const nearest = (b: Item) => {
    // 左端が最初の列より左なら最初の列（見出し・本文など）
    if (n === 1 || b.rect.left <= cols[0].left + size) return 0;
    let best = 0;
    for (let k = 1; k < n; k++) if (Math.abs(center(b) - cols[k].center) < Math.abs(center(b) - cols[best].center)) best = k;
    return best;
  };
  // 行の間の空き：ふつうの間隔の倍ほど空いていれば空の行を入れる
  const gaps = groups.slice(1).map((g, i) => g.top - groups[i].bottom).sort((a, b) => a - b);
  const usual = gaps.length ? gaps[Math.floor(gaps.length / 2)] : 0;
  const rows: (SheetCell | null)[][] = [];
  groups.forEach((g, gi) => {
    if (gi > 0 && g.top - groups[gi - 1].bottom > Math.max(size * 1.8, usual * 1.8)) rows.push([]);
    const row: (SheetCell | null)[] = [];
    let last = -1;
    g.items.forEach((b, k) => {
      let c = g.items.length === n ? k : nearest(b);
      if (c <= last && g.items.length <= n) c = Math.min(n - 1, last + 1);
      c = Math.max(c, Math.min(last, n - 1));
      while (row.length <= c) row.push(null);
      const cell = row[c];
      row[c] = cell ? { text: `${cell.text} ${b.text}`, bold: cell.bold } : { text: b.text, bold: isBold(b.fontName) };
      last = c;
    });
    rows.push(row);
  });
  const widths = cols.map((c, k) => {
    if (!Number.isFinite(c.left)) return size * 6;
    const next = k + 1 < n && Number.isFinite(cols[k + 1].left) ? cols[k + 1].left : c.right;
    return Math.max(size * 5, Math.max(c.right, next) - c.left);
  });
  return { rows, widths };
}

function sheetXml(sheet: SheetData): string {
  // 列の幅：標準の文字（11pt）1文字ぶん ≒ 5.6pt
  const cols = sheet.widths.length
    ? `<cols>${sheet.widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${Math.min(100, Math.max(4, Math.round((w / 5.6) * 10) / 10))}" customWidth="1"/>`).join("")}</cols>`
    : "";
  const rows = sheet.rows
    .map((row, r) => {
      const cells = row
        .map((c, i) => {
          if (!c) return "";
          const ref = `${columnName(i)}${r + 1}`;
          const s = c.bold ? ' s="1"' : "";
          const t = c.text.trim();
          if (NUMBER.test(t)) return `<c r="${ref}"${s}><v>${Number(t.replace(/,/g, ""))}</v></c>`;
          return `<c r="${ref}" t="inlineStr"${s}><is><t xml:space="preserve">${esc(c.text)}</t></is></c>`;
        })
        .join("");
      return `<row r="${r + 1}">${cells}</row>`;
    })
    .join("");
  return `${XML}<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">${cols}<sheetData>${rows}</sheetData></worksheet>`;
}

/** シート名（31 文字まで、使えない文字を除き、重ならない） */
function sheetNames(names: string[]): string[] {
  const used = new Set<string>();
  return names.map((n) => {
    const base = n.replace(/[[\]:*?/\\]/g, "").slice(0, 28) || "Sheet";
    let name = base;
    for (let k = 2; used.has(name.toLowerCase()); k++) name = `${base}(${k})`;
    used.add(name.toLowerCase());
    return name;
  });
}

export function buildXlsx(sheets: SheetData[], { title = "" }: { title?: string } = {}): Uint8Array {
  const list = sheets.length ? sheets : [{ name: "Sheet1", rows: [], widths: [] }];
  const names = sheetNames(list.map((s) => s.name));
  const files: Record<string, Uint8Array> = {
    "[Content_Types].xml": strToU8(
      `${XML}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>` +
        `<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>` +
        `<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>` +
        list.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join("") +
        `${CORE_TYPE}</Types>`,
    ),
    "_rels/.rels": strToU8(
      `${XML}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>${CORE_REL}</Relationships>`,
    ),
    "docProps/core.xml": strToU8(coreXml(title)),
    "xl/workbook.xml": strToU8(
      `${XML}<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>` +
        names.map((n, i) => `<sheet name="${esc(n)}" sheetId="${i + 1}" r:id="rIdSheet${i + 1}"/>`).join("") +
        `</sheets></workbook>`,
    ),
    "xl/_rels/workbook.xml.rels": strToU8(
      `${XML}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
        list.map((_, i) => `<Relationship Id="rIdSheet${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join("") +
        `<Relationship Id="rIdStyles" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`,
    ),
    "xl/styles.xml": strToU8(
      `${XML}<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
        `<fonts count="2"><font><sz val="11"/><name val="Yu Gothic"/><family val="3"/><charset val="128"/></font><font><b/><sz val="11"/><name val="Yu Gothic"/><family val="3"/><charset val="128"/></font></fonts>` +
        `<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>` +
        `<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>` +
        `<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>` +
        `<cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/></cellXfs>` +
        `<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`,
    ),
  };
  list.forEach((s, i) => (files[`xl/worksheets/sheet${i + 1}.xml`] = strToU8(sheetXml(s))));
  return zipSync(files, { level: 6 });
}

/** PDF 全体を .xlsx にする（ページごとにシート） */
export function pdfToXlsx(doc: PdfDocument, { title = "", onPage }: { title?: string; onPage?: (done: number, total: number) => void } = {}): Uint8Array {
  const sheets: SheetData[] = [];
  for (let i = 0; i < doc.pageCount; i++) {
    const { rows, widths } = blocksToTable(doc.textBlocks(i, { nested: true }));
    sheets.push({
      name: `${i + 1}ページ`,
      rows: rows.length ? rows : [[{ text: "このページには文字がありません（スキャンしたページは、OCR で文字を読み取ってから書き出してください）" }]],
      widths,
    });
    onPage?.(i + 1, doc.pageCount);
  }
  return buildXlsx(sheets, { title });
}

// ---------- PowerPoint ----------

const EMU = 12700; // 1pt
const NS = `xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"`;
const EMPTY_TREE = `<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>`;

export interface SlideText {
  /** スライドの座標（左上原点、pt） */
  x: number;
  y: number;
  width: number;
  height: number;
  text: string;
  fontSize: number;
  color: [number, number, number];
  bold?: boolean;
}

export interface SlideData {
  /** 背景の画像（PNG）と置く範囲（pt） */
  background?: { png: Uint8Array; x: number; y: number; width: number; height: number };
  texts: SlideText[];
}

const THEME =
  `${XML}<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="pdf-forge"><a:themeElements>` +
  `<a:clrScheme name="pdf-forge"><a:dk1><a:srgbClr val="000000"/></a:dk1><a:lt1><a:srgbClr val="FFFFFF"/></a:lt1><a:dk2><a:srgbClr val="1F2328"/></a:dk2><a:lt2><a:srgbClr val="EEECE1"/></a:lt2>` +
  `<a:accent1><a:srgbClr val="4472C4"/></a:accent1><a:accent2><a:srgbClr val="ED7D31"/></a:accent2><a:accent3><a:srgbClr val="A5A5A5"/></a:accent3><a:accent4><a:srgbClr val="FFC000"/></a:accent4>` +
  `<a:accent5><a:srgbClr val="5B9BD5"/></a:accent5><a:accent6><a:srgbClr val="70AD47"/></a:accent6><a:hlink><a:srgbClr val="0563C1"/></a:hlink><a:folHlink><a:srgbClr val="954F72"/></a:folHlink></a:clrScheme>` +
  `<a:fontScheme name="pdf-forge"><a:majorFont><a:latin typeface="Yu Gothic"/><a:ea typeface="Yu Gothic"/><a:cs typeface=""/></a:majorFont><a:minorFont><a:latin typeface="Yu Gothic"/><a:ea typeface="Yu Gothic"/><a:cs typeface=""/></a:minorFont></a:fontScheme>` +
  `<a:fmtScheme name="pdf-forge"><a:fillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:fillStyleLst>` +
  `<a:lnStyleLst><a:ln w="6350"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln><a:ln w="12700"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln><a:ln w="19050"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln></a:lnStyleLst>` +
  `<a:effectStyleLst><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle></a:effectStyleLst>` +
  `<a:bgFillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:bgFillStyleLst></a:fmtScheme>` +
  `</a:themeElements></a:theme>`;

const emu = (pt: number) => Math.round(pt * EMU);

function slideXml(slide: SlideData): string {
  let id = 2;
  const shapes: string[] = [];
  if (slide.background) {
    const b = slide.background;
    shapes.push(
      `<p:pic><p:nvPicPr><p:cNvPr id="${id++}" name="ページの画像"/><p:cNvPicPr><a:picLocks noChangeAspect="1"/></p:cNvPicPr><p:nvPr/></p:nvPicPr>` +
        `<p:blipFill><a:blip r:embed="rIdBg"/><a:stretch><a:fillRect/></a:stretch></p:blipFill>` +
        `<p:spPr><a:xfrm><a:off x="${emu(b.x)}" y="${emu(b.y)}"/><a:ext cx="${emu(b.width)}" cy="${emu(b.height)}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr></p:pic>`,
    );
  }
  for (const t of slide.texts) {
    const n = id++;
    const sz = Math.min(400000, Math.max(100, Math.round(t.fontSize * 100)));
    const fill = `<a:solidFill><a:srgbClr val="${hex(t.color)}"/></a:solidFill>`;
    shapes.push(
      `<p:sp><p:nvSpPr><p:cNvPr id="${n}" name="テキスト ${n}"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr>` +
        `<p:spPr><a:xfrm><a:off x="${emu(t.x)}" y="${emu(t.y)}"/><a:ext cx="${emu(Math.max(1, t.width))}" cy="${emu(Math.max(1, t.height))}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/></p:spPr>` +
        `<p:txBody><a:bodyPr wrap="none" lIns="0" tIns="0" rIns="0" bIns="0" anchor="t"><a:noAutofit/></a:bodyPr><a:lstStyle/>` +
        `<a:p><a:r><a:rPr lang="ja-JP" altLang="en-US" sz="${sz}"${t.bold ? ' b="1"' : ""} dirty="0">${fill}<a:latin typeface="Yu Gothic"/><a:ea typeface="Yu Gothic"/></a:rPr><a:t>${esc(t.text)}</a:t></a:r></a:p></p:txBody></p:sp>`,
    );
  }
  return `${XML}<p:sld ${NS}><p:cSld><p:spTree>${EMPTY_TREE}${shapes.join("")}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>`;
}

/** スライドの大きさは pt。PowerPoint の範囲（1〜56 インチ）に収める */
export function buildPptx(slides: SlideData[], size: { width: number; height: number }, { title = "" }: { title?: string } = {}): Uint8Array {
  const clamp = (pt: number) => Math.min(56 * 72, Math.max(72, pt));
  const cx = emu(clamp(size.width));
  const cy = emu(clamp(size.height));
  const list = slides.length ? slides : [{ texts: [] }];
  const rel = (id: string, type: string, target: string) => `<Relationship Id="${id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${type}" Target="${target}"/>`;
  const rels = (items: string[]) => strToU8(`${XML}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${items.join("")}</Relationships>`);
  const files: Record<string, Uint8Array> = {
    "[Content_Types].xml": strToU8(
      `${XML}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/>` +
        `<Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>` +
        `<Override PartName="/ppt/slideMasters/slideMaster1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideMaster+xml"/>` +
        `<Override PartName="/ppt/slideLayouts/slideLayout1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml"/>` +
        `<Override PartName="/ppt/theme/theme1.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/>` +
        list.map((_, i) => `<Override PartName="/ppt/slides/slide${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>`).join("") +
        `${CORE_TYPE}</Types>`,
    ),
    "_rels/.rels": rels([rel("rId1", "officeDocument", "ppt/presentation.xml"), CORE_REL]),
    "docProps/core.xml": strToU8(coreXml(title)),
    "ppt/presentation.xml": strToU8(
      `${XML}<p:presentation ${NS} saveSubsetFonts="1"><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rIdMaster"/></p:sldMasterIdLst>` +
        `<p:sldIdLst>${list.map((_, i) => `<p:sldId id="${256 + i}" r:id="rIdSlide${i + 1}"/>`).join("")}</p:sldIdLst>` +
        `<p:sldSz cx="${cx}" cy="${cy}"/><p:notesSz cx="6858000" cy="9144000"/><p:defaultTextStyle><a:defPPr><a:defRPr lang="ja-JP"/></a:defPPr></p:defaultTextStyle></p:presentation>`,
    ),
    "ppt/_rels/presentation.xml.rels": rels([
      rel("rIdMaster", "slideMaster", "slideMasters/slideMaster1.xml"),
      rel("rIdTheme", "theme", "theme/theme1.xml"),
      ...list.map((_, i) => rel(`rIdSlide${i + 1}`, "slide", `slides/slide${i + 1}.xml`)),
    ]),
    "ppt/slideMasters/slideMaster1.xml": strToU8(
      `${XML}<p:sldMaster ${NS}><p:cSld><p:bg><p:bgRef idx="1001"><a:schemeClr val="bg1"/></p:bgRef></p:bg><p:spTree>${EMPTY_TREE}</p:spTree></p:cSld>` +
        `<p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>` +
        `<p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rIdLayout"/></p:sldLayoutIdLst><p:txStyles><p:titleStyle><a:lvl1pPr><a:defRPr sz="3200"/></a:lvl1pPr></p:titleStyle><p:bodyStyle><a:lvl1pPr><a:defRPr sz="1800"/></a:lvl1pPr></p:bodyStyle><p:otherStyle><a:lvl1pPr><a:defRPr sz="1800"/></a:lvl1pPr></p:otherStyle></p:txStyles></p:sldMaster>`,
    ),
    "ppt/slideMasters/_rels/slideMaster1.xml.rels": rels([rel("rIdLayout", "slideLayout", "../slideLayouts/slideLayout1.xml"), rel("rIdTheme", "theme", "../theme/theme1.xml")]),
    "ppt/slideLayouts/slideLayout1.xml": strToU8(
      `${XML}<p:sldLayout ${NS} type="blank" preserve="1"><p:cSld name="白紙"><p:spTree>${EMPTY_TREE}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sldLayout>`,
    ),
    "ppt/slideLayouts/_rels/slideLayout1.xml.rels": rels([rel("rIdMaster", "slideMaster", "../slideMasters/slideMaster1.xml")]),
    "ppt/theme/theme1.xml": strToU8(THEME),
  };
  list.forEach((s, i) => {
    files[`ppt/slides/slide${i + 1}.xml`] = strToU8(slideXml(s));
    const items = [rel("rIdLayout", "slideLayout", "../slideLayouts/slideLayout1.xml")];
    if (s.background) {
      files[`ppt/media/page${i + 1}.png`] = s.background.png;
      items.push(rel("rIdBg", "image", `../media/page${i + 1}.png`));
    }
    files[`ppt/slides/_rels/slide${i + 1}.xml.rels`] = rels(items);
  });
  return zipSync(files, { level: 6 });
}

/** 背景の画像の解像度（1pt あたりの画素。長い辺は MAX_BG_PX まで） */
const BG_SCALE = 2;
const MAX_BG_PX = 3000;

/**
 * PDF 全体を .pptx にする（ページごとにスライド）。background は同じ PDF をもう1つ開いたもの（文字を除いて背景の画像にする）。
 * スライドの大きさは最初のページに合わせ、ほかのページは縦横比を保って収める
 */
export function pdfToPptx(
  doc: PdfDocument,
  background: PdfDocument,
  { title = "", onPage }: { title?: string; onPage?: (done: number, total: number) => void } = {},
): Uint8Array {
  const first = doc.pageCount ? doc.pageSize(0) : { width: 720, height: 405 };
  const slides: SlideData[] = [];
  for (let i = 0; i < doc.pageCount; i++) {
    const { width, height } = doc.pageSize(i);
    const s = Math.min(first.width / width, first.height / height);
    const ox = (first.width - width * s) / 2;
    const oy = (first.height - height * s) / 2;
    background.removeAllText(i);
    const scale = Math.min(BG_SCALE, MAX_BG_PX / Math.max(width, height));
    const r = background.render(i, scale);
    const texts: SlideText[] = doc.textBlocks(i, { nested: true }).map((b) => {
      const w = b.rect.right - b.rect.left;
      const h = b.rect.bottom - b.rect.top;
      const size = b.fontSize * s;
      return {
        // テキストボックスは文字の上の余白ぶん上から始まるので、少し上にずらす
        x: ox + b.rect.left * s,
        y: oy + b.rect.top * s - size * 0.12,
        width: w * s * 1.08 + size,
        height: Math.max(h * s, size * 1.2),
        text: b.text,
        fontSize: size,
        color: b.color,
        bold: isBold(b.fontName),
      };
    });
    slides.push({ background: { png: encodePng(r.width, r.height, r.rgba), x: ox, y: oy, width: width * s, height: height * s }, texts });
    onPage?.(i + 1, doc.pageCount);
  }
  return buildPptx(slides, first, { title });
}
