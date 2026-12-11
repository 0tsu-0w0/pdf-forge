/**
 * 情報の削除（X-04）：メタデータ・非表示レイヤー・添付ファイル・JavaScript を取り除く。
 *
 * PDFium には辞書のキーを消す API がないので、PDFium が保存した PDF（オブジェクトを
 * そのまま並べた形）を読んで、消したいキーと値を同じ長さの空白で塗りつぶす（xref の位置は変わらない）。
 * そのあと開き直して保存すると、どこからも参照されなくなったオブジェクトは書き出されない。
 */
import type { PdfDocument, PdfiumEngine } from "./pdfium-engine";
import { scanObjects, type Entry } from "./pdf-syntax";

export interface ScrubOptions {
  /** JavaScript（文書・ページ・注釈・入力欄の動作） */
  javascript?: boolean;
  /** 文書情報（/Info）と XMP メタデータ、アプリ固有のデータ（/PieceInfo） */
  metadata?: boolean;
  /** 文書に添付されたファイル（/EmbeddedFiles） */
  attachments?: boolean;
}

export interface ScrubResult {
  bytes: Uint8Array;
  /** 取り除いたスクリプトの数 */
  scripts: number;
  /** 取り除いたメタデータの数（文書情報・XMP など） */
  metadata: number;
  /** 添付ファイルの一覧を取り除いたか */
  attachments: number;
}


/** 保存した PDF から、指定したものを指すキーを空白で消す */
export function scrubPdf(bytes: Uint8Array, opts: ScrubOptions): ScrubResult {
  const out = bytes.slice();
  const result: ScrubResult = { bytes: out, scripts: 0, metadata: 0, attachments: 0 };
  const blank = (e: Entry) => out.fill(0x20, e.start, e.end);
  // 文字列として探すと、バイナリのストリームの中まで見てしまうので、オブジェクトを順に読み飛ばす
  scanObjects(bytes, (entries, { trailer }) => {
    for (const e of entries) {
      if (opts.javascript && (e.key === "JS" || e.key === "JavaScript")) {
        blank(e);
        if (e.key === "JS") result.scripts++;
      } else if (opts.metadata && (e.key === "Metadata" || e.key === "PieceInfo" || (trailer && e.key === "Info"))) {
        blank(e);
        result.metadata++;
      } else if (opts.attachments && e.key === "EmbeddedFiles") {
        blank(e);
        result.attachments++;
      }
    }
  });
  return result;
}

export interface SanitizeOptions extends ScrubOptions {
  /** 非表示のレイヤー（書き出し前に元ファイルごとに取り除く：removeHiddenLayersFromPdf） */
  hiddenLayers?: boolean;
}

export interface SanitizeReport {
  scripts: number;
  metadata: number;
  attachments: number;
  hiddenObjects: number;
}

/**
 * 書き出した PDF（パスワードなし）から情報を取り除く。finish は保存の直前に呼ぶ（パスワードの設定など）
 */
export function sanitizePdf(
  engine: PdfiumEngine,
  pdf: Uint8Array,
  opts: SanitizeOptions,
  finish?: (doc: PdfDocument) => void,
): { bytes: Uint8Array; report: Omit<SanitizeReport, "hiddenObjects"> } {
  let attachments = 0;
  let saved = pdf;
  if (opts.attachments) {
    const doc = engine.open(pdf);
    try {
      attachments = doc.attachmentCount() + doc.removeFileAttachmentAnnots();
      saved = doc.save();
    } finally {
      doc.close();
    }
  }
  const scrubbed = scrubPdf(saved, opts);
  const doc = engine.open(scrubbed.bytes);
  try {
    finish?.(doc);
    return { bytes: doc.save(), report: { scripts: scrubbed.scripts, metadata: scrubbed.metadata, attachments } };
  } finally {
    doc.close();
  }
}

/** 元ファイルから非表示のレイヤーの中身を取り除く。取り除いた数と、新しいバイト列を返す */
export function removeHiddenLayersFromPdf(engine: PdfiumEngine, pdf: Uint8Array, password = ""): { bytes: Uint8Array; removed: number } {
  const doc = engine.open(pdf, password);
  const probe = engine.open(pdf, password);
  try {
    const removed = doc.removeHiddenLayers(probe);
    if (!removed) return { bytes: pdf, removed };
    doc.removeEncryption();
    return { bytes: doc.save(), removed };
  } finally {
    probe.close();
    doc.close();
  }
}
