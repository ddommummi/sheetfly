// PDF 단위 시험(4-3-1): 글 위치 계산(src/pdf/text.js)과 PDF Worker(src/pdf-worker.js)를 브라우저 없이 Node 대역(tests/pdf-node-env.mjs)으로 돌린다.
//   node --test tests/pdf-unit.mjs
// 시험 문서: tests/fixtures/sample.pdf·sample-cid.pdf·encrypted.pdf (만드는 법은 tests/fixtures/make-pdf-fixtures.py)
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { findInItems, mul, rangeRect, textItems } from '../src/pdf/text.js';
import { isPdfHead } from '../src/format.js';
import { dataServer, loadPdfWorker } from './pdf-node-env.mjs';

const fx = (n) => { const b = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'fixtures', n)); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength); };
const PX = 96 / 72;

// ── 순수 함수 ───────────────────────────────────────────────────────────
test('mul: 단위 행렬과 이동', () => {
  assert.deepEqual(mul([1, 0, 0, 1, 0, 0], [2, 0, 0, 2, 5, 6]), [2, 0, 0, 2, 5, 6]);
  assert.deepEqual(mul([1, 0, 0, -1, 0, 100], [1, 0, 0, 1, 10, 20]), [1, 0, 0, -1, 10, 80]);
});

test('textItems: PDF 좌표(아래가 0)를 쪽 px(위가 0)로 바꾼다', () => {
  const vp = { transform: [PX, 0, 0, -PX, 0, 100 * PX], scale: PX };
  const tc = { items: [{ str: 'Hello', transform: [12, 0, 0, 12, 10, 80], width: 30, height: 12, fontName: 'f', hasEOL: true }, { type: 'beginMarkedContent' }, { str: '', hasEOL: false }],
    styles: { f: { ascent: 0.75 } } };
  const [it, ...rest] = textItems(tc, vp);
  assert.equal(rest.length, 0, '표지와 빈 조각은 뺀다');
  assert.equal(it.s, 'Hello');
  assert.ok(Math.abs(it.x - 10 * PX) < 1e-9 && Math.abs(it.y - 20 * PX) < 1e-9);
  assert.ok(Math.abs(it.h - 12 * PX) < 1e-9 && Math.abs(it.w - 30 * PX) < 1e-9);
  assert.equal(it.a, 0); assert.equal(it.asc, 0.75); assert.equal(it.eol, true);
});

test('rangeRect: 가로 글과 90도 돌린 글', () => {
  const it = { s: 'abcd', x: 10, y: 50, w: 40, h: 10, a: 0, asc: 0.8 };
  assert.deepEqual(rangeRect(it, 1, 3), [20, 42, 20, 10]);
  const r = rangeRect({ ...it, a: Math.PI / 2 }, 0, 4);
  assert.ok(Math.abs(r[2] - 10) < 1e-9 && Math.abs(r[3] - 40) < 1e-9, '돌린 글은 세로로 긴 사각형');
});

test('findInItems: 대소문자, 줄 바뀜 빈칸, 조각에 걸친 찾기, 한도', () => {
  const items = [
    { s: 'Quick Bro', x: 0, y: 10, w: 90, h: 10, a: 0, asc: 0.8, eol: false },
    { s: 'wn fox', x: 90, y: 10, w: 60, h: 10, a: 0, asc: 0.8, eol: true },
    { s: '한국어 문서', x: 0, y: 30, w: 60, h: 10, a: 0, asc: 0.8, eol: false },
  ];
  assert.equal(findInItems(items, 'brown', false).length, 1);
  assert.equal(findInItems(items, 'brown', false)[0].rects.length, 2, '두 조각에 걸치면 사각형 2개');
  assert.equal(findInItems(items, 'brown', true).length, 0);
  assert.equal(findInItems(items, 'fox 한국', false).length, 1, '줄 바뀜 자리에 빈칸 하나');
  assert.equal(findInItems(items, '문서', false).length, 1);
  assert.equal(findInItems(items, 'o', false, 2).length, 2, '한도까지만');
  assert.equal(findInItems(items, '', false).length, 0);
});

test('isPdfHead: 앞 1KB 안의 %PDF-', () => {
  const enc = (s) => new TextEncoder().encode(s);
  assert.equal(isPdfHead(enc('%PDF-1.7\n')), true);
  assert.equal(isPdfHead(enc(`${' '.repeat(500)}%PDF-1.4`)), true, '앞에 쓰레기가 있어도 1KB 안이면 PDF');
  assert.equal(isPdfHead(enc(`${' '.repeat(1100)}%PDF-1.4`)), false);
  assert.equal(isPdfHead(enc('PK\x03\x04')), false);
});

