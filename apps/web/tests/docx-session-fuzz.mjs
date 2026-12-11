// DOCX 편집 세션 퍼저(4-2-2): 합성 문서에 무작위 편집(글 넣기·지우기·Enter·Backspace·Delete·범위 지우기·되돌리기·다시 하기)을 하며 매번 검사한다.
//  ① IR 거울의 문단 글 == 모델의 문단 글  ② 증분 재조판 결과 == 같은 IR을 처음부터 조판한 결과(쪽·항목 모두)
//  ③ 캐럿 좌표 → 히트 테스트 → 같은 위치(왕복)  ④ 선택 영역 사각형이 줄 안에 있고 비어 있지 않다
//  폴더(.docx 코퍼스)를 주면 그 파일들로도 한다(큰 문서는 건너뜀).
//  끝에서 저장 → office_oxide로 다시 읽은 글 목록 == 거울 IR 글 목록.     node tests/docx-session-fuzz.mjs [--seed N] [--docs N] [--ops N]
//  4-2-5: 합성 문서 절반쯤에 머리글·바닥글·각주·미주(본문에 참조)를 넣고, 그 문단들도 같은 편집을 받는다(글 목록은 본문·머리글·바닥글·각주·미주 전체로 견준다).
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { makeDocx, p, table, run, noteRef } from './docx-fixtures.mjs';
import { irOf } from './docx-edit-helpers.mjs';
import { rng } from './docx-edit-oracle.mjs';
import { layoutDocument } from '../src/docx/layout.js';
import { DocxEditSession, spansText } from '../src/docx/edit/session.js';
import { createFakeMeasurer } from '../src/docx/measure.js';
import { flattenIr, flattenAll } from '../src/docx/edit/ir.js';
import { EditError } from '../src/docx/edit/model.js';

const argv = process.argv.slice(2), arg = (k, d) => (argv.includes(`--${k}`) ? Number(argv[argv.indexOf(`--${k}`) + 1]) : d);
const ONLY = argv.includes('--only') ? Number(argv[argv.indexOf('--only') + 1]) : -1;
const SEED = arg('seed', 1), DOCS = arg('docs', 40), OPS = arg('ops', 25), CHECK_EVERY = arg('every', 1);
const dir = argv.find((a, i) => !a.startsWith('--') && !argv[i - 1]?.startsWith('--'));
const FILE = argv.includes('--file') ? argv[argv.indexOf('--file') + 1] : null;
const LIMIT = arg('limit', 1e9), MAXB = arg('maxblocks', 500);
const measure = createFakeMeasurer();
const R = rng(SEED);
const WORDS = ['가나다라', 'Hello', 'World', '문단', '긴 문장이 길게 이어지면 줄이 바뀌고 쪽도 넘어갑니다 ', 'abc def ghi', '한글과 English 섞어서 ', '😀', '※'];
const w = () => WORDS[Math.floor(R() * WORDS.length)];
const long = () => Array.from({ length: 1 + Math.floor(R() * 14) }, w).join('');
const BLOCKS = [
  () => p(long()), () => p(long()), () => p(long()), () => p(w(), { heading: 1 }), () => p(long(), { align: 'center' }), () => p(long(), { align: 'right' }),
  () => `<w:p>${run(w())}<w:r><w:rPr><w:b/></w:rPr><w:t>${w()}</w:t></w:r><w:r><w:t xml:space="preserve"> ${w()}</w:t></w:r></w:p>`,
  () => `<w:p><w:r><w:t>${w()}</w:t><w:tab/><w:t>${w()}</w:t><w:br/><w:t>${w()}</w:t></w:r></w:p>`,
  () => '<w:p/>', () => '<w:p/>',
  () => p('   ' + w() + '   '),
  () => `<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr>${run(long())}</w:p>`,
  () => table([[long(), w()], ['', long()], [w(), '']]),
  () => `<w:p><w:r><w:rPr><w:caps/></w:rPr><w:t>${w()}</w:t></w:r></w:p>`,
  () => '<w:p><w:r><w:br w:type="page"/></w:r></w:p>',
];
const POOL = ['a', 'Z', '한', '글', ' ', 'Hello', '세계', '😀', '가나다라 마바사', 'x'.repeat(30), '  ', '\t', long()];

