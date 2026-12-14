// XLSX 편집(4-4) 단위 시험: 숫자 서식, 입력 해석, 편집 세션(칸·서식·되돌리기·저장·다시 읽기), 수식 계산기(GridCraft WASM), 격자의 TSV.
//   node --test tests/xlsx-edit-unit.mjs     (계산기 시험은 src/wasm/xlsx_calc_bg.wasm이 있어야 한다: scripts/build-xlsx-calc-wasm.sh)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { formatValue } from '../src/xlsx/numfmt.js';
import { parseInput } from '../src/xlsx/input.js';
import { Book } from '../src/xlsx/book.js';
import { key } from '../src/xlsx/ref.js';
import { XlsxSession } from '../src/xlsx/session.js';
import { parseTsv, toTsv, colName } from '../src/xlsx-editor.js';

const fx = (n) => new Uint8Array(readFileSync(new URL(`./fixtures/${n}`, import.meta.url)));
const wasm = new URL('../src/wasm/xlsx_calc_bg.wasm', import.meta.url);
let calcMod = null;
const loadCalc = async () => { if (!calcMod) { calcMod = await import('../src/wasm/xlsx_calc.js'); calcMod.initSync({ module: readFileSync(wasm) }); } return calcMod; };
const hasCalc = existsSync(wasm);

/** 저장본을 다시 읽어 칸 하나: {v, f, s} */
async function reread(bytes) {
  const book = await Book.open(bytes);
  const sheets = [];
  for (let i = 0; i < book.sheets.length; i++) sheets.push(await book.sheet(i));
  return { book, at: (si, r, c) => sheets[si].cells.get(key(r, c)) ?? null };
}

test('숫자 서식: 일반·천 단위·백분율·날짜·시간·조건·글 구역', () => {
  const cases = [
 [1234.567,'General','1234.567'],[0.1+0.2,'General','0.3'],[123456789012,'General','1.23457E+11'],[1e-10,'General','1E-10'],
 [1234.567,'0','1235'],[1234.567,'0.00','1234.57'],[1234567.891,'#,##0','1,234,568'],[1234567.891,'#,##0.00','1,234,567.89'],
 [-1234,'#,##0','-1,234'],[0.256,'0.0%','25.6%'],[0.5,'0%','50%'],[12345,'0.00E+00','1.23E+04'],[0.00012,'0.00E+00','1.20E-04'],
 [1500000,'#,##0"원"','1,500,000원'],[-1500,'"₩"#,##0;"₩"\\-#,##0','₩-1,500'],[-1500,'#,##0;[Red](#,##0)','(1,500)'],
 [0,'#,##0;-#,##0;"-"','-'],[46005,'yyyy-mm-dd','2025-12-14'],[46005,'yyyy"년" m"월" d"일"','2025년 12월 14일'],
 [46005,'aaaa','일요일'],[46005,'aaa','일'],[46005,'dddd','Sunday'],[46005.75,'h:mm AM/PM','6:00 PM'],[46005.75,'[$-412]AM/PM h:mm','오후 6:00'],
 [46005.5,'yyyy-mm-dd hh:mm:ss','2025-12-14 12:00:00'],[1.5,'[h]:mm','36:00'],[0.75,'h:mm','18:00'],[46005,'mmm d, yyyy','Dec 14, 2025'],
 [1234,'00000','01234'],[0.5,'# ?/?','1/2'],[1.25,'# ?/?','1 1/4'],[1234567,'#,##0,"천"','1,235천'],[1234567,'0.0,,"백만"','1.2백만'],
 [1500,'[>=1000]#,##0,"K";0','2K'],[12,'[>=1000]#,##0,"K";0','12'],['abc','@','abc'],['abc','0;0;0;"[" @ "]"','[ abc ]'],
 [1234.5,'_-* #,##0_-;\\-* #,##0_-;_-* "-"_-;_-@_-',' 1,235 '],[0,'_-* #,##0_-;\\-* #,##0_-;_-* "-"_-;_-@_-',' - '],
 [0.123,'0.###','0.123'],[1.5,'0.###','1.5'],[2,'0.##','2.'],[1234.5,'#,##0.00 "원"','1,234.50 원'],[60,'yyyy-mm-dd','1900-02-29'],[61,'yyyy-mm-dd','1900-03-01'],[1,'yyyy-mm-dd','1900-01-01'],
 [5551234,'000-0000','555-1234'],[0.0005,'0.00%','0.05%'],[-0.5,'0%','-50%'],[true,'General','TRUE'],[-3,'0;(0)','(3)'],
];
  for (const [v, c, want] of cases) assert.equal(formatValue(v, c).text, want, `${JSON.stringify(v)} ${c}`);
});

