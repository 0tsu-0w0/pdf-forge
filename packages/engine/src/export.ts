/**
 * 文書モデル（DocumentState）から PDF を組み立てる。
 *
 * - 元PDFのページは、サイズ変更がなければそのまま取り込み（文字・ベクター・注釈を保つ）、/Rotate で回転する。
 * - サイズ変更があれば、注釈を焼き込んだ元ページをフォームXObjectとして新しい用紙に拡大縮小して描く。
 * - 追加したテキスト・画像は、画面と同じ配置計算（core の pageGeometry / textBaselines）で置く。
 */
import {
  addRotation,
  annotationOpacity,
  annotationPaths,
  apply,
  contentToDisplayMatrix,
  type Annotation,
  type AnnotPath,
  chain,
  compose,
  displayRotation,
  invert,
  IDENTITY,
  pageGeometry,
  decorationChars,
  decorationItems,
  backgroundItems,
  documentOutline,
  remapOutline,
  formatDate,
  parseHexColor,
  rotate,
  rotateMargins,
  scale,
  textBaselines,
  translate,
  type DecorationContext,
  type DecorationItem,
  type DocumentMetadata,
  type DocumentState,
  type OutlineItem,
  type SecuritySpec,
  type Margins,
  type Matrix,
  type Rotation,
  type PageRef,
  type AnnotRect,
  type FieldDef,
  type StampAnnotation,
  createdFieldValues,
  stampChars,
  stampLines,
} from "@pdf-forge/core";
import type { FontSubsetter } from "./font-subset";
import { appearanceStream, type AnnotSpec, type FieldSpec, type FormText, type PageEditor, type PathSeg, type PdfDocument, type PdfiumEngine, type VectorPath } from "./pdfium-engine";

export interface ExportSource {
  bytes: Uint8Array;
  password?: string;
}

export interface ExportImage {
  bytes: Uint8Array;
  kind: "png" | "jpeg";
}

export interface ExportOptions {
  /** 追加テキスト用のフォント（テキストがあるときは必須） */
  font?: { bytes: Uint8Array; subsetter: FontSubsetter };
  title?: string;
  /** 進み具合（書き出したページ数 / 全ページ数）。ときどき呼ばれる */
  onProgress?: (done: number, total: number) => void;
  /** 中止の合図。中止されたら AbortError を投げる */
  signal?: AbortSignal;
  /** ページ番号・ヘッダーの {date} {file} に入れる値（画面のプレビューと同じものを渡す） */
  decorationContext?: DecorationContext;
  /** 文書情報。文書（state.metadata）・title より優先 */
  metadata?: DocumentMetadata;
  /** 元ファイルのしおりを引き継ぐか（既定は引き継ぐ） */
  outline?: boolean;
  /** パスワード保護。省略時は文書（state.security）の設定 */
  security?: SecuritySpec | null;
  /** false なら、元ファイルに直接書き込む保存をしない（常にページを取り込み直す） */
  inPlace?: boolean;
}

/** PDF の権限ビット（P 値）。印刷は bit3 と bit12、内容のコピーは bit5 */
export function permissionBits(s: Pick<SecuritySpec, "allowPrint" | "allowCopy">): number {
  let p = -4;
  if (!s.allowPrint) p &= ~(4 | 2048);
  if (!s.allowCopy) p &= ~16;
  return p;
}

/** 長い書き出しの途中で、ほかの処理（中止の合図など）を受け付けるための間隔（ミリ秒） */
const YIELD_INTERVAL = 50;

export class ExportAbortedError extends Error {
  override name = "AbortError";
  constructor() {
    super("書き出しを中止しました");
  }
}

