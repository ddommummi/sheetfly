// PDF 단위 시험(4-3-1·4-3-2·4-3-3): 글 위치 계산(src/pdf/text.js)과 PDF Worker(src/pdf-worker.js, 주석·폼은 src/pdf/edit.js,
// 쪽 정리는 src/pdf/organize.js·pages.js(PDFium))를 브라우저 없이 Node 대역(tests/pdf-node-env.mjs)으로 돌린다.
//   node --test tests/pdf-unit.mjs
// 시험 문서: tests/fixtures/sample.pdf·sample-cid.pdf·encrypted.pdf (만드는 법은 tests/fixtures/make-pdf-fixtures.py), form.pdf (make-pdf-form.py)
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { findInItems, mul, rangeRect, textItems } from '../src/pdf/text.js';
import { isPdfHead } from '../src/format.js';
import { dataServer, loadPdfWorker, pagesModule } from './pdf-node-env.mjs';
import { checkPlan } from '../src/pdf/pages.js';
import { assemblyLocked } from '../src/pdf/organize.js';
import { pageRange } from '../src/pdf/organizer.js';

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

test('편집 메시지는 editInit 전에는 받지 않는다', async () => {
  await assert.rejects(w.call('addAnnot', { page: 0, kind: 'ink', strokes: [[1, 1, 2, 2]] }), (e) => e.code === 'edit_failed');
  await assert.rejects(w.call('save'), (e) => e.code === 'edit_failed');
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

// ── 주석·폼 편집(4-3-2) ─────────────────────────────────────────────────
// 저장본은 pdf.js로 직접 다시 열어 본다(Worker의 저장 확인과 따로, 시험이 스스로 확인한다)
const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
const reopen = async (bytes, password) => { const t = getDocument({ data: bytes.slice(), password, verbosity: 0 }); const d = await t.promise; d.destroy = () => t.destroy(); return d; };
const annotsOf = async (d, page) => (await (await d.getPage(page + 1)).getAnnotations()).filter((a) => a.annotationType !== 20);
const samePrefix = (orig, out) => { const o = new Uint8Array(orig); if (out.length < o.length) return false; for (let i = 0; i < o.length; i++) if (out[i] !== o[i]) return false; return true; };

/** PNG의 한 점 색 [r, g, b] (쪽 px 좌표, 배율 1로 그린 그림). */
async function pixel(png, x, y) {
  const { createRequire } = await import('node:module');
  const { loadImage, createCanvas } = createRequire(import.meta.url)('@napi-rs/canvas');
  const img = await loadImage(Buffer.from(await png.arrayBuffer()));
  const c = createCanvas(img.width, img.height); const ctx = c.getContext('2d');
  ctx.drawImage(img, 0, 0);
  return [...ctx.getImageData(Math.round(x), Math.round(y), 1, 1).data.slice(0, 3)];
}

test('주석: 형광펜(메모)·손글씨·글 상자(한국어·영문)를 넣으면 그림에 보이고, 저장하면 원본 뒤에 덧붙는다', async () => {
  const orig = fx('sample.pdf');
  await w.call('open', { buffer: fx('sample.pdf') });
  await w.call('editInit');
  const before = w.canRender ? await w.call('render', { page: 0, scale: 1 }) : null;
  const h = await w.call('addAnnot', { page: 0, kind: 'highlight', rects: [[400, 600, 200, 20], [400, 625, 120, 20]], color: [255, 235, 0], opacity: 0.4, note: '메모입니다' });
  assert.ok(h.key && h.page === 0);
  assert.deepEqual(h.rect.map(Math.round), [400, 600, 200, 45], '돌려준 자리(쪽 px)는 두 사각형을 합친 것');
  await w.call('addAnnot', { page: 0, kind: 'ink', strokes: [[100, 800, 150, 840, 200, 810], [300, 800, 300, 800]], color: [255, 0, 0], thickness: 3 });
  await w.call('addAnnot', { page: 0, kind: 'freetext', box: [100, 900, 260, 40], text: '안녕하세요 hello', fontSize: 14, color: [0, 0, 255] });
  await w.call('addAnnot', { page: 0, kind: 'freetext', box: [100, 960, 260, 40], text: 'plain\nsecond line', fontSize: 12 });
  if (w.canRender) {
    const after = await w.call('render', { page: 0, scale: 1 });
    const [r, g, b] = await pixel(after.png, 590, 610);
    assert.ok(r > 200 && g > 190 && b < 200, `형광펜 자리가 노랗다: ${[r, g, b]}`);
    assert.deepEqual(await pixel(before.png, 590, 610), [255, 255, 255], '전에는 흰 바탕');
  }
  const { bytes, verify } = await w.call('save');
  assert.equal(verify.ok, true); assert.equal(verify.prefix, true); assert.equal(verify.annots, 4);
  assert.ok(samePrefix(orig, bytes), '원본 바이트가 저장본 앞에 그대로 있다(증분 저장)');
  const d = await reopen(bytes);
  assert.equal(d.numPages, 3);
  const a = await annotsOf(d, 0);
  const by = (t) => a.filter((x) => x.subtype === t);
  assert.equal(by('Highlight').length, 1); assert.equal(by('Ink').length, 1); assert.equal(by('FreeText').length, 2);
  assert.equal(by('Highlight')[0].contentsObj.str, '메모입니다', '메모는 형광펜의 Contents');
  assert.equal(by('Highlight')[0].quadPoints.length, 2 * 8, '사각형마다 QuadPoints 8개');
  assert.deepEqual(by('FreeText').map((x) => x.contentsObj.str).sort(), ['plain\nsecond line', '안녕하세요 hello']);
  assert.equal(by('Ink')[0].inkLists.length, 2, '획 2개(점 하나짜리 획 포함)');
  await d.destroy();
});

test('주석: 돌린 쪽(/Rotate 90)에서도 화면에서 고른 자리에 들어간다', async () => {
  await w.call('open', { buffer: fx('sample.pdf') });
  await w.call('editInit');
  const r = await w.call('addAnnot', { page: 2, kind: 'highlight', rects: [[50, 60, 300, 30]] });
  assert.deepEqual(r.rect.map(Math.round), [50, 60, 300, 30], '쪽 px → PDF → 쪽 px 왕복이 같다');
  await w.call('addAnnot', { page: 2, kind: 'freetext', box: [100, 200, 200, 30], text: 'rotated' });
  const { bytes } = await w.call('save');
  const d = await reopen(bytes);
  const ft = (await annotsOf(d, 2)).find((x) => x.subtype === 'FreeText');
  assert.equal(ft.rotation, 90, '글 상자는 쪽과 같이 돌려 화면에서 바로 읽힌다');
  await d.destroy();
});

test('주석: 지우기·되돌리기(removeAnnot·restoreAnnot), 모르는 키는 거절', async () => {
  await w.call('open', { buffer: fx('sample.pdf') });
  await w.call('editInit');
  const a = await w.call('addAnnot', { page: 0, kind: 'ink', strokes: [[10, 10, 50, 50]] });
  const b = await w.call('addAnnot', { page: 0, kind: 'highlight', rects: [[10, 100, 50, 10]] });
  await w.call('removeAnnot', { key: a.key });
  let d = await reopen((await w.call('save')).bytes);
  assert.deepEqual((await annotsOf(d, 0)).map((x) => x.subtype), ['Highlight']);
  await d.destroy();
  await w.call('restoreAnnot', { key: a.key });
  await w.call('removeAnnot', { key: b.key });
  d = await reopen((await w.call('save')).bytes);
  assert.deepEqual((await annotsOf(d, 0)).map((x) => x.subtype), ['Ink']);
  await d.destroy();
  await assert.rejects(w.call('removeAnnot', { key: b.key }), (e) => e.code === 'edit_failed', '이미 지운 것');
  await assert.rejects(w.call('restoreAnnot', { key: 'nope' }), (e) => e.code === 'edit_failed');
  await w.call('removeAnnot', { key: a.key });
  const r = await w.call('save');
  assert.equal(r.verify.unchanged, true, '편집이 모두 없어지면 원본을 그대로 준다');
  assert.ok(samePrefix(fx('sample.pdf'), r.bytes) && r.bytes.length === fx('sample.pdf').byteLength);
});

test('주석: 신뢰할 수 없는 입력은 edit_failed로 거절하고 Worker는 계속 쓴다', async () => {
  await w.call('open', { buffer: fx('sample.pdf') });
  await w.call('editInit');
  const bad = [
    { page: 9, kind: 'ink', strokes: [[1, 1, 2, 2]] }, { page: -1, kind: 'ink', strokes: [[1, 1, 2, 2]] }, { page: 0.5, kind: 'ink', strokes: [[1, 1, 2, 2]] },
    { page: 0, kind: 'nope' }, { page: 0, kind: 'highlight', rects: [] }, { page: 0, kind: 'highlight', rects: [[1, 2, 3]] },
    { page: 0, kind: 'highlight', rects: [[1, 2, -3, 4]] }, { page: 0, kind: 'highlight', rects: [[NaN, 2, 3, 4]] },
    { page: 0, kind: 'highlight', rects: Array.from({ length: 501 }, () => [1, 1, 1, 1]) },
    { page: 0, kind: 'ink', strokes: [[1, 2, 3]] }, { page: 0, kind: 'ink', strokes: [['a', 'b']] }, { page: 0, kind: 'ink', strokes: 'x' },
    { page: 0, kind: 'freetext', box: [1, 1, 10, 10], text: '   ' }, { page: 0, kind: 'freetext', box: [1, 1, 10], text: 'x' },
  ];
  for (const m of bad) await assert.rejects(w.call('addAnnot', m), (e) => e.code === 'edit_failed' && !e.fatal, JSON.stringify(m).slice(0, 80));
  await assert.rejects(w.call('setField', { field: '1R', value: 'x' }), (e) => e.code === 'edit_failed', '폼 목록을 받기 전의 칸');
  // 쪽 밖 좌표·이상한 색·굵기는 받아서 맞춘다(그림을 깨지 않는다)
  await w.call('addAnnot', { page: 0, kind: 'ink', strokes: [[-500, -500, 5000, 5000]], color: [999, -3, 'x'], thickness: 1e9, opacity: 7 });
  assert.equal((await w.call('save')).verify.ok, true);
});

test('주석: 무작위 편집 열(시드 고정) 뒤에도 저장·확인이 맞는다', async () => {
  let seed = 7;
  const rnd = () => { seed = (seed * 1103515245 + 12345) >>> 0; return seed / 2 ** 32; };
  const pick = (a) => a[Math.floor(rnd() * a.length)];
  await w.call('open', { buffer: fx('sample.pdf') });
  await w.call('editInit');
  const live = [], gone = [];
  for (let i = 0; i < 60; i++) {
    const page = Math.floor(rnd() * 3), x = rnd() * 900 - 50, y = rnd() * 1200 - 50;
    const op = rnd();
    if (op < 0.25) live.push((await w.call('addAnnot', { page, kind: 'highlight', rects: [[x, y, rnd() * 300, 4 + rnd() * 30]], note: rnd() < 0.3 ? '메모 ' + i : '' })).key);
    else if (op < 0.45) live.push((await w.call('addAnnot', { page, kind: 'ink', strokes: [[x, y, x + rnd() * 100, y + rnd() * 100, x + rnd() * 50, y]] })).key);
    else if (op < 0.6) live.push((await w.call('addAnnot', { page, kind: 'freetext', box: [x, y, 20 + rnd() * 200, 20 + rnd() * 40], text: pick(['글 상자', 'text', '줄\n바꿈', '(괄호) \\ 역빗금']), fontSize: 6 + rnd() * 30 })).key);
    else if (op < 0.8 && live.length) { const k = live.splice(Math.floor(rnd() * live.length), 1)[0]; await w.call('removeAnnot', { key: k }); gone.push(k); }
    else if (gone.length) { const k = gone.splice(Math.floor(rnd() * gone.length), 1)[0]; await w.call('restoreAnnot', { key: k }); live.push(k); }
    if (i % 20 === 19) {
      const r = await w.call('save');
      assert.equal(r.verify.ok, true, `편집 ${i + 1}번 뒤 저장`);
      const d = await reopen(r.bytes);
      let n = 0; for (let p = 0; p < 3; p++) n += (await annotsOf(d, p)).filter((a) => a.subtype !== 'Popup').length;
      assert.equal(n, live.length, '살아 있는 주석 수만큼 저장된다');
      await d.destroy();
    }
  }
});

test('폼: 칸 목록(종류·자리·읽기 전용)과 값 채우기, 라디오는 하나만, 저장 후 다시 열면 값이 그대로', async () => {
  const orig = fx('form.pdf');
  await w.call('open', { buffer: fx('form.pdf') });
  await w.call('editInit');
  const { fields } = await w.call('forms', { page: 0 });
  const f = (name) => fields.filter((x) => x.name === name);
  assert.deepEqual(fields.map((x) => x.type), ['text', 'text', 'check', 'radio', 'radio', 'choice', 'choice', 'text']);
  assert.equal(f('notes')[0].multiLine, true);
  assert.equal(f('locked')[0].readOnly, true); assert.equal(f('locked')[0].value, 'read only');
  assert.deepEqual(f('size').map((x) => x.value), [false, true], 'L이 켜져 있다');
  assert.deepEqual(f('city')[0].options.map((o) => o.value), ['Seoul', 'Busan', 'Daegu']);
  assert.equal(f('city')[0].combo, true); assert.equal(f('fruits')[0].combo, false);
  const [x, y, ww, hh] = f('name')[0].rect;
  assert.ok(Math.abs(x - 140 * PX) < 1 && Math.abs(ww - 250 * PX) < 1 && Math.abs(hh - 22 * PX) < 1 && y > 0, '자리는 쪽 px');

  await w.call('setField', { field: f('name')[0].id, value: '김동욱 Kim' });
  await w.call('setField', { field: f('notes')[0].id, value: '첫 줄\nsecond' });
  await w.call('setField', { field: f('agree')[0].id, value: true });
  const radio = await w.call('setField', { field: f('size')[0].id, value: true });
  assert.deepEqual(radio.changed, [{ id: f('size')[0].id, value: true }, { id: f('size')[1].id, value: false }], '같은 이름의 다른 라디오는 꺼진다');
  await w.call('setField', { field: f('city')[0].id, value: ['Busan'] });
  await w.call('setField', { field: f('fruits')[0].id, value: ['Cherry'] });
  await assert.rejects(w.call('setField', { field: f('name')[0].id, value: 3 }), (e) => e.code === 'edit_failed');
  await assert.rejects(w.call('setField', { field: f('city')[0].id, value: 'Busan' }), (e) => e.code === 'edit_failed');
  // 다시 받은 목록은 채운 값을 보여 준다(편집을 껐다 켜도 값이 남는다)
  assert.equal((await w.call('forms', { page: 0 })).fields.find((x) => x.name === 'name').value, '김동욱 Kim');

  const { bytes, verify } = await w.call('save');
  assert.equal(verify.ok, true); assert.equal(verify.fields, 7);
  assert.ok(samePrefix(orig, bytes));
  const d = await reopen(bytes);
  const got = Object.fromEntries((await (await d.getPage(1)).getAnnotations()).filter((a) => a.fieldName && !a.radioButton).map((a) => [a.fieldName, a.fieldValue]));
  assert.equal(got.name, '김동욱 Kim'); assert.equal(got.notes, '첫 줄\nsecond'); assert.equal(got.agree, 'Yes');
  assert.deepEqual(got.city, ['Busan']); assert.deepEqual(got.fruits, ['Cherry']); assert.equal(got.locked, 'read only');
  const radios = (await (await d.getPage(1)).getAnnotations()).filter((a) => a.radioButton);
  assert.deepEqual(radios.map((a) => a.fieldValue), ['S', 'S'], '라디오 묶음 값은 S');
  await d.destroy();
});

test('폼: 칸 값을 넣으면 그 칸의 그림이 바뀐다', async () => {
  if (!w.canRender) return;
  await w.call('open', { buffer: fx('form.pdf') });
  await w.call('editInit');
  const { fields } = await w.call('forms', { page: 0 });
  const agree = fields.find((x) => x.name === 'agree');
  const [x, y, ww, hh] = agree.rect;
  const dark = async () => { const png = (await w.call('render', { page: 0, scale: 1 })).png; let n = 0; for (let i = 2; i < ww - 2; i += 2) for (let j = 2; j < hh - 2; j += 2) { const [r] = await pixel(png, x + i, y + j); if (r < 100) n++; } return n; };
  const off = await dark();
  await w.call('setField', { field: agree.id, value: true });
  assert.ok(await dark() > off + 3, '체크 표시가 그려진다');
});

test('암호 문서: 주석을 넣어 저장하면 같은 암호로 열리고 원본 앞부분은 그대로', async () => {
  await w.call('open', { buffer: fx('encrypted.pdf'), password: 'sheetfly' });
  await w.call('editInit');
  await w.call('addAnnot', { page: 0, kind: 'freetext', box: [80, 80, 200, 30], text: '비밀 메모 secret' });
  const { bytes, verify } = await w.call('save');
  assert.equal(verify.ok, true);
  assert.ok(samePrefix(fx('encrypted.pdf'), bytes));
  await assert.rejects(reopen(bytes), (e) => e.name === 'PasswordException', '암호 없이는 열리지 않는다');
  const d = await reopen(bytes, 'sheetfly');
  assert.deepEqual((await annotsOf(d, 0)).map((a) => [a.subtype, a.contentsObj.str]), [['FreeText', '비밀 메모 secret']]);
  assert.ok(!new TextDecoder('latin1').decode(bytes).includes('secret'), '덧붙인 글도 암호화된다');
  await d.destroy();
});

// ── 쪽 정리(4-3-3, PDFium) ─────────────────────────────────────────────
const pagesInit = () => w.call('editInit', { pages: pagesModule, pagesWasm: `${srv.url}pdfedit.wasm` });
/** 문서의 쪽마다 [첫 글, 돌림, 주석 수]. */
async function shape(d) {
  const out = [];
  for (let i = 1; i <= d.numPages; i++) {
    const p = await d.getPage(i);
    const t = (await p.getTextContent()).items.map((x) => x.str).join(' ').trim().split(/\s+/).slice(0, 2).join(' ');
    out.push([t, p.rotate, (await p.getAnnotations()).length]);
  }
  return out;
}
const SAMPLE = [['문서 열람', 0, 0], ['Landscape page', 0, 0], ['Rotated page', 90, 0]];

test('checkPlan: 신뢰할 수 없는 쪽 계획을 거절한다', () => {
  const ok = [{ src: 0, page: 1, rot: 0 }, { src: 1, page: 0, rot: 3 }];
  checkPlan(ok, [3, 1]);
  for (const bad of [[], null, 'x', [{ src: 0, page: 3, rot: 0 }], [{ src: 2, page: 0, rot: 0 }], [{ src: 0, page: 0, rot: 4 }],
    [{ src: 0, page: -1, rot: 0 }], [{ src: 0, page: 0.5, rot: 0 }], [{ src: 0, page: 0, rot: 0 }, { src: 0, page: 0, rot: 1 }], [null]]) {
    assert.throws(() => checkPlan(bad, [3, 1]), (e) => e.code === 'pages_failed', JSON.stringify(bad));
  }
});

test('assemblyLocked: 작성자가 쪽 묶기와 내용 고치기를 모두 막았을 때만 잠금', async () => {
  const { PermissionFlag } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const doc = (p) => ({ getPermissions: async () => p });
  assert.equal(await assemblyLocked(doc(null)), false, '제한 없음');
  assert.equal(await assemblyLocked(doc(new Set([PermissionFlag.PRINT]))), true);
  assert.equal(await assemblyLocked(doc(new Set([PermissionFlag.PRINT, PermissionFlag.ASSEMBLE]))), false);
  assert.equal(await assemblyLocked(doc([PermissionFlag.MODIFY_CONTENTS])), false, '예전 판의 배열');
  assert.equal(await assemblyLocked({ getPermissions: async () => { throw new Error('x'); } }), false);
});

test('pageRange: 새 파일 이름의 쪽 표시', () => {
  const p = (...n) => n.map((k) => ({ src: 0, page: k - 1 }));
  assert.equal(pageRange(p(2, 3, 4)), '쪽 2-4');
  assert.equal(pageRange(p(1, 3, 4)), '쪽 1, 3-4');
  assert.equal(pageRange([{ src: 1, page: 0 }, { src: 0, page: 0 }]), '쪽 2개');
});

test('쪽 정리 메시지는 편집을 켜기 전에는 받지 않는다', async () => {
  await w.call('open', { buffer: fx('sample.pdf') });
  await assert.rejects(w.call('organize', { plan: [{ src: 0, page: 0, rot: 0 }] }), (e) => e.code === 'edit_failed');
});

test('쪽 정리: 순서 바꾸기·돌리기·지우기를 적용하면 문서가 바뀌고, 되돌리기·다시 실행이 된다', async () => {
  await w.call('open', { buffer: fx('sample.pdf') });
  await pagesInit();
  const info = await w.call('pagesInfo');
  assert.deepEqual([info.pageCount, info.locked, info.signed], [3, false, false]);
  const seen = [];
  const r = await w.call('organize', { plan: [{ src: 0, page: 2, rot: 1 }, { src: 0, page: 0, rot: 0 }] }, (p) => seen.push(p.stage));
  assert.equal(r.pageCount, 2);
  assert.equal(r.verify.ok, true);
  assert.ok(seen.includes('apply'), '진행 알림을 보낸다(Worker 멈춤 감시)');
  // 돌린 쪽(원래 90도 + 90도 = 180도)은 쪽 px 크기가 세로 그대로
  assert.deepEqual([...r.sizes].map(Math.round), [794, 1123, 794, 1123]);
  assert.match((await w.call('text', { page: 0 })).items.map((i) => i.s).join(''), /Rotated/);
  const { bytes } = await w.call('save');
  const d = await reopen(bytes);
  assert.deepEqual(await shape(d), [['Rotated page', 180, 0], ['문서 열람', 0, 0]]);
  await d.destroy();
  assert.ok(!new TextDecoder('latin1').decode(bytes).includes('Landscape'), '지운 쪽의 내용은 파일에 남지 않는다(다시 쓰기 저장)');
  const back = await w.call('pagesUndo', { history: r.history, back: true });
  assert.equal(back.pageCount, 3);
  const d2 = await reopen((await w.call('save')).bytes);
  assert.deepEqual(await shape(d2), SAMPLE);
  await d2.destroy();
  assert.equal((await w.call('pagesUndo', { history: r.history, back: false })).pageCount, 2);
  await assert.rejects(w.call('pagesUndo', { history: 999, back: true }), (e) => e.code === 'pages_failed');
});

test('쪽 정리: 다른 PDF의 쪽을 끼워 합치면 그 쪽의 주석·폼도 따라온다', async () => {
  await w.call('open', { buffer: fx('sample.pdf') });
  await pagesInit();
  const s = await w.call('addSource', { buffer: fx('form.pdf') });
  assert.equal(s.pageCount, 1);
  assert.equal(s.sizes.length, 2);
  const th = await w.call('thumb', { src: s.src, page: 0, scale: 0.2 });
  if (w.canRender) assert.ok(th.png.size > 100, '넣을 PDF의 축소판');
  const r = await w.call('organize', { plan: [{ src: 0, page: 0, rot: 0 }, { src: s.src, page: 0, rot: 0 }, { src: 0, page: 1, rot: 0 }, { src: 0, page: 2, rot: 0 }] });
  assert.equal(r.pageCount, 4);
  const d = await reopen((await w.call('save')).bytes);
  const sh = await shape(d);
  assert.deepEqual(sh.map((x) => x[0]), ['문서 열람', 'Name: Notes:', 'Landscape page', 'Rotated page']);
  assert.equal(sh[1][2], 8, '가져온 쪽의 폼 칸·주석 8개');
  await d.destroy();
  await w.call('dropSource', { src: s.src });
  await assert.rejects(w.call('organize', { plan: [{ src: s.src, page: 0, rot: 0 }] }), (e) => e.code === 'pages_failed', '버린 원본은 쓸 수 없다');
});

test('쪽 정리: 고른 쪽 따로 저장(나누기)은 지금 문서를 바꾸지 않는다', async () => {
  await w.call('open', { buffer: fx('sample.pdf') });
  await pagesInit();
  const { bytes } = await w.call('extract', { plan: [{ src: 0, page: 1, rot: 0 }] });
  const d = await reopen(bytes);
  assert.deepEqual(await shape(d), [['Landscape page', 0, 0]]);
  await d.destroy();
  assert.ok(!new TextDecoder('latin1').decode(bytes).includes('Rotated'), '고르지 않은 쪽은 들어가지 않는다');
  assert.equal((await w.call('pagesInfo')).pageCount, 3);
  assert.ok(samePrefix(fx('sample.pdf'), (await w.call('save')).bytes));
});

test('쪽 정리: 아직 저장하지 않은 주석은 먼저 파일에 넣고 쪽과 함께 옮긴다', async () => {
  await w.call('open', { buffer: fx('sample.pdf') });
  await pagesInit();
  await w.call('addAnnot', { page: 0, kind: 'freetext', box: [80, 80, 200, 30], text: '옮겨질 메모' });
  const r = await w.call('organize', { plan: [{ src: 0, page: 1, rot: 0 }, { src: 0, page: 0, rot: 0 }] });
  assert.equal(r.pageCount, 2);
  const d = await reopen((await w.call('save')).bytes);
  assert.deepEqual((await annotsOf(d, 1)).map((a) => [a.subtype, a.contentsObj.str]), [['FreeText', '옮겨질 메모']]);
  assert.equal((await annotsOf(d, 0)).length, 0);
  await d.destroy();
});

test('쪽 정리: 암호 문서는 결과도 같은 암호로만 열린다, 넣을 PDF의 암호는 따로 묻는다', async () => {
  await w.call('open', { buffer: fx('encrypted.pdf'), password: 'sheetfly' });
  await pagesInit();
  await assert.rejects(w.call('addSource', { buffer: fx('encrypted.pdf') }), (e) => e.code === 'password_required');
  await assert.rejects(w.call('addSource', { buffer: fx('encrypted.pdf'), password: 'nope' }), (e) => e.code === 'wrong_password');
  const s = await w.call('addSource', { buffer: fx('sample.pdf') });
  const r = await w.call('organize', { plan: [{ src: s.src, page: 1, rot: 0 }, { src: 0, page: 0, rot: 1 }] });
  assert.equal(r.pageCount, 2);
  const { bytes } = await w.call('save');
  await assert.rejects(reopen(bytes), (e) => e.name === 'PasswordException', '암호 없이는 열리지 않는다');
  const d = await reopen(bytes, 'sheetfly');
  assert.deepEqual(await shape(d), [['Landscape page', 0, 0], ['Secret page', 90, 0]]);
  await d.destroy();
  assert.ok(!new TextDecoder('latin1').decode(bytes).includes('Landscape'), '가져온 쪽도 암호화된다');
  const x = await w.call('extract', { plan: [{ src: 0, page: 1, rot: 0 }] });
  await assert.rejects(reopen(x.bytes), (e) => e.name === 'PasswordException', '나눈 파일도 같은 암호');
});

test('쪽 정리: 잘못된 계획·원본은 pages_failed로 거절하고 문서와 Worker는 그대로다', async () => {
  await w.call('open', { buffer: fx('sample.pdf') });
  await pagesInit();
  for (const plan of [[], [{ src: 0, page: 7, rot: 0 }], [{ src: 0, page: 0, rot: 0 }, { src: 0, page: 0, rot: 0 }], [{ src: 0, page: 0, rot: 9 }], [{ src: 42, page: 0, rot: 0 }], 'x']) {
    await assert.rejects(w.call('organize', { plan }), (e) => e.code === 'pages_failed' && !e.fatal, JSON.stringify(plan));
  }
  await assert.rejects(w.call('addSource', { buffer: new TextEncoder().encode('%PDF-1.4 garbage').buffer }), (e) => !e.fatal);
  assert.equal((await w.call('pagesInfo')).pageCount, 3);
  assert.equal((await w.call('organize', { plan: [{ src: 0, page: 0, rot: 2 }] })).pageCount, 1, '거절 뒤에도 쓸 수 있다');
});

// ── 내용 편집(4-3-4, PDFium) ───────────────────────────────────────────
const contentInit = () => w.call('editInit', { pages: pagesModule, pagesWasm: `${srv.url}pdfedit.wasm`, font: `${srv.url}pdffont.ttf` });
const pageText = async (page) => (await w.call('text', { page })).items.map((i) => i.s).join('|');
/** 쪽 글 가운데 re에 맞는 줄의 가운데 점(쪽 px). 글 항목의 y는 기준선이다. */
async function lineAt(page, re) {
  const it = (await w.call('text', { page })).items.find((i) => re.test(i.s));
  assert.ok(it, `줄 ${re}`);
  return { x: it.x + Math.min(5, it.w / 2), y: it.y - it.h / 2, item: it };
}
/** 단색 PNG(시험용, 압축은 node:zlib) */
async function solidPng(wd, ht, [r, g, b]) {
  const { deflateSync, crc32 } = await import('node:zlib');
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td) >>> 0);
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(wd, 0); ihdr.writeUInt32BE(ht, 4); ihdr[8] = 8; ihdr[9] = 2;
  const raw = Buffer.alloc((wd * 3 + 1) * ht);
  for (let y = 0; y < ht; y++) for (let x = 0; x < wd; x++) raw.set([r, g, b], y * (wd * 3 + 1) + 1 + x * 3);
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
  return new Uint8Array(png);
}
const fontNames = (bytes) => new Set([...new TextDecoder('latin1').decode(bytes).matchAll(/\/(?:BaseFont|FontName)\s*\/([^\s/<>[\]()]+)/g)].map((m) => m[1]));

