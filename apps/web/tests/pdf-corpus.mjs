// PDF 열기 크래시 시험(4-3-1): 폴더의 PDF를 PDF Worker(src/pdf-worker.js)로 열고 첫 쪽들을 그리고 글을 읽는다(Node 대역, tests/pdf-node-env.mjs).
//   node tests/pdf-corpus.mjs <폴더> [--pages 2] [--limit 0] [--timeout 30] [--mutate 0] [--edit] [--organize]
// 엔진은 자식 스레드(tests/pdf-corpus-child.mjs)에서 돈다. 파일 하나(열기 + 쪽 그리기 + 글)가 --timeout초를 넘기면
// 스레드를 끝내고 새로 띄운다(그리기가 이벤트 루프를 붙잡아도 시험 전체가 멈추지 않는다).
// 통과 조건: Worker가 죽거나(fatal), 시간을 넘기거나, 약속한 오류 코드 밖의 오류를 낸 파일이 0개.
// --mutate N: 파일마다 바이트를 바꾼 변이 N개를 더 연다(손상 입력에서 죽지 않는지).
// --edit(4-3-2): 연 파일마다 주석을 넣고 폼을 채워 저장한다(저장 → 다시 열어 확인 → 원본 앞부분 그대로). 저장 거절(save_failed)은 따로 센다.
// --organize(4-3-3): 연 파일마다 쪽을 거꾸로·돌리기·지우기·다른 PDF 쪽 끼우기로 다시 짜서 적용하고(PDFium → pdf.js 확인), 되돌린다.
//   적용 거절(pages_failed)과 작성자 잠금(pages_locked)은 따로 센다. --edit와 함께 쓰면 주석을 넣은 뒤 다시 짠다.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { Worker } from 'node:worker_threads';
import { dataServer } from './pdf-node-env.mjs';

const args = process.argv.slice(2);
const dir = args.find((a) => !a.startsWith('--') && !/^\d+$/.test(a));
const opt = (k, d) => { const i = args.indexOf(`--${k}`); return i >= 0 ? Number(args[i + 1]) : d; };
const PAGES = opt('pages', 2), LIMIT = opt('limit', 0), TIMEOUT = opt('timeout', 30) * 1000, MUT = opt('mutate', 0), EDIT = args.includes('--edit'), ORG = args.includes('--organize');
if (!dir) { console.error('사용법: node tests/pdf-corpus.mjs <폴더> [--pages 2] [--limit 0] [--timeout 30] [--mutate 0] [--edit] [--organize]'); process.exit(2); }

// pdfjs-dist 6.5.438이 그리기에서 동기 무한 반복에 빠지는 공개 시험 PDF(이 판 뒤에 pdf.js에 시험 파일로 들어왔다).
// Worker 안의 시간 제한은 돌지 못하므로 뷰어는 client.js의 멈춤 감시(hangMs)로 Worker를 끝내고 'worker_hung' 안내를 띄운다.
// 여기 적힌 파일의 시간 초과·스레드 종료는 실패로 세지 않고 따로 보고한다. 목록 밖에서 새로 멈추면 실패다. pdf.js를 올리면 이 목록을 다시 본다.
const KNOWN_HANG = new Map([
  ['bug2099432_w.pdf', 'CID 글꼴 /W 배열의 2^53 번호에서 i++가 멈춘다'],
  ['bug2099432_w2.pdf', '같은 결함의 변형'],
  ['issue22630.pdf', '첫 쪽 그리기가 끝나지 않거나(로컬) 스레드 메모리가 넘친다(CI)'],
]);

let files = readdirSync(dir).filter((f) => /\.pdf$/i.test(f)).sort();
if (LIMIT) files = files.slice(0, LIMIT);

const srv = await dataServer();
let child = null, canRender = false;
async function spawn() {
  child = new Worker(new URL('./pdf-corpus-child.mjs', import.meta.url), { workerData: { url: srv.url, edit: EDIT, organize: ORG } });
  child.on('error', (e) => { child.lastError = String(e?.code || e?.message || e).slice(0, 80); });
  await new Promise((res, rej) => {
    child.once('message', (m) => { canRender = m.canRender; res(); });
    child.once('error', rej);
  });
}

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

