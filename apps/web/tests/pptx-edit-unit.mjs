// PPTX 편집(4-5) 단위 시험: 편집 세션(덧칠 층·되돌리기·저장)과 편집 화면의 순수 함수를 Node에서 확인한다.
//   node --test tests/pptx-edit-unit.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parsePptx } from '../src/docx/pptx.js';
import { openZip } from '../src/docx/zip.js';
import { rewriteZip } from '../src/docx/edit/zip.js';
import { PptxSession, summary } from '../src/pptx/session.js';
import { xtree } from '../src/pptx/xml.js';
import { readParas, writeParas } from '../src/pptx/text.js';
import { hitShape, findEntry, readEditor } from '../src/pptx-editor.js';
import { editDeck } from './pptx-edit-deck.mjs';

const sample = () => new Uint8Array(readFileSync(new URL('./fixtures/sample.pptx', import.meta.url)));
const dec = new TextDecoder();
const open = async (b) => PptxSession.open(b ?? await editDeck(), { parsePptx });
const partText = async (bytes, name) => dec.decode(await openZip(bytes).read(name));
const PNG = Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAYAAAD0In+KAAAAEUlEQVR4nGP4z8DwnwEJMAEAH4IC/n8fGNIAAAAASUVORK5CYII=', 'base64'));
const textOf = (sec, i) => (sec.elements[i].content ?? []).map((p) => (p.content ?? []).map((r) => r.text ?? '').join('')).join('\n');

test('색인: 도형 경로·종류·잠금 이유', async () => {
  const s = await open();
  const ix = s.index(1);
  assert.deepEqual(ix.map((e) => [e.path, e.kind]), [['0', 'sp'], ['1', 'sp'], ['2', 'grpSp'], ['3', 'tbl'], ['4', 'graphicFrame']]);
  assert.equal(ix[1].move, false); assert.equal(ix[1].why, 'rot');
  assert.equal(ix[4].lock, 'object');
  assert.deepEqual(ix[2].kids.map((e) => e.path), ['2/0', '2/1']);
  // 그룹 자식 상자는 그룹 변환(chExt 두 배)을 거친 절대 좌표
  assert.deepEqual(ix[2].kids[1].box, { x: 2743200, y: 3200400, w: 1828800, h: 914400 });
  assert.equal(ix[3].cells.length, 4);
});

test('글 읽기: 줄바꿈·필드·잠긴 문단·빈 문단', async () => {
  const s = await open();
  const t = await s.getText(1, '0', null);
  assert.deepEqual(t.paras.map((p) => [p.pi, p.locked, p.runs.map((r) => r.k).join(',')]), [[0, false, 'r,br,r,fld'], [1, true, 'r'], [2, false, '']]);
  assert.equal(t.paras[0].align, 'center');
  assert.deepEqual(t.paras[0].runs[2].d, { sz: 20, b: true, i: false, u: false, color: 'FF0000', font: 'Calibri' });
});

test('글 고치기: 원래 서식·필드·줄바꿈·잠긴 문단을 지키고 새 글은 앞 조각 서식을 잇는다', async () => {
  const s = await open();
  const r = await s.setText(1, '0', null, [
    { pi: 0, runs: [{ k: 'r', t: '가<&>', ref: [0, 1] }, { k: 'br', ref: [0, 2] }, { k: 'r', t: '나다', ref: [0, 3] }, { k: 'r', t: '새', ref: null, fmt: { i: true, sz: 30, color: '00FF00' } }, { k: 'fld', ref: [0, 4] }] },
    { pi: 1, keep: true, runs: [] },
    { pi: null, runs: [{ k: 'r', t: '끝', ref: null }] },
  ]);
  assert.deepEqual(r.slides, [1]);
  const xml = await s.text('ppt/slides/slide2.xml');
  assert.match(xml, /<a:t>가&lt;&amp;&gt;<\/a:t>/);
  assert.match(xml, /<a:br><a:rPr lang="ko-KR" sz="2000"\/><\/a:br>/);
  assert.match(xml, /b="1"[^>]*><a:solidFill><a:srgbClr val="FF0000"\/><\/a:solidFill><\/a:rPr><a:t>나다/, '원래 굵게·빨강 유지');
  assert.match(xml, /<a:rPr[^>]* sz="3000"[^>]* i="1"[^>]*>|<a:rPr[^>]* i="1"[^>]* sz="3000"/, '새 조각 서식');
  assert.match(xml, /<a:srgbClr val="00FF00"\/>/);
  assert.match(xml, /<a:fld id="\{11111111-2222-3333-4444-555555555555\}" type="slidenum">/);
  assert.match(xml, /<x:m xmlns:x="urn:example:math"\/>/, '잠긴 문단 원문 그대로');
  assert.match(xml, /<a:bodyPr wrap="square" lIns="91440"\/><a:lstStyle\/>/, 'bodyPr·lstStyle 유지');
  assert.equal(textOf(s.sections[1], 0).split('\n').at(-1), '끝');
});