test('내용 편집 메시지는 편집을 켜기 전에는 받지 않는다', async () => {
  await w.call('open', { buffer: fx('sample.pdf') });
  await assert.rejects(w.call('contentProbe', { page: 0, x: 10, y: 10 }), (e) => e.code === 'edit_failed');
  await assert.rejects(w.call('content', { op: { kind: 'erase', page: 0, box: [0, 0, 10, 10] } }), (e) => e.code === 'edit_failed');
});

test('내용 편집: 줄 고치기는 원래 글꼴을 먼저 쓰고, 없는 글자는 이름을 바꾼 나눔고딕 서브셋을 넣는다, 되돌리기가 된다', async () => {
  await w.call('open', { buffer: fx('sample.pdf') });
  await contentInit();
  const at = await lineAt(0, /추진 배경/);
  const p = await w.call('contentProbe', { page: 0, ...at });
  assert.equal(p.line.text, '1. 추진 배경');
  assert.ok(Math.abs(p.line.rect[0] - at.item.x) < 6 && p.line.rect[2] > 40, `줄 자리(쪽 px): ${p.line.rect}`);
  // 원래 글꼴(문서에 든 부분 글꼴)에 있는 글자만 쓰면 그 글꼴 그대로
  const same = await w.call('content', { op: { kind: 'editLine', page: 0, ref: p.line.ref, text: '1. 배경 추진' } });
  assert.equal(same.info.how, 'original');
  assert.match(await pageText(0), /1\. 배경 추진/);
  // 없는 글자(뷁)는 글꼴을 받아 그 줄을 다시 쓴다. 읽는 순서는 제자리
  const p2 = await w.call('contentProbe', { page: 0, ...(await lineAt(0, /배경 추진/)) });
  const seen = [];
  const r = await w.call('content', { op: { kind: 'editLine', page: 0, ref: p2.line.ref, text: '1. 뷁 추진 배경' } }, (x) => seen.push(x.stage));
  assert.equal(r.info.how, 'embedded');
  const t = await pageText(0);
  assert.match(t, /1\. 뷁 추진 배경/);
  assert.ok(t.indexOf('뷁') < t.indexOf('2. 주요 내용'), '고친 줄은 원래 읽는 순서에 남는다');
  const { bytes } = await w.call('save');
  const names = fontNames(bytes);
  assert.ok(names.has('SheetflyKR-Regular'), `넣은 서브셋 이름: ${[...names]}`);
  assert.ok(![...names].some((n) => /Nanum/.test(n) && !/^[A-Z]{6}\+NanumGothic$/.test(n)), '예약 글꼴 이름을 새로 쓰지 않는다(원본 문서에 든 것만)');
  const back = await w.call('pagesUndo', { history: r.history, back: true });
  assert.equal(back.pageCount, 3);
  assert.match(await pageText(0), /1\. 배경 추진/);
  await w.call('pagesUndo', { history: r.history, back: false });
  assert.match(await pageText(0), /뷁/);
});

