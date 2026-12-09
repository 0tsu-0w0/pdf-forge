import { FILE_KINDS, readDroppedFiles } from "./files";
import type { PickedFile, Platform, SaveTarget } from "./index";

type PickerWindow = Window & {
  showOpenFilePicker?: (o: object) => Promise<FileSystemFileHandle[]>;
  showSaveFilePicker?: (o: object) => Promise<FileSystemFileHandle>;
};
const w = window as PickerWindow;

/** File System Access API（Chrome / Edge）があれば上書き保存できる */
const hasFsAccess = typeof w.showOpenFilePicker === "function" && typeof w.showSaveFilePicker === "function";

const PDF_TYPES = [{ description: "PDF", accept: { "application/pdf": [".pdf"] } }];
const IMAGE_TYPES = [{ description: "画像", accept: { "image/*": [".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp"] } }];

function inputPick(accept: string, multiple: boolean): Promise<File[]> {
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = accept;
    input.multiple = multiple;
    input.style.display = "none";
    input.addEventListener("change", () => {
      resolve(input.files ? [...input.files] : []);
      input.remove();
    });
    input.addEventListener("cancel", () => {
      resolve([]);
      input.remove();
    });
    document.body.appendChild(input);
    input.click();
  });
}

async function fsPick(types: object[], multiple: boolean): Promise<PickedFile[]> {
  let handles: FileSystemFileHandle[];
  try {
    handles = await w.showOpenFilePicker!({ types, multiple, excludeAcceptAllOption: false });
  } catch (e) {
    if ((e as DOMException).name === "AbortError") return [];
    throw e;
  }
  return Promise.all(
    handles.map(async (handle) => {
      const file = await handle.getFile();
      return {
        name: file.name,
        bytes: new Uint8Array(await file.arrayBuffer()),
        mime: file.type,
        target: { kind: "handle" as const, handle, name: file.name },
      };
    }),
  );
}

export const webPlatform: Platform = {
  isDesktop: false,
  canOverwrite: hasFsAccess,

  async pickPdfs(multiple) {
    if (hasFsAccess) return fsPick(PDF_TYPES, multiple);
    return readDroppedFiles(await inputPick("application/pdf,.pdf", multiple));
  },

  async pickImages() {
    if (hasFsAccess) return (await fsPick(IMAGE_TYPES, true)).map((f) => ({ ...f, target: null }));
    return readDroppedFiles(await inputPick("image/*", true));
  },

  async saveAs(bytes, suggestedName, kind = "pdf") {
    const type = FILE_KINDS[kind];
    if (hasFsAccess) {
      let handle: FileSystemFileHandle;
      try {
        handle = await w.showSaveFilePicker!({
          suggestedName,
          types: [{ description: type.description, accept: { [type.mime]: type.extensions.map((e) => `.${e}`) } }],
        });
      } catch (e) {
        if ((e as DOMException).name === "AbortError") return null;
        throw e;
      }
      const target: SaveTarget = { kind: "handle", handle, name: handle.name };
      await this.overwrite(bytes, target);
      return target;
    }
    const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: type.mime }));
    const a = document.createElement("a");
    a.href = url;
    a.download = suggestedName;
    a.style.display = "none";
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
    return "downloaded";
  },

  async overwrite(bytes, target) {
    if (target.kind !== "handle") throw new Error("この保存先には書き込めません");
    const handle = target.handle as FileSystemFileHandle & {
      requestPermission?: (o: object) => Promise<PermissionState>;
    };
    if (handle.requestPermission && (await handle.requestPermission({ mode: "readwrite" })) !== "granted") {
      throw new Error("ファイルへの書き込みが許可されませんでした");
    }
    const writable = await handle.createWritable();
    await writable.write(bytes as BufferSource);
    await writable.close();
  },
};
