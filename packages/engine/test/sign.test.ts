import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import forge from "node-forge";
import { beforeAll, describe, expect, it } from "vitest";
import { loadPkcs12, PdfiumEngine, signPdf, SignatureError, verifyPdfSignatures, type SignerIdentity } from "../src";

const require = createRequire(import.meta.url);
let engine: PdfiumEngine;
let p12: Uint8Array;
let id: SignerIdentity;

/** テスト用の自己署名の証明書（RSA 2048）を PKCS#12 にする */
function makeP12(cn: string, password: string): Uint8Array {
  const keys = forge.pki.rsa.generateKeyPair(2048);
  const cert = forge.pki.createCertificate();
  cert.publicKey = keys.publicKey;
  cert.serialNumber = "01";
  cert.validity.notBefore = new Date(Date.now() - 86400000);
  cert.validity.notAfter = new Date(Date.now() + 365 * 86400000);
  const attrs = [{ name: "commonName", value: cn, valueTagClass: forge.asn1.Type.UTF8 as never }, { name: "organizationName", value: "Example" }];
  cert.setSubject(attrs);
  cert.setIssuer(attrs);
  cert.sign(keys.privateKey, forge.md.sha256.create());
  const asn1 = forge.pkcs12.toPkcs12Asn1(keys.privateKey, [cert], password, { algorithm: "aes256" });
  return Uint8Array.from(forge.asn1.toDer(asn1).getBytes(), (c) => c.charCodeAt(0));
}

function samplePdf(pages = 2): Uint8Array {
  const doc = engine.createEmpty();
  for (let i = 0; i < pages; i++) doc.insertBlankPage(i, { width: 300, height: 400 });
  const bytes = doc.save();
  doc.close();
  return bytes;
}

beforeAll(async () => {
  engine = await PdfiumEngine.create(readFileSync(require.resolve("@embedpdf/pdfium/pdfium.wasm")));
  p12 = makeP12("テスト 署名者", "secret");
  id = loadPkcs12(p12, "secret");
}, 60000);

describe("電子署名", () => {
  it("PKCS#12 を読む（パスワード違いはエラー）", () => {
    expect(id.name).toBe("テスト 署名者");
    expect(() => loadPkcs12(p12, "wrong")).toThrow(SignatureError);
  });

  it("署名して確かめる（見える署名・理由・場所）", () => {
    const pdf = samplePdf();
    const doc = engine.open(pdf);
    const pageObject = doc.pageObjectNumber(1);
    doc.close();
    const signed = signPdf(pdf, id, { pageObject, rect: { left: 20, bottom: 20, right: 220, top: 80 }, reason: "承認", location: "東京" });
    // 元のバイト列はそのまま（追記）
    expect(signed.subarray(0, pdf.length)).toEqual(pdf);
    const [s] = verifyPdfSignatures(signed);
    expect(s).toMatchObject({ signer: "テスト 署名者", valid: true, coversWholeDocument: true, selfSigned: true, certValidAtSigning: true, reason: "承認", location: "東京" });
    expect(Math.abs(s.signedAt!.getTime() - Date.now())).toBeLessThan(60000);
    // PDFium でも開け、署名の入力欄が2ページ目にある
    const out = engine.open(signed);
    expect(out.pageCount).toBe(2);
    expect(out.annotationSubtypes(1)).toEqual(["other:20"]);
    expect(out.annotationSubtypes(0)).toEqual([]);
    out.close();
  });

  it("署名した範囲を書き換えると無効、署名のあとに追記すると「追記あり」", () => {
    const pdf = samplePdf(1);
    const doc = engine.open(pdf);
    const pageObject = doc.pageObjectNumber(0);
    doc.close();
    const signed = signPdf(pdf, id, { pageObject });
    const tampered = signed.slice();
    const at = new TextDecoder("latin1").decode(tampered).indexOf("/MediaBox");
    tampered[at + 12] = tampered[at + 12] === 0x31 ? 0x32 : 0x31;
    const [t] = verifyPdfSignatures(tampered);
    expect(t.valid).toBe(false);
    expect(t.problem).toMatch(/変更/);

    const appended = new Uint8Array([...signed, ...new TextEncoder().encode("\n% 追記\n")]);
    const [a] = verifyPdfSignatures(appended);
    expect(a.valid).toBe(true);
    expect(a.coversWholeDocument).toBe(false);
  });

  it("2回署名できる（1つ目は「追記あり」、どちらも有効）", () => {
    const pdf = samplePdf(1);
    const doc = engine.open(pdf);
    const pageObject = doc.pageObjectNumber(0);
    doc.close();
    const once = signPdf(pdf, id, { pageObject, fieldName: "A" });
    const twice = signPdf(once, id, { pageObject, fieldName: "B" });
    const sigs = verifyPdfSignatures(twice);
    expect(sigs.map((s) => [s.fieldName, s.valid, s.coversWholeDocument])).toEqual([
      ["A", true, false],
      ["B", true, true],
    ]);
  });

  it("OpenSSL で作った PKCS#12（AES）で署名し、OpenSSL でも確かめられる", () => {
    let dir: string;
    try {
      execFileSync("openssl", ["version"]);
    } catch {
      return; // openssl がない環境では飛ばす
    }
    dir = mkdtempSync(join(tmpdir(), "sig-"));
    execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-keyout", join(dir, "k.pem"), "-out", join(dir, "c.pem"), "-days", "30", "-nodes", "-subj", "/CN=OpenSSL Signer"], { stdio: "ignore" });
    execFileSync("openssl", ["pkcs12", "-export", "-in", join(dir, "c.pem"), "-inkey", join(dir, "k.pem"), "-out", join(dir, "a.p12"), "-passout", "pass:pw"], { stdio: "ignore" });
    const ident = loadPkcs12(new Uint8Array(readFileSync(join(dir, "a.p12"))), "pw");
    const pdf = samplePdf(1);
    const doc = engine.open(pdf);
    const pageObject = doc.pageObjectNumber(0);
    doc.close();
    const signed = signPdf(pdf, ident, { pageObject });
    expect(verifyPdfSignatures(signed)[0]).toMatchObject({ signer: "OpenSSL Signer", valid: true });
    // CMS を取り出して openssl cms -verify（内容は ByteRange の範囲）
    const text = new TextDecoder("latin1").decode(signed);
    const br = /\/ByteRange \[(\d+) (\d+) (\d+) (\d+)/.exec(text)!.slice(1).map(Number);
    // 後ろの 00 は詰め物。署名そのものが 00 で終わることもあるので、DER の先頭に書かれた長さで切り出す
    const raw = Buffer.from(text.slice(br[1] + 1, br[2] - 1), "hex");
    const lenBytes = raw[1] & 0x80 ? raw[1] & 0x7f : 0;
    const bodyLen = lenBytes ? raw.subarray(2, 2 + lenBytes).reduce((n, b) => n * 256 + b, 0) : raw[1];
    writeFileSync(join(dir, "sig.der"), raw.subarray(0, 2 + lenBytes + bodyLen));
    writeFileSync(join(dir, "data.bin"), Buffer.concat([signed.subarray(0, br[1]), signed.subarray(br[2])]));
    const r = execFileSync("openssl", ["cms", "-verify", "-binary", "-inform", "DER", "-in", join(dir, "sig.der"), "-content", join(dir, "data.bin"), "-noverify", "-out", join(dir, "o.bin")], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    expect(r).toBe("");
  }, 30000);
});
