import type { PickedFile } from "./index";

export function mimeFromName(name: string): string {
  const ext = name.toLowerCase().split(".").pop() ?? "";
  return (
    { pdf: "application/pdf", png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", bmp: "image/bmp" }[ext] ??
    "application/octet-stream"
  );
}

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