const FMT = [{ bold: true }, { bold: false }, { italic: true }, { underline: true }, { strikethrough: true }, { fontSize: 24 }, { fontSize: 44 }, { color: '#ff0000' }, { highlight: '#ffff00' }, { highlight: null }, { fontName: 'Arial' }, { color: null }];
const PFMT = [{ alignment: 'center' }, { alignment: 'justify' }, { indentLeft: 480 }, { spaceAfter: 200 }, { lineSpacing: 150 }, { firstLine: -240, indentLeft: 480 }];
const canon = (pages) => JSON.stringify(pages.map((pg) => ({ w: pg.width, h: pg.height, no: pg.no, items: pg.items })));
const fails = []; let docs = 0, ops = 0, skipped = 0, zoneOps = 0; const kinds = {}, stats = { relayout: 0, full: 0, reconcile: 0 };

async function one(bytes, rand, label) {
  const full = irOf(bytes);
  let s;
  try { s = await DocxEditSession.open(bytes, full, measure, { readIr: async (b) => irOf(b), layoutDocument }); } catch (e) { if (e instanceof EditError) { skipped++; return; } throw e; }
  const m = s.model;
  const merged = new Set();    // 문단을 합친 적 있는 문단(id): 합치면 뒤 문단 글이 앞 문단 스타일을 따르는데 거울은 뒤 문단의 글자 서식을 그대로 둔다(기존 한계) — 서식 비교에서 뺀다
  const touched = new Set();   // 문단 서식을 입힌 문단(id): 문단 속성은 이것만 저장본과 견준다(빈 문단·목록 문단이 스타일에서 받는 간격은 기존 한계다)
  const checkMirror = () => {
    for (let q = 0; q < m.paragraphCount; q++) {
      const pv = m.paras[q], ent = s.nodes.get(pv.id);
      if (ent && spansText(ent.node.content) !== (pv.text ?? pv.all)) throw new Error(`거울 글 불일치 문단 ${q}: IR ${JSON.stringify(spansText(ent.node.content)).slice(0, 50)} 모델 ${JSON.stringify(pv.text ?? pv.all).slice(0, 50)}`);
    }
  };
  const checkLeak = () => {   // IR의 문단 노드는 모두 살아 있는 문단 조각의 것이어야 한다(없어진 문단의 노드가 남으면 안 된다)
    const live = new Set(m.paras.map((pv) => pv.id));
    for (const b of flattenAll({ ir: s.ir })) if (b.node && b.node.pid !== undefined && (!live.has(b.node.pid) || s.nodes.get(b.node.pid)?.node !== b.node)) throw new Error(`IR에 없어진 문단의 노드가 남았다(live=${live.has(b.node.pid)} 같은 노드=${s.nodes.get(b.node.pid)?.node === b.node} 맵에 있음=${s.nodes.has(b.node.pid)}) pid=${b.node.pid} 글=${JSON.stringify(spansText(b.node.content ?? [])).slice(0, 40)}`);
  };
  const checkLayout = () => {
    const ref = layoutDocument(s.ir, measure, { track: true, headingRuns: s.full.heading_runs ?? {} });
    if (canon(s.pages) !== canon(ref.pages)) {
      let i = 0; while (i < s.pages.length && i < ref.pages.length && canon([s.pages[i]]) === canon([ref.pages[i]])) i++;
      let d = '';
      if (i < s.pages.length && i < ref.pages.length) { const a = s.pages[i].items, b = ref.pages[i].items; let k = 0; while (k < a.length && k < b.length && JSON.stringify(a[k]) === JSON.stringify(b[k])) k++; d = ` 항목 ${k}/${a.length}·${b.length} 증분 ${JSON.stringify(a[k])?.slice(0, 150)} 전체 ${JSON.stringify(b[k])?.slice(0, 150)}`; }
      throw new Error(`증분 조판 ≠ 전체 조판 (쪽 ${s.pages.length} vs ${ref.pages.length}, 처음 다른 쪽 ${i})${d}`);
    }
  };
  const checkGeom = () => {
    // 줄이 있는 문단 몇 개에서 위치 → 캐럿 → 히트 → 캐럿 왕복
    const nav = []; for (let q = 0; q < m.paragraphCount; q++) if (s.navigable(q)) nav.push(q);
    for (let t = 0; t < 4 && nav.length; t++) {
      const q = nav[Math.floor(rand() * nav.length)], len = m.length(q), o = Math.floor(rand() * (len + 1));
      const c = s.caret({ pos: { s: 0, p: q, o, path: null } }).rect;
      if (!c) throw new Error(`문단 ${q} 위치 ${o}의 캐럿이 없다`);
      // 칸 밖으로 넘친 글이 이웃 칸 글과 겹치는 곳은 어느 쪽을 가리켜야 할지 정할 수 없다: 건너뛴다
      const ext = (l) => { const sg = [...l.items, ...(l.trailing ?? [])].filter((i) => i.o0 !== undefined); return sg.length ? [l.x + sg[0].x, l.x + sg.at(-1).x + sg.at(-1).w] : [l.x, l.x]; };
      const mine = s.geo.pageLines(c.page).filter((l) => Math.abs(l.y - c.y) < 0.5 && l.pid === m.paras[q].id).map(ext);
      if (s.geo.pageLines(c.page).some((l) => l.pid !== m.paras[q].id && l.y < c.y + c.h && l.y + l.h > c.y && mine.some(([a, b]) => { const [x0, x1] = ext(l); return x0 < b + 0.5 && x1 > a - 0.5; }))) continue;
      const zone = s.caret({ pos: { s: 0, p: q, o, path: null } }).pos.hf ?? null;   // 머리글·바닥글·각주 문단은 그 영역을 편집 중일 때의 누르기로 견준다
      const h = s.hit({ page: c.page, x: c.x + 0.01, y: c.y + c.h / 2, hf: zone });
      if (!h.pos) throw new Error(`히트 테스트 실패 쪽 ${c.page} (${c.x},${c.y})`);
      const c2 = s.caret({ pos: h.pos }).rect;
      if (process.env.DBG && Math.abs(c2.x - c.x) > 0.6) for (const pp of [q, h.pos.p]) console.log('P', pp, JSON.stringify((s.geo.linesOf(m.paras[pp].id) ?? []).map((x) => ({ pi: x.pi, x: x.ln.x, y: x.ln.y, w: x.ln.w, ls: x.ln.ls, items: x.ln.items.map((i) => [i.k, +i.x.toFixed(1), +i.w.toFixed(1), i.o0, i.o1]), tr: (x.ln.trailing ?? []).map((i) => [i.k, +i.x.toFixed(1), +i.w.toFixed(1), i.o0, i.o1]) }))));
      if (Math.abs(c2.x - c.x) > 0.6 || Math.abs(c2.y - c.y) > 0.6 || c2.page !== c.page) throw new Error(`캐럿 왕복이 다르다 문단 ${q} o=${o} 글=${JSON.stringify(m.text(q)).slice(0, 30)} 맞은편=${JSON.stringify(m.text(h.pos.p)).slice(0, 30)}: (${c.page},${c.x.toFixed(1)},${c.y.toFixed(1)}) → p=${h.pos.p} o=${h.pos.o} (${c2.page},${c2.x.toFixed(1)},${c2.y.toFixed(1)})`);
    }
    if (nav.length) {
      const a = nav[Math.floor(rand() * nav.length)], b = nav[Math.floor(rand() * nav.length)];
      const A = { s: 0, p: Math.min(a, b), o: 0, path: null }, B = { s: 0, p: Math.max(a, b), o: m.length(Math.max(a, b)), path: null };
      const r = s.selrects({ a: A, b: B }).rects;
      if (!r.length && (m.length(A.p) > 0 || A.p !== B.p)) throw new Error(`선택 사각형이 없다 A=${A.p}:${A.o} B=${B.p}:${B.o} lenA=${m.length(A.p)} 문단 ${JSON.stringify(m.text(A.p)).slice(0, 40)} lines=${JSON.stringify((s.geo.linesOf(m.paras[A.p].id) ?? []).map((x) => [x.pi, x.ln.li, x.ln.items.length, (x.ln.trailing ?? []).length]))}`);
      for (const q of r) if (!(q.w > 0 && q.h > 0 && Number.isFinite(q.x) && Number.isFinite(q.y))) throw new Error(`선택 사각형이 이상하다 ${JSON.stringify(q)}`);
      const t = s.text({ a: A, b: B }).text;
      let want = ''; for (let q = A.p; q <= B.p; q++) want += (q > A.p ? '\n' : '') + m.text(q);
      if (t !== want) throw new Error('선택 글이 문단 글을 이은 것과 다르다');
    }
  };
  const check = () => { checkMirror(); checkLeak(); checkLayout(); checkGeom(); };
  try { check(); } catch (e) { fails.push(`${label}: 처음 검사 ${e.message}`); return; }
  for (let i = 0; i < OPS; i++) {
    const nav = []; for (let q = 0; q < m.paragraphCount; q++) if (s.navigable(q) && m.canEdit(q)) nav.push(q);
    if (!nav.length) break;
    const q = nav[Math.floor(rand() * nav.length)], len = m.length(q), k = rand();
    if (len === 0 || (s.nodes.get(m.paras[q].id)?.node.content ?? []).every((c) => c.type !== 'text' || c.text === '\t')) merged.add(m.paras[q].id);   // 빈 문단(또는 탭뿐인 문단)에 넣은 글은 XML에서는 문단 부호·탭 런의 서식(크기·글꼴·색·형광펜 …)을 물려받는데 IR은 그 서식을 주지 않아 거울이 모른다(기존 한계) — 서식 비교에서 뺀다
    const pos = (o) => ({ s: 0, p: q, o, path: null });
    try {
      let kind;
      if (rand() < 0.15) s.mark();
      if (k < 0.22) { kind = 'insert'; await s.insert({ pos: pos(Math.floor(rand() * (len + 1))), text: POOL[Math.floor(rand() * POOL.length)] }); }
      else if (k < 0.25) {   // 연속 입력(되돌리기 한 묶음)
        kind = 'group'; let cur = pos(Math.floor(rand() * (len + 1)));
        for (const ch of ['한', '글', ' ', 'x']) cur = (await s.insert({ pos: cur, text: ch, group: true, fmt: rand() < 0.3 ? { bold: true } : null })).pos;
      } else if (k < 0.28) {   // 한글 조합: 같은 자리의 글을 바꿔 넣는다
        kind = 'comp'; const at = pos(Math.floor(rand() * (len + 1))); let n = 0;
        for (const t of ['ㅎ', '하', '한', '한ㄱ', '한그', '한글']) { await s.insert({ pos: at, text: t, replace: n, group: true }); n = [...t].length; }
      } else if (k < 0.31) {   // 여러 줄 붙여넣기(한 묶음, 저장본을 다시 읽어 맞춘다)
        kind = 'paste'; const n = 2 + Math.floor(rand() * 3); const lines = Array.from({ length: n }, () => POOL[Math.floor(rand() * POOL.length)]);
        await s.paste({ pos: pos(Math.floor(rand() * (len + 1))), text: lines.join(rand() < 0.5 ? '\n' : '\r\n') });
      } else if (k < 0.40) {   // 글자 서식(한 문단 안 또는 몇 문단에 걸쳐)
        kind = 'fmt'; let z = q; if (rand() < 0.3) while (z + 1 < m.paragraphCount && z - q < 2 && m.canEdit(z + 1) && s.navigable(z + 1)) z++;
        const a = Math.floor(rand() * (len + 1)), b = { s: 0, p: z, o: z === q ? Math.min(len, a + 1 + Math.floor(rand() * 8)) : Math.floor(rand() * (m.length(z) + 1)), path: null };
        await s.fmt({ a: pos(a), b, props: FMT[Math.floor(rand() * FMT.length)] });
      } else if (k < 0.45) { kind = 'parafmt'; for (let t = q; t <= Math.min(m.paragraphCount - 1, q + 1); t++) touched.add(m.paras[t].id); await s.parafmt({ a: pos(0), b: { s: 0, p: Math.min(m.paragraphCount - 1, q + Math.floor(rand() * 2)), o: 0, path: null }, props: PFMT[Math.floor(rand() * PFMT.length)] }); }
      else if (k < 0.49) {   // 일치 하나 바꾸기
        kind = 'replace'; const t = m.text(q), o = Math.floor(rand() * (len + 1)), w = [...t].slice(o, o + 1 + Math.floor(rand() * 3)).join('');
        if (w && !/[\t\n]/.test(w)) { const f = s.find({ pos: pos(o), query: w, caseSensitive: true }); if (f.a && m.canEdit(f.a.p)) await s.replace({ a: f.a, b: f.b, text: POOL[Math.floor(rand() * 5)] }); }
      } else if (k < 0.5) { kind = 'replaceall'; const t = [...m.text(q)].slice(0, 2).join(''); if (t && !/[\t\n]/.test(t)) await s.replaceAll({ query: t, text: 'ab', caseSensitive: true }); }
      else if (k < 0.58) { kind = 'delrange'; const a = Math.floor(rand() * (len + 1)), b = Math.min(len, a + 1 + Math.floor(rand() * 6)); await s.delrange({ a: pos(a), b: pos(b) }); }
      else if (k < 0.66) { kind = 'enter'; await s.enter({ pos: pos(Math.floor(rand() * (len + 1))) }); }
      else if (k < 0.74) { kind = 'backspace'; for (const t of [q - 1, q, q + 1]) if (m.paras[t]) merged.add(m.paras[t].id); await s.del({ pos: pos(Math.floor(rand() * (len + 1))), dir: 'back' }); }
      else if (k < 0.80) { kind = 'delete'; for (const t of [q - 1, q, q + 1]) if (m.paras[t]) merged.add(m.paras[t].id); await s.del({ pos: pos(Math.floor(rand() * (len + 1))), dir: 'fwd' }); }
      else if (k < 0.87 && m.cellOf(q)) { kind = 'tab'; const r = s.move({ pos: pos(0), kind: rand() < 0.5 ? 'nextcell' : 'prevcell' }); if (r.a && m.canEdit(r.b.p)) await s.insert({ pos: r.b, text: POOL[Math.floor(rand() * POOL.length)] }); }   // Tab으로 옆 칸에 가서 글 넣기
      else if (k < 0.86) {
        kind = 'cross'; for (const t of [q - 1, q, q + 1]) if (m.paras[t]) merged.add(m.paras[t].id); let z = q; while (z + 1 < m.paragraphCount && z - q < 3 && m.canEdit(z + 1) && s.navigable(z + 1)) z++;
        if (z > q) await s.delrange({ a: pos(Math.floor(rand() * (len + 1))), b: { s: 0, p: z, o: Math.floor(rand() * (m.length(z) + 1)), path: null } });
      } else if (k < 0.94) { kind = 'undo'; await s.undo(); }
      else { kind = 'redo'; await s.redo(); }
      if (process.env.DBGOPS) console.log(`op ${i} ${kind} q=${q} k=${k.toFixed(2)} ids=${m.paras.map((x) => x.id).join(',')} last=${JSON.stringify({ rem: m.last?.removed.map((x) => x.id), add: m.last?.added.map((x) => x.id), hint: m.last?.hint })}`);
      if (process.env.DBGPID) { const e = s.nodes.get(Number(process.env.DBGPID)); console.log('  spans', JSON.stringify((e?.node.content ?? []).map((c) => [c.text, c.bold ? 'B' : '', c._sz ? 'sz' : ''].join('|')))); }
      kinds[kind] = (kinds[kind] ?? 0) + 1; ops++; if (m.partOf(q) > 0) zoneOps++;
    } catch (e) { if (e instanceof EditError && (e.code === 'locked' || e.code === 'not_sibling')) continue; fails.push(`${label}: 편집 ${i} 예외 ${String(e.stack ?? e).slice(0, 300)}`); return; }
    if (i % CHECK_EVERY === 0) { try { check(); } catch (e) { fails.push(`${label}: 편집 ${i}(${[...Object.keys(kinds)].length ? '' : ''}) ${e.message}`); return; } }
  }
  // 저장 → 다시 읽기: 글 목록이 거울 IR과 같아야 한다
  try {
    check();
    const out = await s.save();
    const reIr = irOf(out);
    const after = flattenAll(reIr).filter((b) => b.text).map((b) => b.text);
    const mirror = flattenAll({ ir: s.ir }).filter((b) => b.text).map((b) => b.text);
    if (after.length !== mirror.length || after.some((t, j) => t !== mirror[j])) {
      let j = 0; while (j < after.length && after[j] === mirror[j]) j++;
      throw new Error(`저장 뒤 글이 거울 IR과 다르다(블록 ${j}): 읽은 ${JSON.stringify(after[j])?.slice(0, 60)} / 거울 ${JSON.stringify(mirror[j])?.slice(0, 60)} (개수 ${after.length}/${mirror.length})`);
    }
    // 서식도 같아야 한다: 저장본을 다시 읽은 글자마다의 서식과 문단 서식이 거울 IR과 같다.
    // 글자 단위로 비교한다(탭은 건너뛴다: 저장본은 탭을 따로 두고 거울은 앞 글에 붙인다). 글꼴·크기는 거울 쪽이 편집으로 직접 정한 글자(_sz·_font)만 본다 — 빈 문단에 넣은 글의 기본 글꼴·크기는 기존 한계다.
    const chars = (content) => { const o = []; for (const c of (content ?? []).filter((x) => x.type === 'text')) for (const ch of c.text) if (ch !== '\t') o.push({ ch, c }); return o; };
    const A = flattenAll(reIr).filter((b) => b.text), B = flattenAll({ ir: s.ir }).filter((b) => b.text);
    for (let j = 0; j < A.length; j++) {
      if (A[j].kind === 'heading' || B[j].kind === 'heading') continue;   // 제목 문단의 화면 서식은 제목 스타일과 겹쳐 읽는 값이 다르다(조판이 입힌다)
      if (merged.has(B[j].node.pid)) continue;
      const ca = chars(A[j].node.content), cb = chars(B[j].node.content);
      if (ca.length !== cb.length) throw new Error(`저장 뒤 글자 수가 거울 IR과 다르다(블록 ${j})`);
      for (let i = 0; i < ca.length; i++) {
        const x = ca[i].c, y = cb[i].c, a1 = [!!x.bold, !!x.italic, !!x.underline && x.underline !== 'none', !!x.strikethrough, JSON.stringify(x.color ?? null), JSON.stringify(x.highlight ?? null)], b1 = [!!y.bold, !!y.italic, !!y.underline && y.underline !== 'none', !!y.strikethrough, JSON.stringify(y.color ?? null), JSON.stringify(y.highlight ?? null)];
        // 거울이 "꺼짐"인데 저장본을 다시 읽으면 "켜짐"인 경우는 문자 스타일(w:rStyle)의 굵게 위에 직접 끄기(w:b val=0)를 쓴 것이다: Word는 끄지만 office_oxide 읽기는 스타일을 이긴다(기존 한계)
        for (let t = 0; t < 4; t++) if (a1[t] === true && b1[t] === false) a1[t] = false;
        if (a1.join() !== b1.join() || (y._sz && x.font_size_half_pt !== y.font_size_half_pt) || (y._font && x.font_name !== y.font_name)) throw new Error(`저장 뒤 글자 서식이 거울 IR과 다르다(블록 ${j} ${JSON.stringify(A[j].text).slice(0, 24)} ${i}번째 글자 ${JSON.stringify(ca[i].ch)}): 읽은 ${JSON.stringify([...a1, x.font_size_half_pt, x.font_name])} / 거울 ${JSON.stringify([...b1, y.font_size_half_pt, y.font_name, y._sz, y._font])}`);
      }
      const psig = (n) => JSON.stringify([n.alignment ?? null, n.indent_left_twips ?? 0, n.first_line_indent_twips ?? 0, n.space_before_twips ?? null, n.space_after_twips ?? null, n.line_spacing ?? null]);
      if (touched.has(B[j].node.pid) && psig(A[j].node) !== psig(B[j].node)) throw new Error(`저장 뒤 문단 서식이 거울 IR과 다르다(블록 ${j}): 읽은 ${psig(A[j].node)} / 거울 ${psig(B[j].node)}`);
    }
  } catch (e) { fails.push(`${label}: 끝 검사 ${e.message}`); return; }
  docs++;
  stats.relayout += s.stats.relayout; stats.full += s.stats.full; stats.reconcile += s.stats.reconcile;
}