export async function exportDocument(
  engine: PdfiumEngine,
  state: DocumentState,
  sources: ReadonlyMap<string, ExportSource>,
  images: ReadonlyMap<string, ExportImage>,
  options: ExportOptions = {},
): Promise<Uint8Array> {
  const opened = new Map<string, PdfDocument>();
  const flattened = new Map<string, PdfDocument>();

  const openSource = (id: string, cache: Map<string, PdfDocument>) => {
    let doc = cache.get(id);
    if (!doc) {
      const src = sources.get(id);
      if (!src) throw new Error(`元ファイル ${id} が見つかりません`);
      doc = engine.open(src.bytes, src.password ?? "");
      // フォームに入力した値を入れてから使う（取り込み・焼き込みのどちらでも見た目に出る）
      const values = state.formValues?.[id];
      if (values && Object.keys(values).length) drawFormTexts(doc, doc.fillForm(values), options);
      cache.set(id, doc);
    }
    return doc;
  };

  // 1つの元ファイルのページを、そのままの順番ですべて使っている（サイズ変更なし）なら、元ファイルに直接書き込んで保存する。
  // ページを取り込み直すと、フォームの欄のつながり（ラジオボタンのグループなど）や文書全体の設定が失われるため
  const inPlace = inPlaceSource(state, sources, options);
  const out = inPlace ? openSource(inPlace, opened) : engine.createEmpty();
  if (inPlace && out.pageCount !== state.pages.length) {
    opened.delete(inPlace);
    out.close();
    return exportDocument(engine, { ...state }, sources, images, { ...options, outline: options.outline ?? true, inPlace: false });
  }

  const pageCount = state.pages.length;
  const ctx: DecorationContext = options.decorationContext ?? { date: formatDate(new Date()), fileName: options.title ?? "" };
  let lastYield = performance.now();
  const checkpoint = async (done: number, force = false) => {
    if (!force && performance.now() - lastYield < YIELD_INTERVAL) return;
    options.onProgress?.(done, pageCount);
    await new Promise((r) => setTimeout(r, 0));
    lastYield = performance.now();
    if (options.signal?.aborted) throw new ExportAbortedError();
  };

  const createdFields: FieldDef[] = [];
  let usedNames: Set<string> | null = null;
  try {
    if (options.signal?.aborted) throw new ExportAbortedError();
    const font = loadFontIfNeeded(out, state, options, ctx);

    for (let i = 0; i < pageCount; i++) {
      await checkpoint(i);
      const page = state.pages[i];
      const g = pageGeometry(page);
      // ページの「表示座標（y上向き、原点は表示の左下）」→ PDF のページ座標
      let userFromDisplay: Matrix = IDENTITY;

      if (page.content.kind === "pdf" && !page.resize) {
        const src = openSource(page.content.sourceId, opened);
        const info = src.pageInfo(page.content.index);
        if (!inPlace) out.importPages(src, [page.content.index], i);
        const total = addRotation(info.rotation, page.rotation);
        out.setRotation(i, (total / 90) as 0 | 1 | 2 | 3);
        const box = croppedBox(info.mediaBox, info.rotation, page.crop);
        if (page.crop) out.setPageBox(i, box);
        userFromDisplay = invert(displayFromUser(box, total));
      } else if (page.content.kind === "pdf") {
        const content = page.content;
        const src = openSource(content.sourceId, opened);
        const info = src.pageInfo(content.index);
        // 注釈・フォームは XObject に入らないので、別に開いた写しで焼き込んでから使う
        const flat = flattened.get(content.sourceId) ?? openSource(content.sourceId, flattened);
        flat.flattenPage(content.index);
        const total = addRotation(info.rotation, page.rotation);
        // 取り込む範囲（XObject の BBox）を切り抜いた範囲にする。同じページを別の切り抜きで使うこともあるので毎回設定する
        const box = croppedBox(info.mediaBox, info.rotation, page.crop);
        flat.setPageBox(content.index, box, true);
        const m = chain(
          displayFromUser(box, total),
          scale(g.scaleX, g.scaleY),
          translate(g.offsetX, g.size.height - g.offsetY - g.content.height * g.scaleY),
        );
        out.insertBlankPage(i, g.size);
        out.editPage(i, (e) => e.drawPage(flat, content.index, m));
      } else {
        out.insertBlankPage(i, g.size);
      }

      const under = backgroundItems(state, i);
      if (under.length) placeDecorations(out, i, under, g.size.height, userFromDisplay, images, font, true);
      if (page.overlays.length) placeOverlays(out, i, page, g.size.height, userFromDisplay, images, font);
      const contentToPage = chain(contentToDisplayMatrix(page), [1, 0, 0, -1, 0, g.size.height], userFromDisplay);
      if (page.annotations?.length) placeAnnotations(out, i, page, contentToPage, images, font);
      if (page.fields?.length) {
        // 複製したページなどで名前が重なれば、後のものに番号を付けて別の欄にする
        usedNames ??= new Set(out.formFields().map((f) => f.name));
        const fields = page.fields.map((f) => {
          let name = f.name;
          for (let n = 2; usedNames!.has(name); n++) name = `${f.name}_${n}`;
          usedNames!.add(name);
          return name === f.name ? f : { ...f, name };
        });
        out.addFormFields(i, fields.map((f) => fieldSpec(f, contentToPage)));
        createdFields.push(...fields);
      }
      const items = decorationItems(state, i, ctx);
      if (items.length) placeDecorations(out, i, items, g.size.height, userFromDisplay, images, font);
    }

    await checkpoint(pageCount, true);
    // 作った入力欄に最初の値を入れる（日本語などはページに描く）
    const fieldValues = createdFieldValues(createdFields);
    if (Object.keys(fieldValues).length) drawFormTexts(out, out.fillForm(fieldValues), options);
    if (inPlace && state.outline) {
      // しおりを編集していれば、元ファイルのしおりを置き換える
      out.clearOutline();
      const outline = documentOutline(state, new Map());
      if (outline.length) out.addOutline(outline);
    } else if (options.outline !== false && !inPlace) {
      // 元ファイルのしおりを、残ったページに付け替えて引き継ぐ
      const outlines = new Map<string, OutlineItem[]>();
      for (const p of state.pages) {
        if (p.content.kind === "pdf" && !outlines.has(p.content.sourceId)) outlines.set(p.content.sourceId, openSource(p.content.sourceId, opened).outline());
      }
      const outline = documentOutline(state, outlines);
      if (outline.length) out.addOutline(outline);
    }
    applyDocInfo(out, state, options);
    return out.save();
  } finally {
    if (!inPlace) out.close();
    for (const d of opened.values()) d.close();
    for (const d of flattened.values()) d.close();
  }
}

