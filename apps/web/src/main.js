import { S } from './strings.js';
import { Viewer, MIN_ZOOM, MAX_ZOOM } from './viewer.js';
import { DocWorker } from './client.js';
import { precheck, kindOf } from './format.js';
import { preparePrint, openPrintDialog, discardPrint } from './print.js';

const $ = (id) => document.getElementById(id);
const meta = (n) => document.querySelector(`meta[name="${n}"]`)?.getAttribute('content') ?? '';
const cfg = { workerUrl: meta('sheetfly-worker'), wasmUrl: meta('sheetfly-wasm') };
const docxCfg = { workerUrl: meta('sheetfly-docx-worker'), wasmUrl: meta('sheetfly-docx-wasm') }; // DOCX 엔진은 열 때만 불러온다(지연 로딩)
const pdfCfg = { workerUrl: meta('sheetfly-pdf-worker'), wasmUrl: meta('sheetfly-pdf-data'), hangMs: 45000 };     // PDF 엔진(pdf.js)도 열 때만. wasmUrl은 자료 폴더(CMap·표준 글꼴·디코더)

const body = document.body;
const stage = $('stage');
const viewer = new Viewer(stage, $('pages'));
const ZOOM_STEPS = [0.25, 0.33, 0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 3, 4];

let docWorker = null; // 지금 보여 주는 문서의 Worker
let warm = null;      // 다음 열기를 위해 미리 올려 둔 Worker (첫 열기 지연을 줄인다)
let opening = null;   // { worker, token }
let openToken = 0;
let docName = '';
let docFresh = false;
let docKind = '';
let docMeta = {};
let editor = null;   // 편집기(지연 로딩). 문서 하나에 하나
let loadingTimer = 0;

// ── 공통 UI ──────────────────────────────────────────────────────────
const setState = (s) => { body.dataset.state = s; };
const status = (msg) => { $('status').textContent = msg; };

function showError(code, arg, title = S.errorTitle) {
  const f = S.errors[code] ?? S.errors.unknown;
  $('error-text').textContent = typeof f === 'function' ? f(arg) : f;
  $('error-title').textContent = title;
  $('error').hidden = false;
  status(`${title}: ${$('error-text').textContent}`);
}
const hideError = () => { $('error').hidden = true; };

function setLoading(on, name = '') {
  clearTimeout(loadingTimer);
  $('loading').hidden = !on;
  $('loading-slow').hidden = true;
  if (on) {
    $('loading-text').textContent = S.loading(name);
    status(S.loading(name));
    loadingTimer = setTimeout(() => { $('loading-slow').hidden = false; }, 8000);
  }
}

function spawn() { return new DocWorker(cfg); }
let warmedUp = false; // 같은 렌더러 안의 이후 Worker는 이미 최적화된 코드를 공유하므로 첫 Worker만 예열한다
function prewarm() {
  if (warm || !cfg.workerUrl) return;
  try {
    const w = spawn();
    warm = w;
    w.ready.then(() => {
      // 사용자가 파일을 고르는 동안 가상 문서로 엔진을 한 번 돌려 첫 문서의 열기 지연을 줄인다 (측정: docs/phase2/report.md)
      if (!warmedUp && warm === w) { warmedUp = true; w.request('warmup', { loops: 1, parse: true }).catch(() => {}); }
    }).catch(() => { if (warm === w) warm = null; });
  } catch { warm = null; }
}

