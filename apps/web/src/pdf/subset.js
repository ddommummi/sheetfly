// TrueType(glyf) 글꼴 서브셋(4-3-4, D-066): 문서에 넣을 글자의 글리프만 남기고 번호를 다시 매긴다.
// PDF 내용 편집에서 원래 글꼴에 없는 글자를 쓸 때 OFL 한국어 글꼴(나눔고딕)의 일부만 PDF에 넣으려고 쓴다.
// 우리 사이트가 주는 글꼴 파일(신뢰하는 입력)만 다룬다. CFF 윤곽선(OTF)과 가변 글꼴은 다루지 않는다.
// 남기는 표: cmap(새로 씀, 4형 3·1) glyf·loca(긴 형식) hmtx head hhea maxp post(3판) name(새로 씀) OS/2 등. 배치·커닝 표는 뺀다(PDF는 쓰지 않음).
// 이름: OFL 1.1은 고친 글꼴(서브셋 포함)에 예약 글꼴 이름(Nanum, NanumGothic 등)을 쓰지 못하게 하므로 name 표를 새로 써서
// 글꼴 이름을 SUBSET_NAME으로 바꾸고, 저작권 줄과 OFL 고지는 그대로 남긴다(D-066).

const TAG = (d, o) => String.fromCharCode(d[o], d[o + 1], d[o + 2], d[o + 3]);
const DROP = new Set(['DSIG', 'GSUB', 'GPOS', 'GDEF', 'BASE', 'JSTF', 'LTSH', 'VDMX', 'hdmx', 'kern', 'vhea', 'vmtx', 'gasp', 'morx', 'feat', 'meta']);

export function parseTables(buf) {
  const d = buf, v = new DataView(d.buffer, d.byteOffset, d.byteLength);
  const n = v.getUint16(4);
  const t = {};
  for (let i = 0; i < n; i++) {
    const o = 12 + i * 16;
    t[TAG(d, o)] = d.subarray(v.getUint32(o + 8), v.getUint32(o + 8) + v.getUint32(o + 12));
  }
  return t;
}

export const SUBSET_NAME = 'SheetflyKR';
const COPYRIGHT = 'Copyright (c) 2010, NHN Corporation (http://www.nhncorp.com). Subset made by Sheetfly; not the original font.';
const LICENSE = 'This Font Software is licensed under the SIL Open Font License, Version 1.1.';
const LICENSE_URL = 'https://openfontlicense.org';

// name 표(0판, 플랫폼 3·인코딩 1·영어 0x409, UTF-16BE)
export function nameTable(family = SUBSET_NAME) {
  const recs = [[0, COPYRIGHT], [1, family], [2, 'Regular'], [3, `${family}-Regular`], [4, `${family} Regular`],
    [5, 'Version 1.0'], [6, `${family}-Regular`], [13, LICENSE], [14, LICENSE_URL]];
  const strs = recs.map(([, s]) => { const b = new Uint8Array(s.length * 2); for (let i = 0; i < s.length; i++) { b[i * 2] = s.charCodeAt(i) >> 8; b[i * 2 + 1] = s.charCodeAt(i) & 0xff; } return b; });
  const head = 6 + recs.length * 12;
  const out = new Uint8Array(head + strs.reduce((n, b) => n + b.length, 0)); const v = new DataView(out.buffer);
  v.setUint16(2, recs.length); v.setUint16(4, head);
  let off = 0;
  recs.forEach(([id], i) => {
    const o = 6 + i * 12;
    v.setUint16(o, 3); v.setUint16(o + 2, 1); v.setUint16(o + 4, 0x409); v.setUint16(o + 6, id);
    v.setUint16(o + 8, strs[i].length); v.setUint16(o + 10, off);
    out.set(strs[i], head + off); off += strs[i].length;
  });
  return out;
}

const dv = (a) => new DataView(a.buffer, a.byteOffset, a.byteLength);