test('내용 편집: 새 글(한국어 여러 줄·영문)은 고른 자리에 바로 서서 들어간다, 돌린 쪽에서도', async () => {
  await w.call('open', { buffer: fx('sample.pdf') });
  await contentInit();
  const r = await w.call('content', { op: { kind: 'addText', page: 0, x: 300, y: 700, size: 14, color: [0, 0, 200], text: '새 글 첫 줄\n둘째 줄' } });
  assert.equal(r.pageCount, 3);
  const items = (await w.call('text', { page: 0 })).items;
  const a = items.find((i) => i.s.includes('새 글 첫 줄')), b = items.find((i) => i.s.includes('둘째 줄'));
  assert.ok(a && b, '두 줄 모두 있다');
  assert.ok(Math.abs(a.x - 300) < 3 && a.y > 700 && a.y < 700 + 14 * PX * 1.3, `첫 줄 자리: ${a.x},${a.y}`);
  assert.ok(b.y > a.y + 14, '둘째 줄은 아래');
  await w.call('content', { op: { kind: 'addText', page: 1, x: 100, y: 100, size: 12, text: 'Plain latin' } });
  assert.match(await pageText(1), /Plain latin/);
  // 돌린 쪽(/Rotate 90): 화면에서 가로로 읽히게(글 항목 각도 0)
  await w.call('content', { op: { kind: 'addText', page: 2, x: 120, y: 200, size: 16, text: '돌린 쪽 글' } });
  const rot = (await w.call('text', { page: 2 })).items.find((i) => i.s.includes('돌린 쪽 글'));
  assert.ok(rot && Math.abs(rot.a) < 0.01 && Math.abs(rot.x - 120) < 4, `돌린 쪽 새 글: ${JSON.stringify(rot)}`);
});

