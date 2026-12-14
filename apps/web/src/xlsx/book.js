// XLSX 읽기 모델(편집용, 4-4). 뷰어(office_oxide IR)와 달리 칸 주소·빈 행·열 너비·수식 글·서식 번호를 그대로 갖고,
// 각 칸이 시트 XML의 어느 문자열 구간인지 기억한다(저장 때 그 구간만 갈아 끼운다 — design-xlsx.md 3절).
// 입력은 신뢰할 수 없다: 크기 상한을 두고, 모르는 것은 건드리지 않는다.
import { readZip, hasEncrypted, partText } from '../docx/edit/zip.js';
import { TAG, NS_MAIN, NS_REL, nsPrefix, local, attrs, tree, kid, kidsOf, unesc } from './xml.js';
import { key, parseAddr, parseRange, MAX_COL } from './ref.js';

export class BookError extends Error { constructor(code, message) { super(message); this.code = code; } }
const MAX_PART = 256 * 1024 * 1024;   // 압축 푼 부품 하나 상한(글자 수)
const MAX_CELLS = 5_000_000;

/** 부품 경로 합치기: base 폴더 기준 상대 경로(../ 처리), '/'로 시작하면 절대. */
export function resolvePath(baseDir, target) {
  if (target.startsWith('/')) return target.slice(1);
  const parts = baseDir ? baseDir.split('/') : [];
  for (const seg of target.split('/')) { if (seg === '..') parts.pop(); else if (seg && seg !== '.') parts.push(seg); }
  return parts.join('/');
}
const dirOf = (p) => p.slice(0, p.lastIndexOf('/') + 1).replace(/\/$/, '');
export const relsPath = (p) => `${dirOf(p) ? dirOf(p) + '/' : ''}_rels/${p.slice(p.lastIndexOf('/') + 1)}.rels`;

