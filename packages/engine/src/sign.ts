/**
 * 電子署名（S-04）：PKCS#12 の証明書で PDF に署名し、PDF の署名を確かめる。
 *
 * 署名は、PDFium で保存した PDF の後ろに「追記（増分更新）」として書き足す：
 * 署名の辞書（/ByteRange と /Contents）・署名の入力欄（ウィジェット）・ページの /Annots・カタログの /AcroForm。
 * /Contents 以外の全バイトの SHA-256 に対して、CMS（adbe.pkcs7.detached）で署名する。
 */
import forge from "node-forge";
import { entryValue, latin1, refNum, scanObjects, type Entry, type PdfObjectSpan } from "./pdf-syntax";

export class SignatureError extends Error {
  override name = "SignatureError";
}

export interface SignerIdentity {
  key: forge.pki.rsa.PrivateKey;
  cert: forge.pki.Certificate;
  /** 発行元の証明書（あれば） */
  chain: forge.pki.Certificate[];
  /** 署名者の名前（証明書の CN） */
  name: string;
  /** 証明書の有効期限 */
  notAfter: Date;
  notBefore: Date;
}

const binary = (b: Uint8Array) => {
  let s = "";
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return s;
};
const fromBinary = (s: string) => Uint8Array.from(s, (c) => c.charCodeAt(0));

function commonName(c: forge.pki.Certificate["subject"]): string {
  const f = c.getField("CN") ?? c.getField("O");
  if (!f) return "（名前なし）";
  const v = String(f.value);
  // UTF8String などは UTF-8 のバイト列のまま入っている（読めなければそのまま）
  if (/[\x80-\xff]/.test(v)) {
    try {
      return forge.util.decodeUtf8(v);
    } catch {
      return v;
    }
  }
  return v;
}

/** PKCS#12（.p12 / .pfx）から鍵と証明書を読む */
export function loadPkcs12(bytes: Uint8Array, password: string): SignerIdentity {
  let p12: forge.pkcs12.Pkcs12Pfx;
  try {
    p12 = forge.pkcs12.pkcs12FromAsn1(forge.asn1.fromDer(binary(bytes)), password);
  } catch (e) {
    const msg = String((e as Error).message ?? e);
    if (/password|MAC|Invalid/i.test(msg)) throw new SignatureError("パスワードが違うか、証明書のファイルを読めません");
    throw new SignatureError(`証明書のファイルを読めません（${msg}）`);
  }
  const bags = (type: string) => p12.getBags({ bagType: type })[type] ?? [];
  const keyBag = [...bags(forge.pki.oids.pkcs8ShroudedKeyBag), ...bags(forge.pki.oids.keyBag)].find((b) => b.key);
  if (!keyBag?.key) throw new SignatureError("証明書のファイルに秘密鍵がありません（RSA の鍵だけ使えます）");
  const key = keyBag.key as forge.pki.rsa.PrivateKey;
  const certs = bags(forge.pki.oids.certBag)
    .map((b) => b.cert)
    .filter((c): c is forge.pki.Certificate => !!c);
  // 鍵と組になる証明書
  const cert = certs.find((c) => {
    const pub = c.publicKey as forge.pki.rsa.PublicKey;
    return pub.n && pub.n.equals(key.n);
  });
  if (!cert) throw new SignatureError("秘密鍵と組になる証明書がありません");
  return {
    key,
    cert,
    chain: certs.filter((c) => c !== cert),
    name: commonName(cert.subject),
    notAfter: cert.validity.notAfter,
    notBefore: cert.validity.notBefore,
  };
}

/** PDF の文字列（ASCII ならそのまま、それ以外は UTF-16BE） */
export function pdfString(s: string): string {
  if (/^[\x20-\x7e]*$/.test(s)) return `(${s.replace(/[\\()]/g, (c) => `\\${c}`)})`;
  let hex = "FEFF";
  for (let i = 0; i < s.length; i++) hex += s.charCodeAt(i).toString(16).padStart(4, "0").toUpperCase();
  return `<${hex}>`;
}

