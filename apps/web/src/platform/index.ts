/**
 * Web とデスクトップ（Tauri）の違いをここに閉じ込める。
 * 画面側は platform.* だけを呼ぶ。
 */
import { tauriPlatform } from "./tauri";
import { webPlatform } from "./web";
import type { FileKind } from "./files";

/** 上書き保存先 */
export type SaveTarget =
  | { kind: "handle"; handle: FileSystemFileHandle; name: string }
  | { kind: "path"; path: string; name: string };

export interface PickedFile {
  name: string;
  bytes: Uint8Array;
  mime: string;
  /** 上書き保存できる場合の保存先 */
  target: SaveTarget | null;
}

export interface Platform {
  readonly isDesktop: boolean;
  /** 上書き保存ができる環境か */
  readonly canOverwrite: boolean;
  pickPdfs(multiple: boolean): Promise<PickedFile[]>;
  pickImages(): Promise<PickedFile[]>;
  /** 名前を付けて保存。キャンセル時は null */
  saveAs(bytes: Uint8Array, suggestedName: string, kind?: FileKind): Promise<SaveTarget | null | "downloaded">;
  overwrite(bytes: Uint8Array, target: SaveTarget): Promise<void>;
  /** Office 文書などを PDF にする（PC の Office か LibreOffice を使う）。できない環境では undefined */
  convertOffice?(file: PickedFile): Promise<Uint8Array>;
}

export const isTauri = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

export const platform: Platform = isTauri ? tauriPlatform : webPlatform;

export { FILE_KINDS, isOfficeName, mimeFromName, OFFICE_EXTENSIONS, readDroppedFiles, type FileKind } from "./files";
