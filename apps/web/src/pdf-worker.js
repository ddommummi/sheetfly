// PDF 엔진 Worker(4-3-1, D-060): pdf.js로 문서를 열고, 쪽을 PNG로 그리고, 글 위치를 돌려준다.
// 메시지 계약은 worker.js(HWP)·docx-worker.js와 같다: init / warmup / open / render / search / cancelSearch / close.
// 더한 것: render가 SVG 대신 PNG Blob을 주고(png), text가 글 선택 층을 위한 글 조각을 준다.
//
// pdf.js는 이 Worker 안에서 바로 돌린다. pdf.worker를 먼저 불러 두면 pdf.js가 자기 Worker를 또 띄우지 않고
// 같은 스레드에서 파싱한다("fake worker"). 화면 쪽 그리기도 OffscreenCanvas로 여기서 한다.
// 기본 빌드가 아니라 legacy 빌드를 쓴다: 기본 빌드는 아직 일부 브라우저에만 있는 기능(Map.getOrInsertComputed 등)을 그대로 쓴다.
import 'pdfjs-dist/legacy/build/pdf.worker.mjs';
import { getDocument, PasswordResponses, AnnotationMode } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { textItems, findInItems } from './pdf/text.js';
import { createEdits } from './pdf/edit.js';
import { fingerprint, verify, assemblyLocked, hasSignature, openSource } from './pdf/organize.js';

const PX = 96 / 72;              // PDF 단위(pt) → 쪽 px(96dpi). 다른 형식과 같은 단위로 쪽 크기를 준다
const MAX_PIXELS = 16_777_216;   // 쪽 그림 한 장의 최대 화소 수(4096²). 이보다 크면 배율을 낮춘다
const RENDER_TIMEOUT_MS = 20_000;
const MAX_HITS = 5000;

let base = '';        // CMap·표준 글꼴·디코더 WASM이 있는 우리 사이트 폴더(끝에 /)
let task = null;      // pdf.js 열기 작업(문서를 닫을 때 destroy)
let doc = null;
let sizes = null;     // Float32Array [w0, h0, w1, h1, …] (쪽 px)
const texts = new Map();   // 쪽 → 글 조각
let searchToken = 0;
let password = '';     // 저장본을 다시 열어 확인할 때 쓴다(이 Worker 밖으로 나가지 않는다)
let edits = null;     // 주석·폼 편집 상태(4-3-2). editInit에서 만든다
// 쪽 정리(4-3-3): PDFium 모듈·WASM 주소(editInit에서 받는다), 넣을 다른 PDF, 되돌리기용 사본
let pagesUrl = '', pagesWasm = '';
let pdfium = null;    // Promise<{ mod, P }> — 처음 적용할 때만 불러온다
const sources = new Map();   // 원본 번호(1부터) → { bytes, password, task, doc, name }
let srcSeq = 0;
const history = new Map();   // 쪽 정리 번호 → { before, after } (바이트). 최근 HISTORY_MAX개만 둔다
let histSeq = 0;
const HISTORY_MAX = 10;
const SOURCE_MAX = 20;

// pdf.js가 화면 밖 캔버스를 만들 때 쓰는 공장. 기본(DOM) 공장은 Worker에 없는 document를 쓴다.
class OffscreenFactory {
  constructor() { /* enableHWA 등은 쓰지 않는다 */ }
  create(width, height) {
    if (width <= 0 || height <= 0) throw new Error('Invalid canvas size');
    const canvas = new OffscreenCanvas(width, height);
    return { canvas, context: canvas.getContext('2d', { willReadFrequently: true }) };
  }
  reset(entry, width, height) {
    if (!entry.canvas) throw new Error('Canvas is not specified');
    if (width <= 0 || height <= 0) throw new Error('Invalid canvas size');
    entry.canvas.width = width; entry.canvas.height = height;
  }
  destroy(entry) {
    if (!entry.canvas) throw new Error('Canvas is not specified');
    try { entry.canvas.width = entry.canvas.height = 0; } catch { /* 이미 놓인 캔버스 */ }
    entry.canvas = null; entry.context = null;
  }
  getNoAlphaContext(canvas) { return canvas.getContext('2d', { alpha: false, willReadFrequently: true }); }
}

