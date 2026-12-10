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


if __name__ == "__main__":
    jp_document(os.path.join(HERE, "jp-100.pdf"), 100)
    simple_document(os.path.join(HERE, "letter-3.pdf"), letter, "Letter", 3)
    simple_document(os.path.join(HERE, "landscape-2.pdf"), landscape(A4), "横向きA4", 2)
    heavy_document(os.path.join(HERE, "heavy-100.pdf"), 100)
    for f in ("heavy-100.pdf", "jp-100.pdf", "letter-3.pdf", "landscape-2.pdf"):
        p = os.path.join(HERE, f)
        print(f, os.path.getsize(p), "bytes")