// ── 열기 ─────────────────────────────────────────────────────────────
async function openFile(file, password, fresh = false) {
  if (editor?.dirty && !(await editor.confirmDiscard())) return;   // 저장하지 않은 편집이 있으면 먼저 묻는다
  cancelOpen(false);
  hideError();
  const head = new Uint8Array(await file.slice(0, 8).arrayBuffer());
  const pre = precheck(file, head);
  if (pre) { showError(pre.code, pre.arg); return; }

  const token = ++openToken;
  const kind = await kindOf(file);
  if (token !== openToken) return;
  const lazy = kind !== 'hwp';   // pdf는 PDF 엔진 Worker, docx·doc·rtf·xlsx·pptx 등은 DOCX 엔진 Worker
  const isPdf = kind === 'pdf';
  const worker = lazy ? new DocWorker(isPdf ? pdfCfg : docxCfg) : (warm ?? spawn());
  if (!lazy) warm = null;
  opening = { worker, token };
  setLoading(true, file.name);
  try {
    const buffer = await file.arrayBuffer();
    if (token !== openToken) return;
    await worker.ready;
    const t0 = performance.now();
    const res = await worker.request('open', { buffer, password, kind }, [buffer]);
    const openMs = performance.now() - t0;
    if (token !== openToken) { worker.terminate(); return; }

    const old = docWorker;
    docWorker = worker;
    editor?.dispose(); editor = null; delete body.dataset.dirty; delete body.dataset.editing;
    docKind = kind; docMeta = { ...(res.meta ?? {}), openMs }; docFresh = fresh;
    // 편집은 HWP/HWPX(암호 문서 제외, docs/phase4/design.md 5절)와 DOCX(docs/phase4/design-docx.md),
    // PDF 주석·폼(docs/phase4/design-pdf.md 4-3-2, 암호 문서도 된다). 구형·RTF·XLSX·PPTX는 읽기 전용이다.
    // XLSX 칸 편집(docs/phase4/design-xlsx.md): 엔진이 OOXML 통합 문서로 연 것만(구형 .xls·암호 문서는 읽기 전용)
    // PPTX 슬라이드 편집(docs/phase4/design-pptx.md): 직접 읽기(D-039)로 연 PPTX만(엔진으로 넘어간 것·구형 .ppt는 읽기 전용)
    const editable = (kind === 'hwp' && !docMeta.encrypted) || kind === 'docx' || kind === 'pdf' || !!docMeta.sheetEdit || !!docMeta.slideEdit;
    $('edit-btn').hidden = !editable; $('edit-btn').setAttribute('aria-pressed', 'false'); $('edit-bar').hidden = true;
    closeSearch();
    $('pages').hidden = false;
    $('empty').hidden = true;
    discardPrint();   // 이전 문서의 인쇄 영역이 남아 있으면 치운다
    if (isPdf) {
      // PDF는 PNG 쪽(배율에 맞춰 다시 그린다) + 글 선택 층
      viewer.load(res.sizes, (page, scale) => worker.request('render', { page, scale }).then((r) => r.png), {
        raster: true, textFn: (page) => worker.request('text', { page }).then((r) => r.items),
      });
    } else viewer.load(res.sizes, (page) => worker.request('render', { page }).then((r) => r.svg));
    old?.terminate();
    docName = file.name;
    document.title = `${docName} – ${S.appName}`;
    $('doc-note').hidden = !lazy || isPdf;
    $('doc-note').textContent = /^xls/.test(kind) ? S.docNotes.sheet : /^ppt/.test(kind) ? S.docNotes.slide : S.docxNote;
    $('file-name').textContent = docName;
    $('file-name').title = docName;
    $('page-total').textContent = S.pageOf(res.pageCount);
    $('page-input').max = String(res.pageCount);
    $('page-input').value = '1';
    setState('ready');
    status(S.opened(docName, res.pageCount));
    stage.focus({ preventScroll: true });
  } catch (err) {
    worker.terminate();
    if (token !== openToken || err.code === 'cancelled') return;
    if (err.code === 'password_required' || err.code === 'wrong_password') {
      askPassword(file, err.code === 'wrong_password');
    } else {
      showError(err.code, undefined);
    }
  } finally {
    if (token === openToken) { opening = null; setLoading(false); }
    prewarm();
  }
}

function cancelOpen(announce = true) {
  if (!opening) return;
  openToken++;
  opening.worker.terminate();
  opening = null;
  setLoading(false);
  if (announce) status(S.cancelled);
  prewarm();
}

// 암호 문서: 같은 파일을 비밀번호와 함께 다시 연다 (파일 객체는 그대로 들고 있다).
let pwFile = null;
function askPassword(file, wrong) {
  pwFile = file;
  $('pw-error').hidden = !wrong;
  $('pw-input').value = '';
  const dlg = $('pw-dialog');
  if (!dlg.open) dlg.showModal();
  $('pw-input').focus();
}