test('내용 편집: 그림 넣기·찾기·옮기기·바꾸기·지우기', async () => {
  await w.call('open', { buffer: fx('sample.pdf') });
  await contentInit();
  const red = await solidPng(40, 20, [255, 0, 0]);
  await w.call('content', { op: { kind: 'addImage', page: 0, box: [500, 700, 160, 80], data: red } });
  let p = await w.call('contentProbe', { page: 0, x: 580, y: 740 });
  assert.ok(p.image, '넣은 그림이 잡힌다');
  assert.deepEqual(p.image.rect.map(Math.round), [500, 700, 160, 80]);
  // Node의 pdf.js는 그림 XObject를 캔버스에 그리지 못한다(브라우저 E2E가 본다). 여기서는 파일 안의 그림을 본다
  const widths = async () => new TextDecoder('latin1').decode((await w.call('save')).bytes).split('endobj')
    .map((o) => o.split('stream')[0]).filter((o) => /\/Subtype\s*\/Image/.test(o)).map((o) => Number(/\/Width\s*(\d+)/.exec(o)?.[1]));
  assert.deepEqual(await widths(), [40], '넣은 그림(너비 40) 하나');
  await w.call('content', { op: { kind: 'moveObj', page: 0, ref: p.image.ref, dx: -300, dy: 50 } });
  assert.equal((await w.call('contentProbe', { page: 0, x: 580, y: 740 })).image, undefined, '옛 자리에는 없다');
  p = await w.call('contentProbe', { page: 0, x: 280, y: 790 });
  assert.deepEqual(p.image.rect.map(Math.round), [200, 750, 160, 80], '옮긴 자리');
  await w.call('content', { op: { kind: 'replaceImage', page: 0, ref: p.image.ref, data: await solidPng(10, 10, [0, 0, 255]) } });
  assert.deepEqual(await widths(), [10], '바꾼 그림(너비 10)으로 대신한다(옛 그림은 파일에 남지 않는다)');
  p = await w.call('contentProbe', { page: 0, x: 280, y: 790 });
  await w.call('content', { op: { kind: 'removeObj', page: 0, ref: p.image.ref } });
  assert.equal((await w.call('contentProbe', { page: 0, x: 280, y: 790 })).image, undefined);
  assert.deepEqual(await widths(), []);
  await assert.rejects(w.call('content', { op: { kind: 'addImage', page: 0, box: [0, 0, 10, 10], data: new Uint8Array([1, 2, 3]) } }), (e) => e.code === 'content_failed');
});