/** PDF の日付 D:YYYYMMDDHHmmSS+hh'mm' */
export function pdfDate(d: Date): string {
  const p = (n: number) => String(Math.abs(n)).padStart(2, "0");
  const off = -d.getTimezoneOffset();
  return `D:${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}${off >= 0 ? "+" : "-"}${p(Math.trunc(off / 60))}'${p(off % 60)}'`;
}

function parsePdfDate(s: string): Date | undefined {
  const m = /D:(\d{4})(\d{2})?(\d{2})?(\d{2})?(\d{2})?(\d{2})?([Z+-])?(\d{2})?'?(\d{2})?/.exec(s);
  if (!m) return undefined;
  const [, y, mo = "01", d = "01", h = "00", mi = "00", se = "00", z, oh = "00", om = "00"] = m;
  const utc = Date.UTC(+y, +mo - 1, +d, +h, +mi, +se);
  const off = z === "+" || z === "-" ? (z === "+" ? 1 : -1) * (+oh * 60 + +om) : 0;
  return new Date(utc - off * 60000);
}

/** PDF の文字列の値を読む（(…) と <…>、UTF-16BE） */
function readPdfString(v: string | undefined): string | undefined {
  if (!v) return undefined;
  let bytes: number[];
  if (v.startsWith("(")) {
    const body = v.slice(1, -1);
    bytes = [];
    for (let i = 0; i < body.length; i++) {
      let c = body[i];
      if (c === "\\") {
        const n = body[++i];
        const oct = /^[0-7]{1,3}/.exec(body.slice(i));
        if (oct) {
          bytes.push(parseInt(oct[0], 8));
          i += oct[0].length - 1;
          continue;
        }
        c = ({ n: "\n", r: "\r", t: "\t", b: "\b", f: "\f" } as Record<string, string>)[n] ?? n;
      }
      bytes.push(c.charCodeAt(0) & 0xff);
    }
  } else if (v.startsWith("<")) {
    const hex = v.slice(1, -1).replace(/\s/g, "");
    bytes = [];
    for (let i = 0; i < hex.length; i += 2) bytes.push(parseInt(hex.slice(i, i + 2).padEnd(2, "0"), 16));
  } else return undefined;
  if (bytes[0] === 0xfe && bytes[1] === 0xff) {
    let s = "";
    for (let i = 2; i + 1 < bytes.length; i += 2) s += String.fromCharCode((bytes[i] << 8) | bytes[i + 1]);
    return s;
  }
  return new TextDecoder("latin1").decode(new Uint8Array(bytes));
}

export interface SignOptions {
  /** 署名の入力欄を置くページのオブジェクト番号 */
  pageObject: number;
  /** 見える署名の範囲（ページ座標、y 上向き）。なければ見えない署名 */
  rect?: { left: number; bottom: number; right: number; top: number } | null;
  reason?: string;
  location?: string;
  date?: Date;
  fieldName?: string;
}

/** /Contents に取っておく大きさ（バイト）。証明書の連鎖が長くても収まるように */
const CONTENTS_BYTES = 16384;
const BYTE_RANGE_PLACEHOLDER = "[0 0000000000 0000000000 0000000000]";

/** 辞書の文字（<< … >>）のキーを書き換える。fn は今の値（なければ null）を受け取り、新しい値を返す */
function editDict(bytes: Uint8Array, span: { valueStart: number; valueEnd: number; entries: Entry[] }, edits: Record<string, (old: string | null) => string>): string {
  let text = latin1(bytes, span.valueStart, span.valueEnd);
  // 後ろから置き換えると位置がずれない
  const found = span.entries.filter((e) => edits[e.key]).sort((a, b) => b.start - a.start);
  const done = new Set<string>();
  for (const e of found) {
    if (done.has(e.key)) continue;
    done.add(e.key);
    const s = e.start - span.valueStart;
    const en = e.end - span.valueStart;
    text = `${text.slice(0, s)}/${e.key} ${edits[e.key](entryValue(bytes, e))}${text.slice(en)}`;
  }
  const add = Object.keys(edits).filter((k) => !done.has(k));
  if (add.length) {
    const close = text.lastIndexOf(">>");
    text = `${text.slice(0, close)}${add.map((k) => ` /${k} ${edits[k](null)}`).join("")}${text.slice(close)}`;
  }
  return text;
}

