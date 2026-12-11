# 세 엔진 결과 모으기: 상태, 쪽 시간, 그림 차이(다수결), 글 추출 일치.
import json, os, glob, sys, difflib, re
import numpy as np
from PIL import Image
from multiprocessing import Pool
E = ['pdfjs', 'pdfium', 'hayro']
names = sorted(os.path.basename(p)[:-4] for p in open('list.txt').read().split())
names += [os.path.basename(p)[:-4] for p in glob.glob('ko/*.pdf')]
def load(e, n):
    try: rc = json.load(open(f'res/{e}/{n}.rc'))['rc']
    except Exception: rc = None
    try: j = json.loads(open(f'res/{e}/{n}.json').read().strip().splitlines()[-1])
    except Exception: j = None
    return rc, j
def status(rc, j):
    if rc == 124: return 'timeout'
    if rc not in (0, None) or j is None: return 'crash'
    if j['open'] == 'password': return 'password'
    if j['open'] != 'ok': return 'openerr'
    if any(t < 0 for t in j['times']): return 'pagefail'
    return 'ok'
def img(e, n, i):
    p = f'out/{e}/{n}/{i}.png'
    if not os.path.exists(p): return None
    try: return Image.open(p).convert('L')
    except Exception: return None
def diff(a, b):
    if a is None or b is None: return None
    if abs(a.width - b.width) > 2 or abs(a.height - b.height) > 2: return 1.0
    w, h = min(a.width, b.width) // 4, min(a.height, b.height) // 4
    if w < 2 or h < 2: return None
    x = np.asarray(a.resize((w, h), Image.BOX), dtype=np.int16); y = np.asarray(b.resize((w, h), Image.BOX), dtype=np.int16)
    return float((np.abs(x - y) > 48).mean())
def work(n):
    r = {'n': n}
    js = {}
    for e in E:
        rc, j = load(e, n); r[e] = status(rc, j); js[e] = j
    pages = []
    np_ = min([len(js[e]['times']) for e in E if js[e] and js[e].get('times') is not None] or [0])
    for i in range(min(np_, 3)):
        ims = {e: img(e, n, i) for e in E}
        pages.append({'ab': diff(ims['pdfjs'], ims['pdfium']), 'ac': diff(ims['pdfjs'], ims['hayro']), 'bc': diff(ims['pdfium'], ims['hayro'])})
    r['pages'] = pages
    r['times'] = {e: (js[e] or {}).get('times') for e in E}
    tx = []
    for e in ['pdfjs', 'pdfium']:
        t = (js[e] or {}).get('text') or []
        tx.append(re.sub(r'\s+', '', ''.join(x or '' for x in t)))
    r['textsim'] = difflib.SequenceMatcher(None, tx[0][:4000], tx[1][:4000], autojunk=False).ratio() if (tx[0] or tx[1]) else None
    r['textlen'] = [len(x) for x in tx]
    return r
if __name__ == '__main__':
    with Pool(3) as p: rs = p.map(work, names, chunksize=8)
    json.dump(rs, open('analysis.json', 'w'))
    print(len(rs))