const stat = { files: 0, opened: 0, pages: 0, password: 0, expected: 0, known: [], bad: [], saved: 0, refused: [], organized: 0, orgRefused: [], locked: [] };
const t0 = performance.now();
const fail = (name, why) => { stat.bad.push(`${name}: ${why}`); console.log(`  실패 ${name}: ${why}`); };

async function one(name, bytes) {
  stat.files++;
  if (!child) await spawn();
  const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  const c = child;
  const r = await new Promise((res) => {
    const timer = setTimeout(() => res({ kind: 'timeout' }), TIMEOUT);
    const done = (v) => { clearTimeout(timer); c.off('message', onMsg); c.off('exit', onExit); res(v); };
    const onMsg = (m) => done(m);
    const onExit = (code) => done({ kind: 'crash', detail: `스레드 종료 ${code}${c.lastError ? ` (${c.lastError})` : ''}` });
    c.on('message', onMsg); c.on('exit', onExit);
    c.postMessage({ name, buffer, pages: PAGES }, [buffer]);
  });
  if (r.kind === 'timeout' || r.kind === 'crash') {
    const why = r.kind === 'timeout' ? `시간 초과(${TIMEOUT / 1000}초)` : r.detail;
    if (KNOWN_HANG.has(name)) { stat.known.push(name); console.log(`  알려진 엔진 멈춤 ${name}: ${KNOWN_HANG.get(name)} — ${why}`); }
    else fail(name, why);
    await c.terminate().catch(() => {});
    child = null;
    return;
  }
  if (r.opened) stat.opened++;
  stat.pages += r.pages;
  if (r.edit === 'ok') stat.saved++;
  else if (r.edit === 'refused') stat.refused.push(name);
  if (r.organize === 'ok') stat.organized++;
  else if (r.organize === 'refused') stat.orgRefused.push(name);
  else if (r.organize === 'locked') stat.locked.push(name);
  if (r.kind === 'password') stat.password++;
  else if (r.kind === 'expected') stat.expected++;
  else if (r.kind === 'bad') fail(name, r.detail);
}

let n = 0;
for (const f of files) {
  const path = join(dir, f);
  if (statSync(path).size > 60 * 1024 * 1024) continue;
  const bytes = readFileSync(path);
  await one(f, bytes);
  for (let k = 0; k < MUT; k++) await one(`${f}#m${k}`, mutate(bytes));
  if (++n % 100 === 0) console.log(`  … ${n}/${files.length} (${((performance.now() - t0) / 1000).toFixed(0)}초, 실패 ${stat.bad.length})`);
}
if (child) await child.terminate();
srv.close();
const sec = ((performance.now() - t0) / 1000).toFixed(0);
console.log(`PDF 크래시 시험: 파일 ${stat.files}개(변이 포함), 열림 ${stat.opened}, 그린 쪽 ${stat.pages}, 암호 ${stat.password}, 약속한 오류 ${stat.expected}, 알려진 엔진 멈춤 ${stat.known.length}, 실패 ${stat.bad.length} (${sec}초)`);
if (EDIT) console.log(`  주석·폼 저장 왕복: 저장·확인 통과 ${stat.saved}, 저장 거절(파일을 내주지 않음) ${stat.refused.length}${stat.refused.length ? ` — ${stat.refused.slice(0, 20).join(', ')}${stat.refused.length > 20 ? ' …' : ''}` : ''}`);
const list = (a) => (a.length ? ` — ${a.slice(0, 20).join(', ')}${a.length > 20 ? ' …' : ''}` : '');
if (ORG) console.log(`  쪽 정리 왕복: 적용·확인·되돌리기 통과 ${stat.organized}, 적용 거절(문서를 바꾸지 않음) ${stat.orgRefused.length}${list(stat.orgRefused)}, 작성자 잠금 ${stat.locked.length}${list(stat.locked)}`);
if (!canRender) console.log('  (@napi-rs/canvas가 없어 그리기는 건너뛰었다)');
process.exit(stat.bad.length ? 1 : 0);