/** 配列の値（[…]）に参照を足す */
const appendRef = (arr: string, ref: string) => {
  const close = arr.lastIndexOf("]");
  return `${arr.slice(0, close)} ${ref}${arr.slice(close)}`;
};

/**
 * PDF（PDFium で保存したもの）に署名する。元のバイト列はそのまま残し、後ろに追記する
 */
export function signPdf(pdf: Uint8Array, id: SignerIdentity, opts: SignOptions): Uint8Array {
  const { objects, trailer } = scanObjects(pdf);
  if (!trailer) throw new SignatureError("この PDF には署名できません（相互参照の形式に対応していません）");
  const t = (k: string) => {
    const e = trailer.find((x) => x.key === k);
    return e ? entryValue(pdf, e) : null;
  };
  const size = Number(t("Size"));
  const rootNum = refNum(t("Root") ?? "");
  const startxref = /startxref\s+(\d+)\s*%%EOF\s*$/.exec(latin1(pdf, Math.max(0, pdf.length - 64), pdf.length));
  if (!size || rootNum === null || !startxref) throw new SignatureError("この PDF には署名できません（文書の構造を読めません）");
  const catalog = objects.get(rootNum);
  const page = objects.get(opts.pageObject);
  if (!catalog || !page) throw new SignatureError("この PDF には署名できません（ページが見つかりません）");

  const sigNum = size;
  const widgetNum = size + 1;
  const apNum = size + 2;
  const widgetRef = `${widgetNum} 0 R`;
  const updated = new Map<number, string>();
  const objText = (o: PdfObjectSpan) => latin1(pdf, o.valueStart, o.valueEnd);

  // 配列（直接か参照）に入力欄を足す
  const addToArray = (old: string | null): string => {
    if (old === null) return `[${widgetRef}]`;
    const r = refNum(old);
    if (r !== null) {
      const arr = updated.get(r) ?? (objects.get(r) ? objText(objects.get(r)!) : "[]");
      updated.set(r, appendRef(arr, widgetRef));
      return old;
    }
    return appendRef(old, widgetRef);
  };

  // ページの /Annots
  updated.set(opts.pageObject, editDict(pdf, page, { Annots: addToArray }));
  // カタログの /AcroForm（/Fields に足し、/SigFlags 3）
  const acroEntry = catalog.entries.find((e) => e.key === "AcroForm");
  const acroRef = acroEntry ? refNum(entryValue(pdf, acroEntry)) : null;
  const acroEdits = { Fields: addToArray, SigFlags: () => "3" };
  if (acroRef !== null && objects.get(acroRef)) {
    updated.set(acroRef, editDict(pdf, objects.get(acroRef)!, acroEdits));
  } else {
    // 直接書かれた /AcroForm（またはない）：カタログごと書き直す
    let acro = `<< /Fields [${widgetRef}] /SigFlags 3 >>`;
    if (acroEntry) {
      const wrapped = fromBinary(`1 0 obj\n${entryValue(pdf, acroEntry)}\nendobj\n`);
      const inner = scanObjects(wrapped).objects.get(1);
      if (inner?.entries) acro = editDict(wrapped, inner, acroEdits);
    }
    updated.set(rootNum, editDict(pdf, catalog, { AcroForm: () => acro }));
  }

  const r = opts.rect;
  const rect = r ? `[${[r.left, r.bottom, r.right, r.top].map((n) => +n.toFixed(2)).join(" ")}]` : "[0 0 0 0]";
  const w = r ? +(r.right - r.left).toFixed(2) : 0;
  const h = r ? +(r.top - r.bottom).toFixed(2) : 0;
  const date = opts.date ?? new Date();
  const name = opts.fieldName ?? `Signature${sigNum}`;
  const fresh: [number, string][] = [
    [
      sigNum,
      `<< /Type /Sig /Filter /Adobe.PPKLite /SubFilter /adbe.pkcs7.detached /ByteRange ${BYTE_RANGE_PLACEHOLDER} /Contents <${"0".repeat(CONTENTS_BYTES * 2)}> /M ${pdfString(pdfDate(date))} /Name ${pdfString(id.name)}${opts.reason ? ` /Reason ${pdfString(opts.reason)}` : ""}${opts.location ? ` /Location ${pdfString(opts.location)}` : ""} >>`,
    ],
    [widgetNum, `<< /Type /Annot /Subtype /Widget /FT /Sig /T ${pdfString(name)} /F 132 /Rect ${rect} /P ${opts.pageObject} 0 R /V ${sigNum} 0 R /AP << /N ${apNum} 0 R >> >>`],
    [apNum, `<< /Type /XObject /Subtype /Form /BBox [0 0 ${w} ${h}] /Length 0 >>\nstream\n\nendstream`],
  ];

  // 追記を書く
  const parts: string[] = [];
  const offsets: [number, number][] = [];
  let pos = pdf.length;
  const push = (s: string) => {
    parts.push(s);
    pos += s.length;
  };
  push("\n");
  for (const [num, body] of [...[...updated].sort((a, b) => a[0] - b[0]), ...fresh]) {
    offsets.push([num, pos]);
    push(`${num} 0 obj\n${body}\nendobj\n`);
  }
  const xrefPos = pos;
  push("xref\n0 1\n0000000000 65535 f \n");
  for (const [num, off] of offsets.sort((a, b) => a[0] - b[0])) push(`${num} 1\n${String(off).padStart(10, "0")} 00000 n \n`);
  const info = t("Info");
  const idArr = t("ID");
  push(`trailer\n<< /Size ${size + 3} /Root ${rootNum} 0 R${info ? ` /Info ${info}` : ""}${idArr ? ` /ID ${idArr}` : ""} /Prev ${startxref[1]} >>\nstartxref\n${xrefPos}\n%%EOF\n`);
  const tail = parts.join("");
  // 書き直すオブジェクトは元のバイト（latin1 として読んだもの）、新しい文字列は pdfString で ASCII にしてある
  const out = new Uint8Array(pdf.length + tail.length);
  out.set(pdf);
  for (let i = 0; i < tail.length; i++) out[pdf.length + i] = tail.charCodeAt(i);

  // /ByteRange と /Contents
  const tailStart = pdf.length;
  const brAt = tailStart + tail.indexOf(BYTE_RANGE_PLACEHOLDER);
  const cAt = tailStart + tail.indexOf("/Contents <") + "/Contents ".length;
  const cEnd = cAt + CONTENTS_BYTES * 2 + 2;
  const ranges = [0, cAt, cEnd, out.length - cEnd];
  const br = `[${ranges.join(" ")}`;
  const brText = br.padEnd(BYTE_RANGE_PLACEHOLDER.length - 1, " ") + "]";
  for (let i = 0; i < brText.length; i++) out[brAt + i] = brText.charCodeAt(i);

  const signed = new Uint8Array(ranges[1] + ranges[3]);
  signed.set(out.subarray(0, ranges[1]));
  signed.set(out.subarray(ranges[2]), ranges[1]);
  const der = cms(signed, id, date);
  if (der.length > CONTENTS_BYTES) throw new SignatureError("証明書が大きすぎて署名を入れられません");
  let hex = "";
  for (let i = 0; i < der.length; i++) hex += der.charCodeAt(i).toString(16).padStart(2, "0");
  for (let i = 0; i < hex.length; i++) out[cAt + 1 + i] = hex.charCodeAt(i);
  return out;
}

