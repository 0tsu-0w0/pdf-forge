/**
 * HarfBuzz（hb-subset, MIT）でフォントを「使う文字だけ」に絞る。
 * 日本語フォントは丸ごと埋め込むと数MBになるため、PDFに入れる前にサブセット化する。
 */
type HbExports = {
  memory: WebAssembly.Memory;
  malloc(n: number): number;
  free(p: number): void;
  hb_blob_create(data: number, len: number, mode: number, user: number, destroy: number): number;
  hb_blob_destroy(b: number): void;
  hb_blob_get_data(b: number, lenPtr: number): number;
  hb_blob_get_length(b: number): number;
  hb_face_create(blob: number, index: number): number;
  hb_face_destroy(f: number): void;
  hb_face_reference_blob(f: number): number;
  hb_set_add(set: number, cp: number): void;
  hb_subset_input_create_or_fail(): number;
  hb_subset_input_destroy(i: number): void;
  hb_subset_input_unicode_set(i: number): number;
  hb_subset_or_fail(face: number, input: number): number;
};

/** HB_MEMORY_MODE_WRITABLE */
const MEMORY_MODE_WRITABLE = 2;

export class FontSubsetter {
  private constructor(private readonly hb: HbExports) {}

  static async create(wasmBinary: ArrayBuffer | Uint8Array): Promise<FontSubsetter> {
    const { instance } = await WebAssembly.instantiate(wasmBinary as BufferSource, {});
    return new FontSubsetter(instance.exports as unknown as HbExports);
  }

  /** `text` に含まれる文字だけを残したフォントを返す */
  subset(font: Uint8Array, text: string): Uint8Array {
    const hb = this.hb;
    const ptr = hb.malloc(font.byteLength);
    new Uint8Array(hb.memory.buffer).set(font, ptr);
    const blob = hb.hb_blob_create(ptr, font.byteLength, MEMORY_MODE_WRITABLE, 0, 0);
    const face = hb.hb_face_create(blob, 0);
    hb.hb_blob_destroy(blob);

    const input = hb.hb_subset_input_create_or_fail();
    const set = hb.hb_subset_input_unicode_set(input);
    for (const ch of new Set(text)) hb.hb_set_add(set, ch.codePointAt(0)!);

    const sub = hb.hb_subset_or_fail(face, input);
    hb.hb_subset_input_destroy(input);
    if (!sub) {
      hb.hb_face_destroy(face);
      hb.free(ptr);
      throw new Error("フォントのサブセット化に失敗しました");
    }
    const outBlob = hb.hb_face_reference_blob(sub);
    const data = hb.hb_blob_get_data(outBlob, 0);
    const len = hb.hb_blob_get_length(outBlob);
    // memory.buffer は malloc で伸びると差し替わるので、最後に取り直す
    const result = new Uint8Array(hb.memory.buffer).slice(data, data + len);

    hb.hb_blob_destroy(outBlob);
    hb.hb_face_destroy(sub);
    hb.hb_face_destroy(face);
    hb.free(ptr);
    return result;
  }
}
