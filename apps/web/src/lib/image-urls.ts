/** 追加した画像を画面に出すための object URL（画像の本体は Worker 側にもある） */
const urls = new Map<string, string>();

export function registerImageUrl(id: string, bytes: Uint8Array, mime: string) {
  urls.set(id, URL.createObjectURL(new Blob([bytes as BlobPart], { type: mime })));
}

export function imageUrl(id: string): string | undefined {
  return urls.get(id);
}