// ── 쪽 이동 / 배율 ───────────────────────────────────────────────────
viewer.addEventListener('pagechange', (e) => {
  const p = e.detail.page + 1;
  if (document.activeElement !== $('page-input')) $('page-input').value = String(p);
  $('prev-page').disabled = p <= 1;
  $('next-page').disabled = p >= viewer.pageCount;
});
viewer.addEventListener('zoomchange', (e) => {
  const sel = $('zoom-select');
  const { zoom, mode } = e.detail;
  let custom = sel.querySelector('option[value="custom"]');
  if (mode === 'custom') {
    if (!custom) { custom = document.createElement('option'); custom.value = 'custom'; sel.append(custom); }
    custom.textContent = `${Math.round(zoom * 100)}%`;
    sel.value = 'custom';
  } else {
    custom?.remove();
    sel.value = mode;
  }
});
viewer.addEventListener('rendererror', (e) => {
  const err = e.detail.error;
  // 문서를 연 뒤 Worker가 죽으면(엔진 오류, 메모리 초과로 Worker 오류, 멈춤 감시) 문서를 닫고 안내한다
  if (err && (err.code === 'worker_crashed' || err.code === 'worker_failed' || err.code === 'worker_hung')) {
    docWorker?.terminate(); docWorker = null;
    viewer.clear();
    $('pages').hidden = true; $('empty').hidden = false;
    setState('empty');
    showError(err.code === 'worker_hung' ? 'worker_hung' : 'worker_crashed');
  }
});

function stepZoom(dir) {
  const z = viewer.zoom;
  const next = dir > 0 ? ZOOM_STEPS.find((s) => s > z + 0.005) : [...ZOOM_STEPS].reverse().find((s) => s < z - 0.005);
  viewer.setZoom(next ?? (dir > 0 ? MAX_ZOOM : MIN_ZOOM));
}

$('zoom-in').addEventListener('click', () => stepZoom(1));
$('zoom-out').addEventListener('click', () => stepZoom(-1));
$('fit-width').addEventListener('click', () => viewer.fit('fit-width'));
$('fit-page').addEventListener('click', () => viewer.fit('fit-page'));
$('zoom-select').addEventListener('change', (e) => {
  const v = e.target.value;
  if (v === 'auto' || v === 'fit-width' || v === 'fit-page') viewer.fit(v);
  else if (v !== 'custom') viewer.setZoom(Number(v));
});
$('prev-page').addEventListener('click', () => viewer.goTo(viewer.current - 1));
$('next-page').addEventListener('click', () => viewer.goTo(viewer.current + 1));
$('page-input').addEventListener('change', (e) => {
  const n = parseInt(e.target.value, 10);
  if (Number.isFinite(n)) viewer.goTo(n - 1);
  e.target.value = String(viewer.current + 1);
});
$('page-input').addEventListener('keydown', (e) => { if (e.key === 'Enter') e.target.blur(); });

stage.addEventListener('wheel', (e) => {
  if (!(e.ctrlKey || e.metaKey) || !viewer.pageCount) return;
  e.preventDefault();
  stepZoom(e.deltaY < 0 ? 1 : -1);
}, { passive: false });

// ── 검색 ─────────────────────────────────────────────────────────────
let searchSeq = 0;
let matchIndex = -1;
let searchTimer = 0;
let searching = false;
let truncated = false;

function updateSearchUi() {
  const n = viewer.matches.length;
  const out = $('search-count');
  if (!$('search-input').value) { out.textContent = ''; return; }
  if (n === 0) out.textContent = searching ? S.searchRunning(0, viewer.pageCount) : S.searchNone;
  else out.textContent = S.searchCount(matchIndex + 1, n, searching || truncated);
  $('search-prev').disabled = $('search-next').disabled = n === 0;
}

function openSearch() {
  if (!viewer.pageCount) return;
  $('searchbar').hidden = false;
  $('search-input').focus();
  $('search-input').select();
}

function closeSearch() {
  searchSeq++;
  clearTimeout(searchTimer);
  searchTimer = 0;
  docWorker?.post('cancelSearch');
  $('searchbar').hidden = true;
  viewer.clearMatches();
  matchIndex = -1; searching = false; truncated = false;
  $('search-count').textContent = '';
}

async function runSearch() {
  const q = $('search-input').value;
  const seq = ++searchSeq;
  viewer.clearMatches();
  matchIndex = -1; truncated = false;
  if (!q || !docWorker) { searching = false; updateSearchUi(); return; }
  searching = true;
  updateSearchUi();
  try {
    const res = await docWorker.request('search', { query: q, caseSensitive: $('search-case').checked }, [], (m) => {
      if (seq !== searchSeq) return;
      viewer.appendMatches(m.hits);
      if (matchIndex < 0 && viewer.matches.length) { matchIndex = 0; viewer.focusMatch(0); }
      if (m.hits.length === 0) $('search-count').textContent = S.searchRunning(m.scanned, m.total);
      else updateSearchUi();
    });
    if (seq !== searchSeq || res.cancelled) return;
    truncated = !!res.truncated;
  } catch (err) {
    if (seq !== searchSeq) return;
  }
  searching = false;
  updateSearchUi();
}