// SVG 필터(전달 함수·광도 마스크 등)는 DOM이 있어야 만든다. Worker에서는 "필터 없음"으로 그린다(드문 효과만 달라진다).
class NoFilterFactory {
  constructor() {}
  addFilter() { return 'none'; }
  addHCMFilter() { return 'none'; }
  addAlphaFilter() { return 'none'; }
  addLuminosityFilter() { return 'none'; }
  addKnockoutFilter() { return 'none'; }
  addHighlightHCMFilter() { return 'none'; }
  addSelectionHCMFilter() { return 'none'; }
  addSelectionFilter() { return 'none'; }
  createSelectionStyle() { return null; }
  destroy() {}
}

function classify(e) {
  const message = String(e && e.message ? e.message : e);
  if (e && e.name === 'PasswordException') {
    return { code: e.code === PasswordResponses.INCORRECT_PASSWORD ? 'wrong_password' : 'password_required', message };
  }
  if (e instanceof WebAssembly.RuntimeError || /out of memory|call stack|memory access/i.test(message)) {
    return { code: 'worker_crashed', message, fatal: true };
  }
  return { code: 'corrupt', message };
}

async function closeDocument() {
  searchToken++;
  texts.clear();
  sizes = null;
  edits = null; password = '';
  const t = task;
  task = null; doc = null;
  if (t) { try { await t.destroy(); } catch { /* 이미 닫힘 */ } }
}

function docOptions() {
  const fonts = self.fonts;   // Worker의 FontFaceSet(있으면 문서 글꼴을 브라우저 글꼴로 올려 그린다)
  return {
    cMapUrl: `${base}cmaps/`, cMapPacked: true,
    standardFontDataUrl: `${base}standard_fonts/`,
    wasmUrl: `${base}wasm/`,
    iccUrl: `${base}iccs/`,
    useWorkerFetch: true,                 // 위 자료는 pdf.js가 이 Worker에서 바로 받는다(우리 사이트만, CSP connect-src 'self')
    enableXfa: false,                     // XFA 양식은 그리지 않는다(정적 내용만)
    disableWorkerRendering: true,         // pdf.js가 그리기용 Worker를 또 띄우지 않게
    ownerDocument: fonts ? { fonts } : undefined,
    disableFontFace: !fonts,              // FontFaceSet이 없으면 글자를 윤곽선으로 그린다
    useSystemFonts: !!fonts,
    CanvasFactory: OffscreenFactory,
    FilterFactory: NoFilterFactory,
    isOffscreenCanvasSupported: true,
    stopAtErrors: false,                  // 손상된 부분은 건너뛰고 나머지를 그린다
    verbosity: 0,
  };
}

async function openDocument({ buffer, password: password_ }) {
  await closeDocument();
  const t = getDocument({ ...docOptions(), data: new Uint8Array(buffer), password: password_ || undefined });
  task = t;
  let d;
  try { d = await t.promise; } catch (e) { if (task === t) task = null; try { await t.destroy(); } catch { /* ignore */ } throw classify(e); }
  if (task !== t) throw { code: 'cancelled', message: 'superseded' };
  const n = d.numPages;
  if (!n) { await closeDocument(); throw { code: 'no_pages', message: 'no pages' }; }
  const s = new Float32Array(n * 2);
  // 쪽 크기는 쪽 사전만 읽으면 된다(그리지 않는다). 한꺼번에 묻되 한 쪽이 깨져도 문서는 연다
  const CHUNK = 64;
  let fallback = null;
  for (let i = 0; i < n; i += CHUNK) {
    const part = await Promise.all(Array.from({ length: Math.min(CHUNK, n - i) }, (_, k) => d.getPage(i + k + 1).then(
      (p) => { const v = p.getViewport({ scale: PX }); return [v.width, v.height]; },
      () => null,
    )));
    part.forEach((wh, k) => {
      if (wh) { fallback ??= wh; s[(i + k) * 2] = wh[0]; s[(i + k) * 2 + 1] = wh[1]; }
    });
  }
  if (!fallback) { await closeDocument(); throw { code: 'corrupt', message: 'no readable page' }; }
  for (let i = 0; i < n; i++) if (!s[i * 2]) { s[i * 2] = fallback[0]; s[i * 2 + 1] = fallback[1]; }
  doc = d; sizes = s; password = password_ || '';
  return { pageCount: n, sizes: s.slice(), meta: { encrypted: !!password_ } };
}