test('내용 편집: 영역 지우기는 그 아래 글을 파일에서 실제로 없앤다', async () => {
  await w.call('open', { buffer: fx('sample.pdf') });
  await contentInit();
  const it = (await lineAt(0, /열기 암호/)).item;
  await w.call('content', { op: { kind: 'erase', page: 0, box: [it.x - 4, it.y - it.h, it.w + 8, it.h + 6] } });
  const t = await pageText(0);
  assert.ok(!/열기 암호/.test(t), `지운 줄: ${t}`);
  assert.match(t, /추진 배경/, '다른 줄은 그대로');
  const { bytes } = await w.call('save');
  const d = await reopen(bytes);
  const all = (await (await d.getPage(1)).getTextContent()).items.map((x) => x.str).join('');
  assert.ok(!all.includes('열기 암호'), '저장본에도 없다(덮기만 한 것이 아님)');
  await d.destroy();
});

test('내용 편집: 밑줄·취소선 넣기, 원래 있던 주석 찾기·옮기기·지우기', async () => {
  await w.call('open', { buffer: fx('sample.pdf') });
  await contentInit();
  const it = (await lineAt(0, /추진 배경/)).item;
  const rect = [it.x, it.y - it.h, it.w, it.h * 1.2];
  await w.call('content', { op: { kind: 'markup', page: 0, mark: 'underline', rects: [rect], color: [255, 0, 0] } });
  await w.call('content', { op: { kind: 'markup', page: 0, mark: 'strikeout', rects: [rect] } });
  let d = await reopen((await w.call('save')).bytes);
  assert.deepEqual((await annotsOf(d, 0)).map((a) => a.subtype).sort(), ['StrikeOut', 'Underline']);
  await d.destroy();
  let p = await w.call('contentProbe', { page: 0, x: it.x + 3, y: it.y - it.h / 2 });
  assert.ok(p.annot && p.annot.movable, '주석이 잡힌다');
  const kind = p.annot.kind;
  await w.call('content', { op: { kind: 'moveAnnot', page: 0, ref: p.annot.ref, dx: 0, dy: 300 } });
  p = await w.call('contentProbe', { page: 0, x: it.x + 3, y: it.y - it.h / 2 + 300 });
  assert.equal(p.annot?.kind, kind, '옮긴 자리에서 잡힌다');
  await w.call('content', { op: { kind: 'removeAnnot', page: 0, ref: p.annot.ref } });
  d = await reopen((await w.call('save')).bytes);
  assert.equal((await annotsOf(d, 0)).length, 1);
  await d.destroy();
  await assert.rejects(w.call('content', { op: { kind: 'markup', page: 0, mark: 'squiggly', rects: [rect] } }), (e) => e.code === 'content_failed');
});

