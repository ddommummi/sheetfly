// XLSX 저장(4-4, 저장 방식 S2 — design-xlsx.md 3·3.1절). 원본 ZIP에서 바뀐 부품만 다시 쓰고 나머지는 바이트 그대로 옮긴다.
// 시트 XML도 바뀐 칸(<c>)·행 여는 태그·dimension 구간만 갈아 끼운다. 그 밖의 글자는 한 글자도 바꾸지 않는다.
//   - 새 글은 공유 문자열(sharedStrings) 끝에 더한다(같은 글은 다시 쓴다). 공유 문자열 부품이 없는 문서는 칸 안 글(inlineStr)로 쓴다.
//   - 수식이 바뀌면 calcChain을 지우고(관계·내용 형식 포함), 엑셀이 열 때 다시 계산하게 calcPr fullCalcOnLoad="1"을 단다.
//   - 칸 주소(r)가 빠진 시트는 고치는 행과 그 칸들, 모든 행 여는 태그에 r을 채운다(위치로 정해지는 주소가 밀리지 않게).
import { rewriteZip } from '../docx/edit/zip.js';
import { qn, esc, escAttr, setAttr, tree, kid, attrs, TAG, local } from './xml.js';
import { addr, key, keyRow, keyCol } from './ref.js';
import { relsPath } from './book.js';

const te = new TextEncoder();
const XSTR = /_x([0-9A-Fa-f]{4})_/g;   // 엑셀이 글 안의 _xHHHH_를 문자 코드로 읽으므로 그대로 두려면 _x005F_로 감싼다
const escText = (s) => esc(s.replace(XSTR, '_x005F_x$1_'));
const numText = (v) => (Object.is(v, -0) ? '0' : String(v));
const space = (s) => (/^\s|\s$|\n/.test(s) ? ' xml:space="preserve"' : '');

/** 공유 문자열 더하기 도우미: 원래 글(서식 없는 것) → 번호, 새 글 목록. */
class SstWriter {
  constructor(book) {
    this.sst = book.sst;
    this.has = !!book.sstPath && !!book.sst.xml;
    this.index = new Map();
    if (this.has) book.sst.items.forEach((it, i) => { if (!it.rich && !this.index.has(it.text)) this.index.set(it.text, i); });
    this.added = [];
    this.refs = 0;
  }
  id(text) {
    this.refs++;
    let i = this.index.get(text);
    if (i == null) { i = this.sst.items.length + this.added.length; this.added.push(text); this.index.set(text, i); }
    return i;
  }
  output() {
    if (!this.has || (!this.added.length && !this.refs)) return null;
    if (!this.added.length) return null;
    const xml = this.sst.xml, px = this.sst.px ?? '';
    const root = tree(xml, px).kids.find((k) => k.name === 'sst');
    if (!root) throw Object.assign(new Error('공유 문자열 부품이 깨졌다'), { code: 'save_failed' });
    const items = this.added.map((t) => `<${qn(px, 'si')}><${qn(px, 't')}${space(t)}>${escText(t)}</${qn(px, 't')}></${qn(px, 'si')}>`).join('');
    let open = xml.slice(root.start, root.openEnd);
    const unique = this.sst.items.length + this.added.length;
    const count = Math.max(+(root.a.count ?? 0) + this.refs, unique);
    if (root.a.uniqueCount != null) open = setAttr(open, 'uniqueCount', String(unique));
    if (root.a.count != null) open = setAttr(open, 'count', String(count));
    if (root.self) return xml.slice(0, root.start) + open.replace(/\/>$/, '>') + items + `</${qn(px, 'sst')}>` + xml.slice(root.end);
    return xml.slice(0, root.start) + open + xml.slice(root.openEnd, root.closeStart) + items + xml.slice(root.closeStart);
  }
}