// 우리가 던진 오류({ code: 'render_failed', … } 같은 평범한 객체)인지. 캔버스·DOM 예외(DOMException)도 code(숫자)가 있어
// 그대로 넘기면 약속하지 않은 오류 코드가 된다(공개 시험 PDF type3_glyph_error.pdf: 음수 반지름 createRadialGradient).
const isOurs = (e) => !!e && typeof e.code === 'string' && !(e instanceof Error);

const withTimeout = (p, ms, onTimeout) => new Promise((resolve, reject) => {
  const t = setTimeout(() => { onTimeout?.(); reject({ code: 'render_failed', message: 'render timeout' }); }, ms);
  p.then((v) => { clearTimeout(t); resolve(v); }, (e) => { clearTimeout(t); reject(e); });
});

/** 쪽 하나를 그린다. scale: 쪽 px에 대한 배율(화면 배율 × 기기 화소비, 인쇄는 150/96). */
async function renderPage({ page, scale }) {
  if (!doc) throw { code: 'render_failed', message: 'no document' };
  return renderOf(doc, page, scale, () => doc);
}

/** d 문서의 쪽을 그린다. current(): 다 그린 뒤에도 같은 문서가 열려 있는지 볼 때 쓴다. */
async function renderOf(d, page, scale, current) {
  const p = await d.getPage(page + 1).catch((e) => { throw { code: 'render_failed', message: String(e?.message || e) }; });
  let k = Number.isFinite(scale) && scale > 0 ? scale : 1;
  const v0 = p.getViewport({ scale: PX });
  const area = v0.width * v0.height * k * k;
  if (area > MAX_PIXELS) k *= Math.sqrt(MAX_PIXELS / area);
  const vp = p.getViewport({ scale: PX * k });
  const w = Math.max(1, Math.ceil(vp.width)), h = Math.max(1, Math.ceil(vp.height));
  const canvas = new OffscreenCanvas(w, h);
  const ctx = canvas.getContext('2d', { alpha: false });
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, w, h);
  // 주석 모양(도장·밑줄 등)도 그린다. 양식 입력·스크립트는 없다.
  // 편집한 것이 있으면(4-3-2) 새 주석과 폼 값을 그림에 넣는다(ENABLE_STORAGE). 없으면 4-3-1과 똑같이 그린다
  const annotationMode = d.annotationStorage.size ? AnnotationMode.ENABLE_STORAGE : AnnotationMode.ENABLE;
  const job = p.render({ canvasContext: ctx, canvas, viewport: vp, intent: 'display', annotationMode });
  try {
    await withTimeout(job.promise, RENDER_TIMEOUT_MS, () => job.cancel());
  } catch (e) {
    if (isOurs(e)) throw e;
    if (e?.name === 'RenderingCancelledException') throw { code: 'cancelled', message: 'cancelled' };
    throw { code: 'render_failed', message: String(e?.message || e) };
  }
  if (d !== current()) throw { code: 'cancelled', message: 'document closed' };
  const png = await canvas.convertToBlob({ type: 'image/png' });
  canvas.width = canvas.height = 0;
  p.cleanup();
  return { png, scale: k };
}

async function pageText(i) {
  const hit = texts.get(i);
  if (hit) return hit;
  const p = await doc.getPage(i + 1);
  const vp = p.getViewport({ scale: PX });
  const tc = await p.getTextContent();
  const items = textItems(tc, vp);
  texts.set(i, items);
  return items;
}

const tick = () => new Promise((r) => setTimeout(r, 0));