/** CMS（SignedData、内容は外）。署名する属性：内容の種類・ダイジェスト・署名時刻 */
function cms(data: Uint8Array, id: SignerIdentity, date: Date): string {
  const p7 = forge.pkcs7.createSignedData();
  p7.content = forge.util.createBuffer(binary(data));
  p7.addCertificate(id.cert);
  for (const c of id.chain) p7.addCertificate(c);
  p7.addSigner({
    key: id.key,
    certificate: id.cert,
    digestAlgorithm: forge.pki.oids.sha256,
    authenticatedAttributes: [
      { type: forge.pki.oids.contentType, value: forge.pki.oids.data },
      { type: forge.pki.oids.messageDigest },
      // forge の型には value が Date のときの定義がない
      { type: forge.pki.oids.signingTime, value: date as unknown as string },
    ],
  });
  p7.sign({ detached: true });
  return forge.asn1.toDer(p7.toAsn1()).getBytes();
}

export interface SignatureInfo {
  /** 入力欄の名前（わかれば） */
  fieldName?: string;
  /** 署名者（証明書の CN） */
  signer: string;
  /** 証明書の発行元 */
  issuer: string;
  signedAt?: Date;
  reason?: string;
  location?: string;
  /** 署名した範囲が変わっておらず、署名が証明書の鍵と合う */
  valid: boolean;
  /** 署名のあとに追記がない（ファイルの最後まで署名の対象） */
  coversWholeDocument: boolean;
  /** 自己署名の証明書（発行元を確かめていない） */
  selfSigned: boolean;
  /** 署名した時点で証明書が有効期間内 */
  certValidAtSigning: boolean;
  /** 確かめられなかった理由 */
  problem?: string;
}

