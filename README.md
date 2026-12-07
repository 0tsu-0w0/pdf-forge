# pdf-forge

ファイルを外部に送らず、手元で完結するオープンソースの PDF 編集ツールです。Windows を最優先に開発します。

> 開発初期段階（MVP）です。基本的なページ編集はひととおり動きますが、まだ正式なリリースはありません。
> Windows 版のインストーラーは CI（GitHub Actions）の成果物 `pdf-forge-windows-installer` から取得できます（未署名）。

## できること（MVP）
- **開く・結合**：PDF を開く（複数選ぶと順番につながる）、ドラッグ＆ドロップ、パスワード付き PDF
- **ページ編集**：削除・挿入（空白／他の PDF／画像）・並べ替え（ドラッグ）・回転・複製・抜き出し
- **ページサイズ変更**：A3〜はがき・カスタム（mm）、向き、縦横比を保つ／引き伸ばす／拡大縮小しない、配置（9方向）、余白
- **書き込み**：テキスト（日本語可、サイズ・色）、画像（移動・拡大縮小）
- **画像から PDF**：JPEG・PNG などを1枚1ページに
- **操作**：元に戻す・やり直し、ページ範囲で選択（例：`1-3, 8-`）、キーボード操作、上書き保存（Chrome / Edge / デスクトップ版）

処理はすべて手元（ブラウザ内またはデスクトップアプリ内）で行い、ファイルをサーバーに送りません。

### 主なキー操作
| キー | 操作 |
| :-- | :-- |
| Ctrl+O / Ctrl+S / Ctrl+Shift+S | 開く／保存／別名で保存 |
| Ctrl+Z / Ctrl+Y（Ctrl+Shift+Z） | 元に戻す／やり直し |
| Delete | 選択中のページ（または書き込み）を削除 |
| Ctrl+A / Shift+クリック / Ctrl+クリック | 全選択／範囲選択／追加選択 |
| Ctrl+] / Ctrl+[ | 右に回転／左に回転 |
| Ctrl+D | 複製 |
| Alt+↑ / Alt+↓ | 選択ページを前へ／後ろへ |
| T / G | テキストツール／ページ整理（グリッド）表示 |
| Ctrl+ホイール、Ctrl+＋／− | 拡大・縮小 |

### まだできないこと・制限（要件定義書の MVP との差分）
- 結合の前にファイル単位で順番を入れ替える画面はない（開いたあとでページを並べ替える）
- 他の PDF からの挿入は全ページ（不要なページは挿入後に削除）
- 重い処理の進捗バーとキャンセルはない（「処理中」の表示のみ）
- カスタム用紙サイズの単位は mm のみ

P1 以降（注釈・フォーム・署名・圧縮・作業の自動退避など）は [要件定義書](docs/requirements.md) を参照してください。

## 技術構成
- 画面：Vite + React + TypeScript（zustand、dnd-kit）
- PDF エンジン：PDFium（WASM、`@embedpdf/pdfium`）を Web Worker で実行
- 日本語テキスト：Noto Sans JP を HarfBuzz（WASM）で使う文字だけにサブセット化して埋め込み
- デスクトップ：Tauri 2（Windows / WebView2、NSIS インストーラー）

```
packages/core     文書モデル（ページ参照の配列）、ページ操作、取り消し履歴、ページ範囲、座標計算
packages/engine   PDFium の薄いラッパーと書き出し（exportDocument）
apps/web          編集画面（ブラウザ版。デスクトップ版もこれを使う）
apps/desktop      Tauri（ファイルダイアログ・読み書き）
e2e               ビルド済み画面の通し確認
spike             技術検証（docs/spike-report.md）
```

## 開発
```bash
pnpm install
python3 spike/fixtures/generate.py      # テスト用 PDF（reportlab と pillow が必要）
pnpm test                               # core / engine の単体テスト
pnpm --filter @pdf-forge/web dev        # ブラウザ版を起動
pnpm --filter @pdf-forge/web build
pnpm e2e                                # 画面の通し確認（playwright が必要）
pnpm --filter @pdf-forge/desktop build  # デスクトップ版（Rust と Tauri の前提環境が必要）
```

## ライセンス
[MIT](LICENSE)。同梱フォント Noto Sans JP は SIL Open Font License 1.1 です。
