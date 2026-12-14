// 서식 고치기(4-4, 오너 결정 3): 굵게·기울임·밑줄·글자 색·채우기 색·가로 맞춤·숫자 서식.
// 원래 서식(cellXfs·fonts·fills·numFmts)은 번호도 내용도 바꾸지 않는다. 바뀐 조합은 끝에 새로 더하고 그 번호를 칸에 준다(design-xlsx.md 3.1절).
// 같은 조합은 한 번만 더한다(캐시). 테두리·병합·열 너비는 범위 밖(뒤로).
import { tree, kidsOf, qn, escAttr } from './xml.js';
import { fmtCode, BUILTIN } from './numfmt.js';

/** 숫자 서식 고르기(도구줄)에 보이는 것. code가 null이면 일반. id는 엑셀 기본 제공 번호(있을 때). */
export const NUMFMT_PRESETS = [
  { key: 'general', id: 0, code: 'General' },
  { key: 'number', id: 2, code: '0.00' },
  { key: 'thousands', id: 3, code: '#,##0' },
  { key: 'won', id: null, code: '"₩"#,##0' },
  { key: 'percent', id: 9, code: '0%' },
  { key: 'date', id: 14, code: 'yyyy-mm-dd' },
];

const FONT_ORDER = ['b', 'i', 'strike', 'condense', 'extend', 'outline', 'shadow', 'u', 'vertAlign', 'sz', 'color', 'name', 'family', 'charset', 'scheme'];
const HEX = /^[0-9A-F]{6}$/;

export class StyleEditor {
  /** @param {object} styles Book.styles */
  constructor(styles) {
    this.st = styles;
    this.xml = styles.xml;
    this.px = styles.px ?? '';
    this.newFonts = []; this.newFills = []; this.newXfs = []; this.newNumFmts = [];
    this.cache = new Map();
    // 쓸 수 없는 경우: 서식 부품이 없거나, 필요한 목록 요소가 스스로 닫혀 있다(count=0 — 기본 글꼴조차 없음)
    const n = styles.nodes;
    this.locked = !this.xml ? '서식 부품이 없음' : !n?.cellXfs || n.cellXfs.self ? '칸 서식 목록이 없음' : !n.fonts || n.fonts.self ? '글꼴 목록이 없음' : !n.fills || n.fills.self ? '채우기 목록이 없음' : null;
    this.fontRaw = (n?.fonts ? kidsOf(n.fonts, 'font') : []).map((k) => this.xml.slice(k.start, k.end));
    this.xfRaw = (n?.cellXfs ? kidsOf(n.cellXfs, 'xf') : []).map((k) => this.xml.slice(k.start, k.end));
    this.maxFmtId = Math.max(163, ...[...styles.numFmts.keys()]);
  }

  get dirty() { return this.newXfs.length > 0; }
  xfCount() { return this.st.xfs.length + this.newXfs.length; }
  xf(i) { return i < this.st.xfs.length ? this.st.xfs[i] : this.newXfs[i - this.st.xfs.length]?.info ?? this.st.xfs[0]; }
  font(i) { return i < this.st.fonts.length ? this.st.fonts[i] : this.newFonts[i - this.st.fonts.length]?.info ?? this.st.fonts[0] ?? {}; }
  fill(i) { return i < this.st.fills.length ? this.st.fills[i] : this.newFills[i - this.st.fills.length]?.info ?? { bg: null }; }
  code(numFmtId) {
    const n = this.newNumFmts.find((f) => f.id === numFmtId);
    return n ? n.code : fmtCode(this.st, numFmtId);
  }

  /** 화면에 그릴 서식 한 개(격자가 CSS로 바꾼다). */
  view(i) {
    const x = this.xf(i) ?? {}, f = this.font(x.fontId ?? 0), fl = this.fill(x.fillId ?? 0);
    return { b: !!f.b, i: !!f.i, u: !!f.u, s: !!f.strike, color: f.color ?? null, bg: fl.bg ?? null, h: x.h ?? null, v: x.v ?? null, wrap: !!x.wrap, sz: f.sz ?? 11, fmt: this.code(x.numFmtId ?? 0), locked: x.locked !== false };
  }

