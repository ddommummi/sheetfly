// 4-2-5 시험: 머리글·바닥글·각주·미주 문단 편집, 각주 참조가 든 본문 문단, 빈 표 칸, Tab으로 칸 옮기기.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeDocx, p, table, noteRef, pageBreak } from './docx-fixtures.mjs';
import { irOf } from './docx-edit-helpers.mjs';
import { layoutDocument } from '../src/docx/layout.js';
import { DocxEditSession } from '../src/docx/edit/session.js';
import { DocxEditModel, EditError } from '../src/docx/edit/model.js';
import { flattenAll } from '../src/docx/edit/ir.js';
import { readZip, readPart } from '../src/docx/edit/zip.js';
import { createFakeMeasurer } from '../src/docx/measure.js';

const measure = createFakeMeasurer();
const build = (body, opts) => new Uint8Array(makeDocx(body, opts));
const open = (bytes) => DocxEditSession.open(bytes, irOf(bytes), measure, { readIr: async (b) => irOf(b), layoutDocument });
const texts = (full) => flattenAll(full).filter((b) => b.text).map((b) => b.text);
const at = (s, p, o) => ({ s: 0, p, o, path: null });
/** 부품 k의 첫 문단 번호 */
const first = (m, kind) => m.paras.findIndex((_, i) => m.partKind(i) === kind && m.canEdit(i));
const parts = async (bytes) => { const z = readZip(bytes), out = new Map(); for (const e of z.entries) out.set(e.name, Buffer.from(await readPart(bytes, e)).toString('utf8')); return out; };
const withNote = (text, id = 1, kind = 'footnote') => `<w:p><w:r><w:t xml:space="preserve">${text}</w:t></w:r>${noteRef(id, kind)}<w:r><w:t xml:space="preserve"> 뒤</w:t></w:r></w:p>`;

test('부품 읽기: 머리글·바닥글·각주·미주 문단이 본문 뒤에 이어지고, 구분선 각주는 잠긴다', async () => {
  const bytes = build(withNote('본문') + p('둘째'), { header: p('머리글'), footer: p('바닥글'), footnotes: [[p(' 각주 글'), p('각주 둘째')]], endnotes: [[p(' 미주 글')]] });
  const s = await open(bytes), m = s.model;
  assert.deepEqual(m.parts.map((x) => x.kind), ['document', 'header', 'footer', 'footnote', 'endnote']);
  const rows = m.paras.map((_, i) => [m.partKind(i), m.text(i), m.lock(i) === null]);
  assert.deepEqual(rows.filter((r) => r[2]).map((r) => `${r[0]}:${r[1]}`), ['document:본문 뒤', 'document:둘째', 'header:머리글', 'footer:바닥글', 'footnote: 각주 글', 'footnote:각주 둘째', 'endnote: 미주 글']);
  assert.ok(rows.some((r) => r[0] === 'footnote' && !r[2]), '구분선 각주(-1, 0)는 편집할 수 없다');
  for (let i = 0; i < m.paragraphCount; i++) if (m.canEdit(i)) assert.ok(s.navigable(i), `${rows[i][1]}: 줄이 있다`);
});

test('머리글에 글을 넣으면 모든 쪽에 보이고, 저장본은 머리글 부품만 바뀐다(본문·바닥글 부품은 바이트 그대로)', async () => {
  const bytes = build(p('첫 쪽') + pageBreak + p('둘째 쪽'), { header: p('머리글'), footer: p('바닥글') });
  const s = await open(bytes), m = s.model, h = first(m, 'header');
  assert.equal(s.pageCount, 2);
  // 둘째 쪽 머리글을 두 번 눌러 들어간다
  const band = s.geo.linesOf(m.paras[h].id).find((t) => t.pi === 1).ln;
  const z = s.hit({ page: 1, x: band.x + 5, y: band.y + band.h / 2, enter: true });
  assert.equal(z.pos.hf.k, 'h'); assert.equal(z.pos.p, h); assert.equal(z.pos.hf.pg, 1);
  assert.equal(z.rect.page, 1, '누른 쪽의 머리글에 캐럿');
  const r = await s.insert({ pos: { ...z.pos, o: 3 }, text: '★' });
  assert.equal(m.text(h), '머리글★'); assert.ok(r.pos.hf, '결과 위치도 머리글 영역'); assert.equal(r.rect.page, 1);
  for (const pg of s.pages) assert.ok(pg.items.some((it) => it.k === 'tx' && it.text?.includes('★')) || JSON.stringify(pg.items).includes('★'), `쪽 ${pg.no}에 보인다`);
  const out = await s.save(), a = await parts(bytes), b = await parts(out);
  assert.equal(b.get('word/document.xml'), a.get('word/document.xml'), '본문 부품은 그대로');
  assert.equal(b.get('word/footer1.xml'), a.get('word/footer1.xml'), '바닥글 부품은 그대로');
  assert.notEqual(b.get('word/header1.xml'), a.get('word/header1.xml'));
  assert.deepEqual(texts(irOf(out)), ['첫 쪽', '둘째 쪽', '머리글★', '바닥글']);
  assert.deepEqual(texts(irOf(out)), texts(s.full), '저장본과 편집 중 IR의 글이 같다');
});

