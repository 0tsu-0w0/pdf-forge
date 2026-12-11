/**
 * 文書モデル。PDFライブラリには依存しない。
 *
 * 編集中の文書は「ページ参照の配列」で表す。元のPDFは書き換えず、
 * 保存時にこの配列に従って新しいPDFを組み立てる（packages/engine の exportDocument）。
 *
 * 単位はすべて pt（1/72 インチ）。座標は「表示されている向きのページ」の左上を原点、下向きを +y とする。
 */
import type { Decorations } from "./decorations";
import type { OutlineItem, OutlineNode } from "./outline";

/** 時計回りの回転角 */
export type Rotation = 0 | 90 | 180 | 270;

export interface Size {
  width: number;
  height: number;
}

export interface Margins {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

/** ページサイズ変更時の中身の扱い */
export type FitMode =
  /** 縦横比を保って収める */
  | "fit"
  /** 縦横比を無視して引き伸ばす */
  | "stretch"
  /** 拡大縮小しない（中央に置く。はみ出しは切れる） */
  | "none";

/** 用紙の中での寄せ方（0 = 左・上、0.5 = 中央、1 = 右・下） */
export type AlignValue = 0 | 0.5 | 1;
export interface Align {
  x: AlignValue;
  y: AlignValue;
}

export interface ResizeSpec {
  /** 新しい用紙サイズ（表示される向き） */
  width: number;
  height: number;
  mode: FitMode;
  margins: Margins;
  /** 中身の寄せ方。省略時は中央 */
  align?: Align;
}

/** 開いたPDFのページ */
export interface PdfContent {
  kind: "pdf";
  sourceId: string;
  /** 元PDFでのページ番号（0始まり） */
  index: number;
  /** 元PDFでの表示サイズ（元PDFの /Rotate を反映済み） */
  size: Size;
}

/** 空白ページ */
export interface BlankContent {
  kind: "blank";
  size: Size;
}

export type PageContent = PdfContent | BlankContent;

export interface TextOverlay {
  id: string;
  type: "text";
  /** 文字枠の左上 */
  x: number;
  y: number;
  /** 文字枠の大きさ（画面で測った値。回転・サイズ変更時の位置計算に使う） */
  width: number;
  height: number;
  text: string;
  fontSize: number;
  /** #rrggbb */
  color: string;
}

export interface ImageOverlay {
  id: string;
  type: "image";
  x: number;
  y: number;
  width: number;
  height: number;
  imageId: string;
}

export type Overlay = TextOverlay | ImageOverlay;

/**
 * 注釈。座標は元ページの座標（content.size の向き、切り抜き前、左上原点・下向き +y、pt）で持つ。
 * そのためページを回す・切り抜く・サイズ変更しても、中身（文字など）と一緒に動く。
 */
export type Annotation = ShapeAnnotation | InkAnnotation | MarkupAnnotation | NoteAnnotation | StampAnnotation;

export type Point = [number, number];

export interface AnnotRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

interface AnnotationBase {
  id: string;
  /** #rrggbb */
  color: string;
  /** 確定（フラット化）済み。画面では動かせず、保存時にページの中身として描く */
  flattened?: boolean;
}

export type ShapeKind = "rect" | "ellipse" | "line" | "arrow";

/** 図形。矩形・楕円は from と to を対角とする枠、直線・矢印は from → to */
export interface ShapeAnnotation extends AnnotationBase {
  type: "shape";
  shape: ShapeKind;
  from: Point;
  to: Point;
  /** 線の太さ（pt） */
  width: number;
}

/** 手書き（フリーハンド） */
export interface InkAnnotation extends AnnotationBase {
  type: "ink";
  strokes: Point[][];
  width: number;
}

export type MarkupKind = "highlight" | "underline" | "strikeout";

/** テキストのハイライト・下線・取り消し線。rects は行ごとの文字の範囲 */
export interface MarkupAnnotation extends AnnotationBase {
  type: "markup";
  kind: MarkupKind;
  rects: AnnotRect[];
  /** 対象の文字（一覧での表示用） */
  text?: string;
}

/** コメント（付箋）。at はアイコンの左上 */
export interface NoteAnnotation extends AnnotationBase {
  type: "note";
  at: Point;
  text: string;
  /** 作った日時（ISO 8601） */
  created?: string;
}

export type StampShape = "box" | "round";

/** スタンプ。rect の中に、枠と文字（または画像）を描く */
export interface StampAnnotation extends AnnotationBase {
  type: "stamp";
  rect: AnnotRect;
  /** 文字のスタンプ：1行目（大きい文字） */
  label: string;
  /** 2行目（日付・名前など。省略可） */
  sub?: string;
  shape: StampShape;
  /** 画像のスタンプ（label は一覧に出す名前） */
  imageId?: string;
}

export type NewFieldType = "text" | "checkbox" | "combobox" | "listbox";

/** 新しく作る入力欄。座標は元ページの座標（注釈と同じ） */
export interface FieldDef {
  id: string;
  type: NewFieldType;
  /** 欄の名前（英数字。文書内で重ならない） */
  name: string;
  rect: AnnotRect;
  multiline?: boolean;
  required?: boolean;
  /** ドロップダウン・リストの選択肢 */
  options?: string[];
  /** 最初の値（テキスト・選択肢の文字、チェックボックスは true/false） */
  value?: string | boolean;
}

export interface PageRef {
  /** 文書内で一意。複製すると新しい id になる */
  id: string;
  content: PageContent;
  /** 追加の回転（元PDFの /Rotate に上乗せ） */
  rotation: Rotation;
  /**
   * 切り抜き。元ページ（content.size の向き、追加の回転の前）の上下左右から削る量（pt）。
   * 回転しても中身と一緒に回るよう、元ページの向きで持つ。
   */
  crop?: Margins | null;
  /** ページサイズ変更。null なら元のサイズ */
  resize: ResizeSpec | null;
  /** 追加したテキスト・画像 */
  overlays: Overlay[];
  /** 注釈（元ページの座標で持つ） */
  annotations?: Annotation[];
  /** 新しく作った入力欄（元ページの座標で持つ） */
  fields?: FieldDef[];
  /** まだ適用していない墨消しの範囲（元ページの座標で持つ） */
  redactions?: AnnotRect[];
}

export interface DocumentState {
  pages: PageRef[];
  /** ページ全体への付加（ページ番号・ヘッダー／フッター・透かし） */
  decorations?: Decorations;
  /** 文書情報（保存時に書き込む） */
  metadata?: DocumentMetadata;
  /** パスワード保護（null または省略で保護しない） */
  security?: SecuritySpec | null;
  /** フォームに入力した値 */
  formValues?: FormValues;
  /** 編集したしおり（なければ元ファイルのしおりを引き継ぐ） */
  outline?: OutlineNode[];
}

export interface DocumentMetadata {
  title?: string;
  author?: string;
  subject?: string;
  keywords?: string;
}

export interface SecuritySpec {
  /** 開くときのパスワード（空なら誰でも開ける） */
  userPassword: string;
  /** 権限を変えるためのパスワード（空なら userPassword と同じ） */
  ownerPassword: string;
  allowPrint: boolean;
  allowCopy: boolean;
}

export type FormFieldType = "text" | "checkbox" | "radio" | "combobox" | "listbox" | "pushbutton" | "signature" | "unknown";

/** 元ファイルのフォームの入力欄（ウィジェット）。同じ name の欄は同じ値を持つ */
export interface FormWidget {
  /** 元ファイルのページ番号（0始まり） */
  page: number;
  name: string;
  type: FormFieldType;
  /** 元ページの座標（content.size の向き、左上原点）の範囲 */
  rect: AnnotRect;
  /** 開いたときの値（テキスト・選択肢の文字、ラジオは選ばれている欄の値） */
  value: string;
  /** チェックボックス・ラジオ：開いたときにチェックされているか */
  checked?: boolean;
  /** チェックボックス・ラジオ：この欄を選んだときの値 */
  exportValue?: string;
  /** ドロップダウン・リストの選択肢 */
  options?: string[];
  readOnly?: boolean;
  multiline?: boolean;
  password?: boolean;
}

/** フォームに入力した値（元ファイルごと・欄の名前ごと）。チェックボックスは true/false、ラジオは選んだ欄の値 */
export type FormValues = Record<string, Record<string, string | boolean>>;

/** 開いた元ファイルの情報（取り消しの対象外。開いている間は不変） */
export interface SourceInfo {
  id: string;
  name: string;
  pageCount: number;
  pages: { size: Size }[];
  /** しおり（元ファイルのページ番号） */
  outline?: OutlineItem[];
  /** フォームの入力欄 */
  fields?: FormWidget[];
}

/** 追加した画像の情報（取り消しの対象外） */
export interface ImageInfo {
  id: string;
  width: number;
  height: number;
}
