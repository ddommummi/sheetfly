// DOCX 엔진 Worker: office_oxide(fmt-docx 어댑터, WASM)로 문서를 IR로 읽고, 우리 조판 엔진(docx/)으로 쪽을 나눈다.
// 메시지 계약은 worker.js(HWP)와 같다: init / open / render / search / close / warmup.
import init, { SheetflyDoc } from './wasm/fmt_docx.js';
import { layoutDocument, pageToSvg, createCanvasMeasurer, parseRtf, parsePptx, adaptSheets, adaptSlides } from './docx/index.js';

let pages = null;
let measure = null;
let docBytes = null;   // 편집할 수 있는 DOCX·XLSX의 원본 바이트(편집을 시작할 때 편집 세션이 이것으로 문서 XML을 읽는다). 그 밖의 형식은 null.
let docKind = null;    // 'docx' | 'xlsx' | 'pptx'(직접 읽기에 성공한 PPTX)
let edit = null;       // 편집 상태 { session, readIr, count } — 편집 계층(docx-edit.js)이 만든다
let editMod = null;    // 편집 계층(지연 로딩)
let xlsxMod = null;    // XLSX 편집 계층(xlsx-edit.js, 지연 로딩)
let pptxMod = null;    // PPTX 편집 계층(pptx-edit.js, 지연 로딩)
/** 지금 보여 줄 쪽 목록: 편집을 시작했으면 편집 세션의 조판(편집으로 바뀐다), 아니면 열 때의 조판. */
const curPages = () => (edit && docKind === 'docx' ? edit.session.pages : pages);
let searchToken = 0;
const enc = new TextEncoder();

function classify(e) {
  const message = String(e && e.message ? e.message : e);
  if (e instanceof WebAssembly.RuntimeError || /unreachable|out of bounds|call stack|memory access/i.test(message)) {
    return { code: 'worker_crashed', message, fatal: true };
  }
  if (/encrypt|password|암호/i.test(message)) return { code: 'docx_encrypted', message };
  return { code: 'corrupt', message };
}

const isOle = (b) => b.length >= 4 && b[0] === 0xd0 && b[1] === 0xcf && b[2] === 0x11 && b[3] === 0xe0;
const isRtf = (b) => b.length >= 5 && b[0] === 0x7b && b[1] === 0x5c && b[2] === 0x72 && b[3] === 0x74 && b[4] === 0x66;

const OLE_KINDS = new Set(['doc', 'xls', 'ppt']);          // OLE로 저장되는 구형 형식
const ENGINE_KINDS = new Set(['docx', 'doc', 'xlsx', 'xls', 'pptx', 'ppt']);

async function readIr(bytes, kind) {
  if (isRtf(bytes)) { try { return { ir: parseRtf(bytes).ir }; } catch (e) { throw classify(e); } }
  // OLE(CFB)는 구형 Office(.doc/.xls/.ppt)거나, 암호화된 OOXML이 담기는 껍데기다. OOXML로 온 OLE는 암호화로 본다. 복호는 지원하지 않는다.
  if (isOle(bytes) && !OLE_KINDS.has(kind)) throw { code: 'docx_encrypted', message: 'OLE container' };
  const fmt = ENGINE_KINDS.has(kind) ? kind : 'docx';
  // PPTX는 슬라이드·레이아웃·마스터를 직접 읽는다(office_oxide IR은 제목 위치·세로 정렬·상속 글꼴 크기를 주지 못한다). 실패하면 엔진 IR로 물러난다.
  if (fmt === 'pptx' || (fmt === 'ppt' && !isOle(bytes))) {
    try { const r = await parsePptx(bytes); return { ir: r.ir, kind: 'pptx-own', warnings: r.warnings }; } catch { /* 엔진으로 */ }
  }
  const engineFmt = OLE_KINDS.has(fmt) && !isOle(bytes) ? { doc: 'docx', xls: 'xlsx', ppt: 'pptx' }[fmt] : fmt;   // 이름만 구형인 OOXML
  try {
    const doc = new SheetflyDoc(bytes, engineFmt);
    try { return { ...JSON.parse(doc.toJson()), kind: engineFmt }; } finally { doc.free(); }
  } catch (e) { throw classify(e); }
}

