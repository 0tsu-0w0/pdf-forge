"""技術検証用のテストPDFを生成する（reportlab が必要）。

使い方: python3 spike/fixtures/generate.py
"""
import io
import os
import sys

from reportlab.lib.pagesizes import A4, letter, landscape
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.pdfgen import canvas

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, "..", ".."))
FONT = os.path.join(ROOT, "node_modules/@expo-google-fonts/noto-sans-jp/400Regular/NotoSansJP_400Regular.ttf")

if not os.path.exists(FONT):
    sys.exit(f"font not found: {FONT} (pnpm install を先に実行)")
pdfmetrics.registerFont(TTFont("NotoSansJP", FONT))

BODY = (
    "吾輩は猫である。名前はまだ無い。どこで生れたかとんと見当がつかぬ。"
    "何でも薄暗いじめじめした所でニャーニャー泣いていた事だけは記憶している。"
    "ＰＤＦ編集ツールの技術検証用テキスト。漢字・ひらがな・カタカナ・全角英数ＡＢＣ１２３。"
)


def jp_document(path: str, pages: int) -> None:
    c = canvas.Canvas(path, pagesize=A4)
    c.setTitle("技術検証用 日本語PDF")
    w, h = A4
    for i in range(1, pages + 1):
        # しおり：25ページごとに章、第1章には節も
        # （reportlab は行き先の名前でしおりを区別するので、章と節で別の名前にする）
        if i % 25 == 1:
            c.bookmarkPage(f"c{i}")
            c.addOutlineEntry(f"第{i // 25 + 1}章", f"c{i}", level=0)
        if i in (1, 10):
            c.bookmarkPage(f"s{i}")
            c.addOutlineEntry(f"1.{1 if i == 1 else 2} 節", f"s{i}", level=1)
        c.setFont("NotoSansJP", 20)
        c.drawString(50, h - 60, f"第{i}ページ　日本語の見出し")
        c.setFont("NotoSansJP", 10.5)
        y = h - 100
        for line in range(40):
            c.drawString(50, y, f"{line + 1:02d}: {BODY[(line * 7) % 40:(line * 7) % 40 + 45]}")
            y -= 17
        # ベクター図形（サイズ変更後に崩れないかの確認用）
        c.setStrokeColorRGB(0.8, 0.1, 0.1)
        c.rect(30, 30, w - 60, h - 60)
        c.line(30, 30, w - 30, h - 30)
        c.setFont("NotoSansJP", 9)
        c.drawRightString(w - 40, 40, f"- {i} / {pages} -")
        c.showPage()
    c.save()


def heavy_document(path: str, pages: int) -> None:
    """画像入りの重いPDF（性能測定用、約20MB）。"""
    import random
    from PIL import Image
    from reportlab.lib.utils import ImageReader

    rnd = random.Random(42)
    c = canvas.Canvas(path, pagesize=A4)
    w, h = A4
    for i in range(1, pages + 1):
        img = Image.effect_noise((640, 460), 60 + i % 40).convert("RGB")
        buf = io.BytesIO()
        img.save(buf, "JPEG", quality=80)
        buf.seek(0)
        c.drawImage(ImageReader(buf), 50, h - 520, width=w - 100, height=(w - 100) * 460 / 640)
        c.setFont("NotoSansJP", 16)
        c.drawString(50, h - 50, f"画像ページ {i}　ランダム値 {rnd.randint(0, 9999)}")
        c.showPage()
    c.save()


def simple_document(path: str, size, label: str, pages: int) -> None:
    c = canvas.Canvas(path, pagesize=size)
    w, h = size
    for i in range(1, pages + 1):
        c.setFont("NotoSansJP", 28)
        c.drawString(60, h - 100, f"{label} {i}ページ目")
        c.setFillColorRGB(0.2, 0.4, 0.9)
        c.circle(w / 2, h / 2, min(w, h) / 4, fill=1)
        c.showPage()
    c.save()