  /**
   * 칸 서식 base에 바꿀 것 change를 얹은 서식 번호. 바뀌는 것이 없으면 base 그대로.
   * change: {b?, i?, u?: boolean, color?: 'RRGGBB'|null, fill?: 'RRGGBB'|null, h?: 'left'|'center'|'right'|null, numFmt?: {id, code}}
   */
  derive(base, change) {
    if (this.locked) throw Object.assign(new Error(this.locked), { code: 'edit_locked' });
    const x = this.xf(base) ?? this.xf(0);
    const v = this.view(base);
    const want = { ...change };
    for (const k of ['b', 'i', 'u']) if (k in want && !!want[k] === v[k]) delete want[k];
    if ('color' in want && (want.color ?? null) === (v.color ?? null)) delete want.color;
    if ('fill' in want && (want.fill ?? null) === (v.bg ?? null)) delete want.fill;
    if ('h' in want && (want.h ?? null) === (x.h ?? null)) delete want.h;
    if (want.numFmt && want.numFmt.code === v.fmt) delete want.numFmt;
    if (!Object.keys(want).length) return base;
    for (const k of ['color', 'fill']) if (want[k] != null && !HEX.test(want[k])) throw new Error('bad color');
    if ('h' in want && ![null, 'left', 'center', 'right'].includes(want.h)) throw new Error('bad align');
    const ck = `${base}|${JSON.stringify(want)}`;
    if (this.cache.has(ck)) return this.cache.get(ck);

    let fontId = x.fontId ?? 0, fillId = x.fillId ?? 0, numFmtId = x.numFmtId ?? 0;
    if ('b' in want || 'i' in want || 'u' in want || 'color' in want) fontId = this.#font(fontId, want);
    if ('fill' in want) fillId = want.fill == null ? 0 : this.#fill(want.fill);
    if (want.numFmt) numFmtId = this.#numFmt(want.numFmt);
    const h = 'h' in want ? want.h : x.h ?? null;

    // 새 xf: 원래 xf의 속성·자식을 그대로 두고 바뀐 번호·맞춤만 고친다
    const px = this.px, raw = this.xfRaw[base] ?? null;
    let a = {}, kids = [];
    if (raw) { const t = tree(raw, px).kids[0]; a = { ...t.a }; kids = t.kids.map((k) => ({ name: k.name, raw: raw.slice(k.start, k.end), a: k.a })); }
    else if (base >= this.st.xfs.length) { const nx = this.newXfs[base - this.st.xfs.length]; a = { ...nx.a }; kids = nx.kids.map((k) => ({ ...k })); }
    a.numFmtId = String(numFmtId); a.fontId = String(fontId); a.fillId = String(fillId);
    if (a.borderId == null) a.borderId = String(x.borderId ?? 0);
    if (want.numFmt) a.applyNumberFormat = '1';
    if (fontId !== (x.fontId ?? 0)) a.applyFont = '1';
    if (fillId !== (x.fillId ?? 0)) a.applyFill = '1';
    if ('h' in want) {
      a.applyAlignment = '1';
      const al = kids.find((k) => k.name === 'alignment');
      const aa = { ...(al?.a ?? {}) };
      if (h) aa.horizontal = h; else delete aa.horizontal;
      const s = Object.keys(aa).length ? `<${qn(px, 'alignment')}${Object.entries(aa).map(([k, val]) => ` ${k}="${escAttr(val)}"`).join('')}/>` : null;
      kids = kids.filter((k) => k.name !== 'alignment');
      if (s) kids.unshift({ name: 'alignment', raw: s, a: aa });
    }
    const info = { ...x, numFmtId, fontId, fillId, h };
    const idx = this.xfCount();
    this.newXfs.push({ a, kids, info });
    this.cache.set(ck, idx);
    return idx;
  }

