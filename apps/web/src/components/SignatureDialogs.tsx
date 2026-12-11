/** 証明書による電子署名（S-04）：署名して保存・署名を確かめる */
import { useEffect, useState } from "react";
import type { SignatureInfo } from "@pdf-forge/engine";
import { pdf } from "../lib/pdf-client";
import { signAndSave } from "../state/actions";
import { getDoc, useEditor } from "../state/store";
import type { SignatureCorner } from "../worker/pdf.worker";
import { Modal } from "./Dialogs";

const close = () => useEditor.setState({ dialog: null });

const CORNERS: { value: SignatureCorner; label: string }[] = [
  { value: "bottom-right", label: "右下" },
  { value: "bottom-left", label: "左下" },
  { value: "top-right", label: "右上" },
  { value: "top-left", label: "左上" },
];

const fmtDate = (d: Date) => d.toLocaleDateString("ja-JP");

export function CertSignDialog() {
  const doc = getDoc();
  const active = useEditor((s) => s.activePageId);
  const activeIndex = Math.max(0, doc.pages.findIndex((p) => p.id === active));
  const [file, setFile] = useState<{ name: string; bytes: Uint8Array } | null>(null);
  const [password, setPassword] = useState("");
  const [visible, setVisible] = useState(true);
  const [corner, setCorner] = useState<SignatureCorner>("bottom-right");
  const [reason, setReason] = useState("");
  const [location, setLocation] = useState("");
  const [error, setError] = useState("");
  const [checking, setChecking] = useState(false);
  const protectedDoc = !!(doc.security && (doc.security.userPassword || doc.security.ownerPassword));

  const submit = async () => {
    if (!file) return;
    setChecking(true);
    setError("");
    try {
      const info = await pdf.inspectPkcs12(file.bytes, password);
      const now = new Date();
      if (now > info.notAfter || now < info.notBefore) {
        setError(`この証明書は有効期間外です（${fmtDate(info.notBefore)}〜${fmtDate(info.notAfter)}）`);
        return;
      }
    } catch (e) {
      setError((e as Error).message);
      return;
    } finally {
      setChecking(false);
    }
    close();
    void signAndSave(file.bytes, password, {
      visible: visible ? { page: activeIndex, corner } : null,
      reason: reason.trim() || undefined,
      location: location.trim() || undefined,
    });
  };

  return (
    <Modal
      title="証明書で電子署名"
      onClose={close}
      footer={
        <>
          <span className="spacer" />
          <button onClick={close}>キャンセル</button>
          <button className="primary" onClick={() => void submit()} disabled={!file || checking || protectedDoc} data-testid="certsign-ok">
            署名して保存
          </button>
        </>
      }
    >
      <p className="hint">
        PKCS#12 形式の証明書（.p12 / .pfx）で電子署名し、別のファイルとして保存します。署名したあとに編集すると署名は無効になるので、署名は最後に行ってください。
      </p>
      {protectedDoc && <p className="error-text">パスワード保護を設定した文書には電子署名できません。「文書の設定」で保護を外してください。</p>}
      <label className="field">
        証明書のファイル
        <input
          type="file"
          accept=".p12,.pfx,application/x-pkcs12"
          onChange={async (e) => {
            const f = e.target.files?.[0];
            setError("");
            setFile(f ? { name: f.name, bytes: new Uint8Array(await f.arrayBuffer()) } : null);
          }}
          data-testid="certsign-file"
        />
      </label>
      <label className="field">
        証明書のパスワード
        <input
          type="password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && void submit()}
          autoComplete="off"
          data-testid="certsign-password"
        />
      </label>
      <label className="field-row">
        <input type="checkbox" checked={visible} onChange={(e) => setVisible(e.target.checked)} data-testid="certsign-visible" />
        署名をページに表示する（{activeIndex + 1}ページ目）
      </label>
      {visible && (
        <label className="field">
          位置
          <select value={corner} onChange={(e) => setCorner(e.target.value as SignatureCorner)}>
            {CORNERS.map((c) => (
              <option key={c.value} value={c.value}>
                {c.label}
              </option>
            ))}
          </select>
        </label>
      )}
      <label className="field">
        理由（任意）
        <input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="例：承認しました" />
      </label>
      <label className="field">
        場所（任意）
        <input value={location} onChange={(e) => setLocation(e.target.value)} placeholder="例：東京" />
      </label>
      {error && (
        <p className="error-text" role="alert" data-testid="certsign-error">
          {error}
        </p>
      )}
    </Modal>
  );
}

export function VerifySignaturesDialog() {
  const sources = useEditor((s) => s.sources);
  const [result, setResult] = useState<{ name: string; signatures: SignatureInfo[] }[] | null>(null);
  useEffect(() => {
    const ids = [...new Set(getDoc().pages.flatMap((p) => (p.content.kind === "pdf" ? [p.content.sourceId] : [])))];
    void pdf
      .verifySignatures(ids)
      .then((r) => setResult(r.map((x) => ({ name: sources[x.sourceId]?.name ?? x.sourceId, signatures: x.signatures }))))
      .catch((e) => setResult([{ name: `確かめられませんでした：${(e as Error).message}`, signatures: [] }]));
  }, [sources]);
  const all = result?.flatMap((r) => r.signatures.map((s) => ({ ...s, file: r.name }))) ?? [];
  return (
    <Modal
      title="電子署名を確かめる"
      onClose={close}
      wide
      footer={
        <>
          <span className="spacer" />
          <button className="primary" onClick={close}>
            閉じる
          </button>
        </>
      }
    >
      {!result ? (
        <p className="hint">確かめています…</p>
      ) : !all.length ? (
        <p data-testid="verify-none">開いている PDF に電子署名はありません。</p>
      ) : (
        <ul className="signature-list" data-testid="verify-list">
          {all.map((s, i) => {
            const ok = s.valid && s.coversWholeDocument;
            return (
              <li key={i} className={ok ? "is-valid" : s.valid ? "is-warning" : "is-invalid"} data-testid="verify-item">
                <strong>
                  {s.valid ? (s.coversWholeDocument ? "✓ 署名は有効です" : "△ 署名は有効ですが、署名のあとに変更が追記されています") : "✗ 署名が正しくありません"}
                </strong>
                <dl>
                  <dt>署名者</dt>
                  <dd>{s.signer}</dd>
                  <dt>発行元</dt>
                  <dd>
                    {s.issuer || "不明"}
                    {s.selfSigned && "（自己署名）"}
                  </dd>
                  {s.signedAt && (
                    <>
                      <dt>日時</dt>
                      <dd>{s.signedAt.toLocaleString("ja-JP")}</dd>
                    </>
                  )}
                  {s.reason && (
                    <>
                      <dt>理由</dt>
                      <dd>{s.reason}</dd>
                    </>
                  )}
                  {s.location && (
                    <>
                      <dt>場所</dt>
                      <dd>{s.location}</dd>
                    </>
                  )}
                  <dt>ファイル</dt>
                  <dd>
                    {s.file}
                    {s.fieldName ? `（${s.fieldName}）` : ""}
                  </dd>
                </dl>
                {s.problem && <p className="error-text">{s.problem}</p>}
                {s.valid && !s.certValidAtSigning && <p className="error-text">署名した時点で、証明書は有効期間外でした。</p>}
              </li>
            );
          })}
        </ul>
      )}
      <p className="hint">証明書の発行元が信頼できるか（認証局の確認・失効の確認）は行っていません。署名者の名前と発行元を確かめてください。</p>
    </Modal>
  );
}
