import json, collections, statistics as st
rs = json.load(open('analysis.json'))
E = ['pdfjs', 'pdfium', 'hayro']
print('files', len(rs))
for e in E: print(e, dict(collections.Counter(r[e] for r in rs)))
# 모두 ok인 파일
T = 0.02
out = collections.Counter(); agree = 0; total = 0; outfiles = collections.defaultdict(list)
for r in rs:
    for i, p in enumerate(r['pages']):
        if None in p.values(): continue
        total += 1
        ab, ac, bc = p['ab'], p['ac'], p['bc']
        if max(ab, ac, bc) <= T: agree += 1; continue
        if ab > T and ac > T and bc <= T: out['pdfjs'] += 1; outfiles['pdfjs'].append((r['n'], i, round(min(ab, ac), 3)))
        elif ab > T and bc > T and ac <= T: out['pdfium'] += 1; outfiles['pdfium'].append((r['n'], i, round(min(ab, bc), 3)))
        elif ac > T and bc > T and ab <= T: out['hayro'] += 1; outfiles['hayro'].append((r['n'], i, round(min(ac, bc), 3)))
        else: out['all differ'] += 1; outfiles['all'].append((r['n'], i, round(ab, 3), round(ac, 3), round(bc, 3)))
print('pages compared', total, 'all agree', agree, dict(out))
def q(a, f): a = sorted(a); return a[min(len(a) - 1, int(len(a) * f))] if a else None
for e in E:
    ts = [t for r in rs for t in (r['times'][e] or []) if t >= 0]
    print(e, 'pages', len(ts), 'p50', round(q(ts, .5), 1), 'p95', round(q(ts, .95), 1), 'p99', round(q(ts, .99), 1), 'max', round(max(ts)))
sims = [r['textsim'] for r in rs if r['textsim'] is not None and min(r['textlen']) + max(r['textlen']) > 50]
print('text files', len(sims), 'sim>=0.98', sum(s >= .98 for s in sims), 'sim<0.9', sum(s < .9 for s in sims))
json.dump(outfiles, open('outliers.json', 'w'), indent=0)
for k in outfiles: print(k, len(outfiles[k]), sorted(outfiles[k], key=lambda x: -x[2])[:12])