test('입력 해석: 수·쉼표·₩·%·날짜·참거짓·오류·수식·작은따옴표', () => {
  assert.deepEqual(parseInput('1234'), { kind: 'n', v: 1234 });
  assert.deepEqual(parseInput('1,234'), { kind: 'n', v: 1234, autoFmt: { id: 3, code: '#,##0' } });
  assert.equal(parseInput('12,34').kind, 's', '세 자리씩이 아닌 쉼표는 글');
  assert.equal(parseInput('₩5,000').v, 5000);
  assert.equal(parseInput('25%').v, 0.25);
  assert.equal(parseInput('(15)').v, -15);
  assert.equal(parseInput('2025-12-14').v, 46005);
  assert.equal(parseInput('2025년 12월 14일').v, 46005);
  assert.equal(parseInput('2025-02-30').kind, 's', '없는 날짜는 글');
  assert.deepEqual(parseInput('true'), { kind: 'b', v: true });
  assert.deepEqual(parseInput('#N/A'), { kind: 'e', v: { error: '#N/A' } });
  assert.deepEqual(parseInput('=SUM(A1:A3)'), { kind: 'f', f: 'SUM(A1:A3)' });
  assert.deepEqual(parseInput("'0012"), { kind: 's', v: '0012' });
  assert.deepEqual(parseInput(''), { kind: 'blank' });
});

test('격자 붙여 넣기 글(TSV)과 열 이름', () => {
  assert.deepEqual(parseTsv('a\tb\r\nc\td\r\n'), [['a', 'b'], ['c', 'd']]);
  assert.deepEqual(parseTsv('"x\ny"\t"say ""hi"""'), [['x\ny', 'say "hi"']]);
  assert.deepEqual(parseTsv('one'), [['one']]);
  const rows = [['a\tb', '1'], ['"q"', '줄\n바꿈']];
  assert.deepEqual(parseTsv(toTsv(rows)), rows);
  assert.deepEqual([0, 25, 26, 27, 701, 702, 16383].map(colName), ['A', 'Z', 'AA', 'AB', 'ZZ', 'AAA', 'XFD']);
});

test('편집 세션(계산기 없이): 칸 고치기·자동 서식·서식·되돌리기·다시 실행·잠금·저장 뒤 다시 읽기', async () => {
  const s = await XlsxSession.open(fx('sample.xlsx'), {});
  assert.equal(s.calcState, 'none', '수식이 없으면 계산기를 받지 않는다');
  assert.deepEqual(s.sheets().map((x) => x.name), ['매출', '넓은 시트', 'Third']);
  assert.equal(s.cell(0, 0, 0).input, '항목');
  assert.equal(s.cell(0, 1, 1).input, '100');
  let r = await s.set(0, [{ r: 1, c: 1, text: '150' }, { r: 9, c: 0, text: '새 글' }, { r: 9, c: 1, text: '2026-01-02' }, { r: 9, c: 2, text: '1,234' }]);
  assert.equal(r.changed.length, 4);
  const view = (r0, c0) => r.changed.find(([, rr, cc]) => rr === r0 && cc === c0);
  assert.equal(view(1, 1)[3], '150.00', '원래 서식(#,##0.00)을 지킨다');
  assert.equal(view(9, 1)[3], '2026-01-02', '날짜를 치면 날짜 서식');
  assert.equal(view(9, 2)[3], '1,234', '쉼표를 치면 천 단위 서식');
  r = await s.format(0, { r0: 0, c0: 0, r1: 0, c1: 1 }, { b: true, color: 'C00000', fill: 'FFEE00', h: 'center' });
  const st = s.styles.view(r.changed[0][4]);
  assert.equal(st.b, true); assert.equal(st.color, 'C00000'); assert.equal(st.bg, 'FFEE00'); assert.equal(st.h, 'center');
  r = await s.format(0, { r0: 2, c0: 2, r1: 2, c1: 2 }, { numFmt: 'thousands' });
  assert.equal(r.changed[0][3], '0', '0.256을 천 단위로');
  // 되돌리기 두 번 → 서식 둘 취소, 다시 실행 한 번
  r = await s.undoOp(); assert.equal(r.changed[0][3], '25.6%');
  await s.undoOp(); await s.redoOp();
  assert.equal(s.status().canUndo, true); assert.equal(s.status().canRedo, true);
  // 병합 안쪽 칸은 고칠 수 없다
  assert.match(s.lockReason(0, 5, 1), /병합/);
  r = await s.set(0, [{ r: 5, c: 1, text: 'x' }]).catch((e) => e);
  assert.equal(r.code, 'edit_locked');
  const out = await s.save();
  const { at } = await reread(out);
  assert.equal(at(0, 1, 1).value, 150);
  assert.equal(at(0, 9, 0).value, '새 글');
  assert.equal(at(0, 9, 1).value, 46024);
  assert.equal(at(0, 3, 3).value, 330, '고치지 않은 칸은 그대로');
  assert.equal(at(1, 1, 6).value, '행2-가가', '다른 시트도 그대로');
  const back = await XlsxSession.open(out, {});
  assert.equal(back.styles.view(back.state(0, key(0, 0)).s).b, true, '굵게가 저장됐다');
  assert.equal(back.cell(0, 9, 2).input, '1234');
});