// ── Worker ─────────────────────────────────────────────────────────────
let srv, w;
before(async () => {
  srv = await dataServer();
  w = await loadPdfWorker();
  await w.call('init', { wasmUrl: srv.url });
});
after(async () => { await w?.call('close'); srv?.close(); });

test('열기: 쪽 수와 쪽 크기(96dpi px), 가로 쪽과 돌린 쪽', async () => {
  const r = await w.call('open', { buffer: fx('sample.pdf') });
  assert.equal(r.pageCount, 3);
  const s = [...r.sizes].map(Math.round);
  assert.deepEqual(s, [794, 1123, 1123, 794, 1123, 794], 'A4 세로, A4 가로, 세로 쪽에 /Rotate 90(가로로 보인다)');
  assert.equal(r.meta.encrypted, false);
});

test('그리기: PNG Blob과 배율, 너무 큰 배율은 줄인다', async () => {
  if (!w.canRender) return;
  const r = await w.call('render', { page: 0, scale: 1 });
  assert.equal(r.png.type, 'image/png');
  assert.ok(r.png.size > 1000);
  const head = new Uint8Array(await r.png.slice(0, 4).arrayBuffer());
  assert.deepEqual([...head], [0x89, 0x50, 0x4e, 0x47]);
  assert.equal(r.scale, 1);
  const big = await w.call('render', { page: 1, scale: 40 });
  assert.ok(big.scale < 40, '픽셀 상한(16M)을 넘지 않게 배율을 낮춘다');
});

test('글: 한국어(부분 글꼴)·영문 표준 글꼴, 줄 바뀜', async () => {
  const ko = (await w.call('text', { page: 0 })).items;
  const joined = ko.map((i) => i.s).join('');
  assert.match(joined, /문서 열람 환경 개선 계획/);
  assert.match(joined, /정보화팀/);
  assert.ok(ko.some((i) => i.eol));
  const en = (await w.call('text', { page: 1 })).items.map((i) => i.s).join(' ');
  assert.match(en, /quick brown fox/);
});

test('찾기: 진행 알림으로 결과를 나눠 보내고, 쪽 번호와 사각형을 준다', async () => {
  const got = [];
  const r = await w.call('search', { query: '열람', caseSensitive: false }, (m) => got.push(...m.hits));
  assert.equal(r.done, true); assert.equal(r.total, 3);
  assert.equal(r.hits, got.length);
  assert.ok(got.length >= 2);
  assert.ok(got.every((h) => h.page === 0 && h.rects.length >= 1 && h.rects[0].length === 4));
  const en = await w.call('search', { query: 'SHEETFLY', caseSensitive: false }, () => {});
  assert.equal(en.hits, 1);
  const cs = await w.call('search', { query: 'SHEETFLY', caseSensitive: true }, () => {});
  assert.equal(cs.hits, 0);
});

test('편집은 지원하지 않는다', async () => {
  await assert.rejects(w.call('editInit'), (e) => e.code === 'edit_unsupported');
});

test('글꼴을 넣지 않은 한국어(CID): CMap으로 글을 읽는다', async () => {
  await w.call('open', { buffer: fx('sample-cid.pdf') });
  const items = (await w.call('text', { page: 0 })).items;
  assert.match(items.map((i) => i.s).join(''), /문서 열람 환경 개선 계획/);
  if (w.canRender) assert.ok((await w.call('render', { page: 0, scale: 1 })).png.size > 1000);
});

test('열기 암호: 없으면 password_required, 틀리면 wrong_password, 맞으면 열림', async () => {
  await assert.rejects(w.call('open', { buffer: fx('encrypted.pdf') }), (e) => e.code === 'password_required' && !e.fatal);
  await assert.rejects(w.call('open', { buffer: fx('encrypted.pdf'), password: 'nope' }), (e) => e.code === 'wrong_password');
  const r = await w.call('open', { buffer: fx('encrypted.pdf'), password: 'sheetfly' });
  assert.equal(r.pageCount, 1); assert.equal(r.meta.encrypted, true);
  assert.match((await w.call('text', { page: 0 })).items.map((i) => i.s).join(' '), /Secret page/);
});

test('손상: 머리만 PDF인 파일, 잘린 파일은 corrupt(Worker는 살아 있다)', async () => {
  const fake = new TextEncoder().encode('%PDF-1.7 xxx').buffer;
  await assert.rejects(w.call('open', { buffer: fake }), (e) => e.code === 'corrupt' && !e.fatal);
  const cut = fx('sample.pdf').slice(0, 600);
  await assert.rejects(w.call('open', { buffer: cut }), (e) => ['corrupt', 'no_pages'].includes(e.code) && !e.fatal);
  const r = await w.call('open', { buffer: fx('sample.pdf') });
  assert.equal(r.pageCount, 3, '실패 뒤에도 다음 문서를 연다');
});
