# 시험 문서: 슬라이드 3장(제목 글 A,B,C)을 만들고 표시 순서를 C,A,B로 바꾼다(파일 이름 slide1..3은 그대로)
import sys
from pptx import Presentation
from pptx.util import Pt
p = Presentation()
for t in 'ABC':
    s = p.slides.add_slide(p.slide_layouts[1]); s.shapes.title.text = f'제목 {t}'
    r = s.placeholders[1].text_frame.paragraphs[0]; r.text = f'본문 {t}'; r.runs[0].font.bold = True; r.runs[0].font.size = Pt(28)
lst = p.slides._sldIdLst; ids = list(lst); lst.remove(ids[2]); lst.insert(0, ids[2])
p.save(sys.argv[1])
