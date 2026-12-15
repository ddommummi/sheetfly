import json, sys, collections
for fn in sys.argv[1:]:
    rows = [json.loads(l) for l in open(fn)]
    c = collections.Counter()
    for r in rows:
        p, k = r['p'], r['c']
        if p.get('panic'): c['panic'] += 1
        elif p.get('crash'): c['crash'] += 1
        elif not p['ok']: c['fail:' + p['err'].split(':')[0]] += 1
        else: c['ok'] += 1
        if k:
            c['saved'] += 1
            if k['missing']: c['parts_missing'] += 1
            if k['changed']: c['parts_changed'] += 1
            if not k['ct_first_out']: c['ct_not_first'] += 1
            if not k['pyopen']: c['py_fail'] += 1
            if k.get('hit'):
                c['hit'] += 1
                si, name = k['hit'][0]
                if name != f'slide{si+1}.xml': c['hit_wrong_order?'] += 1
            if k['dir_entries_in']: c['had_dir_entries'] += 1
        if p.get('ok') and p['r']['edited'] != 'none': c['edited'] += 1
    print(fn, dict(c))