/** cmap에서 유니코드 → 글리프 번호. (3,10) 12형이나 (3,1)/(0,x) 4형. */
export function cmapLookup(cmap) {
  const v = dv(cmap); const n = v.getUint16(2);
  let best = null;
  for (let i = 0; i < n; i++) {
    const pid = v.getUint16(4 + i * 8), eid = v.getUint16(6 + i * 8), off = v.getUint32(8 + i * 8);
    const fmt = v.getUint16(off);
    const score = fmt === 12 ? 2 : fmt === 4 && (pid === 3 || pid === 0) ? 1 : 0;
    if (score && (!best || score > best.score)) best = { off, fmt, score };
  }
  if (!best) throw new Error('no unicode cmap');
  const { off, fmt } = best;
  if (fmt === 12) {
    const groups = v.getUint32(off + 12);
    return (cp) => {
      let lo = 0, hi = groups - 1;
      while (lo <= hi) {
        const m = (lo + hi) >> 1, g = off + 16 + m * 12;
        const s = v.getUint32(g), e = v.getUint32(g + 4);
        if (cp < s) hi = m - 1; else if (cp > e) lo = m + 1; else return v.getUint32(g + 8) + (cp - s);
      }
      return 0;
    };
  }
  const segX2 = v.getUint16(off + 6);
  const ends = off + 14, starts = ends + segX2 + 2, deltas = starts + segX2, ranges = deltas + segX2;
  return (cp) => {
    if (cp > 0xffff) return 0;
    for (let i = 0; i < segX2; i += 2) {
      if (cp > v.getUint16(ends + i)) continue;
      const s = v.getUint16(starts + i);
      if (cp < s) return 0;
      const ro = v.getUint16(ranges + i), delta = v.getInt16(deltas + i);
      if (!ro) return (cp + delta) & 0xffff;
      const gi = v.getUint16(ranges + i + ro + (cp - s) * 2);
      return gi ? (gi + delta) & 0xffff : 0;
    }
    return 0;
  };
}

/** text의 글자를 다 담는지. 없는 글자 목록을 돌려준다. */
export function missing(fontBytes, text) {
  const look = cmapLookup(parseTables(fontBytes).cmap);
  const out = [];
  for (const ch of new Set(text)) { const cp = ch.codePointAt(0); if (cp > 0x20 && !look(cp)) out.push(ch); }
  return out;
}

