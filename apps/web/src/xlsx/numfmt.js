// 숫자 서식 코드 → 보이는 글(편집 격자용, 4-4). 엑셀의 표시 규칙을 따르되, 모르는 것은 일반 형식으로 보인다(파일은 바꾸지 않는다).
// 한국어 요일(aaa·aaaa), 오전/오후([$-412]AM/PM), 통화 기호([$₩-412]), 조건 구역([>=1000]), 색([Red]), 경과 시간([h]) 포함.
// 엑셀 기본 제공 번호(0~49)의 한국어 환경 표시를 따른다(14 = yyyy-mm-dd).
export const BUILTIN = {
  0: 'General', 1: '0', 2: '0.00', 3: '#,##0', 4: '#,##0.00', 5: '"₩"#,##0;"₩"\\-#,##0', 6: '"₩"#,##0;[Red]"₩"\\-#,##0', 7: '"₩"#,##0.00;"₩"\\-#,##0.00', 8: '"₩"#,##0.00;[Red]"₩"\\-#,##0.00',
  9: '0%', 10: '0.00%', 11: '0.00E+00', 12: '# ?/?', 13: '# ??/??', 14: 'yyyy-mm-dd', 15: 'd-mmm-yy', 16: 'd-mmm', 17: 'mmm-yy',
  18: 'h:mm AM/PM', 19: 'h:mm:ss AM/PM', 20: 'h:mm', 21: 'h:mm:ss', 22: 'yyyy-mm-dd h:mm', 27: 'yyyy"년" mm"월" dd"일"', 28: 'mm-dd', 29: 'mm-dd', 30: 'mm-dd-yy',
  31: 'yyyy"년" mm"월" dd"일"', 32: 'h"시" mm"분"', 33: 'h"시" mm"분" ss"초"', 34: 'yyyy-mm-dd', 35: 'yyyy-mm-dd', 36: 'yyyy"년" mm"월" dd"일"',
  37: '#,##0 ;(#,##0)', 38: '#,##0 ;[Red](#,##0)', 39: '#,##0.00;(#,##0.00)', 40: '#,##0.00;[Red](#,##0.00)', 41: '_-* #,##0_-;\\-* #,##0_-;_-* "-"_-;_-@_-',
  42: '_-"₩"* #,##0_-;\\-"₩"* #,##0_-;_-"₩"* "-"_-;_-@_-', 43: '_-* #,##0.00_-;\\-* #,##0.00_-;_-* "-"??_-;_-@_-', 44: '_-"₩"* #,##0.00_-;\\-"₩"* #,##0.00_-;_-"₩"* "-"??_-;_-@_-',
  45: 'mm:ss', 46: '[h]:mm:ss', 47: 'mm:ss.0', 48: '##0.0E+0', 49: '@', 50: 'yyyy-mm-dd', 51: 'mm-dd', 52: 'yyyy-mm-dd', 53: 'yyyy-mm-dd', 54: 'mm-dd', 55: 'yyyy-mm-dd', 56: 'yyyy-mm-dd', 57: 'yyyy-mm-dd', 58: 'mm-dd',
};
export const fmtCode = (styles, numFmtId) => styles?.numFmts?.get(numFmtId) ?? BUILTIN[numFmtId] ?? 'General';

const COLORS = { black: '000000', blue: '0000FF', cyan: '00FFFF', green: '00FF00', magenta: 'FF00FF', red: 'FF0000', white: 'FFFFFF', yellow: 'FFFF00' };
const DAYS_KO = ['일', '월', '화', '수', '목', '금', '토'], DAYS_EN = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

