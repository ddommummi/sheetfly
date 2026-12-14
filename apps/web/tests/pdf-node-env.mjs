// PDF Worker(src/pdf-worker.js)를 Node에서 돌리기 위한 대역: self·OffscreenCanvas·postMessage·자료 폴더 HTTP 서버.
// 브라우저 없이 열기·그리기·글·찾기·암호·크래시를 시험한다(tests/pdf-unit.mjs, tests/pdf-corpus.mjs). 브라우저 E2E는 tests/e2e-pdf.mjs.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { pdfDataFiles, pdfjsDir } from '../scripts/pdf-data.mjs';

const web = join(dirname(fileURLToPath(import.meta.url)), '..');
const req = createRequire(join(web, 'package.json'));

/** 쪽 정리(4-3-3) PDFium WASM 파일(배포물에서는 pdfedit-<hash>.wasm으로 이름을 바꿔 낸다). */
export const pdfiumWasm = join(dirname(req.resolve('@embedpdf/pdfium')), 'pdfium.wasm');
/** 쪽 정리 몸통(PDFium 붙임). 시험에서는 원본 모듈을 바로 불러온다. */
export const pagesModule = new URL('../src/pdf/pages.js', import.meta.url).href;

/** 내용 편집(4-3-4) 글꼴(배포물에서는 pdffont-<hash>.ttf로 이름을 바꿔 낸다). */
export const contentFont = join(web, 'fonts', 'NanumGothic-Regular.ttf');

/** 배포물과 같은 자료 파일(scripts/pdf-data.mjs의 목록)만 내주는 작은 서버. 목록 밖(예: LiberationSans)은 404.
 * 쪽 정리·내용 편집 시험을 위해 /pdfedit.wasm(PDFium)과 /pdffont.ttf(나눔고딕)도 내준다. */
export async function dataServer() {
  const allowed = new Set(pdfDataFiles().map(([d, f]) => `${d}/${f}`));
  const srv = createServer(async (rq, rs) => {
    const p = decodeURIComponent(new URL(rq.url, 'http://x').pathname).replace(/^\/+/, '');
    if (p === 'pdfedit.wasm') { rs.writeHead(200).end(await readFile(pdfiumWasm)); return; }
    if (p === 'pdffont.ttf') { rs.writeHead(200).end(await readFile(contentFont)); return; }
    if (!allowed.has(p)) { rs.writeHead(404).end(); return; }
    try { const b = await readFile(join(pdfjsDir, p)); rs.writeHead(200).end(b); } catch { rs.writeHead(404).end(); }
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${srv.address().port}/`, close: () => srv.close() };
}

/** Worker 전역을 흉내 내고 pdf-worker.js를 불러 RPC 함수를 돌려준다. */
export async function loadPdfWorker() {
  let canvasMod = null;
  try { canvasMod = req('@napi-rs/canvas'); } catch { /* 선택 의존성이 없으면 그리기 시험은 건너뛴다 */ }
  globalThis.self = globalThis;
  self.location = { href: 'http://127.0.0.1/assets/pdf-worker.js' };
  if (canvasMod && !globalThis.OffscreenCanvas) {
    // 진짜 napi 캔버스를 돌려준다(pdf.js가 drawImage에 캔버스를 그대로 넘기므로 감싸면 안 된다)
    globalThis.OffscreenCanvas = function OffscreenCanvas(w, h) {
      const c = canvasMod.createCanvas(Math.max(1, w), Math.max(1, h));
      c.convertToBlob = async ({ type } = {}) => new Blob([c.toBuffer(type || 'image/png')], { type: type || 'image/png' });
      return c;
    };
  }
  const pending = new Map();
  const progress = new Map();
  self.postMessage = (m) => {
    if (m.type === 'progress') { progress.get(m.id)?.(m); return; }
    const p = pending.get(m.id);
    if (!p) return;
    pending.delete(m.id);
    if (m.ok) p.resolve(m); else p.reject(Object.assign(new Error(m.error.message), m.error));
  };
  await import(join(web, 'src/pdf-worker.js'));
  let id = 1;
  const call = (type, payload = {}, onProgress) => new Promise((resolve, reject) => {
    const n = id++;
    pending.set(n, { resolve, reject });
    if (onProgress) progress.set(n, onProgress);
    self.onmessage({ data: { type, id: n, ...payload } });
  });
  return { call, canRender: !!canvasMod };
}