test('내용 편집: 아직 저장하지 않은 주석은 먼저 파일에 넣는다, 암호 문서는 같은 암호로 남는다', async () => {
  await w.call('open', { buffer: fx('sample.pdf') });
  await contentInit();
  await w.call('addAnnot', { page: 0, kind: 'ink', strokes: [[100, 800, 150, 840]], color: [255, 0, 0], thickness: 3 });
  await w.call('content', { op: { kind: 'addText', page: 0, x: 300, y: 600, size: 12, text: 'after ink' } });
  let d = await reopen((await w.call('save')).bytes);
  assert.deepEqual((await annotsOf(d, 0)).map((a) => a.subtype), ['Ink']);
  await d.destroy();
  await w.call('open', { buffer: fx('encrypted.pdf'), password: 'sheetfly' });
  await contentInit();
  await w.call('content', { op: { kind: 'addText', page: 0, x: 100, y: 300, size: 12, text: '비밀 문서에 쓴 글' } });
  const { bytes } = await w.call('save');
  await assert.rejects(reopen(bytes), (e) => e.name === 'PasswordException', '암호 없이는 열리지 않는다');
  d = await reopen(bytes, 'sheetfly');
  assert.match((await (await d.getPage(1)).getTextContent()).items.map((x) => x.str).join(''), /비밀 문서에 쓴 글/);
  await d.destroy();
});

