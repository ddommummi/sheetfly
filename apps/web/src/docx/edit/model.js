// DOCX 편집 모델(4-2-1): document.xml을 "문단 조각 목록"으로 들고, 문단 단위로 글을 고치고, 저장 때 ZIP의 그 부품만 바꿔 쓴다.
// 4-2-5: 머리글·바닥글(header*.xml·footer*.xml)과 각주·미주(footnotes.xml·endnotes.xml) 부품도 같은 목록에 이어 든다(본문 문단 뒤, 부품 표지로 나눈다).
// 위치: p = 문서 전체 문단 번호(본문 → 머리글·바닥글 → 각주 → 미주 순, 표 칸·글상자 안 문단도 평평하게 센다), o = 문단 글 안 code point 번호.
// 편집은 "일반 문단"(필드·변경 추적·내용 컨트롤·도형 등이 없고 IR과 짝지어진 문단)만 된다. 그 밖은 잠금이고 이유를 돌려준다.
import { readZip, hasEncrypted, partText, readPart, rewriteZip } from './zip.js';
import { indexParagraphs, wPrefix, cpLen, cpSlice } from './xml.js';
import { insertText as pInsert, deleteRange as pDelete, splitParagraph as pSplit, mergeParagraphs as pMerge, paraText, formatRange as pFormat, formatParagraph as pFormatPara } from './para.js';
import { flattenIr, flattenElements, alignBlocks, HF_KEY, noteEls } from './ir.js';