const MD: Record<string, () => forge.md.MessageDigest> = {
  [forge.pki.oids.sha1]: () => forge.md.sha1.create(),
  [forge.pki.oids.sha256]: () => forge.md.sha256.create(),
  [forge.pki.oids.sha384]: () => forge.md.sha384.create(),
  [forge.pki.oids.sha512]: () => forge.md.sha512.create(),
};

/** PDF のすべての署名を確かめる */
export function verifyPdfSignatures(pdf: Uint8Array): SignatureInfo[] {
  const found: { entries: Entry[]; num: number | null }[] = [];
  const { objects } = scanObjects(pdf, (entries, ctx) => {
    const keys = new Set(entries.map((e) => e.key));
    if (keys.has("ByteRange") && keys.has("Contents")) found.push({ entries, num: ctx.num });
  });
  // 署名の辞書を指す入力欄の名前
  const fieldNames = new Map<number, string>();
  for (const o of objects.values()) {
    const v = o.entries.find((e) => e.key === "V");
    const tt = o.entries.find((e) => e.key === "T");
    const ref = v ? refNum(entryValue(pdf, v)) : null;
    if (ref !== null && tt) fieldNames.set(ref, readPdfString(entryValue(pdf, tt)) ?? "");
  }
  const seen = new Set<string>();
  const out: SignatureInfo[] = [];
  for (const sig of found) {
    const get = (k: string) => {
      const e = sig.entries.find((x) => x.key === k);
      return e ? entryValue(pdf, e) : undefined;
    };
    const br = (get("ByteRange") ?? "").replace(/[[\]]/g, " ").trim().split(/\s+/).map(Number);
    const key = br.join(",");
    if (br.length !== 4 || br.some((n) => !Number.isFinite(n)) || seen.has(key)) continue;
    seen.add(key);
    const info: SignatureInfo = {
      fieldName: sig.num !== null ? fieldNames.get(sig.num) : undefined,
      signer: readPdfString(get("Name")) ?? "（不明）",
      issuer: "",
      signedAt: parsePdfDate(readPdfString(get("M")) ?? ""),
      reason: readPdfString(get("Reason")),
      location: readPdfString(get("Location")),
      valid: false,
      coversWholeDocument: br[2] + br[3] === pdf.length,
      selfSigned: false,
      certValidAtSigning: false,
    };
    out.push(info);
    try {
      checkSignature(pdf, br, (get("Contents") ?? "").slice(1, -1), info);
    } catch (e) {
      info.problem = (e as Error).message;
    }
  }
  return out;
}