for (let d = 0; d < (dir ? 0 : DOCS); d++) {
  const n = 5 + Math.floor(R() * 40);
  const blocks = Array.from({ length: n }, () => BLOCKS[Math.floor(R() * BLOCKS.length)]());
  // 머리글·바닥글·각주·미주(4-2-5): 문서 절반쯤에. 각주·미주는 본문 문단에 참조를 단다(참조 문단도 편집할 수 있다)
  const opts = {};
  if (R() < 0.5) {
    const hf = () => Array.from({ length: 1 + Math.floor(R() * 2) }, () => (R() < 0.2 ? '<w:p/>' : p(long().slice(0, 30)))).join('');
    if (R() < 0.7) opts.header = hf();
    if (R() < 0.6) opts.footer = hf();
    for (const kind of ['footnote', 'endnote']) {
      if (R() < 0.5) continue;
      const k = 1 + Math.floor(R() * 3);
      opts[`${kind}s`] = Array.from({ length: k }, () => Array.from({ length: 1 + Math.floor(R() * 2) }, (_, j) => p((j === 0 ? ' ' : '') + long().slice(0, 40))));
      for (let id = 1; id <= k; id++) blocks.splice(Math.floor(R() * (blocks.length + 1)), 0, `<w:p>${run(w())}${noteRef(id, kind)}${run(' ' + w())}</w:p>`);
    }
  }
  if (ONLY >= 0 && d !== ONLY) continue;
  await one(new Uint8Array(makeDocx(blocks.join(''), opts)), rng(SEED * 7919 + d), `문서 ${d}`);
}
if (dir) {
  const files = [];
  const walk = (x) => { for (const f of readdirSync(x)) { const q = join(x, f); if (statSync(q).isDirectory()) walk(q); else if (/\.docx$/i.test(f)) files.push(q); } };
  walk(dir); files.sort();
  let k = 0;
  for (const f of files) {
    if (k >= LIMIT) break;
    if (FILE && !f.includes(FILE)) continue;
    let bytes; try { bytes = new Uint8Array(readFileSync(f)); if (flattenIr(irOf(bytes)).length > MAXB) continue; } catch { continue; }
    k++;
    const h = [...f.split('/').slice(-2).join('/')].reduce((a, c) => (a * 31 + c.charCodeAt(0)) >>> 0, 7);   // 폴더 위치가 아니라 "폴더/파일" 이름으로 시드를 정한다(CI와 로컬이 같은 편집 열을 쓴다)
    await one(bytes, rng(SEED * 131 + h), f.split('/').slice(-2).join('/'));
  }
}
console.log(`세션 퍼저 seed=${SEED}: 문서 ${docs}개(건너뜀 ${skipped}), 편집 ${ops}회(머리글·바닥글·각주 ${zoneOps}) ${JSON.stringify(kinds)}, 증분 ${stats.relayout}·전체 ${stats.full}·조정 ${stats.reconcile}, 실패 ${fails.length}`);
for (const f of fails.slice(0, 8)) console.log('  ✗', f);
process.exitCode = fails.length ? 1 : 0;
