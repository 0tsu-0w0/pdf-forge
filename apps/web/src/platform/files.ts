import type { PickedFile } from "./index";

export function mimeFromName(name: string): string {
  const ext = name.toLowerCase().split(".").pop() ?? "";
  return (
    { pdf: "application/pdf", png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", bmp: "image/bmp" }[ext] ??
    "application/octet-stream"
  );
}

/** PDF に変換して開ける Office 文書などの拡張子（デスクトップ版で、Office か LibreOffice を使う） */
export const OFFICE_EXTENSIONS = ["doc", "docx", "docm", "dot", "dotx", "rtf", "odt", "txt", "xls", "xlsx", "xlsm", "xlsb", "csv", "ods", "ppt", "pptx", "pptm", "pps", "ppsx", "odp"];
export const isOfficeName = (name: string) => OFFICE_EXTENSIONS.includes(name.toLowerCase().split(".").pop() ?? "");

export async function readDroppedFiles(list: FileList | File[]): Promise<PickedFile[]> {
  return Promise.all(
    [...list].map(async (f) => ({
      name: f.name,
      bytes: new Uint8Array(await f.arrayBuffer()),
      mime: f.type || mimeFromName(f.name),
      target: null,
    })),
  );
}

/** 保存するファイルの種類 */
export type FileKind = "pdf" | "png" | "jpeg" | "zip" | "docx" | "xlsx" | "pptx";
export const FILE_KINDS: Record<FileKind, { description: string; mime: string; extensions: string[] }> = {
  pdf: { description: "PDF", mime: "application/pdf", extensions: ["pdf"] },
  png: { description: "PNG 画像", mime: "image/png", extensions: ["png"] },
  jpeg: { description: "JPEG 画像", mime: "image/jpeg", extensions: ["jpg", "jpeg"] },
  zip: { description: "ZIP ファイル", mime: "application/zip", extensions: ["zip"] },
  docx: { description: "Word 文書", mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", extensions: ["docx"] },
  xlsx: { description: "Excel ブック", mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", extensions: ["xlsx"] },
  pptx: { description: "PowerPoint プレゼンテーション", mime: "application/vnd.openxmlformats-officedocument.presentationml.presentation", extensions: ["pptx"] },
};
