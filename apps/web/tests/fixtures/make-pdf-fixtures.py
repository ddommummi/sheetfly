#!/usr/bin/env python3
"""PDF 시험용 문서를 만든다(4-3-1; reportlab, BSD). 결과 파일은 저장소에 함께 둔다 — 다시 만들려면:
   python3 make-pdf-fixtures.py <NanumGothic-Regular.ttf 경로>
   (나눔고딕은 SIL OFL 1.1이라 PDF에 부분 글꼴로 넣어도 된다.) 같은 폴더에 쓰는 파일:
   - sample.pdf     : 3쪽. 1쪽 A4 세로(한국어, 나눔고딕 부분 글꼴), 2쪽 A4 가로(영문 Helvetica — 표준 글꼴 14종), 3쪽 A4 세로 쪽에 /Rotate 90(가로로 보인다).
   - sample-cid.pdf : 1쪽. 글꼴을 넣지 않은 한국어(CID Adobe-Korea1) — CMap 자료가 있어야 글이 읽힌다.
   - encrypted.pdf  : 1쪽. 열기 암호 'sheetfly'(RC4 128비트, 표준 보안 처리기 R3)."""
import os, sys
from reportlab.lib.pagesizes import A4, landscape
from reportlab.pdfgen import canvas
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.pdfbase.cidfonts import UnicodeCIDFont
from reportlab.lib import pdfencrypt

here = os.path.dirname(os.path.abspath(__file__))
if len(sys.argv) < 2:
    sys.exit('사용법: python3 make-pdf-fixtures.py <NanumGothic-Regular.ttf>')
pdfmetrics.registerFont(TTFont('NG', sys.argv[1]))
pdfmetrics.registerFont(UnicodeCIDFont('HYSMyeongJo-Medium'))
W, H = A4

def page_ko(c, font):
    c.setFont(font, 18); c.drawCentredString(W / 2, H - 80, '문서 열람 환경 개선 계획')
    c.setFont(font, 11)
    lines = ['1. 추진 배경', '○ 한글·워드·PDF 문서를 같은 화면에서 열람하고 인쇄한다', '2. 주요 내용',
             '가. 쪽 보기, 확대·축소, 찾기, 글 선택과 복사', '나. 열기 암호가 걸린 문서는 암호를 넣어야 열린다', '붙임 세부 일정 1부. 끝.']
    y = H - 130
    for s in lines:
        c.drawString(60, y, s); y -= 20
    c.rect(60, y - 40, 300, 30); c.drawString(66, y - 30, '표 칸 안의 글: 정보화팀')

c = canvas.Canvas(os.path.join(here, 'sample.pdf'), pagesize=A4, invariant=1)
c.setTitle('sheetfly PDF 시험'); c.setAuthor('sheetfly')
page_ko(c, 'NG'); c.showPage()
c.setPageSize(landscape(A4)); LW, LH = landscape(A4)
c.setFont('Helvetica', 24); c.drawString(60, LH - 90, 'Landscape page two')
c.setFont('Helvetica', 12); c.drawString(60, LH - 130, 'Searchable words: sheetfly viewer quick brown fox.')
c.setFillColorRGB(0.2, 0.4, 0.8); c.rect(60, 80, 200, 120, fill=1, stroke=0); c.setFillColorRGB(0, 0, 0)
c.showPage()
c.setPageRotation(90)   # 결과: MediaBox A4 세로 + /Rotate 90 (pdf-unit.mjs가 확인한다)
c.setFont('Helvetica', 14); c.drawString(60, H - 90, 'Rotated page three')
c.showPage(); c.save()

c = canvas.Canvas(os.path.join(here, 'sample-cid.pdf'), pagesize=A4, invariant=1)
page_ko(c, 'HYSMyeongJo-Medium'); c.showPage(); c.save()

enc = pdfencrypt.StandardEncryption('sheetfly', ownerPassword='sheetfly-owner', strength=128, canPrint=1)
c = canvas.Canvas(os.path.join(here, 'encrypted.pdf'), pagesize=A4, invariant=1, encrypt=enc)
c.setFont('Helvetica', 14); c.drawString(60, H - 90, 'Secret page opened with a password')
c.showPage(); c.save()
