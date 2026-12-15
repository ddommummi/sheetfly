# ppt-rs 저장본 점검: 부품 바이트 보존, ZIP 순서, python-pptx로 열기, 고친 글이 어느 슬라이드(표시 순서)에 들어갔는지, 원래 서식 손실
import sys, zipfile, json, io
from pptx import Presentation
src, out, mode = sys.argv[1], sys.argv[2], sys.argv[3]
r = {}
zi, zo = zipfile.ZipFile(src), zipfile.ZipFile(out)
ni = {i.filename: i for i in zi.infolist() if not i.is_dir()}
no = {i.filename: i for i in zo.infolist()}
r['missing'] = sorted(set(ni) - set(no))
r['added'] = sorted(set(no) - set(ni))
changed = [n for n in ni if n in no and zi.read(n) != zo.read(n)]
r['changed'] = changed
r['ct_first_in'] = zi.infolist()[0].filename == '[Content_Types].xml'
r['ct_first_out'] = zo.infolist()[0].filename == '[Content_Types].xml'
r['dir_entries_in'] = sum(1 for i in zi.infolist() if i.is_dir())
try:
    p = Presentation(out); r['pyopen'] = True
    hit = []
    for si, s in enumerate(p.slides):
        for sh in s.shapes:
            if sh.has_text_frame and 'PROBE' in sh.text_frame.text: hit.append((si, s.part.partname.split('/')[-1]))
    r['hit'] = hit
except Exception as e:
    r['pyopen'] = False; r['pyerr'] = str(e)[:120]
print(json.dumps(r, ensure_ascii=False))
