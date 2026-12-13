/**
 * PDF → Word（.docx）変換（C-07）。ページの文字の行と画像から、編集できる Word 文書を組み立てる。
 *
 * レイアウトは近似：行を段落にまとめ（折り返しで続く行はつなげる）、文字の大きさ・色・太字と、
 * 段落の左の位置・上の間隔を写す。画像は段落として上から順に置く。ページごとにセクションを分け、用紙の大きさを保つ。
 * 文字のないページ（スキャンなど）は、ページ全体の画像を置く。
 */
import { strToU8, zipSync, zlibSync } from "fflate";
import type { PdfDocument, TextRect } from "./pdfium-engine";

export interface DocxText {
  kind: "text";
  /** ページの表示座標（左上原点、pt） */
  rect: TextRect;
  text: string;
  fontSize: number;
  color: [number, number, number];
  bold?: boolean;
}

export interface DocxImage {
  kind: "image";
  rect: TextRect;
  png: Uint8Array;
}

export interface DocxPage {
  width: number;
  height: number;
  items: (DocxText | DocxImage)[];
}

const TWIP = 20; // 1pt = 20 twip
const EMU = 12700; // 1pt = 12700 EMU

const esc = (s: string) =>
  s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    // XML で使えない制御文字
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f￾￿]/g, "");

const tw = (pt: number) => Math.max(0, Math.round(pt * TWIP));
const hex = ([r, g, b]: [number, number, number]) => [r, g, b].map((c) => c.toString(16).padStart(2, "0")).join("").toUpperCase();
const isCjk = (c: string) => /[　-ヿ㐀-鿿豈-﫿＀-￯]/.test(c);

interface Para {
  top: number;
  bottom: number;
  left: number;
  right: number;
  /** 行（同じ行に並ぶものはタブでつなぐ） */
  text: string;
  fontSize: number;
  color: [number, number, number];
  bold: boolean;
  lines: number;
  /** 同じ行に並ぶ2つ目以降の左端（タブの位置、ページの表示座標） */
  tabs: number[];
}

/** 行を段落にまとめる（rect の上から順に並べ、折り返しで続く行はつなげる） */
export function paragraphs(items: DocxText[]): Para[] {
  const sorted = [...items].sort((a, b) => a.rect.top - b.rect.top || a.rect.left - b.rect.left);
  // 同じ高さに並ぶ行（表の列など）をタブでつなぐ
  const groups: { top: number; bottom: number; items: DocxText[] }[] = [];
  for (const t of sorted) {
    const last = groups[groups.length - 1];
    const mid = (t.rect.top + t.rect.bottom) / 2;
    // 同じ高さで、横に重ならない
    if (last && mid > last.top && mid < last.bottom && last.items.every((x) => t.rect.left >= x.rect.right - 1 || t.rect.right <= x.rect.left + 1)) {
      last.items.push(t);
      last.bottom = Math.max(last.bottom, t.rect.bottom);
      continue;
    }
    groups.push({ top: t.rect.top, bottom: t.rect.bottom, items: [t] });
  }
  const rows: Para[] = groups.map((g) => {
    const items = g.items.sort((a, b) => a.rect.left - b.rect.left);
    const h = items[0];
    return {
      top: Math.min(...items.map((x) => x.rect.top)),
      bottom: g.bottom,
      left: h.rect.left,
      right: Math.max(...items.map((x) => x.rect.right)),
      text: items.map((x) => x.text).join("\t"),
      fontSize: h.fontSize,
      color: h.color,
      bold: !!h.bold,
      lines: 1,
      tabs: items.slice(1).map((x) => x.rect.left),
    };
  });
  const widest = Math.max(0, ...rows.map((r) => r.right));
  const out: Para[] = [];
  for (const r of rows) {
    const p = out[out.length - 1];
    if (
      p &&
      !p.text.includes("\t") &&
      !r.text.includes("\t") &&
      Math.abs(p.fontSize - r.fontSize) < 0.6 &&
      p.bold === r.bold &&
      p.color.every((c, k) => Math.abs(c - r.color[k]) < 8) &&
      Math.abs(r.left - p.left) < p.fontSize * 2 &&
      r.top - p.bottom < p.fontSize * 0.9 &&
      // 前の行が右端近くまで続いている（折り返し）
      p.right > widest - p.fontSize * 3
    ) {
      const a = p.text[p.text.length - 1] ?? "";
      const b = r.text[0] ?? "";
      if (a === "-" && /[a-z]/i.test(b)) p.text = p.text.slice(0, -1) + r.text;
      else p.text += isCjk(a) || isCjk(b) ? r.text : ` ${r.text}`;
      p.bottom = r.bottom;
      p.right = r.right;
      p.lines++;
      continue;
    }
    out.push({ ...r });
  }
  return out;
}