async function search({ id, query, caseSensitive }) {
  const token = ++searchToken;
  if (!doc) throw { code: 'render_failed', message: 'no document' };
  const total = doc.numPages;
  if (!String(query || '')) return { done: true, total: 0, hits: 0, truncated: false };
  let found = 0, batch = [], lastPost = performance.now();
  for (let p = 0; p < total; p++) {
    if (token !== searchToken) return { cancelled: true };
    let items = [];
    try { items = await pageText(p); } catch { /* 글을 못 읽는 쪽은 건너뛴다 */ }
    if (token !== searchToken) return { cancelled: true };
    const hits = findInItems(items, query, caseSensitive, MAX_HITS - found);
    for (const h of hits) batch.push({ page: p, rects: h.rects });
    found += hits.length;
    const now = performance.now();
    if (now - lastPost > 60 || p === total - 1) {
      self.postMessage({ type: 'progress', id, hits: batch, scanned: p + 1, total });
      batch = []; lastPost = now;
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

// ── 쪽 정리(4-3-3) ────────────────────────────────────────────────────
// 화면은 쪽 계획([{ src, page, rot }])만 보낸다. src 0 = 지금 연 문서, 1 이상 = addSource로 넣은 다른 PDF.
// 적용하면 PDFium으로 새 PDF를 만들고(src/pdf/pages.js, 지연 로딩), pdf.js로 쪽마다 확인한 뒤에만 그 문서로 바꿔 연다.
const HISTORY_BYTES = 400 * 1024 * 1024;   // 되돌리기용 사본 전체 크기 한도

function dropPages() {
  for (const s of sources.values()) s.task.destroy().catch(() => {});
  sources.clear();
  history.clear();
}

async function getPdfium() {
  if (!pagesUrl || !pagesWasm) throw { code: 'pages_failed', message: 'page tools are not set up' };
  pdfium ??= (async () => {
    const [mod, wasm] = await Promise.all([
      import(/* 쪽 정리를 적용할 때만 받는다 */ pagesUrl),
      fetch(pagesWasm).then((r) => { if (!r.ok) throw new Error(`wasm ${r.status}`); return r.arrayBuffer(); }),
    ]);
    return { mod, P: await mod.load(wasm) };
  })().catch((e) => { pdfium = null; throw { code: 'pages_failed', message: `engine: ${String(e?.message || e)}` }; });
  return pdfium;
}

const progress = (id, done, total, stage) => self.postMessage({ type: 'progress', id, done, total, stage });

async function sizesOf(d) {
  const s = new Float32Array(d.numPages * 2);
  for (let i = 0; i < d.numPages; i++) {
    try { const v = (await d.getPage(i + 1)).getViewport({ scale: PX }); s[i * 2] = v.width; s[i * 2 + 1] = v.height; } catch { s[i * 2] = 816; s[i * 2 + 1] = 1056; }
  }
  return s;
}

async function addSource({ buffer, password: pw }) {
  if (!doc) throw { code: 'pages_failed', message: 'no document' };
  if (sources.size >= SOURCE_MAX) throw { code: 'pages_failed', message: 'too many files' };
  const bytes = new Uint8Array(buffer);
  let opened;
  try { opened = await openSource(bytes, pw, docOptions()); } catch (e) { throw isOurs(e) ? e : classify(e); }
  if (await assemblyLocked(opened.doc)) { await opened.task.destroy().catch(() => {}); throw { code: 'pages_locked', message: 'source locked' }; }
  const src = ++srcSeq;
  sources.set(src, { bytes, password: pw || '', task: opened.task, doc: opened.doc });
  const s = await sizesOf(opened.doc);
  return { src, pageCount: opened.doc.numPages, sizes: s };
}

function docOf(src) {
  if (src === 0) return doc;
  return sources.get(src)?.doc || null;
}

/** 계획을 PDFium에 넘길 모양으로 바꾸고, 쓰는 원본을 모은다(0번 = 지금 문서의 바이트). */
async function prepare(id, plan, baseBytes) {
  if (!Array.isArray(plan) || !plan.length) throw { code: 'pages_failed', message: 'bad plan' };
  const used = [0];
  for (const e of plan) if (e && e.src !== 0 && !used.includes(e.src)) used.push(e.src);
  for (const s of used.slice(1)) if (!sources.has(s)) throw { code: 'pages_failed', message: 'bad source' };
  const srcs = used.map((s) => (s === 0 ? { bytes: baseBytes, password } : { bytes: sources.get(s).bytes, password: sources.get(s).password }));
  const mapped = plan.map((e) => ({ src: used.indexOf(e?.src), page: e?.page, rot: e?.rot }));
  return { srcs, mapped };
}

/** 계획의 쪽마다 원본 지문을 모은다(확인용). base: 0번 원본을 읽을 pdf.js 문서. */
async function expectOf(id, plan, base) {
  const out = [];
  for (let i = 0; i < plan.length; i++) {
    const d = plan[i].src === 0 ? base : sources.get(plan[i].src)?.doc;
    if (!d || !Number.isInteger(plan[i].page) || plan[i].page < 0 || plan[i].page >= d.numPages) throw { code: 'pages_failed', message: 'bad page' };
    out.push({ fp: await fingerprint(d, plan[i].page), rot: plan[i].rot });
    if (i % 16 === 15) progress(id, i + 1, plan.length * 2, 'check');
  }
  return out;
}

/** 계획대로 만든 PDF 바이트(확인을 마친 것)와 그 바탕이 된 지금 문서의 바이트를 돌려준다. */
async function build(id, plan) {
  if (!doc) throw { code: 'pages_failed', message: 'no document' };
  if (await assemblyLocked(doc)) throw { code: 'pages_locked', message: 'document locked' };
  // 아직 파일에 쓰지 않은 주석·폼(4-3-2)이 있으면 먼저 파일에 넣는다(증분 저장 + 확인). 쪽을 옮겨도 따라가게
  const pending = !!(edits && doc.annotationStorage.size);
  // 넣지 못하면(pdf.js가 저장을 거절) 쪽 정리도 하지 않는다: 주석을 버리고 쪽만 바꾸면 사용자가 한 일이 사라진다
  let baseBytes;
  if (pending) {
    try { baseBytes = (await edits.save()).bytes.slice(); }
    catch (e) { if (e?.fatal) throw e; throw { code: 'pages_failed', message: `annotations: ${e?.message || e}` }; }
  } else baseBytes = (await doc.getData()).slice();
  let baked = null;
  try {
    if (pending) baked = await openSource(baseBytes, password, docOptions());
    const { srcs, mapped } = await prepare(id, plan, baseBytes);
    const expect = await expectOf(id, plan, baked ? baked.doc : doc);
    // 엔진을 처음 받는 동안에도 살아 있다고 알린다(화면의 Worker 멈춤 감시는 45초 동안 아무 말이 없으면 Worker를 끝낸다)
    const alive = setInterval(() => progress(id, 0, 0, 'load'), 5000);
    let eng;
    try { eng = await getPdfium(); } finally { clearInterval(alive); }
    const { mod, P } = eng;
    progress(id, plan.length, plan.length * 2, 'apply');
    const bytes = mod.apply(P, srcs, mapped);
    const v = await verify(bytes, password, expect, (n) => { if (n % 16 === 0) progress(id, plan.length + n, plan.length * 2, 'verify'); }, docOptions());
    if (!v.ok) throw { code: 'pages_failed', message: `verify: ${v.problem}` };
    return { bytes, baseBytes, verify: v };
  } finally {
    if (baked) await baked.task.destroy().catch(() => {});
  }
}

/** 지금 문서를 bytes로 바꿔 연다(같은 암호). 편집 상태는 새로 만든다. */
async function swap(bytes) {
  const keep = password;
  const r = await openDocument({ buffer: bytes.slice().buffer, password: keep });
  edits = createEdits(doc, PX, () => password);
  return r;
}

function remember(before, after) {
  const id = ++histSeq;
  history.set(id, { before, after });
  const total = () => { let n = 0; for (const h of history.values()) n += h.before.length + h.after.length; return n; };
  while (history.size > HISTORY_MAX || (history.size > 1 && total() > HISTORY_BYTES)) history.delete(history.keys().next().value);
  return id;
}

async function organize({ id, plan }) {
  const { bytes, baseBytes, verify: v } = await build(id, plan);
  const r = await swap(bytes);
  return { ...r, history: remember(baseBytes, bytes), verify: { ok: v.ok, pages: v.pages } };
}

async function pagesUndo({ history: h, back }) {
  const e = history.get(h);
  if (!e) throw { code: 'pages_failed', message: 'history expired' };
  return swap(back ? e.before : e.after);
}

// ── 메시지 처리 ───────────────────────────────────────────────────────
// 편집 메시지(4-3-2): 몸통은 src/pdf/edit.js. 보기만 할 때는 쓰이지 않는다
const EDIT_TYPES = new Set(['forms', 'setField', 'addAnnot', 'removeAnnot', 'restoreAnnot', 'save']);
// 쪽 정리 메시지(4-3-3): 편집을 켠 뒤에만 쓴다. 쪽을 다시 짜는 몸통(PDFium)은 처음 적용할 때 불러온다
const PAGE_TYPES = new Set(['pagesInfo', 'addSource', 'dropSource', 'thumb', 'organize', 'extract', 'pagesUndo']);

self.onmessage = async (e) => {
  const m = e.data;
  if (m.type === 'cancelSearch') { searchToken++; return; }
  const reply = (extra, transfer = []) => self.postMessage({ id: m.id, ok: true, ...extra }, transfer);
  const fail = (err) => self.postMessage({
    id: m.id, ok: false,
    error: { code: err.code || 'unknown', message: String(err.message || err), fatal: !!err.fatal },
  });
  try {
    if (m.type === 'init') {
      // wasmUrl: PDF는 엔진 WASM 하나가 아니라 자료 폴더(CMap·표준 글꼴·디코더 WASM·ICC)를 받는다
      base = new URL(m.wasmUrl || './', self.location.href).href;
      if (!base.endsWith('/')) base += '/';
      return reply({});
    }
    if (m.type === 'warmup') return reply({ ms: 0 });
    if (m.type === 'open') { dropPages(); const r = await openDocument(m); return reply(r, [r.sizes.buffer]); }
    if (m.type === 'render') return reply(await renderPage(m));
    if (m.type === 'text') {
      if (!doc) throw { code: 'render_failed', message: 'no document' };
      return reply({ items: await pageText(m.page) });
    }
    if (m.type === 'search') return reply(await search(m));
    if (m.type === 'editInit') {
      if (!doc) throw { code: 'render_failed', message: 'no document' };
      edits ??= createEdits(doc, PX, () => password);
      if (m.pages) pagesUrl = new URL(m.pages, self.location.href).href;
      if (m.pagesWasm) pagesWasm = new URL(m.pagesWasm, self.location.href).href;
      return reply({ ms: 0 });
    }
    if (PAGE_TYPES.has(m.type)) {
      if (!doc || !edits) throw { code: 'edit_failed', message: 'edit mode is off' };
      if (m.type === 'pagesInfo') return reply({ pageCount: doc.numPages, locked: await assemblyLocked(doc), signed: await hasSignature(doc) });
      if (m.type === 'addSource') { const r = await addSource(m); return reply(r, [r.sizes.buffer]); }
      if (m.type === 'dropSource') { const s = sources.get(m.src); if (s) { sources.delete(m.src); s.task.destroy().catch(() => {}); } return reply({}); }
      if (m.type === 'thumb') {
        const d = docOf(m.src);
        if (!d) throw { code: 'render_failed', message: 'no source' };
        return reply(await renderOf(d, m.page, m.scale, () => docOf(m.src)));
      }
      if (m.type === 'organize') { const r = await organize(m); return reply(r, [r.sizes.buffer]); }
      if (m.type === 'extract') { const r = await build(m.id, m.plan); return reply({ bytes: r.bytes }, [r.bytes.buffer]); }
      if (m.type === 'pagesUndo') { const r = await pagesUndo(m); return reply(r, [r.sizes.buffer]); }
    }
    if (EDIT_TYPES.has(m.type)) {
      if (!doc || !edits) throw { code: 'edit_failed', message: 'edit mode is off' };
      const r = await edits[m.type](m);
      return reply(r, r.bytes ? [r.bytes.buffer] : []);
    }
    if (m.type === 'close') { dropPages(); await closeDocument(); return reply({}); }
    fail({ code: 'unknown', message: `unknown message ${m.type}` });
  } catch (err) {
    fail(isOurs(err) ? err : classify(err));
  }
};