def form_document(path: str) -> None:
    """入力フォーム（テキスト・複数行・チェックボックス・ラジオ・ドロップダウン）の申込書"""
    c = canvas.Canvas(path, pagesize=A4)
    w, h = A4
    c.setFont("NotoSansJP", 20)
    c.drawString(60, h - 70, "申込書（フォームのテスト）")
    c.setFont("NotoSansJP", 12)
    form = c.acroForm
    c.drawString(60, h - 120, "氏名")
    form.textfield(name="name", x=140, y=h - 130, width=250, height=22, borderWidth=1, forceBorder=True)
    c.drawString(60, h - 170, "メモ")
    form.textfield(name="memo", x=140, y=h - 240, width=350, height=80, borderWidth=1, forceBorder=True, fieldFlags="multiline")
    c.drawString(60, h - 280, "同意する")
    form.checkbox(name="agree", x=140, y=h - 286, size=18, buttonStyle="check", borderWidth=1, checked=False)
    c.drawString(60, h - 320, "プラン")
    for i, v in enumerate(["A", "B", "C"]):
        form.radio(name="plan", value=v, x=140 + i * 60, y=h - 326, size=18, buttonStyle="circle", selected=(v == "A"), borderWidth=1)
        c.drawString(162 + i * 60, h - 320, v)
    c.drawString(60, h - 360, "地域")
    form.choice(name="region", x=140, y=h - 368, width=150, height=22, options=["Tokyo", "Osaka", "Fukuoka"], value="Tokyo", borderWidth=1, forceBorder=True)
    c.showPage()
    c.save()


def blank_scan_document(path: str) -> None:
    """白紙を含むスキャン風の PDF（6ページ）。2・4・6ページ目が白紙（4ページ目は端の影と小さな汚れつき）。"""
    c = canvas.Canvas(path, pagesize=A4)
    w, h = A4
    for i in range(1, 7):
        if i in (1, 3, 5):
            c.setFont("NotoSansJP", 14)
            for k in range(20):
                c.drawString(60, h - 80 - k * 24, f"本文 {i}ページ目 の {k + 1} 行目　スキャンした文書の例です。")
        elif i == 4:
            c.setFillGray(0.3)
            c.rect(0, 0, 8, h, stroke=0, fill=1)
            c.circle(w / 2, h / 2, 1.2, stroke=0, fill=1)
        c.showPage()
    c.save()


def scanned_document(path: str) -> None:
    """文字を画像にしただけの PDF（2ページ、テキストなし）。OCR の確認用。"""
    from PIL import Image, ImageDraw, ImageFont
    from reportlab.lib.utils import ImageReader

    c = canvas.Canvas(path, pagesize=A4)
    w, h = A4
    dpi = 200
    font = ImageFont.truetype(FONT, 40)
    pages = [
        ["請求書 第1024号", "株式会社サンプル 御中", "合計金額 12,800円", "Invoice for scanning test"],
        ["議事録 2026年度 第3回", "出席者 山田 佐藤 鈴木", "Next meeting is on Friday"],
    ]
    for lines in pages:
        img = Image.new("L", (int(w / 72 * dpi), int(h / 72 * dpi)), 255)
        d = ImageDraw.Draw(img)
        for k, line in enumerate(lines):
            d.text((160, 200 + k * 110), line, fill=0, font=font)
        c.drawImage(ImageReader(img), 0, 0, w, h)
        c.showPage()
    c.save()


if __name__ == "__main__":
    blank_scan_document(os.path.join(HERE, "blank-6.pdf"))
    scanned_document(os.path.join(HERE, "scan-2.pdf"))
    form_document(os.path.join(HERE, "form-1.pdf"))
    jp_document(os.path.join(HERE, "jp-100.pdf"), 100)
    simple_document(os.path.join(HERE, "letter-3.pdf"), letter, "Letter", 3)
    simple_document(os.path.join(HERE, "landscape-2.pdf"), landscape(A4), "横向きA4", 2)
    heavy_document(os.path.join(HERE, "heavy-100.pdf"), 100)
    for f in ("form-1.pdf", "heavy-100.pdf", "jp-100.pdf", "letter-3.pdf", "landscape-2.pdf"):
        p = os.path.join(HERE, f)
        print(f, os.path.getsize(p), "bytes")