/** 칸 원문에서 <f ...>...</f> 또는 <f/>를 찾는다(값만 다시 쓸 때 수식은 원문 그대로 둔다). */
function rawFormula(cellXml, px) {
  TAG.lastIndex = 0; let m, start = -1, depth = 0;
  while ((m = TAG.exec(cellXml))) {
    if (!m[2]) continue;
    const n = local(m[2], px);
    if (start < 0) {
      if (n === 'f' && !m[1]) { if (m[4]) return m[0]; start = m.index; depth = 1; }
      continue;
    }
    if (n === 'f') { if (m[1]) { depth--; if (!depth) return cellXml.slice(start, m.index + m[0].length); } else if (!m[4]) depth++; }
  }
  return null;
}

/**
 * 칸 하나의 XML. entry: {s, content: null | {kind, v, f?, keepF?}}. 빈 칸(서식도 없음)이면 ''.
 * orig: 원래 칸(있으면). content가 null이면 원래 내용을 두고 서식 번호만 바꾼다.
 */
function cellXml(sh, orig, r, c, entry, px, sst) {
  const q = (n) => qn(px, n);
  const ref = addr(r, c);
  if (!entry.content) {
    if (orig) {
      let raw = sh.xml.slice(orig.start, orig.end);
      const openLen = orig.open.length;
      let open = setAttr(orig.open, 's', entry.s ? String(entry.s) : null);
      if (sh.implicit && !/\sr\s*=/.test(open)) open = setAttr(open, 'r', ref);
      return open + raw.slice(openLen);
    }
    return entry.s ? `<${q('c')} r="${ref}" s="${entry.s}"/>` : '';
  }
  const ct = entry.content;
  const s = entry.s ? ` s="${entry.s}"` : '';
  let f = '';
  if (ct.keepF && orig) f = rawFormula(sh.xml.slice(orig.start, orig.end), px) ?? '';
  else if (ct.f != null) f = `<${q('f')}>${esc(ct.f)}</${q('f')}>`;
  const isF = !!f;
  const v = ct.v;
  if (ct.kind === 'blank' || v == null) {
    if (isF) return `<${q('c')} r="${ref}"${s}>${f}</${q('c')}>`;
    return entry.s ? `<${q('c')} r="${ref}"${s}/>` : '';
  }
  if (typeof v === 'number') return `<${q('c')} r="${ref}"${s}>${f}<${q('v')}>${numText(v)}</${q('v')}></${q('c')}>`;
  if (typeof v === 'boolean') return `<${q('c')} r="${ref}"${s} t="b">${f}<${q('v')}>${v ? 1 : 0}</${q('v')}></${q('c')}>`;
  if (v && typeof v === 'object' && v.error) return `<${q('c')} r="${ref}"${s} t="e">${f}<${q('v')}>${esc(v.error)}</${q('v')}></${q('c')}>`;
  const text = String(v);
  if (isF) return `<${q('c')} r="${ref}"${s} t="str">${f}<${q('v')}${space(text)}>${escText(text)}</${q('v')}></${q('c')}>`;
  if (sst.has) return `<${q('c')} r="${ref}"${s} t="s"><${q('v')}>${sst.id(text)}</${q('v')}></${q('c')}>`;
  return `<${q('c')} r="${ref}"${s} t="inlineStr"><${q('is')}><${q('t')}${space(text)}>${escText(text)}</${q('t')}></${q('is')}></${q('c')}>`;
}