export class Book {
  static async open(bytes) {
    const b = new Book();
    b.bytes = bytes;
    let zip;
    try { zip = readZip(bytes); } catch (e) { throw new BookError('corrupt', e.message); }
    if (hasEncrypted(zip)) throw new BookError('edit_locked', '암호가 걸린 파일');
    b.entries = new Map(zip.entries.map((e) => [e.name, e]));
    b.cache = new Map();
    // 통합 문서 부품: 패키지 관계에서 찾는다(보통 xl/workbook.xml)
    const rootRels = await b.rels('');
    const wbRel = rootRels.find((r) => /\/officeDocument$/.test(r.type));
    b.wbPath = wbRel ? resolvePath('', wbRel.target) : 'xl/workbook.xml';
    if (!b.entries.has(b.wbPath)) throw new BookError('corrupt', '통합 문서 부품이 없다');
    if (/\.bin$/i.test(b.wbPath)) throw new BookError('edit_locked', 'XLSB 형식');
    const wbXml = await b.text(b.wbPath);
    const px = nsPrefix(wbXml);
    if (px === null) throw new BookError('edit_locked', '알 수 없는 통합 문서 형식');
    b.px = px; b.strict = wbXml.includes(NS_MAIN[1]);
    const wb = tree(wbXml, px).kids[0];
    b.wbXml = wbXml;
    const wbRels = await b.rels(b.wbPath);
    const relMap = new Map(wbRels.map((r) => [r.id, r]));
    b.date1904 = /^(1|true)$/.test(kid(wb, 'workbookPr')?.a.date1904 ?? '');
    b.names = kidsOf(kid(wb, 'definedNames'), 'definedName').map((n) => ({ name: n.a.name, sheet: n.a.localSheetId != null ? +n.a.localSheetId : null, ref: unesc(n.text) }));
    const wbDir = dirOf(b.wbPath);
    b.sheets = kidsOf(kid(wb, 'sheets'), 'sheet').map((s) => {
      const rid = Object.entries(s.a).find(([k]) => /(^|:)id$/.test(k) && k !== 'sheetId')?.[1];
      const rel = relMap.get(rid);
      const kind = rel ? rel.type.replace(/.*\//, '') : 'missing';
      return { name: s.a.name ?? '', state: s.a.state ?? 'visible', kind, path: rel && !rel.external ? resolvePath(wbDir, rel.target) : null, model: null };
    });
    b.sstPath = wbRels.filter((r) => /\/sharedStrings$/.test(r.type)).map((r) => resolvePath(wbDir, r.target))[0] ?? null;
    b.stylesPath = wbRels.filter((r) => /\/styles$/.test(r.type)).map((r) => resolvePath(wbDir, r.target))[0] ?? null;
    b.themePath = wbRels.filter((r) => /\/theme$/.test(r.type)).map((r) => resolvePath(wbDir, r.target))[0] ?? null;
    b.calcChainPath = wbRels.filter((r) => /\/calcChain$/.test(r.type)).map((r) => resolvePath(wbDir, r.target))[0] ?? null;
    b.sst = await readSst(b);
    b.styles = await readStyles(b);
    return b;
  }

  has(name) { return this.entries.has(name); }
  async text(name) {
    if (this.cache.has(name)) return this.cache.get(name);
    const e = this.entries.get(name);
    if (!e) return null;
    if (e.usize > MAX_PART) throw new BookError('too_big', `부품이 너무 크다: ${name}`);
    let t = await partText(this.bytes, e);
    if (t.charCodeAt(0) === 0xfeff) t = t.slice(1);
    if (/^\s*<\?xml[^>]*encoding\s*=\s*["']utf-?16/i.test(t) || t.indexOf('\u0000') >= 0) throw new BookError('edit_locked', 'UTF-16 XML');
    this.cache.set(name, t);
    return t;
  }
  /** 관계 목록 [{id, type, target, external}] */
  async rels(partPath) {
    const xml = await this.text(partPath ? relsPath(partPath) : '_rels/.rels');
    if (!xml) return [];
    const out = [];
    TAG.lastIndex = 0; let m;
    while ((m = TAG.exec(xml))) {
      if (!m[2] || m[1] || !/(^|:)Relationship$/.test(m[2])) continue;
      const a = attrs(m[3]);
      out.push({ id: a.Id, type: a.Type ?? '', target: a.Target ?? '', external: a.TargetMode === 'External' });
    }
    return out;
  }
  async sheet(i) {
    const s = this.sheets[i];
    if (!s) throw new BookError('corrupt', 'no sheet');
    if (!s.model) s.model = await readSheet(this, s);
    return s.model;
  }
}

// ── 공유 문자열 ───────────────────────────────────────────────────────
async function readSst(b) {
  if (!b.sstPath) return { xml: null, items: [] };
  const xml = await b.text(b.sstPath);
  if (!xml) return { xml: null, items: [] };
  const px = nsPrefix(xml) ?? '';
  const items = [];
  TAG.lastIndex = 0;
  let m, cur = null, inT = false, tStart = 0, skip = 0, runs = 0;
  while ((m = TAG.exec(xml))) {
    if (!m[2]) continue;
    const n = local(m[2], px);
    if (m[1]) {
      if (n === 'si' && cur !== null) { items.push({ text: cur, rich: runs > 0 }); cur = null; }
      else if (n === 't' && inT) { if (!skip) cur += xstr(unesc(xml.slice(tStart, m.index))); inT = false; }
      else if (n === 'rPh') skip--;
      continue;
    }
    if (n === 'si') { cur = ''; runs = 0; if (m[4]) { items.push({ text: '', rich: false }); cur = null; } }
    else if (n === 'r') runs++;
    else if (n === 'rPh' && !m[4]) skip++;
    else if (n === 't' && cur !== null && !m[4]) { inT = true; tStart = m.index + m[0].length; }
  }
  return { xml, px, items };
}

// ── 서식(보이는 데 필요한 것만) ───────────────────────────────────────
const INDEXED = ['000000', 'FFFFFF', 'FF0000', '00FF00', '0000FF', 'FFFF00', 'FF00FF', '00FFFF', '000000', 'FFFFFF', 'FF0000', '00FF00', '0000FF', 'FFFF00', 'FF00FF', '00FFFF', '800000', '008000', '000080', '808000', '800080', '008080', 'C0C0C0', '808080', '9999FF', '993366', 'FFFFCC', 'CCFFFF', '660066', 'FF8080', '0066CC', 'CCCCFF', '000080', 'FF00FF', 'FFFF00', '00FFFF', '800080', '800000', '008080', '0000FF', '00CCFF', 'CCFFFF', 'CCFFCC', 'FFFF99', '99CCFF', 'FF99CC', 'CC99FF', 'FFCC99', '3366FF', '33CCCC', '99CC00', 'FFCC00', 'FF9900', 'FF6600', '666699', '969696', '003366', '339966', '003300', '333300', '993300', '993366', '333399', '333333'];

async function readTheme(b) {
  const out = ['FFFFFF', '000000', 'E7E6E6', '44546A', '4472C4', 'ED7D31', 'A5A5A5', 'FFC000', '5B9BD5', '70AD47', '0563C1', '954F72'];
  if (!b.themePath) return out;
  try {
    const xml = await b.text(b.themePath);
    const pick = (n) => { const m = new RegExp(`<(?:\\w+:)?${n}>\\s*<(?:\\w+:)?(?:srgbClr val="([0-9A-Fa-f]{6})"|sysClr[^>]*lastClr="([0-9A-Fa-f]{6})")`).exec(xml); return m ? (m[1] ?? m[2]).toUpperCase() : null; };
    // 엑셀의 theme 번호: 0 lt1, 1 dk1, 2 lt2, 3 dk2, 4~9 accent1~6, 10 hlink, 11 folHlink
    ['lt1', 'dk1', 'lt2', 'dk2', 'accent1', 'accent2', 'accent3', 'accent4', 'accent5', 'accent6', 'hlink', 'folHlink'].forEach((n, i) => { const v = pick(n); if (v) out[i] = v; });
  } catch { /* 기본값 */ }
  return out;
}
function tintHex(hex, tint) {
  if (!tint) return hex;
  const [r, g, bl] = [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  const max = Math.max(r, g, bl), min = Math.min(r, g, bl);
  let h = 0, s = 0, l = (max + min) / 2;
  if (max !== min) {
    const d = max - min; s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    h = max === r ? (g - bl) / d + (g < bl ? 6 : 0) : max === g ? (bl - r) / d + 2 : (r - g) / d + 4; h /= 6;
  }
  l = tint < 0 ? l * (1 + tint) : l * (1 - tint) + tint;
  const f = (p, q, t) => { if (t < 0) t += 1; if (t > 1) t -= 1; return t < 1 / 6 ? p + (q - p) * 6 * t : t < 1 / 2 ? q : t < 2 / 3 ? p + (q - p) * (2 / 3 - t) * 6 : p; };
  let rr = l, gg = l, bb = l;
  if (s) { const q = l < 0.5 ? l * (1 + s) : l + s - l * s, p = 2 * l - q; rr = f(p, q, h + 1 / 3); gg = f(p, q, h); bb = f(p, q, h - 1 / 3); }
  return [rr, gg, bb].map((v) => Math.round(Math.max(0, Math.min(1, v)) * 255).toString(16).padStart(2, '0')).join('').toUpperCase();
}
/** <color rgb|theme|indexed tint> → 'RRGGBB' 또는 null(자동) */
export function colorOf(node, theme) {
  if (!node) return null;
  const a = node.a;
  if (a.auto === '1' || a.auto === 'true') return null;
  let hex = null;
  if (a.rgb && /^[0-9A-Fa-f]{6,8}$/.test(a.rgb)) hex = a.rgb.slice(-6).toUpperCase();
  else if (a.theme != null) hex = theme[+a.theme] ?? null;
  else if (a.indexed != null) { const i = +a.indexed; hex = i === 64 ? null : INDEXED[i] ?? null; }
  return hex && a.tint ? tintHex(hex, +a.tint) : hex;
}

async function readStyles(b) {
  const theme = await readTheme(b);
  const empty = { xml: null, numFmts: new Map(), xfs: [{ numFmtId: 0, fontId: 0, fillId: 0 }], fonts: [{}], fills: [{}], theme };
  if (!b.stylesPath) return empty;
  const xml = await b.text(b.stylesPath);
  if (!xml) return empty;
  const px = nsPrefix(xml) ?? '';
  const root = tree(xml, px).kids.find((k) => k.name === 'styleSheet');
  if (!root) return empty;
  const numFmts = new Map(kidsOf(kid(root, 'numFmts'), 'numFmt').map((n) => [+n.a.numFmtId, n.a.formatCode ?? 'General']));
  const fonts = kidsOf(kid(root, 'fonts'), 'font').map((f) => {
    const on = (n) => { const k = kid(f, n); return !!k && !/^(0|false)$/.test(k.a.val ?? '1'); };
    const u = kid(f, 'u');
    return { b: on('b'), i: on('i'), strike: on('strike'), u: u ? (u.a.val ?? 'single') !== 'none' : false, sz: +(kid(f, 'sz')?.a.val ?? 11), name: kid(f, 'name')?.a.val ?? null, color: colorOf(kid(f, 'color'), theme) };
  });
  const fills = kidsOf(kid(root, 'fills'), 'fill').map((f) => {
    const p = kid(f, 'patternFill');
    if (!p) { const g = kid(f, 'gradientFill'); const st = g && kid(g, 'stop'); return { bg: st ? colorOf(kid(st, 'color'), theme) : null }; }
    const type = p.a.patternType ?? (kid(p, 'fgColor') ? 'solid' : 'none');
    if (type === 'none') return { bg: null };
    return { bg: colorOf(kid(p, type === 'solid' ? 'fgColor' : 'bgColor') ?? kid(p, 'fgColor'), theme) };
  });
  const cellXfsNode = kid(root, 'cellXfs');
  const xfs = kidsOf(cellXfsNode, 'xf').map((x) => {
    const al = kid(x, 'alignment'), pr = kid(x, 'protection');
    return {
      numFmtId: +(x.a.numFmtId ?? 0), fontId: +(x.a.fontId ?? 0), fillId: +(x.a.fillId ?? 0), borderId: +(x.a.borderId ?? 0),
      h: al?.a.horizontal ?? null, v: al?.a.vertical ?? null, wrap: /^(1|true)$/.test(al?.a.wrapText ?? ''), locked: !/^(0|false)$/.test(pr?.a.locked ?? '1'),
      quote: /^(1|true)$/.test(x.a.quotePrefix ?? ''),
    };
  });
  if (!xfs.length) xfs.push({ numFmtId: 0, fontId: 0, fillId: 0, locked: true });
  if (!fonts.length) fonts.push({});
  return { xml, px, numFmts, xfs, fonts, fills, theme, nodes: { root, cellXfs: cellXfsNode, fonts: kid(root, 'fonts'), fills: kid(root, 'fills'), numFmts: kid(root, 'numFmts') } };
}

// ── 시트 ─────────────────────────────────────────────────────────────
const TRUE = /^(1|true)$/;
/** ISO 날짜(t="d") → 일련번호 */
export function isoToSerial(s, date1904) {
  const t = Date.parse(/[zZ]|[+-]\d\d:?\d\d$/.test(s) ? s : s + 'Z');
  if (!Number.isFinite(t)) return null;
  let v = t / 86400000 + 25569;
  if (!date1904 && v < 61) v -= 1;        // 1900-02-29 없는 날 보정
  if (date1904) v -= 1462;
  return v;
}

/**
 * 칸: {r, c, start, end, s, t, raw(v 원문), f: {text, t, si, ref} | null, value, rich, extra(cm·vm 등 남은 속성 있음)}
 * value: number | string | boolean | {error: '#N/A'} | null
 */
/** 엑셀은 글 안의 _xHHHH_를 문자 코드로 읽는다(_x005F_는 밑줄 자체). 쓸 때는 write.js가 거꾸로 감싼다. */
export const xstr = (s) => (s.includes('_x') ? s.replace(/_x([0-9A-Fa-f]{4})_/g, (_, h) => String.fromCharCode(parseInt(h, 16))) : s);

function decodeValue(cell, book) {
  const t = cell.t ?? 'n', raw = cell.raw;
  if (t === 'inlineStr') return xstr(cell.inline ?? '');
  if (raw == null) return null;
  switch (t) {
    case 's': { const it = book.sst.items[+raw]; if (it?.rich) cell.rich = true; return it ? it.text : ''; }
    case 'str': return xstr(raw);
    case 'b': return raw.trim() === '1' || raw.trim() === 'true';
    case 'e': return { error: raw.trim() };
    case 'd': { const v = isoToSerial(raw.trim(), book.date1904); return v ?? raw; }
    default: { const n = Number(raw.trim()); return raw.trim() === '' ? null : Number.isFinite(n) ? n : { error: '#VALUE!' }; }
  }
}

export async function readSheet(book, info) {
  const sh = { cells: new Map(), rows: new Map(), merges: [], cols: [], rowH: new Map(), hiddenRows: new Set(), locks: [], implicit: false, maxR: -1, maxC: -1 };
  sh.name = info.name; sh.path = info.path;
  if (info.kind !== 'worksheet' || !info.path || !book.has(info.path)) { sh.readOnly = info.kind === 'chartsheet' ? '차트 시트' : info.kind === 'dialogsheet' ? '대화 상자 시트' : '시트 부품이 없음'; sh.xml = ''; return sh; }
  const xml = await book.text(info.path);
  const px = nsPrefix(xml);
  if (px === null) { sh.readOnly = '알 수 없는 시트 형식'; sh.xml = ''; return sh; }
  sh.xml = xml; sh.px = px;
  TAG.lastIndex = 0;
  let m, row = null, cell = null, inF = null, inV = -1, inIs = 0, inT = -1, rph = 0, nextR = 0, nextC = 0, depth = 0, sheetDataDepth = -1;
  const sharedMasters = new Map();
  while ((m = TAG.exec(xml))) {
    if (!m[2]) continue;
    const n = local(m[2], px), start = m.index, end = start + m[0].length;
    if (m[1]) {   // 닫는 태그
      depth--;
      if (n === null) continue;
      if (cell) {
        if (n === 'f' && inF) { inF.text = unesc(xml.slice(inF.textStart, start)); delete inF.textStart; inF = null; }
        else if (n === 'v' && inV >= 0) { cell.raw = unesc(xml.slice(inV, start)); inV = -1; }
        else if (n === 't' && inT >= 0) { if (!rph) cell.inline = (cell.inline ?? '') + unesc(xml.slice(inT, start)); inT = -1; }
        else if (n === 'rPh') rph--;
        else if (n === 'r' && inIs) cell.rich = true;
        else if (n === 'is') inIs = 0;
        else if (n === 'c') { cell.end = end; finishCell(cell, sh, book, sharedMasters); cell = null; }
        continue;
      }
      if (n === 'row' && row) { row.end = end; row.closeStart = start; row = null; }
      else if (n === 'sheetData') { sh.dataEnd = start; sheetDataDepth = -1; }
      continue;
    }
    if (!m[4]) depth++;
    if (n === null) continue;
    if (cell) {
      if (n === 'f') {
        const a = attrs(m[3]);
        inF = { text: '', t: a.t ?? 'normal', si: a.si != null ? +a.si : null, ref: a.ref ?? null, aca: a.aca, ca: a.ca };
        cell.f = inF;
        if (m[4]) inF = null; else inF.textStart = end;
      } else if (n === 'v') { if (m[4]) cell.raw = ''; else inV = end; }
      else if (n === 'is') inIs = 1;
      else if (n === 't' && inIs && !m[4]) inT = end;
      else if (n === 'rPh' && !m[4]) rph++;
      continue;
    }
    if (n === 'sheetData') {
      sh.dataOpen = start; sh.dataStart = end;
      if (m[4]) { sh.dataSelf = true; sh.dataEnd = start; } else sheetDataDepth = depth;
    } else if (n === 'row' && sh.dataStart != null && sh.dataEnd == null) {
      const a = attrs(m[3]);
      let r = a.r != null ? +a.r - 1 : nextR;
      if (a.r == null) sh.implicit = true;
      if (!(r >= 0 && r < 1048576)) r = nextR;
      nextR = r + 1; nextC = 0;
      row = { r, start, openEnd: end, end, self: !!m[4], closeStart: m[4] ? null : -1, open: m[0] };
      if (a.ht != null && TRUE.test(a.customHeight ?? '1')) sh.rowH.set(r, +a.ht);
      if (TRUE.test(a.hidden ?? '')) sh.hiddenRows.add(r);
      if (!sh.rows.has(r)) sh.rows.set(r, row);
      if (m[4]) row = null;
    } else if (n === 'c' && row) {
      const a = attrs(m[3]);
      let r = row.r, c = nextC;
      if (a.r != null) { const p = parseAddr(a.r); if (p) { r = p.r; c = p.c; } } else sh.implicit = true;
      nextC = c + 1;
      cell = { r, c, start, end, open: m[0], s: a.s != null ? +a.s : 0, t: a.t ?? null, raw: null, f: null, extra: a.cm != null || a.vm != null };
      if (m[4]) { cell.end = end; finishCell(cell, sh, book, sharedMasters); cell = null; }
    } else if (n === 'mergeCell') { const g = parseRange(attrs(m[3]).ref ?? ''); if (g) sh.merges.push(g); }
    else if (n === 'col') {
      const a = attrs(m[3]);
      sh.cols.push({ min: +a.min - 1, max: +a.max - 1, width: a.width != null ? +a.width : null, hidden: TRUE.test(a.hidden ?? '') });
    } else if (n === 'sheetFormatPr') {
      const a = attrs(m[3]);
      sh.defW = a.defaultColWidth != null ? +a.defaultColWidth : a.baseColWidth != null ? +a.baseColWidth + 0.71 : 8.43;
      sh.defH = a.defaultRowHeight != null ? +a.defaultRowHeight : 15;
    } else if (n === 'pane') {
      const a = attrs(m[3]);
      if (/frozen/.test(a.state ?? '')) sh.frozen = { r: Math.round(+(a.ySplit ?? 0)), c: Math.round(+(a.xSplit ?? 0)) };
    } else if (n === 'sheetProtection') { if (TRUE.test(attrs(m[3]).sheet ?? '')) sh.protected = true; }
    else if (n === 'dimension') { sh.dimStart = start; sh.dimEnd = end; sh.dimOpen = m[0]; }
    if (sh.cells.size > MAX_CELLS) throw new BookError('too_big', `칸이 ${MAX_CELLS}개를 넘는다`);
  }
  if (sh.dataStart == null) { sh.readOnly = '시트 내용(sheetData)이 없음'; return sh; }
  if (sh.dataEnd == null) throw new BookError('corrupt', '시트 XML이 끝나지 않았다');
  sh.defW ??= 8.43; sh.defH ??= 15;
  sh.sharedMasters = sharedMasters;
  // 잠금 범위: 배열 수식·데이터 표(수식에서), 표 머리 행·피벗 표(관계 부품에서)
  for (const [, cl] of sh.cells) if (cl.f && (cl.f.t === 'array' || cl.f.t === 'dataTable') && cl.f.ref) { const g = parseRange(cl.f.ref); if (g) sh.locks.push({ g, why: cl.f.t === 'array' ? '배열 수식' : '데이터 표' }); }
  for (const rel of await book.rels(info.path)) {
    if (rel.external) continue;
    const kind = rel.type.replace(/.*\//, '');
    if (kind !== 'table' && kind !== 'pivotTable') continue;
    const p = resolvePath(dirOf(info.path), rel.target);
    const x = await book.text(p).catch(() => null);
    if (!x) continue;
    if (kind === 'table') {
      const a = attrs((/<(?:\w+:)?table\b((?:[^>"']|"[^"]*"|'[^']*')*)>/.exec(x) ?? [])[1] ?? '');
      const g = parseRange(a.ref ?? '');
      if (g && +(a.headerRowCount ?? 1) > 0) sh.locks.push({ g: { r0: g.r0, c0: g.c0, r1: g.r0, c1: g.c1 }, why: '표 머리 행' });
    } else {
      const a = attrs((/<(?:\w+:)?location\b((?:[^>"']|"[^"]*"|'[^']*')*)>/.exec(x) ?? [])[1] ?? '');
      const g = parseRange(a.ref ?? '');
      if (g) sh.locks.push({ g, why: '피벗 표' });
    }
  }
  for (const g of sh.merges) { if (g.r1 > sh.maxR) sh.maxR = g.r1; if (g.c1 > sh.maxC) sh.maxC = g.c1; }
  return sh;
}

function finishCell(cell, sh, book, sharedMasters) {
  cell.value = decodeValue(cell, book);
  delete cell.inline;
  if (cell.f && cell.f.t === 'shared' && cell.f.si != null && cell.f.ref) sharedMasters.set(cell.f.si, cell);
  const k = key(cell.r, cell.c);
  sh.cells.set(k, cell);
  if (cell.r > sh.maxR) sh.maxR = cell.r;
  if (cell.c > sh.maxC) sh.maxC = cell.c;
}

/** 열 너비(문자 단위) → 화면 px(엑셀 기본 글꼴 Calibri 11 기준 근사: 7px/문자 + 5px 여백). */
export const colPx = (w) => (w <= 0 ? 0 : Math.round(w * 7 + 5));
export function colWidth(sh, c) {
  for (const col of sh.cols) if (c >= col.min && c <= col.max) return col.hidden ? 0 : col.width ?? sh.defW;
  return sh.defW ?? 8.43;
}
export const rowPt = (sh, r) => (sh.hiddenRows.has(r) ? 0 : sh.rowH.get(r) ?? sh.defH ?? 15);
export { MAX_COL };
