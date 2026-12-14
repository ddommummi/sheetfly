// pdf-corpus.mjs의 자식 스레드: PDF Worker(Node 대역)를 이 스레드에서 돌린다.
// 그리기가 이벤트 루프를 붙잡고 멈춰도 부모가 이 스레드를 끝내고 새로 띄울 수 있게 따로 둔다.
import { parentPort, workerData } from 'node:worker_threads';
import { readFileSync } from 'node:fs';
import { loadPdfWorker, pagesModule } from './pdf-node-env.mjs';

const EXPECTED = new Set(['password_required', 'wrong_password', 'corrupt', 'no_pages', 'render_failed']);
const w = await loadPdfWorker();
await w.call('init', { wasmUrl: workerData.url });

// --edit(4-3-2): 첫 쪽에 형광펜·손글씨·글 상자를 넣고 폼 칸이 있으면 채운 뒤 저장한다. 저장은 Worker가 다시 열어 확인한다.
// 'ok' = 저장·확인 통과, 'refused' = 확인이 맞지 않거나 pdf.js가 저장하지 못해 파일을 내주지 않음(약속한 save_failed), 그 밖은 throw.
async function editRoundTrip(o) {
  const [pw, ph] = [o.sizes[0], o.sizes[1]];
  await w.call('editInit');
  try {
    await w.call('addAnnot', { page: 0, kind: 'highlight', rects: [[pw * 0.1, ph * 0.1, pw * 0.3, 14]], note: '시험 메모' });
    await w.call('addAnnot', { page: 0, kind: 'ink', strokes: [[pw * 0.2, ph * 0.5, pw * 0.4, ph * 0.55, pw * 0.6, ph * 0.5]], thickness: 3 });
    await w.call('addAnnot', { page: 0, kind: 'freetext', box: [pw * 0.1, ph * 0.7, pw * 0.4, 30], text: 'Sheetfly 시험 글' });
    const { fields } = await w.call('forms', { page: 0 });
    const f = fields.find((x) => !x.readOnly && x.type === 'text') ?? fields.find((x) => !x.readOnly);
    if (f) await w.call('setField', { field: f.id, value: f.type === 'text' ? 'Sheetfly 시험' : f.type === 'choice' ? f.options.slice(0, 1).map((x) => x.value) : true });
    const s = await w.call('save');
    if (!s.verify?.ok || !s.verify.prefix) throw Object.assign(new Error('verify not ok'), { code: 'bad_verify' });
    return 'ok';
  } catch (e) {
    if (e.code === 'save_failed' && !e.fatal) { if (process.env.SHOW_REFUSED) console.error('refused:', e.message); return 'refused'; }
    throw e;
  }
}

// --organize(4-3-3): 쪽을 거꾸로 놓고 몇 쪽을 돌리고 한 쪽을 지우고, 다른 PDF(시험 자료 sample.pdf)의 쪽을 끼운 뒤 적용한다.
// 적용은 PDFium으로 새 PDF를 만들고 pdf.js로 쪽마다 다시 확인한다. 되돌리기(pagesUndo)로 원래 쪽 수가 돌아오는지도 본다.
// 'ok' = 적용·확인 통과, 'refused' = 확인이 맞지 않거나 PDFium이 못 만들어 문서를 바꾸지 않음(약속한 pages_failed), 'locked' = 작성자가 쪽 묶기를 막음.
const SAMPLE = readFileSync(new URL('./fixtures/sample.pdf', import.meta.url));
async function organizeRoundTrip(o) {
  await w.call('editInit', { pages: pagesModule, pagesWasm: `${workerData.url}pdfedit.wasm` });
  try {
    const n = Math.min(o.pageCount, 30);
    const plan = [];
    for (let i = n - 1; i >= 0; i--) if (!(n > 2 && i === 1)) plan.push({ src: 0, page: i, rot: i % 3 === 0 ? 1 : 0 });
    const s = await w.call('addSource', { buffer: SAMPLE.buffer.slice(SAMPLE.byteOffset, SAMPLE.byteOffset + SAMPLE.length) });
    plan.splice(Math.min(1, plan.length), 0, { src: s.src, page: 2, rot: 3 });
    const r = await w.call('organize', { plan });
    if (r.pageCount !== plan.length || !r.verify?.ok) throw Object.assign(new Error('organize result'), { code: 'bad_verify' });
    const u = await w.call('pagesUndo', { history: r.history, back: true });
    if (u.pageCount !== o.pageCount) throw Object.assign(new Error(`undo pages ${u.pageCount}`), { code: 'bad_undo' });
    return 'ok';
  } catch (e) {
    if (e.code === 'pages_failed' && !e.fatal) { if (process.env.SHOW_REFUSED) console.error('refused:', e.message); return 'refused'; }
    if (e.code === 'pages_locked') return 'locked';
    throw e;
  }
}

parentPort.on('message', async ({ name, buffer, pages }) => {
  const r = { name, opened: false, pages: 0, kind: 'ok', detail: '' };
  try {
    const o = await w.call('open', { buffer });
    r.opened = true;
    for (let p = 0; p < Math.min(pages, o.pageCount); p++) {
      try { await w.call('render', { page: p, scale: 1 }); r.pages++; }
      catch (e) { if (e.fatal || !EXPECTED.has(e.code)) throw e; }
      try { await w.call('text', { page: p }); } catch (e) { if (e.fatal) throw e; }
    }
    if (workerData.edit) r.edit = await editRoundTrip(o);
    if (workerData.organize) r.organize = await organizeRoundTrip(o);
  } catch (e) {
    if (e.code === 'password_required' || e.code === 'wrong_password') r.kind = 'password';
    else if (EXPECTED.has(e.code) && !e.fatal) r.kind = 'expected';
    else { r.kind = 'bad'; r.detail = `${e.code} ${String(e.message).slice(0, 100)}`; }
  }
  parentPort.postMessage(r);
});
parentPort.postMessage({ ready: true, canRender: w.canRender });