test('영역 가리기: 한 번 누르기는 본문만, 두 번 누르기는 영역 안만, 영역 편집 중 바깥 누르기는 본문', async () => {
  const s = await open(build(p('본문 글'), { header: p('머리글'), footer: p('바닥글') })), m = s.model;
  const hl = s.geo.linesOf(m.paras[first(m, 'header')].id)[0].ln, fl = s.geo.linesOf(m.paras[first(m, 'footer')].id)[0].ln;
  assert.equal(s.hit({ page: 0, x: hl.x + 2, y: hl.y + 2 }).pos.hf, undefined, '한 번 누르기는 머리글 자리여도 본문 위치');
  assert.equal(s.hit({ page: 0, x: 300, y: 600, enter: true }).pos, null, '본문 자리 두 번 누르기는 영역이 아니다');
  const f = s.hit({ page: 0, x: fl.x + 2, y: fl.y + 2, enter: true }).pos;
  assert.equal(f.hf.k, 'f');
  const back = s.hit({ page: 0, x: 300, y: 300, hf: f.hf }).pos;
  assert.equal(back.hf, undefined, '영역 편집 중 본문을 누르면 본문 위치');
  const drag = s.hit({ page: 0, x: 300, y: 300, hf: f.hf, drag: true }).pos;
  assert.equal(drag.hf?.k, 'f', '끌기는 영역 안에 머문다');
  // 이동은 영역 안에서만
  assert.equal(s.move({ pos: f, kind: 'docstart' }).pos.p, first(m, 'footer'));
  assert.equal(s.move({ pos: at(s, 0, 0), kind: 'docend' }).pos.p, 0, '본문 끝은 본문 마지막 문단');
  assert.equal(s.move({ pos: { ...f, o: 0 }, kind: 'left' }).pos.p, f.p, '영역 처음에서 왼쪽은 그대로');
  assert.equal(s.move({ pos: at(s, 0, 4), kind: 'right' }).pos.p, 0, '본문 끝에서 오른쪽으로 머리글에 가지 않는다');
  assert.equal(s.move({ pos: at(s, 0, 0), kind: 'down' }).pos.hf, undefined, '아래로 가도 바닥글에 가지 않는다');
});

test('부품을 가로지르는 편집은 거부하고, 영역 처음의 Backspace·끝의 Delete는 아무것도 하지 않는다', async () => {
  const s = await open(build(p('본문'), { header: p('머리'), footer: p('바닥') })), m = s.model, h = first(m, 'header');
  await assert.rejects(() => s.delrange({ a: at(s, 0, 1), b: at(s, h, 1) }), (e) => e instanceof EditError && e.code === 'not_sibling');
  await assert.rejects(() => s.fmt({ a: at(s, 0, 0), b: at(s, h, 2), props: { bold: true } }), (e) => e instanceof EditError && e.code === 'not_sibling');
  const r = await s.del({ pos: s.caret({ pos: at(s, h, 0) }).pos, dir: 'back' });
  assert.equal(r.view, null); assert.equal(m.text(h), '머리'); assert.equal(m.text(0), '본문');
  const r2 = await s.del({ pos: at(s, 0, 2), dir: 'fwd' });
  assert.equal(r2.view, null); assert.equal(m.text(0), '본문');
  assert.equal(m.dirty, false);
});

test('머리글 문단 나누기·합치기·되돌리기, 그리고 다시 읽은 IR과 짝이 맞는다', async () => {
  const bytes = build(p('본문'), { header: p('머리글 하나') });
  const s = await open(bytes), m = s.model, h = first(m, 'header');
  const z = s.caret({ pos: at(s, h, 3) }).pos;
  const e = await s.enter({ pos: z });
  assert.equal(m.text(h), '머리글'); assert.equal(m.text(h + 1), ' 하나'); assert.ok(e.pos.hf);
  await s.insert({ pos: e.pos, text: '둘' });
  assert.deepEqual(texts(irOf(await s.save())), ['본문', '머리글', '둘 하나']);
  await s.undo(); await s.undo();
  assert.equal(m.text(h), '머리글 하나');
  assert.deepEqual(texts(irOf(await s.save())), ['본문', '머리글 하나']);
  await s.redo();
  assert.equal(m.text(h + 1), ' 하나');
  assert.deepEqual(texts(irOf(await s.save())), texts(s.full));
});