/** 元ファイルに直接書き込んで保存できるなら、その元ファイルの id */
function inPlaceSource(state: DocumentState, sources: ReadonlyMap<string, ExportSource>, options: ExportOptions): string | null {
  if (options.inPlace === false || options.outline === false || !state.pages.length) return null;
  const first = state.pages[0].content;
  if (first.kind !== "pdf") return null;
  const id = first.sourceId;
  if (sources.get(id)?.password) return null;
  const ok = state.pages.every((p, i) => p.content.kind === "pdf" && p.content.sourceId === id && p.content.index === i && !p.resize);
  return ok ? id : null;
}

/** 文書情報とパスワード保護を付ける（options が文書の設定より優先） */
export function applyDocInfo(out: PdfDocument, state: DocumentState, options: Pick<ExportOptions, "title" | "metadata" | "security"> = {}): void {
  const meta = { title: options.title, ...dropEmpty(state.metadata), ...dropEmpty(options.metadata) };
  if (meta.title) out.setMeta("Title", meta.title);
  if (meta.author) out.setMeta("Author", meta.author);
  if (meta.subject) out.setMeta("Subject", meta.subject);
  if (meta.keywords) out.setMeta("Keywords", meta.keywords);
  const sec = options.security !== undefined ? options.security : state.security;
  if (sec && (sec.userPassword || sec.ownerPassword)) {
    if (!out.setEncryption(sec.userPassword, sec.ownerPassword || sec.userPassword, permissionBits(sec))) {
      throw new Error("パスワードを設定できませんでした");
    }
  }
}

/**
 * 書き出した PDF（パスワードなし）を、ページの組ごとの PDF に分ける。
 * 文書情報とパスワード保護は state（と options）の設定をそれぞれに付ける。
 */
export async function splitDocument(
  engine: PdfiumEngine,
  pdf: Uint8Array,
  parts: number[][],
  state: DocumentState,
  options: Pick<ExportOptions, "title" | "metadata" | "security" | "signal" | "onProgress"> = {},
): Promise<Uint8Array[]> {
  const src = engine.open(pdf);
  try {
    const outline = src.outline();
    const result: Uint8Array[] = [];
    for (const [k, pages] of parts.entries()) {
      if (options.signal?.aborted) throw new ExportAbortedError();
      const out = engine.createEmpty();
      try {
        out.importPages(src, pages);
        const local = remapOutline(outline, (p) => {
          const i = pages.indexOf(p);
          return i >= 0 ? i : null;
        });
        if (local.length) out.addOutline(local);
        applyDocInfo(out, state, options);
        result.push(out.save());
      } finally {
        out.close();
      }
      options.onProgress?.(k + 1, parts.length);
      await new Promise((r) => setTimeout(r, 0));
    }
    return result;
  } finally {
    src.close();
  }
}

type Box = { left: number; bottom: number; right: number; top: number };