async function openDocument({ buffer, kind }) {
  const bytes = new Uint8Array(buffer);
  const full = await readIr(bytes, kind);
  edit = null; docKind = full.kind === 'docx' || full.kind === 'xlsx' ? full.kind : full.kind === 'pptx-own' ? 'pptx' : null; docBytes = docKind ? bytes : null;
  const r = layoutFull(full);
  r.meta.sheetEdit = docKind === 'xlsx';   // 메인이 XLSX 편집 단추를 보일지 정한다(이름만 .xls인 OOXML도 된다)
  // PPTX 슬라이드 편집(4-5): 직접 읽기에 성공했고 슬라이드 하나가 쪽 하나로 나온 문서만(편집은 슬라이드 번호 = 쪽 번호로 다시 그린다)
  r.meta.slideEdit = docKind === 'pptx' && r.pageCount === full.ir.sections.length;
  if (docKind === 'pptx' && !r.meta.slideEdit) { docKind = null; docBytes = null; }
  return r;
}

/** 읽은 IR을 쪽으로 나눈다(열기, XLSX 편집 뒤 다시 그리기). */
function layoutFull(full) {
  try {
    if (!measure) measure = createCanvasMeasurer();
    const adaptWarnings = [];
    let ir = full.ir;
    if (full.kind === 'xlsx' || full.kind === 'xls') ir = adaptSheets(ir, (m) => adaptWarnings.push(m));
    else if (full.kind === 'pptx' || full.kind === 'ppt') ir = adaptSlides(ir);
    const res = layoutDocument(ir, measure, { headingRuns: full.heading_runs });
    res.warnings.push(...adaptWarnings, ...(full.warnings ?? []));
    if (!res.pages.length) throw { code: 'no_pages', message: 'no pages' };
    pages = res.pages;
    const sizes = new Float32Array(pages.length * 2);
    pages.forEach((p, i) => { sizes[i * 2] = p.width; sizes[i * 2 + 1] = p.height; });
    return { pageCount: pages.length, sizes, meta: { engine: 'docx', warnings: res.warnings, truncated: res.truncated } };
  } catch (e) {
    if (e && e.code) throw e;
    throw { code: 'corrupt', message: String(e && e.message || e) };
  }
}

function renderPage({ page }) {
  const pg = curPages()?.[page];
  if (!pg) throw { code: 'render_failed', message: 'no page' };
  return { svg: enc.encode(pageToSvg(pg, measure)).buffer };
}

// ── 검색 ──────────────────────────────────────────────────────────────
// 쪽의 글자 조각(t)을 줄(같은 baseline) 단위로 이어 붙여 찾는다. 줄 바꿈·표 칸을 넘는 일치는 찾지 못한다(HWP 검색과 같은 한계).
const MAX_HITS = 5000;

function pageLines(page) {
  const items = page.items.filter((i) => i.k === 't').sort((a, b) => (Math.abs(a.y - b.y) < 1 ? a.x - b.x : a.y - b.y));
  const lines = [];
  let cur = null;
  for (const it of items) {
    if (!cur || Math.abs(it.y - cur.y) >= 1) { cur = { y: it.y, items: [] }; lines.push(cur); }
    cur.items.push(it);
  }
  return lines;
}

