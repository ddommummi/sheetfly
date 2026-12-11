// PDF 열기 크래시 시험(4-3-1): 폴더의 PDF를 PDF Worker(src/pdf-worker.js)로 열고 첫 쪽들을 그리고 글을 읽는다(Node 대역, tests/pdf-node-env.mjs).
//   node tests/pdf-corpus.mjs <폴더> [--pages 2] [--limit 0] [--timeout 30] [--mutate 0]
// 통과 조건: Worker가 죽거나(fatal), 시간을 넘기거나, 약속한 오류 코드 밖의 오류를 낸 파일이 0개.
// --mutate N: 파일마다 바이트를 바꾼 변이 N개를 더 연다(손상 입력에서 죽지 않는지).
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { dataServer, loadPdfWorker } from './pdf-node-env.mjs';

const args = process.argv.slice(2);
const dir = args.find((a) => !a.startsWith('--') && !/^\d+$/.test(a));
const opt = (k, d) => { const i = args.indexOf(`--${k}`); return i >= 0 ? Number(args[i + 1]) : d; };
const PAGES = opt('pages', 2), LIMIT = opt('limit', 0), TIMEOUT = opt('timeout', 30) * 1000, MUT = opt('mutate', 0);
if (!dir) { console.error('사용법: node tests/pdf-corpus.mjs <폴더> [--pages 2] [--limit 0] [--timeout 30] [--mutate 0]'); process.exit(2); }

const EXPECTED = new Set(['password_required', 'wrong_password', 'corrupt', 'no_pages', 'render_failed']);
let files = readdirSync(dir).filter((f) => /\.pdf$/i.test(f)).sort();
if (LIMIT) files = files.slice(0, LIMIT);

const srv = await dataServer();
const w = await loadPdfWorker();
await w.call('init', { wasmUrl: srv.url });

let seed = 12345;
const rnd = () => { seed = (seed * 1103515245 + 12345) >>> 0; return seed / 2 ** 32; };
function mutate(b) {
  const out = new Uint8Array(b);
  const kind = rnd();
  if (kind < 0.4) { const n = 1 + Math.floor(rnd() * 16); for (let i = 0; i < n; i++) out[Math.floor(rnd() * out.length)] = Math.floor(rnd() * 256); return out; }
  if (kind < 0.7) return out.slice(0, Math.max(8, Math.floor(out.length * rnd())));   // 잘린 파일
  const a = Math.floor(rnd() * out.length), len = Math.min(out.length - a, 1 + Math.floor(rnd() * 4096));
  out.fill(0, a, a + len); return out;                                                 // 0으로 덮인 구간
}

const timeout = (p, ms) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(Object.assign(new Error('timeout'), { code: 'timeout' })), ms))]);
const stat = { files: 0, opened: 0, pages: 0, password: 0, expected: 0, bad: [] };
const t0 = performance.now();

async function one(name, bytes) {
  stat.files++;
  try {
    const r = await timeout(w.call('open', { buffer: bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) }), TIMEOUT);
    stat.opened++;
    for (let p = 0; p < Math.min(PAGES, r.pageCount); p++) {
      try { await timeout(w.call('render', { page: p, scale: 1 }), TIMEOUT); stat.pages++; }
      catch (e) { if (e.code === 'timeout' || e.fatal || !EXPECTED.has(e.code)) throw e; }
      try { await timeout(w.call('text', { page: p }), TIMEOUT); } catch (e) { if (e.code === 'timeout' || e.fatal) throw e; }
    }
  } catch (e) {
    if (e.code === 'password_required' || e.code === 'wrong_password') stat.password++;
    else if (EXPECTED.has(e.code) && !e.fatal) stat.expected++;
    else { stat.bad.push(`${name}: ${e.code} ${String(e.message).slice(0, 100)}`); console.log(`  실패 ${name}: ${e.code} ${String(e.message).slice(0, 100)}`); }
    if (e.code === 'timeout') { try { await w.call('close'); } catch { /* 다음 열기가 이전 문서를 닫는다 */ } }
  }
}

for (const f of files) {
  const path = join(dir, f);
  if (statSync(path).size > 60 * 1024 * 1024) continue;
  const bytes = readFileSync(path);
  await one(f, bytes);
  for (let k = 0; k < MUT; k++) await one(`${f}#m${k}`, mutate(bytes));
}
await w.call('close');
srv.close();
const sec = ((performance.now() - t0) / 1000).toFixed(0);
console.log(`PDF 크래시 시험: 파일 ${stat.files}개(변이 포함), 열림 ${stat.opened}, 그린 쪽 ${stat.pages}, 암호 ${stat.password}, 약속한 오류 ${stat.expected}, 실패 ${stat.bad.length} (${sec}초)`);
if (!w.canRender) console.log('  (@napi-rs/canvas가 없어 그리기는 건너뛰었다)');
process.exit(stat.bad.length ? 1 : 0);