/** 元ページの範囲から、切り抜き（元ページの表示の向きで持っている量）を削った範囲 */
function croppedBox(box: Box, sourceRotation: Rotation, crop: Margins | null | undefined): Box {
  if (!crop) return { ...box };
  const u = rotateMargins(crop, ((360 - sourceRotation) % 360) as Rotation);
  return { left: box.left + u.left, bottom: box.bottom + u.bottom, right: box.right - u.right, top: box.top - u.top };
}

function dropEmpty<T extends object>(o: T | undefined): Partial<T> {
  return Object.fromEntries(Object.entries(o ?? {}).filter(([, v]) => typeof v === "string" && v.trim())) as Partial<T>;
}

/** 回転なしのページ座標 → 表示座標（y上向き） */
function displayFromUser(box: { left: number; bottom: number; right: number; top: number }, rotation: 0 | 90 | 180 | 270): Matrix {
  return compose(translate(-box.left, -box.bottom), displayRotation(rotation, box.right - box.left, box.top - box.bottom));
}

function loadFontIfNeeded(out: PdfDocument, state: DocumentState, options: ExportOptions, ctx: DecorationContext): number | null {
  let chars = decorationChars(state, ctx);
  for (const p of state.pages) {
    for (const o of p.overlays) if (o.type === "text") chars += o.text;
    for (const a of p.annotations ?? []) if (a.type === "stamp") chars += stampChars(a);
  }
  chars = chars.replace(/\s/g, "");
  if (!chars) return null;
  if (!options.font) throw new Error("テキストを書き出すためのフォントがありません");
  const subset = options.font.subsetter.subset(options.font.bytes, chars + " ");
  return out.loadFont(subset);
}

function placeDecorations(
  out: PdfDocument,
  index: number,
  items: DecorationItem[],
  pageHeight: number,
  userFromDisplay: Matrix,
  images: ReadonlyMap<string, ExportImage>,
  font: number | null,
  under = false,
) {
  out.editPage(
    index,
    (e) => {
    for (const it of items) {
      if (it.kind === "rect") {
        const m = chain(translate(it.x - it.width / 2, pageHeight - it.y - it.height / 2), userFromDisplay);
        const pt = (x: number, y: number) => apply(m, x, y);
        const [a, b, c, d] = [pt(0, 0), pt(it.width, 0), pt(it.width, it.height), pt(0, it.height)];
        e.addPath({ segs: [["M", ...a], ["L", ...b], ["L", ...c], ["L", ...d], ["Z"]], fill: parseHexColor(it.color), opacity: it.opacity });
        continue;
      }
      // (x, y) を中心に回す。表示座標は y 下向きなので、y 上向きに直してから回す
      const place = chain(rotate(it.angle), translate(it.x, pageHeight - it.y), userFromDisplay);
      if (it.kind === "text") {
        if (font === null) continue;
        const w = out.measureText(font, it.text, it.fontSize);
        e.addText(font, it.text, it.fontSize, compose(translate(-w * it.align, -it.baselineShift), place), parseHexColor(it.color), it.opacity);
      } else {
        const img = images.get(it.imageId);
        if (!img) throw new Error(`画像 ${it.imageId} が見つかりません`);
        e.addImage(img.bytes, img.kind, chain(scale(it.width, it.height), translate(-it.width / 2, -it.height / 2), place), it.opacity);
      }
    }
    },
    { under },
  );
}

function placeOverlays(
  out: PdfDocument,
  index: number,
  page: PageRef,
  pageHeight: number,
  userFromDisplay: Matrix,
  images: ReadonlyMap<string, ExportImage>,
  font: number | null,
) {
  out.editPage(index, (e) => {
    for (const o of page.overlays) {
      if (o.type === "text") {
        if (font === null) continue;
        const rgb = parseHexColor(o.color);
        for (const { line, dy } of textBaselines(o.text, o.fontSize)) {
          if (!line.trim()) continue;
          e.addText(font, line, o.fontSize, compose(translate(o.x, pageHeight - o.y - dy), userFromDisplay), rgb);
        }
      } else {
        const img = images.get(o.imageId);
        if (!img) throw new Error(`画像 ${o.imageId} が見つかりません`);
        e.addImage(
          img.bytes,
          img.kind,
          chain(scale(o.width, o.height), translate(o.x, pageHeight - o.y - o.height), userFromDisplay),
        );
      }
    }
  });
}