test('두 구역이 같은 머리글 부품을 쓰면 한 번 고쳐 두 구역에 다 보인다', async () => {
  const sect = '<w:p><w:pPr><w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="708" w:footer="708"/></w:sectPr></w:pPr></w:p>';
  const bytes = build(p('첫 구역') + sect + p('둘째 구역'), { header: p('같은 머리글') });
  const s = await open(bytes), m = s.model, h = first(m, 'header');
  assert.equal(s.ir.sections.length, 2);
  assert.ok(h >= 0 && m.canEdit(h), '공유 머리글도 편집할 수 있다');
  await s.insert({ pos: s.caret({ pos: at(s, h, 0) }).pos, text: '새 ' });
  assert.equal(s.ir.sections[0].header, s.ir.sections[1].header, '거울은 IR 머리글 하나를 고친다');
  const L = s.geo.linesOf(m.paras[h].id);
  assert.deepEqual([...new Set(L.map((t) => t.pi))], s.pages.map((_, i) => i), '모든 쪽에 머리글 줄이 있다');
  for (const t of L) assert.match(t.ln.items.map((it) => it.text ?? '').join(''), /^새/, `쪽 ${t.pi}의 머리글이 바뀌었다`);
  const re = irOf(await s.save());
  assert.deepEqual(re.ir.sections.map((x) => x.header.content.map((c) => c.content.map((t) => t.text).join('')).join('|')), ['새 같은 머리글', '새 같은 머리글']);
});

test('각주·미주 문단 편집: 번호 표지 뒤 글을 고치고 저장본 각주에 남는다', async () => {
  const bytes = build(withNote('본문') + withNote('미주 쪽', 1, 'endnote'), { footnotes: [[p(' 각주 글')]], endnotes: [[p(' 미주 글')]] });
  const s = await open(bytes), m = s.model, f = first(m, 'footnote'), en = first(m, 'endnote');
  const c = s.caret({ pos: at(s, f, 0) });
  assert.equal(c.pos.hf.k, 'n'); assert.ok(c.rect, '각주 문단에 캐럿');
  await s.insert({ pos: { ...c.pos, o: m.length(f) }, text: '를 고침' });
  await s.insert({ pos: s.caret({ pos: at(s, en, 0) }).pos, text: '앞' });
  assert.equal(s.caret({ pos: at(s, en, 0) }).pos.hf.k, 'e');
  const out = await s.save(), re = irOf(out);
  assert.deepEqual(texts(re), ['본문 뒤', '미주 쪽 뒤', ' 각주 글를 고침', '앞 미주 글']);
  const xml = (await parts(out)).get('word/footnotes.xml');
  assert.match(xml, /<w:footnoteRef\/>/, '번호 표지는 그대로'); assert.match(xml, /w:type="separator"/, '구분선 각주는 그대로');
  // 각주 번호(조판이 단 글)는 문단 글이 아니어서 캐럿 위치를 차지하지 않는다
  const ln = s.geo.linesOf(m.paras[f].id)[0].ln;
  assert.ok(ln.items.some((it) => it.o0 === undefined && /\d/.test(it.text ?? '')), '번호 조각은 위치가 없다');
});

test('각주 참조가 든 본문 문단을 고쳐도 참조는 그대로 남는다', async () => {
  const bytes = build(withNote('참조 앞'), { footnotes: [[p(' 각주')]] });
  const s = await open(bytes), m = s.model;
  assert.equal(m.lock(0), null); assert.equal(m.text(0), '참조 앞 뒤');
  await s.insert({ pos: at(s, 0, 4), text: '글' });       // 참조 자리(o=4, 참조는 글이 아니어서 위치를 차지하지 않는다)
  await s.insert({ pos: at(s, 0, 5), text: '!' });
  await s.del({ pos: at(s, 0, m.length(0)), dir: 'back' });
  const out = await s.save(), xml = (await parts(out)).get('word/document.xml');
  assert.equal((xml.match(/<w:footnoteReference w:id="1"\/>/g) ?? []).length, 1, '참조는 하나 그대로');
  assert.deepEqual(texts(irOf(out)), ['참조 앞글! ', ' 각주']);
  const ref = irOf(out).ir.sections[0].elements[0].content.find((c) => c.type === 'footnote_ref');
  assert.ok(ref, '다시 읽어도 참조가 있다');
});