export function subset(fontBytes, text) {
  const t = parseTables(fontBytes);
  if (!t.glyf || !t.loca) throw new Error("not a TrueType outline font");
  const head = dv(t.head), maxp = dv(t.maxp), hhea = dv(t.hhea);
  const longLoca = head.getInt16(50) === 1;
  const numGlyphs = maxp.getUint16(4);
  const lv = dv(t.loca);
  const loc = (g) => (longLoca ? lv.getUint32(g * 4) : lv.getUint16(g * 2) * 2);
  const look = cmapLookup(t.cmap);
  const chars = new Map();   // 코드 포인트 → 옛 글리프
  for (const ch of new Set(text)) { const cp = ch.codePointAt(0); const g = look(cp); if (g) chars.set(cp, g); }
  // 글리프 모으기(복합 글리프의 부품 포함)
  const keep = [0]; const seen = new Set([0]);
  const add = (g) => { if (g < numGlyphs && !seen.has(g)) { seen.add(g); keep.push(g); } };
  for (const g of chars.values()) add(g);
  for (let i = 0; i < keep.length; i++) {
    const g = keep[i]; const a = loc(g), b = loc(g + 1);
    if (b - a < 10) continue;
    const gv = dv(t.glyf.subarray(a, b));
    if (gv.getInt16(0) >= 0) continue;
    let p = 10;
    for (;;) {
      const flags = gv.getUint16(p); add(gv.getUint16(p + 2));
      p += 4 + (flags & 1 ? 4 : 2) + (flags & 8 ? 2 : flags & 0x40 ? 4 : flags & 0x80 ? 8 : 0);
      if (!(flags & 0x20)) break;
    }
  }
  const map = new Map(keep.map((g, i) => [g, i]));
  // glyf·loca
  const parts = []; const offs = [0]; let size = 0;
  for (const g of keep) {
    let gl = t.glyf.slice(loc(g), loc(g + 1));
    if (gl.length >= 10 && dv(gl).getInt16(0) < 0) {
      const gv = dv(gl); let p = 10;
      for (;;) {
        const flags = gv.getUint16(p); gv.setUint16(p + 2, map.get(gv.getUint16(p + 2)));
        p += 4 + (flags & 1 ? 4 : 2) + (flags & 8 ? 2 : flags & 0x40 ? 4 : flags & 0x80 ? 8 : 0);
        if (!(flags & 0x20)) break;
      }
    }
    const pad = (4 - (gl.length & 3)) & 3;
    parts.push(gl); if (pad) parts.push(new Uint8Array(pad));
    size += gl.length + pad; offs.push(size);
  }
  const glyf = new Uint8Array(size); { let o = 0; for (const p of parts) { glyf.set(p, o); o += p.length; } }
  const loca = new Uint8Array(offs.length * 4); { const v = dv(loca); offs.forEach((x, i) => v.setUint32(i * 4, x)); }
  // hmtx
  const nh = hhea.getUint16(34); const hv = dv(t.hmtx);
  const hmtx = new Uint8Array(keep.length * 4); const hw = dv(hmtx);
  keep.forEach((g, i) => {
    const adv = hv.getUint16(Math.min(g, nh - 1) * 4);
    const lsb = g < nh ? hv.getInt16(g * 4 + 2) : hv.getInt16(nh * 4 + (g - nh) * 2);
    hw.setUint16(i * 4, adv); hw.setInt16(i * 4 + 2, lsb);
  });
  // cmap 4형(3,1): 글자마다 구간 하나
  const cps = [...chars.keys()].filter((c) => c <= 0xffff).sort((a, b) => a - b);
  const segs = cps.length + 1;
  const sub = new Uint8Array(16 + segs * 8); const sv = dv(sub);
  sv.setUint16(0, 4); sv.setUint16(2, sub.length); sv.setUint16(6, segs * 2);
  let es = 1, ls = 0; while (es * 2 <= segs) { es *= 2; ls++; }
  sv.setUint16(8, es * 2); sv.setUint16(10, ls); sv.setUint16(12, segs * 2 - es * 2);
  const E = 14, S = E + segs * 2 + 2, D = S + segs * 2, R = D + segs * 2;
  cps.forEach((c, i) => { sv.setUint16(E + i * 2, c); sv.setUint16(S + i * 2, c); sv.setUint16(D + i * 2, (map.get(chars.get(c)) - c) & 0xffff); sv.setUint16(R + i * 2, 0); });
  sv.setUint16(E + cps.length * 2, 0xffff); sv.setUint16(S + cps.length * 2, 0xffff); sv.setUint16(D + cps.length * 2, 1);
  const cmap = new Uint8Array(12 + sub.length); const cv = dv(cmap);
  cv.setUint16(2, 1); cv.setUint16(4, 3); cv.setUint16(6, 1); cv.setUint32(8, 12); cmap.set(sub, 12);
  // head·maxp·hhea·post
  const nhead = t.head.slice(); dv(nhead).setInt16(50, 1); dv(nhead).setUint32(8, 0);
  const nmaxp = t.maxp.slice(); dv(nmaxp).setUint16(4, keep.length);
  const nhhea = t.hhea.slice(); dv(nhhea).setUint16(34, keep.length);
  const post = t.post.slice(0, 32); dv(post).setUint32(0, 0x00030000);
  const out = { ...t, head: nhead, maxp: nmaxp, hhea: nhhea, glyf, loca, hmtx, cmap, post, name: nameTable() };
  for (const k of Object.keys(out)) if (DROP.has(k)) delete out[k];
  return { bytes: build(out), glyphs: keep.length, chars: chars.size };
}

function build(tables) {
  const tags = Object.keys(tables).sort();
  const n = tags.length;
  let off = 12 + n * 16;
  const total = tags.reduce((s, k) => s + ((tables[k].length + 3) & ~3), off);
  const out = new Uint8Array(total); const v = dv(out);
  v.setUint32(0, 0x00010000); v.setUint16(4, n);
  let es = 1, ls = 0; while (es * 2 <= n) { es *= 2; ls++; }
  v.setUint16(6, es * 16); v.setUint16(8, ls); v.setUint16(10, n * 16 - es * 16);
  tags.forEach((k, i) => {
    const b = tables[k]; const o = 12 + i * 16;
    for (let j = 0; j < 4; j++) out[o + j] = k.charCodeAt(j);
    let sum = 0; const pv = new DataView(out.buffer); out.set(b, off);
    for (let j = 0; j < b.length; j += 4) sum = (sum + pv.getUint32(off + j)) >>> 0;
    v.setUint32(o + 4, sum); v.setUint32(o + 8, off); v.setUint32(o + 12, b.length);
    off += (b.length + 3) & ~3;
  });
  return out;
}
