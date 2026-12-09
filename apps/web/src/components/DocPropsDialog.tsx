import { useState } from "react";
import type { DocumentMetadata } from "@pdf-forge/core";
import { commit, getDoc, toast } from "../state/store";
import { Modal } from "./Dialogs";

export function DocPropsDialog({ onClose }: { onClose: () => void }) {
  const [initial] = useState(() => getDoc());
  const meta = initial.metadata ?? {};
  const sec = initial.security ?? null;
  const wasProtected = !!sec && (!!sec.userPassword || !!sec.ownerPassword);

  const [title, setTitle] = useState(meta.title ?? "");
  const [author, setAuthor] = useState(meta.author ?? "");
  const [subject, setSubject] = useState(meta.subject ?? "");
  const [keywords, setKeywords] = useState(meta.keywords ?? "");
  const [protect, setProtect] = useState(wasProtected);
  const [userPw, setUserPw] = useState(sec?.userPassword ?? "");
  const [userPw2, setUserPw2] = useState(sec?.userPassword ?? "");
  const [ownerPw, setOwnerPw] = useState(sec?.ownerPassword ?? "");
  const [allowPrint, setAllowPrint] = useState(sec?.allowPrint ?? true);
  const [allowCopy, setAllowCopy] = useState(sec?.allowCopy ?? true);
  const [show, setShow] = useState(false);

  let error: string | null = null;
  if (protect) {
    if (!userPw && !ownerPw) error = "どちらかのパスワードを入力してください。";
    else if (userPw !== userPw2) error = "確認用のパスワードが一致しません。";
  }
  const invalid = error !== null;
  const pwType = show ? "text" : "password";

  const ok = () => {
    if (invalid) return;
    const nextMeta: DocumentMetadata = {
      title: title.trim(),
      author: author.trim(),
      subject: subject.trim(),
      keywords: keywords.trim(),
    };
    const nextSec = protect ? { userPassword: userPw, ownerPassword: ownerPw, allowPrint, allowCopy } : null;
    const same = (a?: string) => a ?? "";
    const metaSame =
      nextMeta.title === same(meta.title) &&
      nextMeta.author === same(meta.author) &&
      nextMeta.subject === same(meta.subject) &&
      nextMeta.keywords === same(meta.keywords);
    const secSame =
      nextSec === null
        ? !wasProtected
        : !!sec &&
          sec.userPassword === nextSec.userPassword &&
          sec.ownerPassword === nextSec.ownerPassword &&
          sec.allowPrint === nextSec.allowPrint &&
          sec.allowCopy === nextSec.allowCopy;
    if (metaSame && secSame) {
      onClose();
      return;
    }
    commit((d) => ({ ...d, metadata: nextMeta, security: nextSec }));
    toast("文書の設定を変更しました");
    onClose();
  };

  return (
    <Modal
      title="文書の設定"
      onClose={onClose}
      footer={
        <>
          <button onClick={onClose}>キャンセル</button>
          <span className="spacer" />
          <button className="primary" onClick={ok} disabled={invalid} data-testid="docprops-ok">
            OK
          </button>
        </>
      }
    >
      <fieldset className="fieldset">
        <legend>文書情報</legend>
        <label className="field">
          タイトル
          <input type="text" value={title} onChange={(e) => setTitle(e.target.value)} data-testid="docprops-title" />
        </label>
        <label className="field">
          作成者
          <input type="text" value={author} onChange={(e) => setAuthor(e.target.value)} />
        </label>
        <label className="field">
          件名
          <input type="text" value={subject} onChange={(e) => setSubject(e.target.value)} />
        </label>
        <label className="field">
          キーワード
          <input type="text" value={keywords} onChange={(e) => setKeywords(e.target.value)} />
          <span className="hint small">カンマ区切り</span>
        </label>
      </fieldset>

      <fieldset className="fieldset">
        <legend>パスワード保護</legend>
        <label className="field-row">
          <input type="checkbox" checked={protect} onChange={(e) => setProtect(e.target.checked)} data-testid="docprops-protect" />
          パスワードで保護する
        </label>
        {protect && (
          <>
            <label className="field">
              開くときのパスワード
              <input type={pwType} value={userPw} onChange={(e) => setUserPw(e.target.value)} autoComplete="new-password" data-testid="docprops-password" />
            </label>
            <label className="field">
              確認用
              <input type={pwType} value={userPw2} onChange={(e) => setUserPw2(e.target.value)} autoComplete="new-password" data-testid="docprops-password2" />
            </label>
            <label className="field">
              権限パスワード（印刷・コピーの制限を変えるためのパスワード）
              <input type={pwType} value={ownerPw} onChange={(e) => setOwnerPw(e.target.value)} autoComplete="new-password" />
              <span className="hint small">空欄なら開くときのパスワードと同じ</span>
            </label>
            <label className="field-row">
              <input type="checkbox" checked={allowPrint} onChange={(e) => setAllowPrint(e.target.checked)} data-testid="docprops-allow-print" />
              印刷を許可
            </label>
            <label className="field-row">
              <input type="checkbox" checked={allowCopy} onChange={(e) => setAllowCopy(e.target.checked)} data-testid="docprops-allow-copy" />
              内容のコピーを許可
            </label>
            <label className="field-row">
              <input type="checkbox" checked={show} onChange={(e) => setShow(e.target.checked)} />
              パスワードを表示
            </label>
            {error && <p className="error-text small">{error}</p>}
          </>
        )}
        {!protect && wasProtected && <p className="hint small">保存すると、パスワード保護が外れます。</p>}
      </fieldset>
    </Modal>
  );
}