/** 시트 XML에 바뀐 칸들을 넣는다. edits: Map<key, entry> */
export function patchSheet(sh, edits, sst) {
  const xml = sh.xml, px = sh.px, q = (n) => qn(px, n);
  const patches = [];
  // 행별로 모은다
  const byRow = new Map();
  for (const [k, e] of edits) {
    const r = keyRow(k);
    if (!byRow.has(r)) byRow.set(r, []);
    byRow.get(r).push([keyCol(k), e]);
  }
  // 원래 행의 칸 목록(열 순서)
  const rowCells = new Map();
  for (const cl of sh.cells.values()) { if (!rowCells.has(cl.r)) rowCells.set(cl.r, []); rowCells.get(cl.r).push(cl); }
  for (const list of rowCells.values()) list.sort((a, b) => a.start - b.start);

  const newRows = [];
  let maxR = sh.maxR, maxC = sh.maxC;
  for (const [r, list] of byRow) {
    list.sort((a, b) => a[0] - b[0]);
    const row = sh.rows.get(r);
    const cells = rowCells.get(r) ?? [];
    if (!row) {   // 새 행
      const body = list.map(([c, e]) => cellXml(sh, null, r, c, e, px, sst)).join('');
      if (body) { newRows.push({ r, text: `<${q('row')} r="${r + 1}">${body}</${q('row')}>` }); for (const [c] of list) { if (c > maxC) maxC = c; } if (r > maxR) maxR = r; }
      continue;
    }
    const origAt = new Map(cells.map((cl) => [cl.c, cl]));
    if (row.self) {   // <row .../> → 칸을 담은 행
      const body = list.map(([c, e]) => cellXml(sh, origAt.get(c), r, c, e, px, sst)).join('');
      let open = row.open.replace(/\s*\/>$/, '>');
      open = setAttr(open, 'spans', null);
      if (!/\sr\s*=/.test(open)) open = setAttr(open, 'r', String(r + 1));
      patches.push({ start: row.start, end: row.end, text: body ? `${open}${body}</${q('row')}>` : row.open });
      for (const [c] of list) if (c > maxC) maxC = c;
      continue;
    }
    // 여는 태그: spans는 지우고(새 칸이 범위 밖일 수 있다), 주소가 없으면 단다
    let open = setAttr(row.open, 'spans', null);
    if (!/\sr\s*=/.test(open)) open = setAttr(open, 'r', String(r + 1));
    if (open !== row.open) patches.push({ start: row.start, end: row.openEnd, text: open });
    // 주소 없는 칸들: 이 행에서 고치지 않는 칸에도 r을 단다(새 칸이 끼면 위치가 밀린다)
    if (sh.implicit) for (const cl of cells) if (!edits.has(key(r, cl.c)) && !/\sr\s*=/.test(cl.open)) patches.push({ start: cl.start, end: cl.start + cl.open.length, text: setAttr(cl.open, 'r', addr(r, cl.c)) });
    for (const [c, e] of list) {
      const orig = origAt.get(c);
      const text = cellXml(sh, orig, r, c, e, px, sst);
      if (orig) patches.push({ start: orig.start, end: orig.end, text });
      else if (text) {
        const next = cells.find((cl) => cl.c > c);
        const at = next ? next.start : row.closeStart;
        patches.push({ start: at, end: at, text, order: c });
      }
      if (text && c > maxC) maxC = c;
    }
  }
  if (newRows.length) {
    newRows.sort((a, b) => a.r - b.r);
    const rowsSorted = [...sh.rows.values()].sort((a, b) => a.start - b.start);
    if (sh.dataSelf) {
      const open = sh.xml.slice(sh.dataOpen, sh.dataStart).replace(/\s*\/>$/, '>');
      patches.push({ start: sh.dataOpen, end: sh.dataStart, text: `${open}${newRows.map((x) => x.text).join('')}</${q('sheetData')}>` });
    } else {
      for (const nr of newRows) {
        const next = rowsSorted.find((rw) => rw.r > nr.r);
        const at = next ? next.start : sh.dataEnd;
        patches.push({ start: at, end: at, text: nr.text, order: nr.r });
      }
    }
  }
  // 주소 없는 행이 있으면 모든 행 여는 태그에 r을 단다(새 행이 끼면 뒤 행 번호가 밀린다)
  if (sh.implicit) for (const rw of sh.rows.values()) if (!byRow.has(rw.r) && !/\sr\s*=/.test(rw.open)) patches.push({ start: rw.start, end: rw.self ? rw.end : rw.openEnd, text: setAttr(rw.open, 'r', String(rw.r + 1)) });
  // dimension
  if (sh.dimStart != null && maxR >= 0) {
    const ref = maxR === 0 && maxC === 0 ? 'A1' : `A1:${addr(maxR, Math.max(maxC, 0))}`;
    const old = attrs(sh.dimOpen.replace(/^<[^\s/>]+/, '').replace(/\/?>$/, '')).ref;
    const lo = old && /^\$?[A-Z]+\$?\d+/.exec(old)?.[0];
    const want = lo && lo !== 'A1' ? null : ref;
    if (want && want !== old) patches.push({ start: sh.dimStart, end: sh.dimEnd, text: setAttr(sh.dimOpen, 'ref', want) });
  }
  patches.sort((a, b) => a.start - b.start || (a.end - a.start) - (b.end - b.start) || (a.order ?? 0) - (b.order ?? 0));
  let out = '', at = 0;
  for (const p of patches) {
    if (p.start < at) throw Object.assign(new Error('겹치는 고침'), { code: 'save_failed' });
    out += xml.slice(at, p.start) + p.text; at = p.end;
  }
  return out + xml.slice(at);
}