const rgb = (hex: string) => parseHexColor(hex);

/** 注釈の形を、ページ座標の図形に */
function toVector(paths: AnnotPath[], m: Matrix, opacity: number): VectorPath[] {
  const k = Math.sqrt(Math.abs(m[0] * m[3] - m[1] * m[2]));
  return paths.map((p) => ({
    segs: p.segs.map((seg): PathSeg => {
      if (seg[0] === "Z") return ["Z"];
      const n: number[] = [];
      for (let j = 1; j < seg.length; j += 2) n.push(...apply(m, seg[j] as number, seg[j + 1] as number));
      return [seg[0], ...n] as PathSeg;
    }),
    ...(p.stroke && { stroke: { rgb: rgb(p.stroke.color), width: p.stroke.width * k } }),
    ...(p.fill && { fill: rgb(p.fill) }),
    opacity,
  }));
}

function boundsOf(paths: VectorPath[]): { left: number; bottom: number; right: number; top: number } {
  const xs: number[] = [];
  const ys: number[] = [];
  let pad = 0;
  for (const p of paths) {
    pad = Math.max(pad, (p.stroke?.width ?? 0) / 2 + 1);
    for (const seg of p.segs) {
      for (let j = 1; j < seg.length; j += 2) {
        xs.push(seg[j] as number);
        ys.push(seg[j + 1] as number);
      }
    }
  }
  return { left: Math.min(...xs) - pad, bottom: Math.min(...ys) - pad, right: Math.max(...xs) + pad, top: Math.max(...ys) + pad };
}

/**
 * 注釈を付ける。m は元ページの座標 → PDF のページ座標。
 * 確定（フラット化）済みのものはページの中身として描き、それ以外は PDF の注釈にする（見た目も付ける）。
 */
function placeAnnotations(out: PdfDocument, index: number, page: PageRef, m: Matrix, images: ReadonlyMap<string, ExportImage>, font: number | null) {
  const list = page.annotations ?? [];
  const flat = list.filter((a) => a.flattened);
  if (flat.length) {
    out.editPage(index, (e) => {
      for (const a of flat) {
        if (a.type === "stamp") drawStamp(out, e, a, m, images, font);
        else for (const p of toVector(annotationPaths(a), m, annotationOpacity(a))) e.addPath(p);
      }
    });
  }
  const live = list.filter((a) => !a.flattened);
  out.addAnnotations(
    index,
    live.flatMap((a) => (a.type === "stamp" ? [] : [annotSpec(a, m)])),
  );
  for (const a of live) {
    if (a.type !== "stamp") continue;
    out.addStamp(index, { rect: rectBounds(a.rect, m), color: rgb(a.color), contents: [a.label, a.sub].filter(Boolean).join(" ") }, (e) => drawStamp(out, e, a, m, images, font));
  }
}

/** 元ページの座標の矩形を、ページ座標で囲む矩形に */
function rectBounds(r: AnnotRect, m: Matrix): { left: number; bottom: number; right: number; top: number } {
  const pts = [apply(m, r.left, r.top), apply(m, r.right, r.top), apply(m, r.left, r.bottom), apply(m, r.right, r.bottom)];
  const xs = pts.map((p) => p[0]);
  const ys = pts.map((p) => p[1]);
  return { left: Math.min(...xs), bottom: Math.min(...ys), right: Math.max(...xs), top: Math.max(...ys) };
}

/** スタンプを描く（枠・文字・画像）。m は元ページの座標 → ページ座標 */
function drawStamp(doc: PdfDocument, e: PageEditor, a: StampAnnotation, m: Matrix, images: ReadonlyMap<string, ExportImage>, font: number | null) {
  for (const p of toVector(annotationPaths(a), m, 1)) e.addPath(p);
  const r = a.rect;
  if (a.imageId) {
    const img = images.get(a.imageId);
    if (!img) throw new Error(`画像 ${a.imageId} が見つかりません`);
    // 単位正方形（y上向き）→ 元ページの矩形（上下を反転）→ ページ座標
    e.addImage(img.bytes, img.kind, chain([r.right - r.left, 0, 0, -(r.bottom - r.top), r.left, r.bottom], m));
    return;
  }
  if (font === null) throw new Error("スタンプの文字を書き出すためのフォントがありません");
  for (const line of stampLines(a)) {
    const w = doc.measureText(font, line.text, line.size);
    e.addText(font, line.text, line.size, chain([1, 0, 0, -1, line.x - w / 2, line.y], m), rgb(a.color));
  }
}

