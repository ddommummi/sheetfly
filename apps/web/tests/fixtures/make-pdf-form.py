#!/usr/bin/env python3
"""PDF 폼 시험 문서를 만든다(4-3-2; reportlab, BSD). 결과 파일은 저장소에 함께 둔다 — 다시 만들려면:
   python3 make-pdf-form.py
   글꼴 파일이 필요 없다(표준 글꼴 Helvetica만 쓴다). 같은 폴더에 쓰는 파일:
   - form.pdf : 1쪽 A4. 글 칸(name), 여러 줄 글 칸(notes), 체크 상자(agree), 라디오(size: S·L, L이 켜져 있음),
                펼침 목록(city), 목록 상자(fruits), 읽기 전용 글 칸(locked)."""
import os
from reportlab.lib.pagesizes import A4
from reportlab.pdfgen import canvas

here = os.path.dirname(os.path.abspath(__file__))
W, H = A4
c = canvas.Canvas(os.path.join(here, 'form.pdf'), pagesize=A4, invariant=1)
c.setTitle('sheetfly PDF form test')
f = c.acroForm
c.setFont('Helvetica', 12)
c.drawString(60, H - 80, 'Name:')
f.textfield(name='name', x=140, y=H - 90, width=250, height=22, value='', borderStyle='inset', fontName='Helvetica', fontSize=12, tooltip='Name')
c.drawString(60, H - 130, 'Notes:')
f.textfield(name='notes', x=140, y=H - 200, width=300, height=80, value='', fieldFlags='multiline', fontName='Helvetica', fontSize=11)
c.drawString(60, H - 240, 'Agree:')
f.checkbox(name='agree', x=140, y=H - 248, size=16, checked=False, buttonStyle='check')
c.drawString(60, H - 280, 'Size:')
f.radio(name='size', value='S', x=140, y=H - 288, size=16, selected=False)
c.drawString(162, H - 282, 'S')
f.radio(name='size', value='L', x=190, y=H - 288, size=16, selected=True)
c.drawString(212, H - 282, 'L')
c.drawString(60, H - 320, 'City:')
f.choice(name='city', value='Seoul', options=['Seoul', 'Busan', 'Daegu'], x=140, y=H - 328, width=150, height=20, fontName='Helvetica', fontSize=11)
c.drawString(60, H - 360, 'Fruits:')
f.listbox(name='fruits', value='Apple', options=['Apple', 'Banana', 'Cherry'], x=140, y=H - 420, width=150, height=60, fontName='Helvetica', fontSize=11)
c.drawString(60, H - 455, 'Locked:')
f.textfield(name='locked', x=140, y=H - 460, width=150, height=20, value='read only', fieldFlags='readOnly', fontName='Helvetica', fontSize=11)
c.showPage(); c.save()