test('내용 편집: 신뢰할 수 없는 입력·오래된 참조는 content_failed로 거절하고 문서와 Worker는 그대로다', async () => {
  await w.call('open', { buffer: fx('sample.pdf') });
  await contentInit();
  const p = await w.call('contentProbe', { page: 0, ...(await lineAt(0, /추진 배경/)) });
  await w.call('content', { op: { kind: 'editLine', page: 0, ref: p.line.ref, text: '1. 배경' } });
  const before = await pageText(0);
  const bad = [
    { kind: 'editLine', page: 0, ref: p.line.ref, text: 'stale' },          // 이미 바뀐 줄
    { kind: 'editLine', page: 0, ref: { objs: [99999], sig: 'x' }, text: 'x' },
    { kind: 'editLine', page: 0, ref: { objs: 'x' }, text: 'x' },
    { kind: 'nope', page: 0 }, { kind: 'addText', page: 9, x: 0, y: 0, size: 12, text: 'x' },
    { kind: 'addText', page: 0, x: 'NaN', y: 0, size: 12, text: 'x' }, { kind: 'addText', page: 0, x: 0, y: 0, size: -3, text: 'x' },
    { kind: 'addText', page: 0, x: 0, y: 0, size: 12, text: 'x'.repeat(5000) },
    { kind: 'erase', page: 0, box: [0, 0, 'x', 1] }, { kind: 'markup', page: 0, mark: 'underline', rects: [] },
    { kind: 'removeAnnot', page: 0, ref: { index: 50, sub: 10, rect: [0, 0, 1, 1] } }, null,
  ];
  for (const op of bad) await assert.rejects(w.call('content', { op }), (e) => e.code === 'content_failed' && !e.fatal, JSON.stringify(op)?.slice(0, 80));
  assert.equal(await pageText(0), before, '거절한 편집은 문서를 바꾸지 않는다');
  await w.call('content', { op: { kind: 'addText', page: 0, x: 100, y: 100, size: 12, text: 'still works' } });
  assert.match(await pageText(0), /still works/);
});

