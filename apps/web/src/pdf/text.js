// PDF 글 위치(4-3-1): pdf.js getTextContent() 결과를 쪽 좌표(96dpi px)의 글 조각으로 바꾸고, 찾기 강조 사각형을 만든다.
// 엔진을 부르지 않는 순수 함수만 둔다(Node 단위 시험: tests/pdf-unit.mjs).
//
// 글 조각 { s, x, y, w, h, a, asc, eol }
//   x, y: 글 기준선 왼쪽 점(쪽 px), w: 조각 폭(px, 기준선 방향), h: 글자 크기(px), a: 기울기(라디안, 시계 방향이 +)
//   asc: 글자 크기에 대한 기준선 위 높이 비율, eol: 이 조각 뒤에서 줄이 바뀐다

/** 2×3 행렬 곱 (pdf.js Util.transform과 같다). */
export function mul(m1, m2) {
  return [
    m1[0] * m2[0] + m1[2] * m2[1], m1[1] * m2[0] + m1[3] * m2[1],
    m1[0] * m2[2] + m1[2] * m2[3], m1[1] * m2[2] + m1[3] * m2[3],
    m1[0] * m2[4] + m1[2] * m2[5] + m1[4], m1[1] * m2[4] + m1[3] * m2[5] + m1[5],
  ];
}

/**
 * getTextContent() 결과 → 글 조각 목록.
 * @param {{items:any[], styles:Record<string,any>}} tc
 * @param {{transform:number[], scale:number}} vp  쪽 px 배율(96/72)로 만든 viewport
 */
export function textItems(tc, vp) {
  const out = [];
  for (const it of tc.items || []) {
    if (typeof it.str !== 'string') continue;   // 표시 내용 표지(marked content)
    if (!it.str && !it.hasEOL) continue;
    const st = tc.styles?.[it.fontName] || {};
    const t = mul(vp.transform, it.transform);
    let a = Math.atan2(t[1], t[0]);
    const h = Math.hypot(t[2], t[3]);
    if (st.vertical) a += Math.PI / 2;
    let asc = st.ascent ? st.ascent : st.descent ? 1 + st.descent : 0.8;
    if (!(asc > 0.2 && asc < 1.5)) asc = 0.8;
    const w = Math.max(0, (st.vertical ? it.height : it.width) * vp.scale);
    out.push({ s: it.str, x: t[4], y: t[5], w, h, a, asc, eol: !!it.hasEOL });
  }
  return out;
}

const lower = (c, cs) => {
  if (cs) return c;
  const l = c.toLowerCase();
  return l.length === c.length ? l : c;   // 길이가 바뀌는 대소문자(드묾)는 그대로 두어 글자 위치가 어긋나지 않게
};

/** 조각 안 [c0, c1) 글자의 사각형(쪽 px, 축 정렬). 글자 폭은 조각 안에서 고르다고 본다(근사). */
export function rangeRect(it, c0, c1) {
  const n = it.s.length || 1;
  const u0 = (it.w * c0) / n, u1 = (it.w * c1) / n;
  const top = -it.asc * it.h, bot = top + it.h;
  if (Math.abs(it.a) < 0.01) return [it.x + u0, it.y + top, Math.max(u1 - u0, 1), it.h];
  const cos = Math.cos(it.a), sin = Math.sin(it.a);
  const pts = [[u0, top], [u1, top], [u1, bot], [u0, bot]].map(([u, v]) => [it.x + u * cos - v * sin, it.y + u * sin + v * cos]);
  const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
  const x = Math.min(...xs), y = Math.min(...ys);
  return [x, y, Math.max(Math.max(...xs) - x, 1), Math.max(Math.max(...ys) - y, 1)];
}

/**
 * 쪽 하나의 글 조각에서 찾는다. 조각을 이어 붙이고 줄이 바뀌는 곳에는 빈칸 하나를 넣는다.
 * @returns {{rects:number[][]}[]}
 */
export function findInItems(items, query, caseSensitive, budget = Infinity) {
  const q = [...String(query || '')].map((c) => lower(c, caseSensitive)).join('');
  if (!q) return [];
  let text = '';
  const owner = [];   // 글자(UTF-16 단위)마다 [조각 번호, 조각 안 위치] (넣은 빈칸은 -1)
  items.forEach((it, k) => {
    for (let i = 0; i < it.s.length; i++) { text += lower(it.s[i], caseSensitive); owner.push(k, i); }
    if (it.eol && !/\s$/.test(it.s)) { text += ' '; owner.push(-1, 0); }
  });
  const hits = [];
  let from = 0;
  while (hits.length < budget) {
    const at = text.indexOf(q, from);
    if (at < 0) break;
    const rects = [];
    let i = at;
    const end = at + q.length;
    while (i < end) {
      const k = owner[i * 2];
      if (k < 0) { i++; continue; }
      let j = i + 1;
      while (j < end && owner[j * 2] === k) j++;
      rects.push(rangeRect(items[k], owner[i * 2 + 1], owner[(j - 1) * 2 + 1] + 1));
      i = j;
    }
    if (rects.length) hits.push({ rects });
    from = end;
  }
  return hits;
}
