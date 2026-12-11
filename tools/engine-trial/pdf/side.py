import sys
from PIL import Image, ImageDraw
rows = []
for spec in sys.argv[2:]:
    n, i = spec.rsplit(':', 1)
    ims = []
    for e in ['pdfjs', 'pdfium', 'hayro']:
        try: im = Image.open(f'out/{e}/{n}/{i}.png').convert('RGB')
        except Exception: im = Image.new('RGB', (200, 200), 'gray')
        im.thumbnail((300, 300)); ims.append(im)
    W = 3 * 310; H = max(x.height for x in ims) + 16
    r = Image.new('RGB', (W, H), 'white'); d = ImageDraw.Draw(r); d.text((2, 0), spec, fill='red')
    for k, im in enumerate(ims): r.paste(im, (k * 310, 16))
    rows.append(r)
o = Image.new('RGB', (930, sum(r.height for r in rows)), 'white'); y = 0
for r in rows: o.paste(r, (0, y)); y += r.height
o.save(sys.argv[1])