function pageHits(page, qChars, caseSensitive, budget) {
  const hits = [];
  const norm = (c) => (caseSensitive ? c : c.toLowerCase());
  for (const line of pageLines(page)) {
    const chars = []; // { c, it, idx } (it=null이면 구분용 공백)
    let prev = null;
    for (const it of line.items) {
      if (prev && it.x - (prev.x + prev.w) > 2) chars.push({ c: ' ', it: null, idx: 0 });
      let idx = 0;
      for (const ch of it.s) { chars.push({ c: norm(ch), it, idx: idx++ }); }
      prev = it;
    }
    outer: for (let i = 0; i + qChars.length <= chars.length; i++) {
      for (let k = 0; k < qChars.length; k++) if (chars[i + k].c !== qChars[k]) continue outer;
      const rects = [];
      let k = 0;
      while (k < qChars.length) {
        const a = chars[i + k];
        if (!a.it) { k++; continue; }
        let last = a, m = k + 1;
        while (m < qChars.length && chars[i + m].it === a.it) { last = chars[i + m]; m++; }
        const it = a.it;
        const cps = [...it.s];
        const before = cps.slice(0, a.idx).join('');
        const upto = cps.slice(0, last.idx + 1).join('');
        const x0 = it.x + measure.width(it.font, before) + (it.ls || 0) * a.idx;
        const x1 = it.x + measure.width(it.font, upto) + (it.ls || 0) * (last.idx + 1);
        rects.push([x0, it.top, Math.max(x1 - x0, 1), it.lh]);
        k = m;
      }
      if (rects.length) { hits.push({ rects }); if (hits.length >= budget) return hits; }
      i += qChars.length - 1;
    }
  }
  return hits;
}

const tick = () => new Promise((r) => setTimeout(r, 0));

async function search({ id, query, caseSensitive }) {
  const token = ++searchToken;
  if (!curPages()) throw { code: 'render_failed', message: 'no document' };
  const qChars = [...String(query || '')].map((c) => (caseSensitive ? c : c.toLowerCase()));
  const total = curPages().length;
  if (!qChars.length) return { done: true, total: 0, hits: 0, truncated: false };
  let found = 0;
  let batch = [];
  let lastPost = performance.now();
  for (let p = 0; p < total; p++) {
    if (token !== searchToken) return { cancelled: true };
    const pg = curPages()?.[p];
    if (!pg) break;   // 검색 중 편집으로 쪽이 줄었다
    const hits = pageHits(pg, qChars, caseSensitive, MAX_HITS - found);
    for (const h of hits) batch.push({ page: p, rects: h.rects });
    found += hits.length;
    const now = performance.now();
    if (batch.length && (now - lastPost > 60 || p === total - 1)) {
      self.postMessage({ type: 'progress', id, hits: batch, scanned: p + 1, total });
      batch = []; lastPost = now;
    } else if (now - lastPost > 60) {
      self.postMessage({ type: 'progress', id, hits: [], scanned: p + 1, total });
      lastPost = now;
    }
    if (found >= MAX_HITS) {
      if (batch.length) self.postMessage({ type: 'progress', id, hits: batch, scanned: p + 1, total });
      return { done: true, total, hits: found, truncated: true };
    }
    if (p % 8 === 7) await tick();
  }
  if (batch.length) self.postMessage({ type: 'progress', id, hits: batch, scanned: total, total });
  return { done: true, total, hits: found, truncated: false };
}

// ── 메시지 처리 ───────────────────────────────────────────────────────
let ready = null;