test('편집 세션(GridCraft 계산기): 받기 전 고친 칸 다시 계산, 새 수식·시트 사이 참조·되돌리기, 못 쓰는 수식 거절, 저장', { skip: !hasCalc && 'xlsx_calc_bg.wasm 없음' }, async () => {
  const s = await XlsxSession.open(fx('formulas.xlsx'), { loadCalc });
  assert.equal(s.calcState, 'loading', '수식이 있으면 곧바로 계산기를 받기 시작한다');
  await s.set(0, [{ r: 1, c: 1, text: '4' }]);                       // 계산기를 받기 전에 고친다: 사과 수량 3 → 4
  const changed = s.viewsOf(await s.calcReady);
  assert.equal(s.calcState, 'ready');
  const shown = (si, r, c) => changed.find(([a, b, d]) => a === si && b === r && d === c)?.[3];
  assert.equal(shown(0, 1, 3), '4000');
  assert.equal(shown(0, 4, 3), '21,000');
  assert.equal(shown(1, 0, 0), '21000', '다른 시트의 참조도 다시 계산');
  assert.equal(shown(1, 1, 0), '21,000');
  let r = await s.set(0, [{ r: 5, c: 3, text: '=AVERAGE(D2:D4)' }]);
  assert.equal(r.changed.find(([, a, b]) => a === 5 && b === 3)[3], '7000');
  assert.equal(s.cell(0, 5, 3).input, '=AVERAGE(D2:D4)');
  r = await s.set(0, [{ r: 2, c: 2, text: '3000' }]);                  // 배 단가 → 금액·합계·평균·요약이 함께 바뀐다
  assert.ok(r.changed.some(([si, a, b, t]) => si === 1 && a === 0 && b === 0 && t === '26000'));
  r = await s.undoOp();
  assert.ok(r.changed.some(([si, a, b, t]) => si === 1 && a === 0 && b === 0 && t === '21000'), '되돌리면 계산 결과도 돌아온다');
  assert.equal((await s.set(0, [{ r: 6, c: 3, text: '=SUM((' }]).catch((e) => e)).code, 'bad_formula');
  assert.equal((await s.set(0, [{ r: 6, c: 3, text: '=LET(x,1,x)' }]).catch((e) => e)).code, 'bad_formula');
  await s.set(0, [{ r: 6, c: 3, text: '=XLOOKUP("배",A2:A4,D2:D4)' }]);
  const out = await s.save();
  const { book, at } = await reread(out);
  assert.equal(at(0, 6, 3).value, 10000, '계산 값을 함께 저장한다');
  assert.match(String(at(0, 6, 3).f?.text ?? at(0, 6, 3).f), /_xlfn\.XLOOKUP/, '새 함수는 파일 철자로');
  assert.equal(at(1, 0, 0).value, 21000);
  assert.equal(book.has('xl/calcChain.xml'), false);
});