test('잠긴 문단을 바꾸려 하면(keep 없이) 거절한다', async () => {
  const s = await open();
  await assert.rejects(() => s.setText(1, '0', null, [{ pi: 1, keep: true, runs: [] }, { pi: 0, keep: true, runs: [] }]));
});

test('표 칸 글 고치기는 그 칸만 바꾼다', async () => {
  const s = await open();
  await s.setText(1, '3', { r: 1, c: 0 }, [{ pi: 0, runs: [{ k: 'r', t: '바뀐칸', ref: [0, 0] }] }]);
  const xml = await s.text('ppt/slides/slide2.xml');
  assert.match(xml, /칸1[\s\S]*칸2[\s\S]*바뀐칸[\s\S]*칸4/);
  assert.doesNotMatch(xml, /칸3/);
});

test('옮기기·크기: xfrm이 없는 자리 표시자에는 xfrm을 넣고, 그룹 안 도형은 그룹 좌표로 되돌린다', async () => {
  const s = await open(sample());
  await s.setBox(0, '0', { x: 100000, y: 200000, w: 3000000, h: 1000000 });
  const xml = await s.text('ppt/slides/slide1.xml');
  assert.match(xml, /<p:spPr><a:xfrm><a:off x="100000" y="200000"\/><a:ext cx="3000000" cy="1000000"\/><\/a:xfrm><\/p:spPr>/);
  assert.deepEqual(s.index(0)[0].box, { x: 100000, y: 200000, w: 3000000, h: 1000000 });

  const g = await open();
  await g.setBox(1, '2/1', { x: 2743200 + 914400, y: 3200400, w: 914400, h: 914400 });
  const gx = await g.text('ppt/slides/slide2.xml');
  assert.match(gx, /name="G2"[\s\S]*?<a:off x="1371600" y="0"\/><a:ext cx="457200" cy="457200"\/>/, '그룹 배율(2배)을 되돌린 자식 좌표');
});

test('회전한 도형·개체는 옮기지 않는다', async () => {
  const s = await open();
  const r1 = await s.setBox(1, '1', { x: 0, y: 0, w: 100, h: 100 }).catch((e) => e);
  assert.equal(r1.code ?? r1.constructor?.name, r1.code ? 'locked' : 'EditError');
  assert.equal(s.status().dirty, false);
});

