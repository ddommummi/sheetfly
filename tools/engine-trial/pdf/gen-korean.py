# 먼저 글꼴 풀기(fontTools):
#   from fontTools.ttLib import TTFont; f = TTFont('<rhwp>/assets/fonts/NanumGothic-Regular.woff2'); f.flavor = None; f.save('NanumGothic-Regular.ttf')
#   (NanumGothic-Bold, NanumMyeongjo-Regular도 같게)
# 4-3-0 스파이크용 합성 한국어 PDF: 글꼴을 넣은 것(나눔 TTF 부분 포함)과 넣지 않은 것(CID Adobe-Korea1, 옛 공문 모양).
from reportlab.lib.pagesizes import A4
from reportlab.pdfgen import canvas
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.pdfbase.cidfonts import UnicodeCIDFont
pdfmetrics.registerFont(TTFont('NG', 'NanumGothic-Regular.ttf'))
pdfmetrics.registerFont(TTFont('NGB', 'NanumGothic-Bold.ttf'))
pdfmetrics.registerFont(TTFont('NM', 'NanumMyeongjo-Regular.ttf'))
pdfmetrics.registerFont(UnicodeCIDFont('HYSMyeongJo-Medium'))
pdfmetrics.registerFont(UnicodeCIDFont('HYGothic-Medium'))
BODY = ['1. 추진 배경', '  ○ 디지털 문서 유통이 늘면서 기관 간 서식 호환성 확보가 필요함', '  ○ 한글(HWP)·워드(DOCX)·PDF 문서를 같은 화면에서 열람·인쇄하는 수요 증가',
        '2. 주요 내용', '  가. 문서 열람: 쪽 보기, 확대·축소, 찾기, 글 선택·복사', '  나. 인쇄: 쪽 크기가 섞인 문서도 원래 크기대로 출력',
        '  다. 보안: 열기 암호가 걸린 문서는 암호를 입력해야 열림', '3. 향후 계획', '  ○ 2027년 1분기 시범 운영, 2분기 확대 적용 (예산 1,250,000천원)',
        '붙임  1. 세부 추진 일정 1부.  2. 참고 자료 1부.  끝.']
def doc(path, reg, bold, title_font=None):
    c = canvas.Canvas(path, pagesize=A4); W, H = A4
    for pg in range(3):
        c.setFont(bold, 18); c.drawCentredString(W/2, H-80, '문서 열람 환경 개선 계획(안)' if pg == 0 else f'세부 추진 일정 — {pg+1}쪽')
        c.setFont(reg, 11); y = H-130
        for i in range(4):
            for line in BODY:
                c.drawString(60, y, line); y -= 18
                if y < 200: break
            if y < 200: break
        # 표
        c.setFont(reg, 10); x0, y0, cw, rh = 60, 170, [90, 200, 90, 95], 20
        rows = [['구분', '내용', '기한', '담당'], ['열람', '쪽 보기·찾기·인쇄', '1월', '정보화팀'], ['보안', '열기 암호 입력', '2월', '보안팀'], ['확대', '전 부서 적용', '6월', '총무과']]
        for r, row in enumerate(rows):
            x = x0
            for k, cell in enumerate(row):
                c.rect(x, y0 - r*rh, cw[k], rh); c.drawString(x+4, y0 - r*rh + 6, cell); x += cw[k]
        c.setFont(reg, 9); c.drawCentredString(W/2, 40, f'- {pg+1} -')
        c.showPage()
    c.save()
doc('../ko/synth-ko-embedded-nanum.pdf', 'NG', 'NGB')
doc('../ko/synth-ko-embedded-myeongjo.pdf', 'NM', 'NGB')
doc('../ko/synth-ko-nonembedded-cid.pdf', 'HYSMyeongJo-Medium', 'HYGothic-Medium')