/** calcChain 관계와 내용 형식 항목 지우기. */
function dropRel(relsXml, target) {
  return relsXml.replace(/<(?:\w+:)?Relationship\b(?:[^>"']|"[^"]*"|'[^']*')*\/>/g, (m) => (/\/calcChain"/.test(m) || attrs(m).Target === target ? '' : m));
}
function dropOverride(ctXml, partName) {
  return ctXml.replace(/<(?:\w+:)?Override\b(?:[^>"']|"[^"]*"|'[^']*')*\/>/g, (m) => (attrs(m).PartName === partName ? '' : m));
}

/** workbook.xml에 calcPr fullCalcOnLoad="1". */
function fullCalc(book) {
  const xml = book.wbXml, px = book.px;
  const root = tree(xml, px).kids.find((k) => k.name === 'workbook');
  const cp = kid(root, 'calcPr');
  if (cp) {
    const open = xml.slice(cp.start, cp.openEnd);
    const next = setAttr(open, 'fullCalcOnLoad', '1');
    return next === open ? null : xml.slice(0, cp.start) + next + xml.slice(cp.openEnd);
  }
  const after = ['definedNames', 'externalReferences', 'functionGroups', 'sheets'].map((n) => kid(root, n)).find(Boolean);
  if (!after) return null;
  return xml.slice(0, after.end) + `<${qn(px, 'calcPr')} fullCalcOnLoad="1"/>` + xml.slice(after.end);
}

/**
 * 저장: 바뀐 부품만 다시 쓴 새 XLSX 바이트.
 * @param {import('./book.js').Book} book
 * @param {Map<number, Map<number, object>>} sheetEdits 시트 번호 → (칸 key → entry)
 * @param {{styles: import('./styles.js').StyleEditor, formulasChanged: boolean, valuesChanged: boolean, hasFormulas: boolean}} opt
 */
export async function saveBook(book, sheetEdits, opt) {
  const changes = new Map();
  const sst = new SstWriter(book);
  for (const [i, edits] of sheetEdits) {
    if (!edits.size) continue;
    const sh = await book.sheet(i);
    changes.set(book.sheets[i].path, te.encode(patchSheet(sh, edits, sst)));
  }
  const sstXml = sst.output();
  if (sstXml != null) changes.set(book.sstPath, te.encode(sstXml));
  const stylesXml = opt.styles?.output();
  if (stylesXml != null) changes.set(book.stylesPath, te.encode(stylesXml));
  if (opt.formulasChanged && book.calcChainPath && book.has(book.calcChainPath)) {
    changes.set(book.calcChainPath, null);
    const rp = relsPath(book.wbPath);
    const rels = await book.text(rp);
    if (rels) changes.set(rp, te.encode(dropRel(rels, book.calcChainPath.slice(book.calcChainPath.lastIndexOf('/') + 1))));
    const ct = await book.text('[Content_Types].xml');
    if (ct) changes.set('[Content_Types].xml', te.encode(dropOverride(ct, '/' + book.calcChainPath)));
  }
  if (opt.hasFormulas && (opt.formulasChanged || opt.valuesChanged)) {
    const wb = fullCalc(book);
    if (wb != null) changes.set(book.wbPath, te.encode(wb));
  }
  return rewriteZip(book.bytes, changes);
}
