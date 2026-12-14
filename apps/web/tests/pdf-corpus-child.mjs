// pdf-corpus.mjs의 자식 스레드: PDF Worker(Node 대역)를 이 스레드에서 돌린다.
// 그리기가 이벤트 루프를 붙잡고 멈춰도 부모가 이 스레드를 끝내고 새로 띄울 수 있게 따로 둔다.
import { parentPort, workerData } from 'node:worker_threads';
import { loadPdfWorker } from './pdf-node-env.mjs';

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
  } catch (e) {
    if (e.code === 'password_required' || e.code === 'wrong_password') r.kind = 'password';
    else if (EXPECTED.has(e.code) && !e.fatal) r.kind = 'expected';
    else { r.kind = 'bad'; r.detail = `${e.code} ${String(e.message).slice(0, 100)}`; }
  }
  parentPort.postMessage(r);
});
parentPort.postMessage({ ready: true, canRender: w.canRender });
