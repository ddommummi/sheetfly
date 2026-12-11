// pdf-corpus.mjs의 자식 스레드: PDF Worker(Node 대역)를 이 스레드에서 돌린다.
// 그리기가 이벤트 루프를 붙잡고 멈춰도 부모가 이 스레드를 끝내고 새로 띄울 수 있게 따로 둔다.
import { parentPort, workerData } from 'node:worker_threads';
import { loadPdfWorker } from './pdf-node-env.mjs';

const EXPECTED = new Set(['password_required', 'wrong_password', 'corrupt', 'no_pages', 'render_failed']);
const w = await loadPdfWorker();
await w.call('init', { wasmUrl: workerData.url });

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
  } catch (e) {
    if (e.code === 'password_required' || e.code === 'wrong_password') r.kind = 'password';
    else if (EXPECTED.has(e.code) && !e.fatal) r.kind = 'expected';
    else { r.kind = 'bad'; r.detail = `${e.code} ${String(e.message).slice(0, 100)}`; }
  }
  parentPort.postMessage(r);
});
parentPort.postMessage({ ready: true, canRender: w.canRender });
