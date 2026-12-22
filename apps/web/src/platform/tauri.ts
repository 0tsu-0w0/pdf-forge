/**
 * デスクトップ版（Tauri）。ネイティブのファイルダイアログで開き、選んだパスへ上書き保存する。
 * ダイアログで選んだパスだけがファイルアクセスの許可範囲に入る（Tauri の権限設定）。
 */
import { FILE_KINDS, mimeFromName, OFFICE_EXTENSIONS } from "./files";
import type { PickedFile, Platform } from "./index";

const baseName = (path: string) => path.split(/[\\/]/).pop() ?? path;

async function readPaths(paths: string[]): Promise<PickedFile[]> {
  const { readFile } = await import("@tauri-apps/plugin-fs");
  return Promise.all(
    paths.map(async (path) => {
      const name = baseName(path);
      return { name, bytes: await readFile(path), mime: mimeFromName(name), target: { kind: "path" as const, path, name } };
    }),
  );
}

async function pick(filters: { name: string; extensions: string[] }[], multiple: boolean): Promise<string[]> {
  const { open } = await import("@tauri-apps/plugin-dialog");
  const result = await open({ multiple, directory: false, filters });
  if (!result) return [];
  return Array.isArray(result) ? result : [result];
}

export const tauriPlatform: Platform = {
  isDesktop: true,
  canOverwrite: true,

  async pickPdfs(multiple) {
    return readPaths(
      await pick(
        [
          { name: "PDF・Office 文書", extensions: ["pdf", ...OFFICE_EXTENSIONS] },
          { name: "PDF", extensions: ["pdf"] },
          { name: "Office 文書（PDF に変換して開く）", extensions: OFFICE_EXTENSIONS },
        ],
        multiple,
      ),
    );
  },

  async pickImages() {
    const files = await readPaths(await pick([{ name: "画像", extensions: ["png", "jpg", "jpeg", "gif", "webp", "bmp"] }], true));
    return files.map((f) => ({ ...f, target: null }));
  },

  async convertOffice(file) {
    const { invoke } = await import("@tauri-apps/api/core");
    const ext = file.name.toLowerCase().split(".").pop() ?? "";
    const pdf = await invoke<ArrayBuffer>("convert_office_to_pdf", file.bytes, { headers: { "x-file-ext": ext } });
    return new Uint8Array(pdf);
  },

  async saveAs(bytes, suggestedName, kind = "pdf", dir) {
    const { save } = await import("@tauri-apps/plugin-dialog");
    const type = FILE_KINDS[kind];
    // dir は末尾に区切り（\ か /）を含む（dirOf）
    const defaultPath = dir ? `${dir}${suggestedName}` : suggestedName;
    const path = await save({ defaultPath, filters: [{ name: type.description, extensions: type.extensions }] });
    if (!path) return null;
    const target = { kind: "path" as const, path, name: baseName(path) };
    await this.overwrite(bytes, target);
    return target;
  },

  async overwrite(bytes, target) {
    if (target.kind !== "path") throw new Error("この保存先には書き込めません");
    const { writeFile } = await import("@tauri-apps/plugin-fs");
    await writeFile(target.path, bytes);
  },
};