  #font(fontId, want) {
    const px = this.px;
    const raw = fontId < this.fontRaw.length ? this.fontRaw[fontId] : this.newFonts[fontId - this.st.fonts.length]?.raw ?? this.fontRaw[0] ?? `<${qn(px, 'font')}/>`;
    const t = tree(raw, px).kids[0];
    let kids = t.kids.map((k) => ({ name: k.name, raw: raw.slice(k.start, k.end) }));
    const set = (n, s) => { kids = kids.filter((k) => k.name !== n); if (s) kids.push({ name: n, raw: s }); };
    if ('b' in want) set('b', want.b ? `<${qn(px, 'b')}/>` : null);
    if ('i' in want) set('i', want.i ? `<${qn(px, 'i')}/>` : null);
    if ('u' in want) set('u', want.u ? `<${qn(px, 'u')}/>` : null);
    if ('color' in want) set('color', want.color ? `<${qn(px, 'color')} rgb="FF${want.color}"/>` : null);
    kids.sort((p, q) => FONT_ORDER.indexOf(p.name) - FONT_ORDER.indexOf(q.name));
    const open = raw.slice(0, t.openEnd - t.start).replace(/\/>$/, '>');
    const out = `${open}${kids.map((k) => k.raw).join('')}</${t.raw}>`;
    const base = this.font(fontId);
    const info = { ...base };
    for (const k of ['b', 'i', 'u']) if (k in want) info[k] = !!want[k];
    if ('color' in want) info.color = want.color ?? null;
    const id = this.st.fonts.length + this.newFonts.length;
    this.newFonts.push({ raw: out, info });
    return id;
  }

  #fill(hex) {
    const px = this.px, q = (n) => qn(px, n);
    const found = this.newFills.findIndex((f) => f.info.bg === hex);
    if (found >= 0) return this.st.fills.length + found;
    const raw = `<${q('fill')}><${q('patternFill')} patternType="solid"><${q('fgColor')} rgb="FF${hex}"/><${q('bgColor')} indexed="64"/></${q('patternFill')}></${q('fill')}>`;
    const id = this.st.fills.length + this.newFills.length;
    this.newFills.push({ raw, info: { bg: hex } });
    return id;
  }

  #numFmt({ id, code }) {
    if (id != null && BUILTIN[id] != null && !this.st.numFmts.has(id)) return id;
    for (const [i, c] of this.st.numFmts) if (c === code) return i;
    const n = this.newNumFmts.find((f) => f.code === code);
    if (n) return n.id;
    const nid = ++this.maxFmtId;
    this.newNumFmts.push({ id: nid, code });
    return nid;
  }

  /** 바뀐 styles.xml(문자열). 바뀐 것이 없으면 null. */
  output() {
    if (!this.newXfs.length) return null;
    const xml = this.xml, px = this.px, n = this.st.nodes, q = (x) => qn(px, x);
    const patches = [];
    const append = (node, items, tag) => {
      if (!items.length) return;
      const open = xml.slice(node.start, node.openEnd);
      const count = kidsOf(node, tag).length + items.length;
      patches.push({ start: node.start, end: node.openEnd, text: /\scount\s*=/.test(open) ? open.replace(/(\scount\s*=\s*)("[^"]*"|'[^']*')/, `$1"${count}"`) : open.replace(/\s*>$/, ` count="${count}">`) });
      patches.push({ start: node.closeStart, end: node.closeStart, text: items.join('') });
    };
    if (this.newNumFmts.length) {
      const items = this.newNumFmts.map((f) => `<${q('numFmt')} numFmtId="${f.id}" formatCode="${escAttr(f.code)}"/>`);
      if (n.numFmts && !n.numFmts.self) append(n.numFmts, items, 'numFmt');
      else if (n.numFmts) patches.push({ start: n.numFmts.start, end: n.numFmts.end, text: `<${q('numFmts')} count="${items.length}">${items.join('')}</${q('numFmts')}>` });
      else patches.push({ start: n.root.openEnd, end: n.root.openEnd, text: `<${q('numFmts')} count="${items.length}">${items.join('')}</${q('numFmts')}>` });
    }
    append(n.fonts, this.newFonts.map((f) => f.raw), 'font');
    append(n.fills, this.newFills.map((f) => f.raw), 'fill');
    append(n.cellXfs, this.newXfs.map((x) => `<${q('xf')}${Object.entries(x.a).map(([k, v]) => ` ${k}="${escAttr(v)}"`).join('')}${x.kids.length ? `>${x.kids.map((k) => k.raw).join('')}</${q('xf')}>` : '/>'}`), 'xf');
    patches.sort((p1, p2) => p1.start - p2.start || (p1.end - p1.start) - (p2.end - p2.start));
    let out = '', at = 0;
    for (const p of patches) { out += xml.slice(at, p.start) + p.text; at = p.end; }
    return out + xml.slice(at);
  }
}