test('그림 바꾸기: 새 media·rels·Content_Types를 더하고 그림 비율에 맞춰 가운데 둔다', async () => {
  const s = await open(sample());
  const pic = s.index(3).find((e) => e.kind === 'pic');
  assert.ok(pic, '넷째 슬라이드의 그림');
  await s.setImage(3, pic.path, PNG, { w: 2, h: 1 });
  const out = await s.save();
  const z = openZip(out);
  const media = z.names().filter((n) => /^ppt\/media\//.test(n));
  assert.ok(media.length >= 2);
  const rels = await partText(out, 'ppt/slides/_rels/slide4.xml.rels');
  const ct = await partText(out, '[Content_Types].xml');
  assert.match(ct, /Extension="png"/);
  const nb = s.index(3).find((e) => e.path === pic.path).box;
  assert.ok(Math.abs(nb.w / nb.h - 2) < 0.01, `2:1 비율 ${nb.w}x${nb.h}`);
  assert.ok(nb.x >= pic.box.x && nb.x + nb.w <= pic.box.x + pic.box.w + 1);
  const xml = await partText(out, 'ppt/slides/slide4.xml');
  const rid = xml.match(/r:embed="(rId\d+)"/)[1];
  assert.match(rels, new RegExp(`Id="${rid}"[^>]*Target="\\.\\./media/`));
});

test('서식 단추(도형 전체): 굵게 토글은 모든 조각에 같은 값을 쓴다', async () => {
  const s = await open();
  await s.formatShape(1, '0', null, { b: 'toggle' });
  const t = await s.getText(1, '0', null);
  assert.ok(t.paras[0].runs.filter((r) => r.k === 'r').every((r) => r.d.b === true));
  assert.equal(t.paras[1].locked, true, '잠긴 문단은 그대로');
  await s.formatShape(1, '0', null, { b: 'toggle' });
  const t2 = await s.getText(1, '0', null);
  assert.ok(t2.paras[0].runs.filter((r) => r.k === 'r').every((r) => r.d.b === false));
});

test('되돌리기·다시 실행·저장 확인', async () => {
  const b = await editDeck();
  const s = await open(b);
  const before = await s.text('ppt/slides/slide2.xml');
  await s.setBox(1, '0', { x: 0, y: 0, w: 914400, h: 914400 });
  await s.setText(1, '2/0', null, [{ pi: 0, runs: [{ k: 'r', t: 'L', ref: [0, 0] }] }]);
  assert.deepEqual(s.status(), { canUndo: true, canRedo: false, dirty: true });
  await s.undo(); await s.undo();
  assert.equal(await s.text('ppt/slides/slide2.xml'), before);
  assert.equal(s.status().dirty, false);
  await s.redo();
  const out = await s.save();
  const back = await parsePptx(out, { index: true });
  assert.deepEqual(summary(back.ir.sections, back.slides), summary(s.sections, s.slides));
  // 고치지 않은 부분은 바이트까지 같다
  const zo = openZip(b), zn = openZip(out);
  for (const n of zo.names()) if (n !== 'ppt/slides/slide2.xml') assert.deepEqual(Buffer.from(await zn.read(n)), Buffer.from(await zo.read(n)), n);
});

test('rewriteZip: 없던 이름은 새 항목으로 더한다', async () => {
  const b = sample();
  const out = await rewriteZip(b, new Map([['ppt/media/new1.png', PNG]]));
  const z = openZip(out);
  assert.ok(z.names().includes('ppt/media/new1.png'));
  assert.deepEqual(Buffer.from(await z.read('ppt/media/new1.png')), Buffer.from(PNG));
  assert.equal(z.names().length, openZip(b).names().length + 1);
});

test('글 모델 왕복: readParas → writeParas(바꾸지 않음)는 원문과 같다', () => {
  const xml = '<p:txBody xmlns:a="a"><a:bodyPr/><a:p><a:pPr algn="r"/><a:r><a:rPr b="1"/><a:t>x</a:t></a:r><a:br/><a:r><a:rPr/><a:t>y</a:t></a:r><a:endParaRPr/></a:p></p:txBody>';
  const t = xtree(xml);
  const orig = readParas(xml, t.kids[0]);
  const model = orig.map((p, pi) => ({ pi, runs: [...p.kids].map(([ki, k]) => ({ k: k.k, t: k.t, ref: [pi, ki] })) }));
  const outp = writeParas(orig, model, 'a');
  assert.equal(outp, '<a:p><a:pPr algn="r"/><a:r><a:rPr b="1"/><a:t>x</a:t></a:r><a:br/><a:r><a:rPr/><a:t>y</a:t></a:r><a:endParaRPr/></a:p>');
});

test('누른 자리의 도형: 맨 위 도형, 그룹은 처음엔 통째로·다시 누르면 안쪽', async () => {
  const s = await open();
  const list = s.index(1);
  assert.equal(hitShape(list, 1000000, 1000000, 0, null).path, '0');
  assert.equal(hitShape(list, 3000000, 3300000, 0, null).path, '2');
  assert.equal(hitShape(list, 3000000, 3300000, 0, { path: '2' }).path, '2/1');
  assert.equal(hitShape(list, 1000000, 3300000, 0, { path: '2/1' }).path, '2/0');
  assert.equal(hitShape(list, 10, 10, 0, null), null);
  assert.equal(findEntry(list, '2/1').kind, 'sp');
});

// ── 편집 상자 DOM → 문단 모델(작은 가짜 DOM) ──────────────────────────
const el = (tag, data = {}, kids = []) => { const n = { nodeType: 1, tagName: tag, dataset: data, childNodes: [], parentNode: null, nextSibling: null }; kids.forEach((k) => add(n, k)); return n; };
const tx = (s) => ({ nodeType: 3, data: s, parentNode: null, nextSibling: null });
function add(p, k) { const last = p.childNodes.at(-1); if (last) last.nextSibling = k; k.parentNode = p; p.childNodes.push(k); }

test('편집 상자 읽기: 조각 출처·줄바꿈·필드·잠긴 문단·자리 채움 br·새 서식', () => {
  const root = el('DIV', {}, [
    el('DIV', { pi: '0' }, [el('SPAN', { ref: '0.1' }, [tx('가'), el('SPAN', { b: '1' }, [tx('굵')])]), el('BR', { ref: '0.2' }), el('SPAN', { ref: '0.4', k: 'fld' }, [tx('2')])]),
    el('DIV', { pi: '1', keep: '1' }, [el('SPAN', { ref: '1.0' }, [tx('수식')])]),
    el('DIV', { pi: '0' }, [el('SPAN', { ref: '0.1' }, [tx('나눔')]), el('BR')]),
    el('DIV', {}, [el('BR')]),
  ]);
  const m = readEditor(root);
  assert.deepEqual(m, [
    { pi: 0, keep: false, runs: [{ k: 'r', t: '가', ref: [0, 1], fmt: undefined }, { k: 'r', t: '굵', ref: [0, 1], fmt: { b: true } }, { k: 'br', ref: [0, 2] }, { k: 'fld', ref: [0, 4] }] },
    { pi: 1, keep: true, runs: [] },
    { pi: 0, keep: false, runs: [{ k: 'r', t: '나눔', ref: [0, 1], fmt: undefined }] },
    { pi: null, keep: false, runs: [] },
  ]);
});