const te = new TextEncoder();
/** 관계의 Target(word/ 기준 상대 경로 또는 / 로 시작하는 패키지 경로) → ZIP 항목 이름 */
function resolvePart(target) {
  const segs = target.startsWith('/') ? [] : ['word'];
  for (const s of target.replace(/^\//, '').split('/')) { if (s === '..') segs.pop(); else if (s && s !== '.') segs.push(s); }
  return segs.join('/');
}
export class EditError extends Error { constructor(code, message) { super(message); this.code = code; } }
const WS = /^\s*$/;

export class DocxEditModel {
  /**
   * @param {Uint8Array} bytes .docx
   * @param {{ir:object}|null} full office_oxide IR(없으면 짝 맞추기를 건너뛰고 XML 규칙만으로 잠금을 정한다)
   */
  static async open(bytes, full = null) {
    const zip = readZip(bytes);
    if (hasEncrypted(zip)) throw new EditError('encrypted', '암호가 걸린 ZIP 항목이 있다');
    const doc = zip.entries.find((e) => e.name === 'word/document.xml');
    if (!doc) throw new EditError('no_document', 'word/document.xml이 없다');
    const raw = await readPart(bytes, doc);
    const bom = raw.length >= 3 && raw[0] === 0xef && raw[1] === 0xbb && raw[2] === 0xbf;
    if ((raw[0] === 0xff && raw[1] === 0xfe) || (raw[0] === 0xfe && raw[1] === 0xff)) throw new EditError('encoding', 'UTF-16 문서는 편집하지 않는다');
    const xml = new TextDecoder('utf-8', { ignoreBOM: true }).decode(raw).replace(/^﻿/, '');
    const m = new DocxEditModel();
    m.bytes = bytes; m.docName = doc.name; m.bom = bom; m.px = wPrefix(xml);
    m.docLock = m.px === null ? '문서의 이름 공간을 읽지 못했다' : null;
    m.parts = [{ name: doc.name, bom, kind: 'document', ids: [], xml0: xml }];
    if (m.px !== null) await m.#loadParts(bytes, zip);
    const settings = zip.entries.find((e) => e.name === 'word/settings.xml');
    if (settings && !m.docLock) {
      const st = await partText(bytes, settings);
      if (/<w:trackRevisions(\s[^>]*)?\/?>/.test(st) && !/<w:trackRevisions[^>]*w:val="(0|false|off)"/.test(st)) m.docLock = '변경 내용 추적이 켜져 있다';
      else if (/<w:documentProtection[^>]*w:enforcement="(1|true|on)"/.test(st)) m.docLock = '문서 보호(편집 제한)가 걸려 있다';
    }
    m.#build(full);
    return m;
  }

  /** 문서 관계(document.xml.rels)에서 머리글·바닥글·각주·미주 부품을 찾아 읽는다. 문서와 이름 공간 접두사가 다르거나 UTF-16인 부품은 편집하지 않는다(목록에 넣지 않는다). */
  async #loadParts(bytes, zip) {
    const relsE = zip.entries.find((e) => e.name === 'word/_rels/document.xml.rels');
    if (!relsE) return;
    const rels = await partText(bytes, relsE), got = new Map(), order = { header: 0, footer: 1, footnotes: 2, endnotes: 3 };
    for (const r of rels.matchAll(/<(?:[\w.-]+:)?Relationship\b([^>]*?)\/?>/g)) {
      const at = (k) => new RegExp(`\\b${k}\\s*=\\s*("([^"]*)"|'([^']*)')`).exec(r[1]);
      const id = at('Id'), type = at('Type'), target = at('Target'), mode = at('TargetMode');
      if (!id || !type || !target || /external/i.test(mode?.[2] ?? mode?.[3] ?? '')) continue;
      const kind = /\/(header|footer|footnotes|endnotes)$/.exec(type[2] ?? type[3])?.[1];
      if (!kind) continue;
      const name = resolvePart(target[2] ?? target[3]), rid = id[2] ?? id[3];
      if (got.has(name)) { got.get(name).ids.push(rid); continue; }
      const e = zip.entries.find((x) => x.name === name);
      if (!e || name === this.docName) continue;
      const raw = await readPart(bytes, e);
      if ((raw[0] === 0xff && raw[1] === 0xfe) || (raw[0] === 0xfe && raw[1] === 0xff)) continue;
      const xml = new TextDecoder('utf-8', { ignoreBOM: true }).decode(raw).replace(/^\uFEFF/, '');
      if (wPrefix(xml) !== this.px) continue;
      got.set(name, { name, bom: raw[0] === 0xef && raw[1] === 0xbb && raw[2] === 0xbf, kind: kind === 'footnotes' ? 'footnote' : kind === 'endnotes' ? 'endnote' : kind, ids: [rid], xml0: xml, ord: order[kind] });
    }
    this.parts.push(...[...got.values()].sort((a, b) => a.ord - b.ord || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)));
  }

  #build(full) {
    this.items = []; this.paras = []; this.undoStack = []; this.redoStack = []; this.dirty = false; this.nextId = 1; this.last = null; this.idIndex = null; this.cellInfo = null;
    // 최상위(깊이 0) 문단만 조각으로 둔다. 글상자 안 문단은 바깥 문단 조각 안에 들어 있다. 부품마다 앞에 표지({mark, part})를 둔다(본문은 표지 없이 처음).
    this.parts.forEach((part, k) => {
      const xml = part.xml0, index = this.px === null ? [] : indexParagraphs(xml, this.px);
      if (k > 0) this.items.push({ mark: true, part: k });
      let pos = 0;
      index.forEach((q) => {
        const pv = { depth: q.depth, all: q.all, xmlEditable: q.editable, why: q.why, block: -1, risky: false, orig: this.paras.length, part: k, xml: null, text: null, checked: false, id: this.nextId++ };
        if (q.depth === 0) {
          if (q.start > pos) this.items.push(xml.slice(pos, q.start));
          pv.xml = xml.slice(q.start, q.end); this.items.push(pv); pos = q.end;
        }
        this.paras.push(pv);
      });
      this.items.push(xml.slice(pos));
    });
    this.origCount = this.paras.length;
    this.attach(full);
  }
  /** 모든 부품의 문단 색인(부품 순서대로 이어서): [{start, end, depth, all, editable, why, part}] */
  #indexAll() {
    const out = [];
    if (this.px === null) return out;
    this.parts.forEach((_, k) => { for (const q of indexParagraphs(this.xml(k), this.px)) out.push({ ...q, part: k }); });
    return out;
  }

  /**
   * IR(조판의 입력)과 문단들을 짝짓는다(처음 열 때, 그리고 IR을 다시 읽었을 때). 문단 조각은 그대로 두고 block·ghost만 다시 정한다.
   * 지금 문서 XML 문단 열이 기준이므로 편집 뒤에도 쓸 수 있다. 부품마다 따로 짝짓고(본문 ↔ 구역 요소, 머리글·바닥글 ↔ 그 부품을 참조하는 구역의 IR 머리글, 각주·미주 ↔ IR 각주·미주 요소),
   * blocks는 본문 블록 뒤에 부품 블록을 이어 붙인 하나의 목록이다(pv.block은 그 안의 번호).
   */
  attach(full) {
    const index = this.#indexAll();
    if (index.length !== this.paras.length) throw new EditError('internal', `paragraph count ${index.length}/${this.paras.length}`);
    this.cellInfo = null;
    let blocks = null;
    const blockOf = new Map(), start = [], range = [];   // range[k] = [첫 블록, 끝 블록) (부품 k의 IR 블록), roots[k] = 짝지은 IR 요소 배열
    this.parts.forEach((_, k) => { start[k] = index.findIndex((q) => q.part === k); });
    const rootsOf = [];
    this.hfShared = new Map();   // 머리글·바닥글 부품 번호 → 그 부품을 쓰는 구역들의 IR 키 [{sec, key}] (거울이 같은 객체 하나를 고친다)
    if (full) {
      blocks = flattenIr(full);
      const docBlocks = blocks.length;
      const docIdx = index.filter((q) => q.part === 0);
      alignBlocks(blocks, docIdx).map.forEach((p, i) => { if (p >= 0) blockOf.set(p, i); });
      range[0] = [0, docBlocks];
      const refs = this.#sectRefs(full);
      for (let k = 1; k < this.parts.length; k++) {
        const roots = this.#irRoots(full, k, refs);
        if (!roots) continue;
        const pb = flattenElements(roots), off = blocks.length, pidx = index.filter((q) => q.part === k);
        blocks.push(...pb);
        range[k] = [off, blocks.length]; rootsOf[k] = roots;
        if (start[k] >= 0) alignBlocks(pb, pidx).map.forEach((p, i) => { if (p >= 0) blockOf.set(start[k] + p, off + i); });
      }
      this.docBlocks = docBlocks;
    }
    this.blocks = blocks;
    this.paras.forEach((pv, i) => { pv.block = blockOf.has(i) ? blockOf.get(i) : -1; pv.risky = false; pv.ghost = undefined; pv.ghostAnchor = undefined; pv.ghostCell = undefined; pv.ghostRoot = undefined; });
    this.hasIr = !!full;
    // 빈 문단은 IR에 글 블록이 없다. 글을 넣을 수 있게 하되, 바로 앞 글 문단(닻)이 IR과 확실히 짝지어져 있어야 한다(조판이 새 글 블록을 둘 자리를 알아야 한다).
    // 본문과 머리글·바닥글 부품에서(각주·미주의 빈 문단은 어느 각주에 넣을지 가리지 않아 두지 않는다). 닻이 없으면(부품 첫 문단) 부품의 IR 요소 배열 맨 앞에 둔다.
    if (full) {
      const inBox = this.#paragraphsInContainers();
      for (let k = 0; k < this.parts.length; k++) {
        const kind = this.parts[k].kind;
        if (!range[k] || (kind !== 'document' && kind !== 'header' && kind !== 'footer') || start[k] < 0) continue;
        const [B0, B1] = range[k];
        // 닻 문단의 IR 블록 바로 다음 블록이 다음 짝지어진 블록이어야 한다(사이에 짝 없는 블록 — 차트 글·그림·쪽 나누기 등 — 이 있으면 새 글 블록의 자리를 알 수 없다)
        const mappedBlocks = [...blockOf.values()].filter((b) => b >= B0 && b < B1).sort((x, y) => x - y);
        const nextMapped = (b) => { let lo = 0, hi = mappedBlocks.length; while (lo < hi) { const mid = (lo + hi) >> 1; if (mappedBlocks[mid] <= b) lo = mid + 1; else hi = mid; } return mappedBlocks[lo]; };
        const safeAfter = (b) => { const nb = nextMapped(b); return nb === undefined ? b === B1 - 1 : nb === b + 1; };
        let prev = -1;
        for (let i = start[k]; i < this.paras.length && this.paras[i].part === k; i++) {
          const pv = this.paras[i];
          if (pv.all) { prev = pv.block >= 0 ? i : -2; continue; }
          if (inBox.has(pv)) continue;
          if (pv.depth !== 0 || !pv.xmlEditable || pv.block >= 0 || prev === -2) continue;
          const ab = prev === -1 ? B0 - 1 : this.paras[prev].block;
          if (!safeAfter(ab) || !this.#ghostContextOk(pv)) continue;
          pv.ghost = true; pv.ghostAnchor = prev;
          if (prev === -1) pv.ghostRoot = k === 0 ? full.ir.sections?.[0]?.elements : rootsOf[k][0];
        }
      }
      this.#cellGhosts(inBox);
    }
  }

  /** 구역마다 머리글·바닥글 참조: [[{kind, type, id}]] (구역 순서). sectPrChange가 있으면 null(어느 것이 지금 값인지 가리지 않는다). */
  #sectRefs(full) {
    const xml = this.xml(0);
    if (/<(?:[\w.-]+:)?sectPrChange[\s>/]/.test(xml)) return null;
    const out = [];
    for (const m of xml.matchAll(/<(?:[\w.-]+:)?sectPr\b[^>]*?(?:\/>|>([\s\S]*?)<\/(?:[\w.-]+:)?sectPr>)/g)) {
      const refs = [];
      for (const r of (m[1] ?? '').matchAll(/<(?:[\w.-]+:)?(header|footer)Reference\b([^>]*?)\/?>/g)) {
        const type = /(?:^|\s)(?:[\w.-]+:)?type\s*=\s*"(\w+)"/.exec(r[2])?.[1] ?? 'default', id = /(?:^|\s)(?:[\w.-]+:)?id\s*=\s*"([^"]+)"/.exec(r[2])?.[1];
        if (id && HF_KEY[r[1]][type]) refs.push({ kind: r[1], type, id });
      }
      out.push(refs);
    }
    return out.length === (full.ir.sections?.length ?? 0) ? out : null;
  }
  /** 부품 k와 짝지을 IR 요소 배열들. 머리글·바닥글은 그 부품을 참조하는 구역들의 IR 객체가 모두 같을 때만(같은 객체 하나로 합친다). */
  #irRoots(full, k, refs) {
    const part = this.parts[k];
    if (part.kind === 'footnote' || part.kind === 'endnote') return noteEls(full, part.kind).map((n) => n.content ?? []);
    if (!refs) return null;
    const secs = full.ir.sections, use = [], empty = [];
    refs.forEach((rs, sec) => { for (const r of rs) if (r.kind === part.kind && part.ids.includes(r.id)) { const key = HF_KEY[r.kind][r.type], o = secs[sec]?.[key]; if (o) use.push({ sec, key, o }); else if (secs[sec]) empty.push({ sec, key, type: r.type }); } });
    if (!use.length) {
      // 글이 하나도 없는 머리글·바닥글은 IR에 없다(null). 기본(default) 머리글·바닥글이고 부품에 정말 글이 없을 때만 빈 IR 머리글을 만들어 글을 넣을 수 있게 한다
      if (!empty.length || empty.some((e) => e.type !== 'default') || this.paras.some((pv) => pv.part === k && pv.all)) return null;
      const o = { content: [] };
      for (const e of empty) secs[e.sec][e.key] = o;
      this.hfShared.set(k, empty.map(({ sec, key }) => ({ sec, key })));
      return [o.content];
    }
    if (empty.length) return null;   // 같은 부품인데 어느 구역에서는 비어 있다: 짝을 가리지 않는다
    const sig = JSON.stringify(use[0].o);
    if (use.some((u) => u.o !== use[0].o && JSON.stringify(u.o) !== sig)) return null;
    for (const u of use) secs[u.sec][u.key] = use[0].o;
    this.hfShared.set(k, use.map(({ sec, key }) => ({ sec, key })));
    return [(use[0].o.content ??= [])];
  }

  /**
   * 표 칸 정보(본문): 문단 조각마다 바깥 표부터의 칸 경로 [{tid, r, c}], 표마다 행별 칸 수, 칸마다 문단 수와 "위 칸과 합쳐짐(vMerge 이어짐)".
   * 빈 칸에 글을 넣기(4-2-5)와 Tab으로 다음 칸 가기에 쓴다. 편집하면 다시 센다.
   */
  #cells() {
    if (this.cellInfo) return this.cellInfo;
    const at = new Map(), tables = new Map(), cells = new Map(), stack = [];
    const re = /<(\/?)(?:[\w.-]+:)?(tbl|tr|tc|vMerge)(?=[\s>/])([^>]*?)(\/?)>/g;
    let tid = 0, cur = null;
    for (const it of this.items) {
      if (typeof it !== 'string') {
        if (it.mark) break;   // 본문만
        if (stack.length && cur) { at.set(it, stack.map((f) => ({ tid: f.tid, r: f.r, c: f.c }))); cur.paras++; }
        continue;
      }
      let m; re.lastIndex = 0;
      while ((m = re.exec(it))) {
        const [, close, name, attrs, self] = m;
        if (name === 'vMerge') { if (!close && cur && !/val\s*=\s*"restart"/.test(attrs)) cur.vmc = true; continue; }
        if (self) continue;
        if (name === 'tbl') { if (close) { stack.pop(); cur = stack.length ? cells.get(key(stack.at(-1))) ?? null : null; } else { const f = { tid: ++tid, r: -1, c: -1, rows: [] }; stack.push(f); tables.set(f.tid, f.rows); cur = null; } }
        else if (!stack.length) continue;
        else if (name === 'tr') { if (!close) { const f = stack.at(-1); f.r++; f.c = -1; f.rows.push(0); } }
        else if (name === 'tc') { const f = stack.at(-1); if (close) cur = null; else { f.c++; f.rows[f.r] = (f.rows[f.r] ?? 0) + 1; cur = { paras: 0, vmc: false }; cells.set(key(f), cur); } }
      }
    }
    function key(f) { return `${f.tid}:${f.r}:${f.c}`; }
    return (this.cellInfo = { at, tables, cells, key });
  }
  /** 빈 표 칸(IR에서 칸 내용이 비어 있다)의 빈 문단에 글을 넣을 수 있게 한다: 같은 표의 짝지어진 문단으로 IR 표를 찾고, XML·IR 표의 행·칸 수가 모두 같을 때만. */
  #cellGhosts(inBox) {
    const { at, tables, cells, key } = this.#cells();
    const irTable = new Map();   // tid → IR 표(같은 표 안 짝지어진 문단에서)
    for (const pv of this.paras) {
      if (pv.part !== 0) break;
      const fr = at.get(pv);
      if (!fr || pv.block < 0) continue;
      const path = this.blocks[pv.block]?.cell;
      if (!path || path.length !== fr.length) continue;
      fr.forEach((f, i) => { if (path[i].r === f.r && path[i].c === f.c && !irTable.has(f.tid)) irTable.set(f.tid, path[i].table); });
    }
    for (const pv of this.paras) {
      if (pv.part !== 0) break;
      if (pv.all || pv.block >= 0 || pv.depth !== 0 || !pv.xmlEditable || inBox.has(pv)) continue;   // 앞 칸 문단을 닻으로 삼은 빈 문단 표시(pv.ghost)는 칸 경계 때문에 쓰지 못하므로 덮어쓴다
      const fr = at.get(pv), f = fr?.at(-1);
      if (!f) continue;
      const cell = cells.get(key(f)), T = irTable.get(f.tid), rows = tables.get(f.tid);
      if (!cell || cell.paras !== 1 || cell.vmc || !T || !rows) continue;
      if ((T.rows?.length ?? 0) !== rows.length || rows.some((n, r) => (T.rows[r].cells?.length ?? 0) !== n)) continue;
      const c = T.rows[f.r]?.cells?.[f.c];
      // IR 칸이 비었거나(문단 없음) 빈 문단 하나뿐(문단 속성이 있으면 office_oxide가 빈 문단을 남긴다)
      const cc = c?.content ?? [];
      if (!c || !(cc.length === 0 || (cc.length === 1 && cc[0].type === 'paragraph' && !(cc[0].content ?? []).length))) continue;
      pv.ghost = true; pv.ghostCell = c; pv.ghostAnchor = undefined;
    }
  }

  /** 대체 콘텐츠·내용 컨트롤·글상자·변경 추적 같은 묶음 안에 든 최상위 문단 집합(IR이 이 안의 빈 문단·새 글을 다르게 다룬다). */
  #paragraphsInContainers() {
    const out = new Set(), depth = {};
    const re = /<(\/?)(?:[\w.-]+:)?(AlternateContent|Choice|Fallback|sdtContent|txbxContent|ins|del|moveFrom|moveTo|customXml|smartTag|fldSimple|hyperlink)(?=[\s>\/])[^>]*?(\/?)>/g;
    for (const it of this.items) {
      if (it.mark) { for (const k of Object.keys(depth)) depth[k] = 0; continue; }
      if (typeof it !== 'string') { if (Object.values(depth).some((n) => n > 0)) out.add(it); continue; }
      let m; re.lastIndex = 0;
      while ((m = re.exec(it))) { if (m[3]) continue; depth[m[2]] = (depth[m[2]] ?? 0) + (m[1] ? -1 : 1); }
    }
    return out;
  }
  /** 빈 문단 앞뒤의 태그: IR이 표와 표 사이 문단·합쳐진 칸 안 문단 같은 자리의 글을 다르게 다루는 경우를 피한다(코퍼스 시험에서 확인한 것). */
  #ghostContextOk(pv) {
    const i = this.items.indexOf(pv), before = typeof this.items[i - 1] === 'string' ? this.items[i - 1] : '', after = typeof this.items[i + 1] === 'string' ? this.items[i + 1] : '';
    const px = this.px === '' ? '' : `${this.px}:`;
    if (new RegExp(`</${px}tbl>\\s*$`).test(before) || new RegExp(`^\\s*<${px}tbl[\\s>]`).test(after)) return false;   // 표 바로 앞뒤
    const tc = before.lastIndexOf(`<${px}tc>`), tcA = before.lastIndexOf(`<${px}tc `);
    const cell = before.slice(Math.max(tc, tcA, 0));
    if (new RegExp(`<${px}vMerge(?![^>]*val="restart")`).test(cell)) return false;   // 위 칸과 합쳐진 칸
    return true;
  }

  get paragraphCount() { return this.paras.length; }
  /** 문단이 든 부품 번호(0 본문)와 종류('document' | 'header' | 'footer' | 'footnote' | 'endnote') */
  partOf(p) { return this.paras[p]?.part ?? -1; }
  partKind(p) { return this.parts[this.paras[p]?.part]?.kind ?? null; }
  /** 문단이 든 표 칸(가장 안쪽): { tid, r, c, key } 또는 null(표 밖·본문 밖) */
  cellOf(p) { const pv = this.paras[p]; if (!pv || pv.part !== 0) return null; const { at, key } = this.#cells(), f = at.get(pv)?.at(-1); return f ? { ...f, key: key(f), depth: at.get(pv).length } : null; }
  /** 문단 id → 문단 번호(지금). 조판이 문단을 id로 가리킨다(번호는 나누기·합치기로 바뀐다). */
  indexOfId(id) {
    if (!this.idIndex) { this.idIndex = new Map(); this.paras.forEach((pv, i) => this.idIndex.set(pv.id, i)); }
    return this.idIndex.get(id) ?? -1;
  }

  /** 편집 가능 여부와 이유 */
  lock(p) {
    const pv = this.paras[p];
    if (!pv) return '문단이 없다';
    if (this.docLock) return this.docLock;
    if (pv.depth > 0) return '글상자 안 문단';
    if (!pv.xmlEditable) return `편집할 수 없는 요소(${pv.why})가 있다`;
    if (this.hasIr && pv.block < 0 && !pv.ghost) return 'IR과 짝이 맞지 않는다';
    if (this.hasIr && pv.risky) return 'IR과 짝이 확실하지 않다';
    if (!pv.checked) { pv.text = paraText(pv.xml, this.px); pv.checked = true; if (pv.text !== pv.all && pv.orig >= 0 && !pv.created) pv.mismatch = true; }
    if (pv.mismatch) return '문단 글이 IR과 다르다';
    return null;
  }
  canEdit(p) { return this.lock(p) === null; }
  text(p) { const pv = this.paras[p]; if (!pv) throw new EditError('range', `no paragraph ${p}`); if (pv.depth > 0 || !pv.xml || !pv.xmlEditable) return pv.all; if (pv.text === null) pv.text = paraText(pv.xml, this.px); return pv.text; }
  length(p) { return cpLen(this.text(p)); }
  /** 보이는 IR 블록 번호(-1이면 없음). 조판이 이 번호로 문단을 가리킨다. */
  blockOf(p) { return this.paras[p]?.block ?? -1; }

  #samePart(a, b) { if (this.paras[a]?.part !== this.paras[b]?.part) throw new EditError('not_sibling', '본문과 머리글·바닥글·각주에 걸친 범위는 바꿀 수 없다'); }
  #need(p) { const why = this.lock(p); if (why) throw new EditError('locked', `문단 ${p}은 편집할 수 없다: ${why}`); }
  #mk(xml, from, extra = {}) {
    const text = paraText(xml, this.px);
    const idx = indexParagraphs(xml, this.px);
    if (idx.length !== 1 || !idx[0].editable) throw new EditError('internal', `result not plain: ${idx[0]?.why}`);
    return { depth: 0, all: text, xmlEditable: true, why: '', block: from.block, risky: false, orig: from.orig, ghost: from.ghost, ghostAnchor: from.ghostAnchor, ghostRoot: from.ghostRoot, ghostCell: from.ghostCell, part: from.part, created: true, xml, text, checked: true, id: from.id, ...extra };
  }
  /** paras·items를 [p, p+n)에서 added로 바꾼다(되돌리기 기록 포함). */
  #splice(p, n, added, hint, post, fmt) {
    const removed = this.paras.slice(p, p + n);
    this.#apply(p, removed, added, hint);
    if (fmt) this.last.fmt = fmt;   // 서식 편집: IR 거울이 같은 서식을 입히려고 본다
    // hint: 편집 전 캐럿(되돌리면 여기로), post: 편집 뒤 캐럿(다시 하면 여기로)
    this.undoStack.push({ p, removed, added, hint, post, bundle: this.curBundle, fmt }); this.redoStack.length = 0;
    this.dirty = true;
  }
  #apply(p, removed, added, hint) {
    this.last = { p, removed, added, hint }; this.idIndex = null; this.cellInfo = null;
    const first = this.items.indexOf(removed[0]), last = this.items.indexOf(removed[removed.length - 1]);
    if (first < 0 || last < first) throw new EditError('internal', 'items out of sync');
    this.items.splice(first, last - first + 1, ...added);
    this.paras.splice(p, removed.length, ...added);
  }
  /** a, b(p 번호)가 같은 부모 안에서 바로 이어진 문단인가(사이에 태그가 없다) */
  #siblings(p) {
    const a = this.paras[p], b = this.paras[p + 1];
    if (!a || !b) return false;
    const i = this.items.indexOf(a);
    const n = this.items[i + 1];
    if (n === b) return true;
    return typeof n === 'string' && WS.test(n) && this.items[i + 2] === b;
  }

  insertText(p, o, str) {
    this.#need(p);
    const len = this.length(p);
    if (o < 0 || o > len) throw new EditError('range', `offset ${o} > ${len}`);
    if (!str) return { p, o };
    const old = this.paras[p], expect = cpSlice(old.text, 0, o) + str + cpSlice(old.text, o);
    const xml = pInsert(old.xml, this.px, o, str), pv = this.#mk(xml, old);
    if (pv.text !== expect) throw new EditError('internal', 'insert result differs');
    this.#splice(p, 1, [pv], { p, o }, { p, o: o + cpLen(str) });
    return { p, o: o + cpLen(str) };
  }

  /** 범위 지우기(문단을 가로질러도 된다: 사이 문단은 지워지고 앞뒤가 합쳐진다). */
  deleteRange(a, b) {
    if (a.p > b.p || (a.p === b.p && a.o > b.o)) [a, b] = [b, a];
    for (let p = a.p; p <= b.p; p++) this.#need(p);
    for (let p = a.p; p < b.p; p++) if (!this.#siblings(p)) throw new EditError('not_sibling', '표 칸이나 다른 구역에 걸친 범위는 지울 수 없다');
    const la = this.length(a.p), lb = this.length(b.p);
    if (a.o < 0 || a.o > la || b.o < 0 || b.o > lb) throw new EditError('range', 'range outside paragraph');
    if (a.p === b.p) {
      if (a.o === b.o) return { p: a.p, o: a.o };
      const old = this.paras[a.p], expect = cpSlice(old.text, 0, a.o) + cpSlice(old.text, b.o);
      const pv = this.#mk(pDelete(old.xml, this.px, a.o, b.o), old);
      if (pv.text !== expect) throw new EditError('internal', 'delete result differs');
      this.#splice(a.p, 1, [pv], { p: a.p, o: a.o }, { p: a.p, o: a.o });
      return { p: a.p, o: a.o };
    }
    const A = this.paras[a.p], B = this.paras[b.p];
    const expect = cpSlice(A.text, 0, a.o) + cpSlice(B.text, b.o);
    const ax = a.o < la ? pDelete(A.xml, this.px, a.o, la) : A.xml, bx = b.o > 0 ? pDelete(B.xml, this.px, 0, b.o) : B.xml;
    const pv = this.#mk(pMerge(ax, bx, this.px), A);
    if (pv.text !== expect) throw new EditError('internal', 'cross delete result differs');
    this.#splice(a.p, b.p - a.p + 1, [pv], { p: a.p, o: a.o }, { p: a.p, o: a.o });
    return { p: a.p, o: a.o };
  }

  /** 문단 나누기(Enter): 위치 이후가 새 문단이 된다. */
  splitParagraph(p, o) {
    this.#need(p);
    const len = this.length(p);
    if (o < 0 || o > len) throw new EditError('range', `offset ${o} > ${len}`);
    const old = this.paras[p];
    const [x1, x2] = pSplit(old.xml, this.px, o);
    const a = this.#mk(x1, old), b = this.#mk(x2, old, { id: this.nextId++ });
    if (a.text + b.text !== old.text || a.text !== cpSlice(old.text, 0, o)) throw new EditError('internal', 'split result differs');
    this.#splice(p, 1, [a, b], { p, o }, { p: p + 1, o: 0 });
    return { p: p + 1, o: 0 };
  }

  /** 문단의 처음에서 Backspace: p를 앞 문단에 합친다. */
  mergeBack(p) {
    if (p <= 0) throw new EditError('range', 'first paragraph');
    this.#need(p - 1); this.#need(p);
    if (!this.#siblings(p - 1)) throw new EditError('not_sibling', '표 칸이나 다른 구역에 걸친 문단은 합칠 수 없다');
    const A = this.paras[p - 1], B = this.paras[p], at = this.length(p - 1);
    const pv = this.#mk(pMerge(A.xml, B.xml, this.px), A);
    if (pv.text !== A.text + B.text) throw new EditError('internal', 'merge result differs');
    this.#splice(p - 1, 2, [pv], { p: p - 1, o: at }, { p: p - 1, o: at });
    return { p: p - 1, o: at };
  }

  /**
   * 글자 서식(굵게·크기·색 …): [a, b) 범위의 글에 props를 입힌다(문단을 가로질러도 된다. 문단마다 되돌리기 기록이 하나씩 생긴다 — 호출자가 curBundle로 묶는다).
   * 편집할 수 없는 문단이 범위에 있으면 아무것도 바꾸지 않고 던진다. 바뀐 문단 수를 돌려준다.
   */
  formatRange(a, b, props) {
    if (a.p > b.p || (a.p === b.p && a.o > b.o)) [a, b] = [b, a];
    this.#samePart(a.p, b.p);
    for (let p = a.p; p <= b.p; p++) this.#need(p);
    let n = 0;
    for (let p = a.p; p <= b.p; p++) {
      const from = p === a.p ? a.o : 0, to = p === b.p ? b.o : this.length(p);
      if (from < 0 || to > this.length(p)) throw new EditError('range', 'format range outside paragraph');
      if (to <= from) continue;
      const old = this.paras[p], pv = this.#mk(pFormat(old.xml, this.px, from, to, props), old);
      if (pv.text !== old.text) throw new EditError('internal', 'format changed text');
      this.#splice(p, 1, [pv], { p: a.p, o: a.o }, { p: b.p, o: b.o }, { kind: 'char', from, to, props });
      n++;
    }
    return n;
  }
  /** 문단 서식(정렬·들여쓰기·문단 간격·줄 간격): a.p ~ b.p 문단 전체에 입힌다. */
  formatParagraphs(a, b, props) {
    if (a.p > b.p) [a, b] = [b, a];
    this.#samePart(a.p, b.p);
    for (let p = a.p; p <= b.p; p++) this.#need(p);
    let n = 0;
    for (let p = a.p; p <= b.p; p++) {
      const old = this.paras[p], pv = this.#mk(pFormatPara(old.xml, this.px, props), old);
      if (pv.text !== old.text) throw new EditError('internal', 'para format changed text');
      this.#splice(p, 1, [pv], { p: a.p, o: a.o }, { p: b.p, o: b.o }, { kind: 'para', props });
      n++;
    }
    return n;
  }

  /** 되돌리기 기록의 마지막 k개를 한 항목으로 합친다(같은 문단 안의 글 바꾸기가 이어진 것만). 합쳤으면 true. */
  mergeTail(k) {
    const s = this.undoStack;
    if (k < 2 || s.length < k) return false;
    const rs = s.slice(-k);
    for (let i = 0; i < k; i++) {
      const r = rs[i];
      if (r.removed.length !== 1 || r.added.length !== 1 || r.p !== rs[0].p || r.bundle !== rs[0].bundle || (i > 0 && r.removed[0] !== rs[i - 1].added[0])) return false;
    }
    s.splice(-k, k, { p: rs[0].p, removed: rs[0].removed, added: rs[k - 1].added, hint: rs[0].hint, post: rs[k - 1].post, bundle: rs[0].bundle, fmt: rs.find((r) => r.fmt)?.fmt });   // 서식이 든 묶음은 표지를 남긴다(되돌릴 때 화면을 확실히 맞추려고)
    return true;
  }
  undo() { const r = this.undoStack.pop(); if (!r) return null; this.#apply(r.p, r.added, r.removed, r.hint); this.redoStack.push(r); this.dirty = true; return r.hint; }
  redo() { const r = this.redoStack.pop(); if (!r) return null; this.#apply(r.p, r.removed, r.added, r.hint); this.undoStack.push(r); this.dirty = true; return r.post ?? r.hint; }

  /** 지금의 부품 XML 전체(k = 0 document.xml, 그 밖은 parts[k]) */
  xml(k = 0) {
    let i = 0;
    if (k > 0) { i = this.items.findIndex((x) => x.mark && x.part === k) + 1; if (i <= 0) throw new EditError('range', `no part ${k}`); }
    let out = '';
    for (; i < this.items.length; i++) { const x = this.items[i]; if (x.mark) break; out += typeof x === 'string' ? x : x.xml; }
    return out;
  }

  /** 저장: 바뀐 부품(document.xml과 글이 바뀐 머리글·바닥글·각주 부품)만 새로 압축하고 나머지는 원본 바이트 그대로. */
  async save() {
    const enc = (part, xml) => { const body = te.encode(xml); return part.bom ? new Uint8Array([0xef, 0xbb, 0xbf, ...body]) : body; };
    const out = new Map([[this.docName, enc(this.parts[0], this.xml(0))]]);
    for (let k = 1; k < this.parts.length; k++) { const x = this.xml(k); if (x !== this.parts[k].xml0) out.set(this.parts[k].name, enc(this.parts[k], x)); }
    return rewriteZip(this.bytes, out);
  }

  /** 비어 있지 않은 문단(IR에 글 블록이 있어야 하는 것)을 기준으로 센다. */
  stats() {
    let editable = 0, mapped = 0, locked = {}, nonEmpty = 0, nonEmptyMapped = 0, nonEmptyEditable = 0;
    for (let p = 0; p < this.paras.length; p++) {
      const pv = this.paras[p], why = this.lock(p), ne = !!pv.all;
      if (!why) editable++; else locked[why] = (locked[why] ?? 0) + 1;
      if (pv.block >= 0) mapped++;
      if (ne) { nonEmpty++; if (pv.block >= 0) nonEmptyMapped++; if (!why) nonEmptyEditable++; }
    }
    return { paragraphs: this.paras.length, editable, mapped, locked, docLock: this.docLock, nonEmpty, nonEmptyMapped, nonEmptyEditable };
  }
}