function runXml(text: string, p: { fontSize: number; color: [number, number, number]; bold: boolean }): string {
  const sz = Math.max(2, Math.round(p.fontSize * 2));
  const rPr = `<w:rPr>${p.bold ? "<w:b/>" : ""}${p.color.some((c) => c > 0) ? `<w:color w:val="${hex(p.color)}"/>` : ""}<w:sz w:val="${sz}"/><w:szCs w:val="${sz}"/></w:rPr>`;
  return text
    .split("\t")
    .map((part, i) => `${i ? `<w:r>${rPr}<w:tab/></w:r>` : ""}${part ? `<w:r>${rPr}<w:t xml:space="preserve">${esc(part)}</w:t></w:r>` : ""}`)
    .join("");
}

/** PDF のページから .docx を作る */
export function buildDocx(pages: DocxPage[], { title = "" }: { title?: string } = {}): Uint8Array {
  const media: Record<string, Uint8Array> = {};
  const rels: string[] = [];
  let imageNo = 0;
  const body: string[] = [];

  pages.forEach((page, pi) => {
    const texts = page.items.filter((x): x is DocxText => x.kind === "text");
    const images = page.items.filter((x): x is DocxImage => x.kind === "image");
    const all = page.items.map((x) => x.rect);
    // 余白：中身の外側（ただし 18〜72pt）
    const marginLeft = Math.min(72, Math.max(18, Math.min(page.width, ...all.map((r) => r.left)) - 2));
    const marginRight = Math.min(72, Math.max(18, page.width - Math.max(0, ...all.map((r) => r.right)) - 2));
    const marginTop = Math.min(72, Math.max(18, Math.min(page.height, ...all.map((r) => r.top)) - 2));
    const marginBottom = 18;
    const usable = page.width - marginLeft - marginRight;

    type Block = { top: number; xml: (prevBottom: number) => string; bottom: number };
    const blocks: Block[] = [];
    for (const p of paragraphs(texts)) {
      blocks.push({
        top: p.top,
        bottom: p.bottom,
        xml: (prev) => {
          const before = Math.max(0, p.top - prev);
          const indent = Math.max(0, p.left - marginLeft);
          const tabs = p.tabs.length ? `<w:tabs>${p.tabs.map((x) => `<w:tab w:val="left" w:pos="${tw(x - marginLeft)}"/>`).join("")}</w:tabs>` : "";
          return `<w:p><w:pPr>${tabs}<w:spacing w:before="${tw(before)}" w:after="0" w:line="${Math.round(p.fontSize * 1.2 * TWIP)}" w:lineRule="atLeast"/><w:ind w:left="${tw(indent)}"/></w:pPr>${runXml(p.text, p)}</w:p>`;
        },
      });
    }
    for (const img of images) {
      const id = ++imageNo;
      const name = `image${id}.png`;
      media[`word/media/${name}`] = img.png;
      rels.push(`<Relationship Id="rIdImg${id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/${name}"/>`);
      let w = img.rect.right - img.rect.left;
      let h = img.rect.bottom - img.rect.top;
      if (w > usable) {
        h *= usable / w;
        w = usable;
      }
      blocks.push({
        top: img.rect.top,
        bottom: img.rect.top + h,
        xml: (prev) => {
          const before = Math.max(0, img.rect.top - prev);
          const indent = Math.max(0, Math.min(img.rect.left - marginLeft, usable - w));
          const cx = Math.round(w * EMU);
          const cy = Math.round(h * EMU);
          return (
            `<w:p><w:pPr><w:spacing w:before="${tw(before)}" w:after="0"/><w:ind w:left="${tw(indent)}"/></w:pPr><w:r><w:drawing>` +
            `<wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="${cx}" cy="${cy}"/><wp:docPr id="${id}" name="Picture ${id}"/>` +
            `<a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">` +
            `<pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:nvPicPr><pic:cNvPr id="${id}" name="${name}"/><pic:cNvPicPr/></pic:nvPicPr>` +
            `<pic:blipFill><a:blip r:embed="rIdImg${id}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>` +
            `<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic>` +
            `</a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>`
          );
        },
      });
    }
    blocks.sort((a, b) => a.top - b.top);
    let prev = marginTop;
    const xml = blocks.map((b) => {
      const x = b.xml(prev);
      prev = Math.max(prev, b.bottom);
      return x;
    });
    if (!xml.length) xml.push("<w:p/>");
    const sect = `<w:sectPr><w:pgSz w:w="${tw(page.width)}" w:h="${tw(page.height)}"${page.width > page.height ? ' w:orient="landscape"' : ""}/><w:pgMar w:top="${tw(marginTop)}" w:right="${tw(marginRight)}" w:bottom="${tw(marginBottom)}" w:left="${tw(marginLeft)}" w:header="0" w:footer="0" w:gutter="0"/></w:sectPr>`;
    body.push(...xml);
    // 最後のページの区切りは body の末尾に置く。それ以外は空の段落にセクションの区切りを付ける
    body.push(pi === pages.length - 1 ? sect : `<w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="20" w:lineRule="exact"/>${sect}</w:pPr></w:p>`);
  });

  const document =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n` +
    `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"><w:body>${body.join("")}</w:body></w:document>`;
  const styles =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n` +
    `<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:docDefaults><w:rPrDefault><w:rPr>` +
    `<w:rFonts w:ascii="Yu Gothic" w:hAnsi="Yu Gothic" w:eastAsia="Yu Gothic" w:cs="Arial"/><w:sz w:val="21"/><w:szCs w:val="21"/><w:lang w:val="en-US" w:eastAsia="ja-JP"/>` +
    `</w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="0" w:line="240" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>` +
    `<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style></w:styles>`;
  const files: Record<string, Uint8Array> = {
    "[Content_Types].xml": strToU8(
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
        `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/>` +
        `<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>` +
        `<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>` +
        `<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/></Types>`,
    ),
    "_rels/.rels": strToU8(
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
        `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>` +
        `<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/></Relationships>`,
    ),
    "docProps/core.xml": strToU8(
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>${esc(title)}</dc:title></cp:coreProperties>`,
    ),
    "word/document.xml": strToU8(document),
    "word/styles.xml": strToU8(styles),
    "word/_rels/document.xml.rels": strToU8(
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
        `<Relationship Id="rIdStyles" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>${rels.join("")}</Relationships>`,
    ),
    ...media,
  };
  return zipSync(files, { level: 6 });
}

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (const b of bytes) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** RGBA の画素を PNG（RGB、8bit）にする */
export function encodePng(width: number, height: number, rgba: Uint8Array): Uint8Array {
  const raw = new Uint8Array((width * 3 + 1) * height);
  for (let y = 0; y < height; y++) {
    const row = y * (width * 3 + 1);
    for (let x = 0; x < width; x++) {
      const s = (y * width + x) * 4;
      const d = row + 1 + x * 3;
      raw[d] = rgba[s];
      raw[d + 1] = rgba[s + 1];
      raw[d + 2] = rgba[s + 2];
    }
  }
  const chunk = (type: string, data: Uint8Array) => {
    const out = new Uint8Array(12 + data.length);
    const v = new DataView(out.buffer);
    v.setUint32(0, data.length);
    out.set(strToU8(type), 4);
    out.set(data, 8);
    v.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
    return out;
  };
  const ihdr = new Uint8Array(13);
  const v = new DataView(ihdr.buffer);
  v.setUint32(0, width);
  v.setUint32(4, height);
  ihdr.set([8, 2, 0, 0, 0], 8);
  const parts = [new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", zlibSync(raw, { level: 6 })), chunk("IEND", new Uint8Array())];
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

/** スキャンなど文字のないページを画像にするときの解像度（1pt あたりの画素） */
const SCAN_SCALE = 2;

/** PDF 全体を .docx にする */
export function pdfToDocx(doc: PdfDocument, { title = "", onPage }: { title?: string; onPage?: (done: number, total: number) => void } = {}): Uint8Array {
  const pages: DocxPage[] = [];
  for (let i = 0; i < doc.pageCount; i++) {
    const { width, height } = doc.pageSize(i);
    const items: DocxPage["items"] = doc.textBlocks(i, { nested: true }).map((b) => ({
      kind: "text" as const,
      rect: b.rect,
      text: b.text,
      fontSize: b.fontSize,
      color: b.color,
      bold: /bold|black|heavy|w[6-9]/i.test(b.fontName),
    }));
    if (items.length) {
      for (const img of doc.pageImages(i)) items.push({ kind: "image", rect: img.rect, png: encodePng(img.width, img.height, img.rgba) });
    } else {
      const r = doc.render(i, SCAN_SCALE);
      items.push({ kind: "image", rect: { left: 0, top: 0, right: width, bottom: height }, png: encodePng(r.width, r.height, r.rgba) });
    }
    pages.push({ width, height, items });
    onPage?.(i + 1, doc.pageCount);
  }
  return buildDocx(pages, { title });
}