test('빈 표 칸에 글을 넣으면 칸에 문단이 생기고 저장본에 남는다', async () => {
  const bytes = build(table([['A1', ''], ['', 'B2']]) + p('끝'));
  const s = await open(bytes), m = s.model;
  const empties = m.paras.map((pv, i) => i).filter((i) => !m.text(i) && m.partOf(i) === 0);
  assert.equal(empties.length, 2);
  for (const i of empties) { assert.equal(m.lock(i), null, `빈 칸 ${i} 편집 가능`); assert.ok(s.navigable(i), `빈 칸 ${i}에 캐럿`); }
  const r = await s.insert({ pos: at(s, empties[0], 0), text: 'B1' });
  assert.equal(r.pos.o, 2);
  await s.insert({ pos: at(s, empties[1], 0), text: 'A2' });
  const out = await s.save(), re = irOf(out);
  const T = re.ir.sections[0].elements[0];
  assert.deepEqual(T.rows.map((row) => row.cells.map((c) => (c.content ?? []).map((x) => x.content.map((t) => t.text).join('')).join(''))), [['A1', 'B1'], ['A2', 'B2']]);
});

test('Tab·Shift+Tab: 다음·앞 칸 글 전체를 고르고, 표 밖이면 탭 글자, 끝 칸이면 그대로', async () => {
  const s = await open(build(p('앞') + table([['가나', ''], ['다', '라마']]) + p('뒤'))), m = s.model;
  const idx = (t) => m.paras.findIndex((_, i) => m.text(i) === t);
  let r = s.move({ pos: at(s, idx('가나'), 1), kind: 'nextcell' });
  assert.equal(r.a.p, r.b.p); assert.equal(r.a.o, 0); assert.equal(r.b.o, 0, '빈 칸은 빈 선택');
  r = s.move({ pos: r.b, kind: 'nextcell' });
  assert.deepEqual([r.a.p, r.a.o, r.b.p, r.b.o], [idx('다'), 0, idx('다'), 1], '다음 행 첫 칸');
  r = s.move({ pos: at(s, idx('라마'), 0), kind: 'nextcell' });
  assert.equal(r.pos, null, '마지막 칸');
  r = s.move({ pos: at(s, idx('다'), 0), kind: 'prevcell' });
  assert.equal(r.a.p, r.b.p); assert.equal(m.text(r.b.p), '', '앞 칸(빈 칸)');
  assert.equal(s.move({ pos: at(s, idx('앞'), 0), kind: 'nextcell' }).table, false, '표 밖');
});

test('글이 없는 머리글(빈 문단 하나)에도 글을 넣을 수 있다', async () => {
  const bytes = build(p('본문'), { header: '<w:p/>' });
  const s = await open(bytes), m = s.model, h = m.paras.findIndex((_, i) => m.partKind(i) === 'header');
  assert.equal(m.lock(h), null); assert.ok(s.navigable(h), '빈 머리글에 줄이 있다');
  const z = s.caret({ pos: at(s, h, 0) }).pos;
  assert.equal(z.hf.k, 'h');
  await s.insert({ pos: z, text: '새 머리글' });
  const re = irOf(await s.save());
  assert.deepEqual(texts(re), ['본문', '새 머리글']);
  assert.ok(re.ir.sections[0].header, '저장본에 머리글이 생긴다');
});

test('편집 모델: 부품마다 XML을 따로 내고, 바뀌지 않은 부품은 저장 때 그대로', async () => {
  const bytes = build(p('본문'), { header: p('머리'), footnotes: [[p(' 각주')]] });
  const m = await DocxEditModel.open(bytes, irOf(bytes));
  const k = m.parts.findIndex((x) => x.kind === 'footnote'), f = m.paras.findIndex((_, i) => m.partOf(i) === k && m.canEdit(i));
  m.insertText(f, m.length(f), '!');
  assert.match(m.xml(k), / 각주!/); assert.doesNotMatch(m.xml(0), /각주/);
  const a = await parts(bytes), b = await parts(await m.save());
  assert.equal(b.get('word/header1.xml'), a.get('word/header1.xml'));
  assert.equal(b.get('word/document.xml'), a.get('word/document.xml'));
  assert.notEqual(b.get('word/footnotes.xml'), a.get('word/footnotes.xml'));
  m.undo();
  assert.equal(m.xml(k), a.get('word/footnotes.xml').replace(/^﻿/, ''));
});