function checkSignature(pdf: Uint8Array, br: number[], hex: string, info: SignatureInfo) {
  if (br[0] !== 0 || br[1] + br[3] > pdf.length || br[2] < br[1]) throw new Error("署名の範囲が正しくありません");
  const der = fromHexBinary(hex);
  // /Contents は 0 で埋めてあるので、後ろの余りは読まない（型の定義にない引数）
  const fromDer = forge.asn1.fromDer as unknown as (b: string, o: { strict: boolean; parseAllBytes: boolean }) => forge.asn1.Asn1;
  const msg = fromDer(der, { strict: false, parseAllBytes: false });
  const p7 = forge.pkcs7.messageFromAsn1(msg) as forge.pkcs7.PkcsSignedData & { rawCapture: { signerInfos?: forge.asn1.Asn1[] } };
  const certs = p7.certificates ?? [];
  const signerInfo = p7.rawCapture.signerInfos?.[0];
  if (!signerInfo || !certs.length) throw new Error("署名のデータを読めません");
  const parts = signerInfo.value as forge.asn1.Asn1[];
  // SignerInfo: version, sid, digestAlgorithm, [0] signedAttrs, signatureAlgorithm, signature
  const sid = parts[1];
  const digestOid = forge.asn1.derToOid(((parts[2].value as forge.asn1.Asn1[])[0].value as string) ?? "");
  let k = 3;
  const signedAttrs = parts[k].tagClass === forge.asn1.Class.CONTEXT_SPECIFIC && parts[k].type === 0 ? parts[k++] : null;
  const sigAlgOid = forge.asn1.derToOid((parts[k].value as forge.asn1.Asn1[])[0].value as string);
  const signature = parts[k + 1].value as string;

  // 署名者の証明書（発行者とシリアル番号で探す）
  let cert = certs[0];
  if (sid.tagClass === forge.asn1.Class.UNIVERSAL && Array.isArray(sid.value)) {
    const serial = forge.util.bytesToHex(sid.value[1].value as string).replace(/^0+/, "");
    cert = certs.find((c) => c.serialNumber.replace(/^0+/, "") === serial) ?? cert;
  }
  info.signer = commonName(cert.subject);
  info.issuer = commonName(cert.issuer);
  info.selfSigned = cert.issuer.hash === cert.subject.hash;

  const mdFactory = MD[digestOid];
  if (!mdFactory) throw new Error("この方式（ダイジェスト）の署名は確かめられません");
  const md = mdFactory();
  md.update(binary(pdf.subarray(br[0], br[0] + br[1])));
  md.update(binary(pdf.subarray(br[2], br[2] + br[3])));
  const digest = md.digest().bytes();

  let signedBytes: string;
  if (signedAttrs) {
    const attrs = signedAttrs.value as forge.asn1.Asn1[];
    let messageDigest: string | null = null;
    for (const a of attrs) {
      const [oid, set] = a.value as forge.asn1.Asn1[];
      const o = forge.asn1.derToOid(oid.value as string);
      const v = (set.value as forge.asn1.Asn1[])[0];
      if (o === forge.pki.oids.messageDigest) messageDigest = v.value as string;
      if (o === forge.pki.oids.signingTime) {
        const s = v.value as string;
        info.signedAt = v.type === forge.asn1.Type.UTCTIME ? forge.asn1.utcTimeToDate(s) : forge.asn1.generalizedTimeToDate(s);
      }
    }
    if (messageDigest !== digest) throw new Error("署名のあと、署名した範囲が変更されています");
    // 署名の対象は、[0] を SET にした DER
    const asSet = forge.asn1.create(forge.asn1.Class.UNIVERSAL, forge.asn1.Type.SET, true, attrs);
    signedBytes = forge.asn1.toDer(asSet).getBytes();
  } else {
    signedBytes = "";
  }
  if (sigAlgOid !== forge.pki.oids.rsaEncryption && !/^1\.2\.840\.113549\.1\.1\.(5|11|12|13)$/.test(sigAlgOid)) {
    throw new Error("この方式（RSA 以外）の署名は確かめられません");
  }
  const pub = cert.publicKey as forge.pki.rsa.PublicKey;
  const md2 = mdFactory();
  md2.update(signedAttrs ? signedBytes : binary(pdf.subarray(br[0], br[0] + br[1])) + binary(pdf.subarray(br[2], br[2] + br[3])));
  let ok = false;
  try {
    ok = pub.verify(md2.digest().bytes(), signature);
  } catch {
    ok = false;
  }
  if (!ok) throw new Error("署名が証明書の鍵と合いません");
  info.valid = true;
  const at = info.signedAt ?? new Date();
  info.certValidAtSigning = at >= cert.validity.notBefore && at <= cert.validity.notAfter;
}

function fromHexBinary(hex: string): string {
  const clean = hex.replace(/\s/g, "");
  let s = "";
  for (let i = 0; i < clean.length; i += 2) s += String.fromCharCode(parseInt(clean.slice(i, i + 2), 16));
  return s;
}