function gotoMatch(delta) {
  const n = viewer.matches.length;
  if (!n) return;
  matchIndex = (matchIndex + delta + n) % n;
  viewer.focusMatch(matchIndex);
  updateSearchUi();
}

$('search-btn').addEventListener('click', () => ($('searchbar').hidden ? openSearch() : closeSearch()));
$('search-close').addEventListener('click', () => { closeSearch(); stage.focus({ preventScroll: true }); });
$('search-input').addEventListener('input', () => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => { searchTimer = 0; runSearch(); }, 250);
});
$('search-case').addEventListener('change', runSearch);
$('search-next').addEventListener('click', () => gotoMatch(1));
$('search-prev').addEventListener('click', () => gotoMatch(-1));
$('search-input').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    if (searchTimer) { clearTimeout(searchTimer); searchTimer = 0; runSearch(); return; } // 입력 직후 Enter: 바로 검색
    gotoMatch(e.shiftKey ? -1 : 1);
  } else if (e.key === 'Escape') { closeSearch(); stage.focus({ preventScroll: true }); }
});

// ── 인쇄 ─────────────────────────────────────────────────────────────
// 뷰어는 보이는 쪽만 그리므로, 인쇄할 때는 모든 쪽을 따로 그려 인쇄 영역에 채운 뒤 브라우저 인쇄 대화상자를 연다 (print.js).
let printing = null;   // { signal }
async function printDocument() {
  if (printing || !docWorker || !viewer.pageCount) return;
  const signal = { aborted: false };
  printing = { signal };
  const gen = viewer.gen;                       // 준비하는 사이에 다른 문서가 열리면 그만둔다
  const sizes = viewer.sizes.map((s) => ({ ...s }));
  const render = viewer.renderFn;
  const text = $('print-progress-text');
  const show = (done, total) => { text.textContent = S.printPreparing(done, total); };
  show(0, sizes.length);
  $('print-progress').hidden = false;
  try {
    const job = await preparePrint({
      sizes, render, root: $('print-root'), signal,
      onProgress: (d, t) => { if (viewer.gen !== gen) signal.aborted = true; show(d, t); },
    });
    if (viewer.gen !== gen) { job.cleanup(); return; }
    $('print-progress').hidden = true;
    status(S.printReady(job.count));
    openPrintDialog(job);   // 닫힘(afterprint)은 기다리지 않는다: 알려 주지 않는 브라우저에서도 단추가 잠기지 않게
  } catch (err) {
    if (err?.code === 'cancelled') status(S.printCancelled);
    else { console.warn('print', err); showError('print_failed', undefined, S.printErrorTitle); }
  } finally {
    printing = null;
    $('print-progress').hidden = true;
  }
}
$('print-btn').addEventListener('click', printDocument);
$('print-cancel').addEventListener('click', () => { if (printing) printing.signal.aborted = true; });

// ── 열기 입력: 버튼 / 드래그앤드롭 / 키보드 ──────────────────────────
const fileInput = $('file-input');
for (const id of ['open-btn', 'open-btn-empty', 'open-other']) $(id).addEventListener('click', () => fileInput.click());
fileInput.addEventListener('change', () => {
  const f = fileInput.files?.[0];
  fileInput.value = ''; // 같은 파일을 다시 고를 수 있게
  if (f) openFile(f);
});

let dragDepth = 0;
const hasFiles = (e) => [...(e.dataTransfer?.types ?? [])].includes('Files');
window.addEventListener('dragenter', (e) => { if (hasFiles(e)) { e.preventDefault(); dragDepth++; body.dataset.drag = '1'; } });
window.addEventListener('dragover', (e) => { if (hasFiles(e)) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; } });
window.addEventListener('dragleave', () => { dragDepth = Math.max(0, dragDepth - 1); if (!dragDepth) delete body.dataset.drag; });
window.addEventListener('drop', (e) => {
  if (!hasFiles(e)) return;
  e.preventDefault();
  dragDepth = 0; delete body.dataset.drag;
  const f = e.dataTransfer.files?.[0];
  if (f) openFile(f);
});