/** 作った入力欄の、書き出す形 */
function fieldSpec(f: FieldDef, m: Matrix): FieldSpec {
  return {
    type: f.type,
    name: f.name,
    rect: rectBounds(f.rect, m),
    ...(f.multiline ? { multiline: true } : {}),
    ...(f.required ? { required: true } : {}),
    ...(f.options ? { options: f.options } : {}),
    ...(f.type === "checkbox" && f.value === true ? { checked: true } : {}),
  };
}

function annotSpec(a: Annotation, m: Matrix): AnnotSpec {
  const paths = toVector(annotationPaths(a), m, 1);
  const k = Math.sqrt(Math.abs(m[0] * m[3] - m[1] * m[2]));
  const base = { rect: boundsOf(paths), color: rgb(a.color), opacity: annotationOpacity(a), appearance: appearanceStream(paths) };
  const pt = (p: [number, number]) => apply(m, p[0], p[1]);
  switch (a.type) {
    case "shape":
      if (a.shape === "rect") return { ...base, subtype: "square", borderWidth: a.width * k };
      if (a.shape === "ellipse") return { ...base, subtype: "circle", borderWidth: a.width * k };
      // 直線・矢印は手書きの線として持つ（見た目は appearance）
      return { ...base, subtype: "ink", borderWidth: a.width * k, ink: paths.map((p) => p.segs.filter((s) => s[0] !== "Z").map((s) => [s[1], s[2]] as [number, number])) };
    case "ink":
      return { ...base, subtype: "ink", borderWidth: a.width * k, ink: a.strokes.map((s) => s.map(pt)) };
    case "markup":
      return {
        ...base,
        subtype: a.kind,
        // 左上・右上・左下・右下（元ページの座標で。ページ座標では回転していることがある）
        quads: a.rects.map((r) => [...pt([r.left, r.top]), ...pt([r.right, r.top]), ...pt([r.left, r.bottom]), ...pt([r.right, r.bottom])]),
        ...(a.text ? { contents: a.text } : {}),
      };
    case "note":
      return { ...base, subtype: "text", contents: a.text };
    case "stamp":
      throw new Error("スタンプは addStamp で付ける");
  }
}

/** 日本語などを含むフォームの値を、入力欄の位置に日本語フォントで描く（入力欄の見た目からは文字を外してある） */
function drawFormTexts(doc: PdfDocument, texts: FormText[], options: ExportOptions) {
  if (!texts.length) return;
  if (!options.font) throw new Error("フォームの文字を書き出すためのフォントがありません");
  const chars = [...new Set(texts.map((t) => t.text).join("").replace(/\s/g, ""))].join("");
  const font = doc.loadFont(options.font.subsetter.subset(options.font.bytes, chars + " "));
  const byPage = new Map<number, FormText[]>();
  for (const t of texts) byPage.set(t.page, [...(byPage.get(t.page) ?? []), t]);
  for (const [page, list] of byPage) {
    doc.editPage(page, (e) => {
      for (const t of list) {
        const w = t.rect.right - t.rect.left;
        const h = t.rect.top - t.rect.bottom;
        const pad = 2;
        const size = t.fontSize > 0 ? t.fontSize : t.multiline ? 10 : Math.max(4, Math.min(12, (h - pad * 2) * 0.8));
        const lines = t.multiline ? wrapLines(doc, font, t.text, size, w - pad * 2) : [t.text.replace(/[\r\n]+/g, " ")];
        const lineH = size * 1.2;
        lines.forEach((line, i) => {
          const y = t.multiline ? t.rect.top - pad - size * 0.9 - i * lineH : t.rect.bottom + (h - size * 0.72) / 2;
          if (y < t.rect.bottom - size * 0.2 || !line) return;
          e.addText(font, line, size, [1, 0, 0, 1, t.rect.left + pad, y], [0, 0, 0]);
        });
      }
    });
  }
}

/** 改行と欄の幅で行に分ける */
function wrapLines(doc: PdfDocument, font: number, text: string, size: number, width: number): string[] {
  const out: string[] = [];
  for (const para of text.split(/\r\n|\r|\n/)) {
    let line = "";
    for (const ch of para) {
      if (line && doc.measureText(font, line + ch, size) > width) {
        out.push(line);
        line = ch;
      } else line += ch;
    }
    out.push(line);
  }
  return out;
}
