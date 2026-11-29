import json, sys
proj = sys.argv[1]
M = json.load(open(f'{proj}/assets/car/cars.json'))
LEN = {'a3': 4.34, 'q3': 4.48, 'etron': 4.70, 'rs4': 4.78, 's4': 4.76}
PXM, GROUND, STAGE_W = 196, 440, 1080
# layer id, car, body variant, dark rims
LAYERS = [('a3', 'a3', 'silver', False), ('s3', 'a3', 'yellow', True), ('rs3', 'a3', 'green', True),
          ('q3', 'q3', 'body', False), ('etron', 'etron', 'body', False)]
def layer(lid, car, var, dark):
    m = M[car]; W, H = m['size']; d = m['d']; s = LEN[car] * PXM / W
    wb = max(wy for _, wy in m['wheels']) + d / 2 + 4
    left, top = (STAGE_W - W * s) / 2, GROUND - wb * s
    wheels = ''.join(
        f'\n          <img class="wheel spin" data-dpx="{d*s:.1f}" src="assets/car/{car}-wheel-{t}{"-dark" if dark else ""}.png" alt="" '
        f'style="left:{(wx-d/2)*s:.1f}px; top:{(wy-d/2)*s:.1f}px; width:{d*s:.1f}px; height:{d*s:.1f}px" />'
        for t, (wx, wy) in zip(('rear', 'front'), m['wheels']))
    return (f'        <div class="carLayer" id="car-{lid}" style="left:{left:.1f}px; top:{top:.1f}px; width:{W*s:.1f}px; height:{H*s:.1f}px">\n'
            f'          <img class="body" src="assets/car/{car}-{var}.png" alt="" />{wheels}\n        </div>')
layers = '\n'.join(layer(*l) for l in LAYERS)
BADGES = [('b-a3', 0, 1.8, '<span class="tile y">A</span><span class="tile">3</span>'),
          ('b-s3', 1.8, 1.3, '<span class="tile r">S</span><span class="tile">3</span>'),
          ('b-rs3', 3.1, 1.3, '<span class="tile r">RS</span><span class="tile">3</span>'),
          ('b-q3', 4.4, 1.3, '<span class="tile">Q</span><span class="tile g">3</span>'),
          ('b-etron', 5.7, 2.8, '<span class="tile b">e-tron</span>')]
WORDS = [('w-a3', 0.35, 1.45, 'y', 'A3'), ('w-s3', 1.8, 1.3, 'y', 'SPORT'), ('w-rs3', 3.1, 1.3, 'y', 'RENNSPORT'),
         ('w-q3', 4.4, 1.3, 'g', 'SUV'), ('w-etron', 5.7, 2.8, 'b', 'ELEKTRO')]
badges = '\n'.join(f'      <div id="{i}" class="badge clip" data-start="{s}" data-duration="{d}" data-track-index="1"><div class="in">{h}</div></div>' for i, s, d, h in BADGES)
words = '\n'.join(f'      <div id="{i}" class="word {c} clip"{" style=\"font-size:100px\"" if len(t) > 7 else ""} data-start="{s}" data-duration="{d}" data-track-index="3"><span class="in">{t}</span></div>' for i, s, d, c, t in WORDS)
DUR = 8.5
html = open(sys.argv[2]).read().replace('%%LAYERS%%', layers).replace('%%BADGES%%', badges).replace('%%WORDS%%', words).replace('%%DUR%%', str(DUR))
open(f'{proj}/index.html', 'w').write(html)
print('ok')