window.addEventListener('keydown', (e) => {
  const mod = e.ctrlKey || e.metaKey;
  const typing = /^(INPUT|SELECT|TEXTAREA)$/.test(document.activeElement?.tagName ?? '') || !!document.activeElement?.isContentEditable;
  if (mod && e.key.toLowerCase() === 'o') { e.preventDefault(); fileInput.click(); return; }
  if (!viewer.pageCount) return;
  if (body.dataset.editing === 'xlsx' && (mod || !typing)) return;   // 격자 편집 중에는 찾기·확대·쪽 이동이 숨은 쪽 보기에 걸리지 않게 한다
  if (body.dataset.editing === 'pptx' && mod && /^[zybius]$/i.test(e.key)) return;   // 슬라이드 편집기의 단축키(되돌리기·서식·저장)
  if (mod && e.key.toLowerCase() === 'p') { e.preventDefault(); printDocument(); return; }
  if (mod && e.key.toLowerCase() === 'f') { e.preventDefault(); openSearch(); return; }
  if (mod && (e.key === '+' || e.key === '=')) { e.preventDefault(); stepZoom(1); return; }
  if (mod && e.key === '-') { e.preventDefault(); stepZoom(-1); return; }
  if (mod && e.key === '0') { e.preventDefault(); viewer.fit('auto'); return; }
  if (typing || mod || e.altKey) return;
  if (e.key === 'Home') { e.preventDefault(); viewer.goTo(0); }
  else if (e.key === 'End') { e.preventDefault(); viewer.goTo(viewer.pageCount - 1); }
  else if (e.key === 'PageDown') { e.preventDefault(); viewer.goTo(viewer.current + 1); }
  else if (e.key === 'PageUp') { e.preventDefault(); viewer.goTo(viewer.current - 1); }
});


// ── 새 문서 ─────────────────────────────────────────────────────────
async function newDocument() {
  try {
    const w = warm ?? spawn();
    warm = w;
    await w.ready;
    const r = await w.request('blank');
    await openFile(new File([r.bytes], '새 문서.hwp', { type: 'application/octet-stream' }), undefined, true);
    if (docKind === 'hwp' && !editor?.active) await toggleEdit();
  } catch (e) { console.warn('new document', e); status(S.editFailed); }
}
for (const id of ['new-btn', 'new-btn-empty']) $(id)?.addEventListener('click', newDocument);