test('글 상자(4-3-2)에 한국어가 있으면 저장할 때 모양(/AP)을 넣는다, 원본 앞부분은 그대로', async () => {
  const orig = fx('sample.pdf');
  await w.call('open', { buffer: fx('sample.pdf') });
  await contentInit();
  await w.call('addAnnot', { page: 0, kind: 'freetext', box: [100, 900, 260, 40], text: '안녕하세요 글 상자', fontSize: 14, color: [0, 0, 255] });
  const r = await w.call('save');
  assert.equal(r.appearance, 1);
  assert.ok(!r.appearanceFailed);
  assert.ok(samePrefix(orig, r.bytes), '증분 저장');
  const d = await reopen(r.bytes);
  const ft = (await annotsOf(d, 0)).find((a) => a.subtype === 'FreeText');
  assert.equal(ft.contentsObj.str, '안녕하세요 글 상자');
  assert.ok(ft.hasAppearance, '모양이 있다');
  await d.destroy();
  // 영문만 있는 글 상자는 손대지 않는다
  await w.call('open', { buffer: fx('sample.pdf') });
  await contentInit();
  await w.call('addAnnot', { page: 0, kind: 'freetext', box: [100, 900, 260, 40], text: 'latin only', fontSize: 12 });
  assert.equal((await w.call('save')).appearance, undefined);
});
