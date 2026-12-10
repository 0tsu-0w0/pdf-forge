# pdf-forge

ファイルを外部に送らず、手元で完結するオープンソースの PDF 編集ツールです。Windows を最優先に開発します。

> 開発初期段階です。要件定義書の MVP はひととおり実装済みですが、まだ正式なリリースはありません。
> Windows 版のインストーラーは CI（GitHub Actions）の成果物 `pdf-forge-windows-installer` から取得できます（未署名）。

## できること
- **開く・結合**：PDF を開く（複数選ぶと、順番と使うページを決めてから結合）、ドラッグ＆ドロップ、パスワード付き PDF
- **ページ編集**：削除・挿入（空白／他の PDF の全部または一部／画像、挿入位置を指定）・置き換え（別の PDF のページと入れ替え）・並べ替え（ドラッグ）・回転・複製・抜き出し
- **切り抜き**：残す範囲をドラッグまたは mm で指定（複数ページにまとめて）。保存した PDF では範囲外が表示されない
- **ページサイズ変更**：A3〜はがき・カスタム（mm／インチ／pt）、向き、縦横比を保つ／引き伸ばす／拡大縮小しない、配置（9方向）、余白
- **書き込み**：テキスト（日本語可、サイズ・色）、画像（移動・拡大縮小）
- **画像から PDF**：JPEG・PNG などを1枚1ページに
- **ページに付加**：ページ番号（位置・書式・開始番号・対象ページ）、ヘッダーとフッター（ページ番号・日付・ファイル名を差し込み）、透かし（文字または画像、不透明度・角度・位置）
- **文書の設定**：タイトル・作成者・件名・キーワード、パスワード保護（開くときのパスワード・権限パスワード、印刷・コピーの許可）と解除
- **検索・しおり**：文書内の文字列を検索してハイライト（書き込んだテキストも対象）、しおりの一覧から移動。しおりは保存・分割した PDF にも引き継ぐ
- **書き出し**：PDF の分割（Nページずつ／指定したページで区切る／しおりの章ごと、ZIP）、ページを画像に（PNG・JPEG、解像度指定、複数は ZIP）
- **操作**：保存・読み込みの進み具合の表示と中止（Esc）、元に戻す・やり直し、ページ範囲で選択（例：`1-3, 8-`）、キーボード操作、上書き保存（Chrome / Edge / デスクトップ版）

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
| Ctrl+F、Enter / Shift+Enter（F3 / Shift+F3） | 検索、次／前の箇所 |
| T / G | テキストツール／ページ整理（グリッド）表示 |
| Ctrl+ホイール、Ctrl+＋／− | 拡大・縮小 |

### 制限
- ブラウザ版で上書き保存できるのは Chrome / Edge だけ（ほかのブラウザではダウンロードになる）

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