// ── 편집 (지연 로딩) ─────────────────────────────────────────────────
async function toggleEdit() {
  const isXlsx = !!docMeta.sheetEdit, isPptx = !!docMeta.slideEdit;
  if (!docWorker || (docKind !== 'hwp' && docKind !== 'docx' && docKind !== 'pdf' && !isXlsx && !isPptx)) return;
  const isDocx = docKind === 'docx', isPdf = docKind === 'pdf';
  const btn = $('edit-btn');
  if (editor?.active) { editor.stop(); btn.setAttribute('aria-pressed', 'false'); stage.focus({ preventScroll: true }); return; }
  btn.disabled = true;
  try {
    if (!editor && isPdf) {
      // PDF 주석·폼(4-3-2): 편집 상태는 PDF Worker 안에 있고, 화면 쪽(도구줄·폼 칸)만 따로 받는다
      // 쪽 정리(4-3-3)의 PDFium 모듈·WASM 주소도 넘긴다(Worker가 처음 적용할 때만 받는다)
      // 내용 편집(4-3-4)의 한국어 글꼴 주소도 넘긴다(원래 글꼴에 없는 글자를 쓸 때만 받는다)
      await docWorker.request('editInit', { pages: meta('sheetfly-pdf-pages'), pagesWasm: meta('sheetfly-pdf-pages-wasm'), font: meta('sheetfly-pdf-font') });
      const mod = await import(/* 편집기는 눌렀을 때만 받는다 */ meta('sheetfly-pdf-editor'));
      editor = mod.createEditor({
        viewer, stage, worker: docWorker, bar: $('edit-bar'), fileName: docName, meta: docMeta, status,
        onDirty: (d) => { if (d) body.dataset.dirty = '1'; else delete body.dataset.dirty; },
        onPages: () => closeSearch(),   // 쪽이 바뀌면 찾기 결과의 쪽 번호가 맞지 않는다
      });
    }
    if (!editor && isXlsx) {
      // XLSX 격자 편집(4-4): 표 상태는 DOCX 엔진 Worker 안에 있고, 격자 화면만 따로 받는다.
      // 수식 계산기(GridCraft WASM, 약 1MB)는 수식이 있을 때만 Worker가 뒤에서 받는다(D-067)
      const init = await docWorker.request('editInit', { url: meta('sheetfly-xlsx-edit'), calcWasmUrl: meta('sheetfly-xlsx-calc-wasm') });
      const mod = await import(/* 편집기는 눌렀을 때만 받는다 */ meta('sheetfly-xlsx-editor'));
      editor = mod.createEditor({
        viewer, stage, worker: docWorker, bar: $('edit-bar'), fileName: docName, meta: docMeta, status, init,
        onDirty: (d) => { if (d) body.dataset.dirty = '1'; else delete body.dataset.dirty; },
      });
      closeSearch();
    }
    if (!editor && isPptx) {
      // PPTX 슬라이드 편집(4-5, D-069): 편집 세션은 DOCX 엔진 Worker 안에 있고, 슬라이드 위 편집 화면만 따로 받는다
      const init = await docWorker.request('editInit', { url: meta('sheetfly-pptx-edit') });
      const mod = await import(/* 편집기는 눌렀을 때만 받는다 */ meta('sheetfly-pptx-editor'));
      editor = mod.createEditor({
        viewer, stage, worker: docWorker, bar: $('edit-bar'), fileName: docName, meta: docMeta, status, init,
        onDirty: (d) => { if (d) body.dataset.dirty = '1'; else delete body.dataset.dirty; },
      });
      closeSearch();
    }
    if (!editor) {
      const init = await docWorker.request('editInit', { url: meta(isDocx ? 'sheetfly-docx-edit' : 'sheetfly-hwp-edit') });
      // DOCX 편집 조판은 빈 문단까지 줄을 만들어 쪽 수·크기가 읽을 때와 다를 수 있다: 편집을 켜면 쪽을 새로 맞춘다
      if (init.sizes) viewer.refresh(init.sizes, { from: 0 });
      const mod = await import(/* 편집기는 눌렀을 때만 받는다 */ meta('sheetfly-editor'));
      editor = mod.createEditor({
        kind: isDocx ? 'docx' : 'hwp',
        viewer, stage, worker: docWorker, bar: $('edit-bar'), fileName: docName, meta: docMeta, status, fresh: docFresh,
        onDirty: (d) => { if (d) body.dataset.dirty = '1'; else delete body.dataset.dirty; },
      });
      // 열기만 수 초 이상 걸린 문서는 글자마다 전체를 다시 조판하는 편집이 매우 느리다: 알리고 확인받는다
      if (!(await editor.confirmSlow(docMeta.openMs))) { editor.dispose(); editor = null; return; }
    }
    editor.start();
    btn.setAttribute('aria-pressed', 'true');
  } catch (e) {
    console.warn('edit', e);
    status(e?.code === 'edit_locked' ? S.editLocked(e.message) : S.editFailed);
  } finally { btn.disabled = false; }
}
$('edit-btn').addEventListener('click', toggleEdit);
viewer.addEventListener('pagecount', (e) => { $('page-total').textContent = S.pageOf(e.detail.count); $('page-input').max = String(e.detail.count); });
window.addEventListener('beforeunload', (e) => { if (editor?.dirty) { e.preventDefault(); e.returnValue = ''; } });

$('loading-cancel').addEventListener('click', () => cancelOpen());
$('error-close').addEventListener('click', hideError);

$('pw-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const pw = $('pw-input').value;
  $('pw-dialog').close();
  if (pwFile && pw) openFile(pwFile, pw);
});
$('pw-cancel').addEventListener('click', () => { $('pw-dialog').close(); pwFile = null; });

// ── 테마 ─────────────────────────────────────────────────────────────
const THEMES = ['auto', 'light', 'dark'];
let theme = 'auto';
try { theme = THEMES.includes(localStorage.getItem('sheetfly.theme')) ? localStorage.getItem('sheetfly.theme') : 'auto'; } catch { /* 저장소를 못 쓰는 환경 */ }
function applyTheme() {
  document.documentElement.dataset.theme = theme;
  $('theme-btn').textContent = S.theme[theme];
  $('theme-btn').setAttribute('aria-label', S.theme[theme]);
}
$('theme-btn').addEventListener('click', () => {
  theme = THEMES[(THEMES.indexOf(theme) + 1) % THEMES.length];
  try { localStorage.setItem('sheetfly.theme', theme); } catch { /* ignore */ }
  applyTheme();
});

// ── 정적 문구 ────────────────────────────────────────────────────────
for (const el of document.querySelectorAll('[data-s]')) {
  const v = S[el.dataset.s];
  if (typeof v === 'string') el.textContent = v;
}
for (const el of document.querySelectorAll('[data-s-title]')) {
  const v = S[el.dataset.sTitle];
  if (typeof v === 'string') { el.title = v; el.setAttribute('aria-label', v); }
}
$('search-input').placeholder = S.searchPlaceholder;
applyTheme();
setState('empty');
prewarm();