const cache = new Map();
/** 서식 코드를 구역들로 쪼개 토큰화한다(캐시). */
function compile(code) {
  let c = cache.get(code);
  if (c) return c;
  const secs = [];
  let cur = '', i = 0;
  while (i < code.length) {
    const ch = code[i];
    if (ch === '"') { const j = code.indexOf('"', i + 1); const e = j < 0 ? code.length : j + 1; cur += code.slice(i, e); i = e; continue; }
    if (ch === '\\' || ch === '_' || ch === '*') { cur += code.slice(i, i + 2); i += 2; continue; }
    if (ch === '[') { const j = code.indexOf(']', i); const e = j < 0 ? code.length : j + 1; cur += code.slice(i, e); i = e; continue; }
    if (ch === ';') { secs.push(cur); cur = ''; i++; continue; }
    cur += ch; i++;
  }
  secs.push(cur);
  c = secs.slice(0, 4).map(parseSection);
  if (cache.size > 500) cache.clear();
  cache.set(code, c);
  return c;
}

function parseSection(s) {
  const sec = { toks: [], color: null, cond: null, date: false, elapsed: false, text: false, pct: 0, sci: false, frac: false, ampm: false, general: false, scale: 0, thousands: false };
  let i = 0;
  const lit = (t) => sec.toks.push({ k: 'lit', t });
  while (i < s.length) {
    const ch = s[i], low = ch.toLowerCase();
    if (ch === '"') { const j = s.indexOf('"', i + 1); const e = j < 0 ? s.length : j; lit(s.slice(i + 1, e)); i = e + 1; continue; }
    if (ch === '\\') { lit(s[i + 1] ?? ''); i += 2; continue; }
    if (ch === '_') { lit(' '); i += 2; continue; }
    if (ch === '*') { i += 2; continue; }
    if (ch === '[') {
      const j = s.indexOf(']', i), body = s.slice(i + 1, j < 0 ? s.length : j); i = j < 0 ? s.length : j + 1;
      const bl = body.toLowerCase();
      if (COLORS[bl]) sec.color = COLORS[bl];
      else if (/^color\s*\d+$/.test(bl)) sec.color = null;
      else if (/^(<=|>=|<>|<|>|=)\s*-?[\d.]+(e[+-]?\d+)?$/.test(bl)) { const m = /^(<=|>=|<>|<|>|=)\s*(.+)$/.exec(bl); sec.cond = { op: m[1], v: +m[2] }; }
      else if (/^(h+|m+|s+)$/.test(bl)) { sec.toks.push({ k: 'el', t: bl[0], n: bl.length }); sec.date = true; sec.elapsed = true; }
      else if (body.startsWith('$')) { const sym = body.slice(1).split('-')[0]; if (sym) lit(sym); if (/-(412|0412|x-sysdate)/i.test(body)) sec.ko = true; }
      continue;   // [DBNum1] 등은 무시(일반 숫자로 보인다)
    }
    if (/^general/i.test(s.slice(i))) { sec.general = true; sec.toks.push({ k: 'gen' }); i += 7; continue; }
    if (/^(am\/pm|a\/p|오전\/오후)/i.test(s.slice(i))) { const m = /^(am\/pm|a\/p|오전\/오후)/i.exec(s.slice(i)); sec.toks.push({ k: 'ampm', t: m[1] }); sec.ampm = true; sec.date = true; i += m[1].length; continue; }
    if ('ymdhsae'.includes(low) && !(low === 'e' && /[0#?.]/.test(s[i - 1] ?? '') ) && !(low === 'e' && /^e[+-]/i.test(s.slice(i)))) {
      let j = i; while (j < s.length && s[j].toLowerCase() === low) j++;
      if (low === 'e') sec.toks.push({ k: 'y', n: 4 });
      else if (low === 'a') { if (j - i >= 3) sec.toks.push({ k: 'aaa', n: j - i }); else lit(s.slice(i, j)); }
      else sec.toks.push({ k: low, n: j - i });
      if (low !== 'a' || j - i >= 3) sec.date = true;
      i = j; continue;
    }
    if (ch === '0' || ch === '#' || ch === '?') { sec.toks.push({ k: 'd', t: ch }); i++; continue; }
    if (ch === '.') {
      if (sec.date && s[i + 1] === '0') { let j = i + 1; while (s[j] === '0') j++; sec.toks.push({ k: 'sf', n: j - i - 1 }); i = j; continue; }
      sec.toks.push({ k: 'dot' }); i++; continue;
    }
    if (ch === ',') { sec.toks.push({ k: 'comma' }); i++; continue; }
    if (ch === '%') { sec.pct++; lit('%'); i++; continue; }
    if ((ch === 'E' || ch === 'e') && /[+-]/.test(s[i + 1] ?? '')) { sec.toks.push({ k: 'exp', sign: s[i + 1] }); sec.sci = true; i += 2; continue; }
    if (ch === '/' && sec.toks.some((t) => t.k === 'd') && !sec.date) { sec.toks.push({ k: 'slash' }); sec.frac = true; i++; continue; }
    if (ch === '@') { sec.toks.push({ k: 'at' }); sec.text = true; i++; continue; }
    lit(ch); i++;
  }
  // 천 단위 쉼표와 배율 쉼표(숫자 자리 뒤에 붙은 쉼표는 1,000으로 나눈다)
  const toks = sec.toks;
  for (let k = 0; k < toks.length; k++) {
    if (toks[k].k !== 'comma') continue;
    if (sec.date) { toks[k] = { k: 'lit', t: ',' }; continue; }   // 날짜 서식의 쉼표는 글자 그대로("mmm d, yyyy")
    const before = toks.slice(0, k).some((t) => t.k === 'd'), afterDigit = toks.slice(k + 1).findIndex((t) => t.k === 'd' || t.k === 'dot' || t.k === 'exp' || t.k === 'slash');
    const nextIsDigit = afterDigit >= 0 && toks.slice(k + 1, k + 1 + afterDigit).every((t) => t.k === 'comma') && toks[k + 1 + afterDigit].k === 'd';
    if (before && nextIsDigit && !toks.slice(0, k).some((t) => t.k === 'dot')) { sec.thousands = true; toks[k] = { k: 'skip' }; }
    else if (before) { sec.scale++; toks[k] = { k: 'skip' }; }
    else toks[k] = { k: 'lit', t: ',' };
  }
  sec.toks = toks.filter((t) => t.k !== 'skip');
  if (sec.date) for (let k = 0; k < sec.toks.length; k++) {   // m 이 분인지: h 뒤나 s 앞
    const t = sec.toks[k];
    if (t.k !== 'm' || t.n > 2) continue;
    const prev = sec.toks.slice(0, k).reverse().find((x) => 'yhmsdel'.includes(x.k[0]) && x.k !== 'lit');
    const next = sec.toks.slice(k + 1).find((x) => x.k !== 'lit');
    if (prev && (prev.k === 'h' || (prev.k === 'el' && prev.t === 'h')) || next && (next.k === 's' || (next.k === 'el' && next.t === 's'))) t.k = 'min';
  }
  return sec;
}

/** 일련번호 → {y, mo, d, wd, h, mi, s, ms}. 1900 체계는 엑셀처럼 1900-02-29(60)가 있다. */
export function serialToParts(v, date1904) {
  let days = Math.floor(v), frac = v - days;
  let ms = Math.round(frac * 86400000);
  if (ms >= 86400000) { ms -= 86400000; days++; }
  let y, mo, d, wd;
  if (!date1904 && days === 60) { y = 1900; mo = 2; d = 29; wd = 3; }
  else {
    const base = date1904 ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, days < 60 ? 31 : 30);
    const t = new Date(base + days * 86400000);
    y = t.getUTCFullYear(); mo = t.getUTCMonth() + 1; d = t.getUTCDate(); wd = t.getUTCDay();
    if (!date1904 && days === 0) { y = 1900; mo = 1; d = 0; wd = 6; }
  }
  const h = Math.floor(ms / 3600000), mi = Math.floor(ms / 60000) % 60, s = Math.floor(ms / 1000) % 60;
  return { y, mo, d, wd, h, mi, s, ms: ms % 1000, totalMs: Math.round(v * 86400000) };
}

/** 엑셀 "일반" 형식: 유효 숫자 11자리(칸 너비를 모르므로 고정). */
export function general(n) {
  if (!Number.isFinite(n)) return '#NUM!';
  if (n === 0) return '0';
  const a = Math.abs(n);
  if (a >= 1e11 || a < 1e-9) {
    let s = n.toExponential(5).replace(/\.?0+e/, 'e').replace('e', 'E');
    return s.replace(/E([+-])(\d)$/, 'E$10$2');
  }
  let s = n.toPrecision(11);
  if (s.includes('e')) s = Number(s).toString();
  if (s.includes('.')) s = s.replace(/0+$/, '').replace(/\.$/, '');
  return s;
}

function pick(secs, v) {
  if (typeof v !== 'number') return secs.length >= 4 ? secs[3] : secs.find((s) => s.text) ?? null;
  const conds = secs.slice(0, 3).filter((s) => s.cond);
  if (conds.length) {
    const test = (c) => ({ '<': v < c.v, '>': v > c.v, '=': v === c.v, '<=': v <= c.v, '>=': v >= c.v, '<>': v !== c.v }[c.op]);
    for (let i = 0; i < Math.min(secs.length, 3); i++) if (secs[i].cond && test(secs[i].cond)) return { sec: secs[i], abs: false };
    const rest = secs.slice(0, 3).find((s) => !s.cond);
    return rest ? { sec: rest, abs: v < 0 && secs.length > 1 } : { sec: secs[0], abs: false };
  }
  if (secs.length === 1 || (secs.length >= 2 && secs[1].text && !secs[1].toks.some((t) => t.k === 'd'))) return { sec: secs[0], abs: false };
  if (v > 0 || (v === 0 && secs.length < 3)) return { sec: secs[0], abs: false };
  if (v < 0) return { sec: secs[1], abs: true };
  return { sec: secs[2] ?? secs[0], abs: false };
}

/**
 * 값을 서식 코드로 보인다. @returns {{text: string, color: string|null}}
 * value: number | string | boolean | {error} | null
 */
export function formatValue(value, code, date1904 = false) {
  if (value == null) return { text: '', color: null };
  if (typeof value === 'boolean') return { text: value ? 'TRUE' : 'FALSE', color: null };
  if (typeof value === 'object') return { text: value.error ?? '#VALUE!', color: null };
  let secs;
  try { secs = compile(code || 'General'); } catch { secs = compile('General'); }
  if (typeof value === 'string') {
    const sec = pick(secs, value);
    if (!sec) return { text: value, color: null };
    return { text: sec.toks.map((t) => (t.k === 'at' ? value : t.k === 'lit' ? t.t : '')).join(''), color: sec.color };
  }
  const p = pick(secs, value);
  if (!p) return { text: general(value), color: null };
  const { sec } = p;
  let v = p.abs ? Math.abs(value) : value;
  try {
    if (sec.general || !sec.toks.length) return { text: (sec.toks.length ? sec.toks.map((t) => (t.k === 'gen' ? general(v) : t.k === 'lit' ? t.t : '')).join('') : general(v)), color: sec.color };
    if (sec.date) return { text: fmtDate(sec, v, date1904), color: sec.color };
    return { text: fmtNumber(sec, v, secs.length === 1 || !!sec.cond), color: sec.color };
  } catch { return { text: general(value), color: null }; }
}

function fmtDate(sec, v, date1904) {
  if (v < 0 || v > 2958465.99999) return '#'.repeat(8);
  const sf = sec.toks.find((t) => t.k === 'sf');
  const step = sf ? 10 ** sf.n : 1;
  const msR = sf ? Math.round(v * 86400 * step) / step / 86400 : Math.round(v * 86400) / 86400;
  const p = serialToParts(msR, date1904);
  const h12 = sec.ampm ? (p.h % 12 || 12) : p.h;
  const two = (n) => String(n).padStart(2, '0');
  return sec.toks.map((t) => {
    switch (t.k) {
      case 'lit': return t.t;
      case 'y': return t.n <= 2 ? two(p.y % 100) : String(p.y);
      case 'm': return t.n === 1 ? String(p.mo) : t.n === 2 ? two(p.mo) : t.n === 3 ? MONTHS[p.mo - 1].slice(0, 3) : t.n === 5 ? MONTHS[p.mo - 1][0] : MONTHS[p.mo - 1];
      case 'min': return t.n === 1 ? String(p.mi) : two(p.mi);
      case 'd': return t.n === 1 ? String(p.d) : t.n === 2 ? two(p.d) : t.n === 3 ? DAYS_EN[p.wd].slice(0, 3) : DAYS_EN[p.wd];
      case 'aaa': return t.n === 3 ? DAYS_KO[p.wd] : DAYS_KO[p.wd] + '요일';
      case 'h': return t.n === 1 ? String(h12) : two(h12);
      case 's': return t.n === 1 ? String(p.s) : two(p.s);
      case 'sf': return '.' + String(Math.round(((msR * 86400) % 1) * 10 ** t.n) % 10 ** t.n).padStart(t.n, '0');
      case 'el': { const tot = Math.floor(Math.round(v * 86400) / ({ h: 3600, m: 60, s: 1 }[t.t])); return String(tot).padStart(t.n, '0'); }
      case 'ampm': { const am = p.h < 12; if (sec.ko || t.t === '오전/오후') return am ? '오전' : '오후'; if (/^a\/p$/i.test(t.t)) return am ? t.t[0] : t.t[2]; return am ? 'AM' : 'PM'; }
      case 'd0': return '';
      default: return t.k === 'dot' ? '.' : t.k === 'comma' ? ',' : t.k === 'd' ? t.t : '';
    }
  }).join('');
}

function fmtNumber(sec, v, signed) {
  const neg = v < 0;
  let x = Math.abs(v) * 100 ** sec.pct / 1000 ** sec.scale;
  const toks = sec.toks;
  if (sec.frac) return (neg && signed ? '-' : '') + fmtFrac(toks, x);
  const dot = toks.findIndex((t) => t.k === 'dot'), expI = toks.findIndex((t) => t.k === 'exp');
  const intEnd = dot >= 0 ? dot : expI >= 0 ? expI : toks.length;
  const fracToks = dot >= 0 ? toks.slice(dot + 1, expI >= 0 ? expI : toks.length) : [];
  const nFrac = fracToks.filter((t) => t.k === 'd').length;
  let exp = 0;
  if (sec.sci) {
    const nInt = toks.slice(0, intEnd).filter((t) => t.k === 'd').length || 1;
    if (x !== 0) { exp = Math.floor(Math.log10(x)); const step = nInt > 1 ? nInt : 1; exp = nInt > 1 ? Math.floor(exp / step) * step : exp - (nInt - 1); x = x / 10 ** exp; }
    const r = Number(x.toFixed(nFrac)); if (r >= 10 ** (toks.slice(0, intEnd).filter((t) => t.k === 'd').length || 1) && nInt === 1) { x /= 10; exp += 1; }
  }
  const fixed = x.toFixed(Math.min(nFrac, 100));
  let [ip, fp = ''] = fixed.split('.');
  if (ip === '0') ip = '';
  // 정수 자리: 오른쪽부터 채운다. 남는 숫자는 가장 왼쪽 자리 앞에 붙인다
  const intToks = toks.slice(0, intEnd);
  const places = intToks.filter((t) => t.k === 'd');
  const need0 = places.length - (places.findIndex((t) => t.t === '0') < 0 ? places.length : places.findIndex((t) => t.t === '0'));
  let digits = ip;
  if (digits.length < need0) digits = digits.padStart(need0, '0');
  const outInt = [];
  let di = digits.length - 1, pi = places.length;
  for (let k = intToks.length - 1; k >= 0; k--) {
    const t = intToks[k];
    if (t.k !== 'd') { outInt.unshift(t.k === 'lit' ? t.t : ''); continue; }
    pi--;
    if (pi === 0) { outInt.unshift(di >= 0 ? digits.slice(0, di + 1) : t.t === '?' ? ' ' : ''); di = -1; }
    else if (di >= 0) { outInt.unshift(digits[di]); di--; }
    else outInt.unshift(t.t === '0' ? '0' : t.t === '?' ? ' ' : '');
  }
  let intStr = outInt.join('');
  if (sec.thousands) {
    // 숫자 덩어리(연속한 숫자)에만 쉼표를 넣는다
    intStr = intStr.replace(/\d{4,}/, (d) => d.replace(/\B(?=(\d{3})+(?!\d))/g, ','));
  }
  let fracStr = '';
  if (dot >= 0) {
    let fi = 0;
    const fd = fp.split('');
    // 끝의 # 자리에 대응하는 0은 없앤다
    const ph = fracToks.filter((t) => t.k === 'd');
    for (let k = ph.length - 1; k >= 0 && ph[k].t !== '0' && fd[k] === '0'; k--) fd[k] = ph[k].t === '?' ? ' ' : '';
    fracStr = '.' + fracToks.map((t) => (t.k === 'd' ? fd[fi++] ?? '' : t.k === 'lit' ? t.t : '')).join('');
  }
  let expStr = '';
  if (expI >= 0) {
    const et = toks.slice(expI + 1), nd = et.filter((t) => t.k === 'd').length;
    const ea = String(Math.abs(exp)).padStart(nd, '0');
    expStr = 'E' + (exp < 0 ? '-' : toks[expI].sign === '+' ? '+' : '') + ea + et.filter((t) => t.k === 'lit').map((t) => t.t).join('');
  }
  const negOut = neg && signed && /[1-9]/.test(intStr + fracStr);
  return (negOut ? '-' : '') + intStr + fracStr + expStr;
}

function fmtFrac(toks, x) {
  const sl = toks.findIndex((t) => t.k === 'slash');
  const denToks = toks.slice(sl + 1).filter((t) => t.k === 'd');
  const fixedDen = /^\d+$/.test(toks.slice(sl + 1).filter((t) => t.k === 'lit').map((t) => t.t).join('')) ? +toks.slice(sl + 1).filter((t) => t.k === 'lit').map((t) => t.t).join('') : 0;
  const hasWhole = toks.slice(0, sl).some((t) => t.k === 'lit' && t.t === ' ');
  const maxDen = fixedDen || 10 ** Math.max(1, denToks.length) - 1;
  let whole = hasWhole ? Math.floor(x) : 0, f = x - whole, best = [0, 1], err = Infinity;
  if (fixedDen) best = [Math.round(f * fixedDen), fixedDen];
  else for (let d = 1; d <= maxDen; d++) { const n = Math.round(f * d); const e = Math.abs(f - n / d); if (e < err - 1e-12) { err = e; best = [n, d]; } }
  if (best[0] === best[1]) { whole++; best = [0, 1]; }
  if (!hasWhole) return `${best[0] + whole * best[1]}/${best[1]}`;
  if (best[0] === 0) return String(whole);
  return `${whole ? whole + ' ' : ''}${best[0]}/${best[1]}`;
}

/** 서식 코드가 날짜·시간 서식인가(입력 해석·표시에 쓴다). */
export function isDateFormat(code) {
  try { return compile(code || 'General')[0].date; } catch { return false; }
}