self.onmessage = async (e) => {
  const m = e.data;
  if (m.type === 'cancelSearch') { searchToken++; return; }
  const reply = (extra, transfer = []) => self.postMessage({ id: m.id, ok: true, ...extra }, transfer);
  const fail = (err) => self.postMessage({
    id: m.id, ok: false,
    error: { code: err.code || 'unknown', message: String(err.message || err), fatal: !!err.fatal },
  });
  try {
    if (m.type === 'init') { ready = init({ module_or_path: m.wasmUrl }); await ready; return reply({}); }
    await ready;
    if (m.type === 'warmup') return reply({ ms: 0 });
    if (m.type === 'open') { const r = await openDocument(m); return reply(r, [r.sizes.buffer]); }
    if (m.type === 'render') { const r = renderPage(m); return reply(r, [r.svg]); }
    if (m.type === 'search') return reply(await search(m));
    // 편집: 편집 계층(docx-edit.js)은 편집을 시작할 때만 받는다(지연 로딩, docs/phase4/design-docx.md 7절). 문서는 원본 바이트에서 다시 읽어 편집 세션이 따로 갖는다.
    if (m.type === 'xlsxRelayout') {
      // XLSX 격자 편집을 끝낼 때: 지금 편집 상태를 저장한 바이트로 쪽 화면을 다시 만든다(편집 세션·되돌리기는 그대로 둔다)
      if (docKind !== 'xlsx' || !edit) throw { code: 'render_failed', message: 'edit not ready' };
      const { bytes } = await xlsxMod.run(edit, { op: 'save' });
      const r = layoutFull(await readIr(bytes, 'xlsx'));
      return reply(r, [r.sizes.buffer]);
    }
    if (m.type === 'editInit' && docKind === 'pptx') {
      // PPTX: 슬라이드 위에서 바로 고친다(4-5). 고친 슬라이드만 다시 조판해 쪽 목록의 그 쪽을 갈아 끼운다.
      if (!edit) {
        pptxMod = pptxMod ?? await import(/* PPTX 편집 계층 URL은 메인이 알려 준다 */ m.url);
        if (!measure) measure = createCanvasMeasurer();
        edit = await pptxMod.openEdit({ bytes: docBytes, deps: { parsePptx, layoutDocument, measure, setPage: (k, pg) => { if (pages && k < pages.length) pages[k] = pg; } } });
      }
      return reply({ pptx: true, ...(await pptxMod.run(edit, { op: 'index' })) });
    }
    if (m.type === 'editInit' && docKind === 'xlsx') {
      // XLSX: 격자 편집(4-4). 쪽 화면은 편집하는 동안 쓰지 않으므로 그대로 둔다(끝나면 저장본으로 다시 연다).
      if (!edit) {
        xlsxMod = xlsxMod ?? await import(/* XLSX 편집 계층 URL은 메인이 알려 준다 */ m.url);
        edit = await xlsxMod.openEdit({ bytes: docBytes, calcWasmUrl: m.calcWasmUrl });
      }
      return reply({ xlsx: true, ...(await xlsxMod.run(edit, { op: 'sheets' })) });
    }
    if (m.type === 'editInit') {
      if (!docBytes) throw { code: 'edit_unsupported', message: 'not an editable document' };
      if (!edit) {
        editMod = editMod ?? await import(/* 편집 계층 URL은 메인이 알려 준다 */ m.url);
        const full = await readIr(docBytes, 'docx');
        edit = await editMod.openEdit({ bytes: docBytes, full, measure, layoutDocument, readIr: (b) => readIr(b, 'docx') });
        pages = null;   // 열 때의 조판은 더 쓰지 않는다
      }
      const sizes = edit.session.sizes();
      edit.count = edit.session.pageCount;
      return reply({ sizes, pageCount: edit.count }, [sizes.buffer]);
    }
    if (m.type === 'edit') {
      const mod = docKind === 'xlsx' ? xlsxMod : docKind === 'pptx' ? pptxMod : editMod;
      if (!edit || !mod) throw { code: 'render_failed', message: 'edit not ready' };
      const r = await mod.run(edit, m);
      const transfer = [];
      if (r.sizes) transfer.push(r.sizes.buffer);
      if (r.bytes) transfer.push(r.bytes.buffer);
      return reply(r, transfer);
    }
    if (m.type === 'close') { pages = null; edit = null; docBytes = null; docKind = null; return reply({}); }
    fail({ code: 'unknown', message: `unknown message ${m.type}` });
  } catch (err) {
    if (m.type === 'init') return fail({ code: 'worker_failed', message: String(err && err.message || err) });
    fail(err && err.code ? err : classify(err));
  }
};
