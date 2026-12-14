// E2E(XLSX 칸 편집, 4-4): tests/fixtures의 XLSX를 실제 Chromium에서 (CSP 헤더 포함) 열어 격자 편집을 검증한다.
//   node tests/e2e-xlsx-edit.mjs        (먼저 npm run build)
// 확인하는 것: 편집 단추, 격자(보이는 칸만 그림)·이름 상자·수식 입력줄, 화살표·Enter·Tab 이동, 숫자·한국어(조합 없이 넣은 글) 입력,
//   굵게·글자 색·채우기·가로 맞춤·숫자 서식, 되돌리기·다시 실행, 붙여 넣기(TSV), 시트 탭·스크롤하면 칸을 더 받음,
//   수식 입력 → 계산기(GridCraft WASM)는 그때 받음·시트 사이 참조 다시 계산, 다운로드 저장(다시 읽어 값·수식·서식 확인),
//   편집을 끄면 쪽 보기를 다시 그림, 편집 중 다른 문서를 열면 확인, 외부 요청·CSP 위반·페이지 오류 0.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { startServer, launch, instrument, waitState, web } from './helpers.mjs';
import { Book } from '../src/xlsx/book.js';
import { key } from '../src/xlsx/ref.js';

const fx = (n) => readFileSync(join(web, 'tests/fixtures', n));
let server, url, browser;

before(async () => { ({ server, url } = await startServer(0)); browser = await launch(); });
after(async () => { await browser?.close(); server?.close(); });

async function newPage() {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, acceptDownloads: true });
  const page = await ctx.newPage();
  page.__rec = instrument(page, url);
  page.__ctx = ctx;
  await page.addInitScript(() => { delete window.showSaveFilePicker; });   // 헤드리스는 저장 위치 선택창에 응답하지 않는다: 다운로드 경로
  await page.goto(url + '/');
  return page;
}
async function done(page) {
  const { external, csp, errors, requests } = page.__rec;
  await page.__ctx.close();
  assert.deepEqual(external, [], '외부 요청 없음');
  assert.deepEqual(csp, [], 'CSP 위반 없음');
  assert.deepEqual(errors, [], '페이지 오류 없음');
  return requests;
}
async function openXlsx(page, name, buffer) {
  await page.setInputFiles('#file-input', { name, mimeType: 'application/octet-stream', buffer });
  await waitState(page, 'ready', 60000);
  await page.waitForFunction((n) => document.getElementById('file-name').textContent === n, name, { timeout: 60000 });
  await page.waitForFunction(() => document.querySelector('.page[data-rendered="1"]'), null, { timeout: 30000 });
}
async function startEdit(page) {
  await page.click('#edit-btn');
  await page.waitForFunction(() => document.body.dataset.editing === 'xlsx' && document.querySelector('.xg-c'), null, { timeout: 30000 });
  await idle(page);
}
const idle = (page) => page.waitForFunction(() => !document.body.dataset.editBusy, null, { timeout: 30000 });
const nameBox = (page) => page.inputValue('.xg-name');
const fxText = (page) => page.inputValue('.xg-fx');
const cellTexts = (page) => page.evaluate(() => [...document.querySelectorAll('.xg-c')].map((c) => c.textContent));
const hasCell = (page, t, timeout = 30000) => page.waitForFunction((t) => [...document.querySelectorAll('.xg-c')].some((c) => c.textContent === t), t, { timeout });
const cellStyle = (page, t) => page.evaluate((t) => {
  const c = [...document.querySelectorAll('.xg-c')].find((x) => x.textContent === t);
  if (!c) return null;
  const s = getComputedStyle(c);
  return { weight: s.fontWeight, color: s.color, bg: s.backgroundColor, justify: s.justifyContent };
}, t);
/** 격자의 입력 칸에 초점을 두고 키를 누른다(처리가 끝날 때까지 기다린다). */
async function keys(page, ...ks) {
  await page.focus('.xg-in');
  for (const k of ks) { await page.keyboard.press(k); await idle(page); }
}
/** 이름 상자가 주소를 보일 때까지 기다린다(칸 정보 요청이 끝났는지). */
const at = (page, a) => page.waitForFunction((a) => document.querySelector('.xg-name').value === a, a, { timeout: 10000 });
async function type(page, text, end = 'Enter') {
  await page.focus('.xg-in');
  await page.keyboard.type(text);
  await page.keyboard.press(end);
  await idle(page);
}
async function save(page) {
  const dl = page.waitForEvent('download', { timeout: 60000 });
  await page.click('#edit-bar .btn.primary');
  const d = await dl;
  const bytes = new Uint8Array(readFileSync(await d.path()));
  const book = await Book.open(bytes);
  const sheets = [];
  for (let i = 0; i < book.sheets.length; i++) sheets.push(await book.sheet(i));
  return { name: d.suggestedFilename(), book, cell: (si, r, c) => sheets[si].cells.get(key(r, c)) ?? null };
}

test('XLSX 편집: 격자, 이동·입력·한국어, 서식, 되돌리기, 붙여 넣기, 저장본 확인, 편집 끄면 쪽 보기 반영', async () => {
  const page = await newPage();
  await openXlsx(page, '매출.xlsx', fx('sample.xlsx'));
  assert.equal(await page.locator('#edit-btn').isVisible(), true, 'XLSX도 편집 단추가 있다');
  await startEdit(page);
  assert.equal(await page.locator('#stage').isHidden(), true, '편집 중에는 쪽 보기 대신 격자');
  assert.equal(await nameBox(page), 'A1');
  await page.waitForFunction(() => document.querySelector('.xg-fx').value === '항목', null, { timeout: 10000 });
  assert.ok((await cellTexts(page)).includes('병합된 셀 입니다'));
  assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll('.xg-tab')].map((t) => t.textContent)), ['매출', '넓은 시트', 'Third']);

  // 이동과 입력: B2(100.00, #,##0.00)에 150 → 원래 서식 유지, Enter로 B3
  await keys(page, 'ArrowDown', 'ArrowRight');
  await at(page, 'B2');
  assert.equal(await fxText(page), '100');
  await type(page, '150');
  await hasCell(page, '150.00');
  await at(page, 'B3');
  // F2로 이어 쓰기: B3(110) → 1105
  await keys(page, 'F2');
  await page.keyboard.type('5'); await page.keyboard.press('Enter'); await idle(page);
  await hasCell(page, '1105');
  // 한국어: 조합 없이 넣은 글(insertText)도 칸 쓰기를 시작한다. Tab은 오른쪽으로
  await page.click('.xg-scroll', { position: { x: 46 + 10, y: 22 + 20 * 8 + 5 } });   // A9 언저리
  await idle(page);
  await at(page, 'A9');
  const a9 = 'A9';
  await page.focus('.xg-in');
  await page.keyboard.insertText('한글 입력');
  await page.keyboard.press('Tab'); await idle(page);
  await hasCell(page, '한글 입력');
  assert.notEqual(await nameBox(page), a9, 'Tab은 오른쪽 칸으로');
  // 날짜·쉼표 자동 서식
  await type(page, '2026-01-02', 'Tab');
  await hasCell(page, '2026-01-02');
  await type(page, '12345.6', 'Enter');
  await hasCell(page, '12345.6');

  // 서식: 방금 친 수의 칸으로 가서 천 단위 → 굵게 → 가로 가운데 → 글자 색 → 채우기
  await keys(page, 'ArrowUp');
  await page.selectOption('#edit-bar select[aria-label="숫자 서식"]', 'thousands'); await idle(page);
  await hasCell(page, '12,346');
  await keys(page, 'Control+b');
  assert.equal((await cellStyle(page, '12,346')).weight, '700');
  assert.equal(await page.getAttribute('#edit-bar button[aria-label^="굵게"]', 'aria-pressed'), 'true');
  await page.selectOption('#edit-bar select[aria-label="가로 맞춤"]', 'center'); await idle(page);
  assert.equal((await cellStyle(page, '12,346')).justify, 'center');
  await page.evaluate(() => { const c = document.querySelector('#edit-bar input[aria-label="글자 색"]'); c.value = '#c00000'; c.dispatchEvent(new Event('change')); });
  await idle(page);
  await page.evaluate(() => { const c = document.querySelector('#edit-bar input[aria-label="채우기 색"]'); c.value = '#ffee00'; c.dispatchEvent(new Event('change')); });
  await idle(page);
  const st = await cellStyle(page, '12,346');
  assert.equal(st.color, 'rgb(192, 0, 0)'); assert.equal(st.bg, 'rgb(255, 238, 0)');
  // 되돌리기 두 번(채우기·색) → 다시 실행 한 번(색)
  await keys(page, 'Control+z', 'Control+z', 'Control+y');
  const st2 = await cellStyle(page, '12,346');
  assert.equal(st2.color, 'rgb(192, 0, 0)'); assert.notEqual(st2.bg, 'rgb(255, 238, 0)');

  // 붙여 넣기: E2에서 2×2 TSV
  await page.click('.xg-scroll', { position: { x: 46 + 66 * 4 + 10, y: 22 + 20 + 5 } });
  await idle(page); await at(page, 'E2');
  await page.evaluate(() => {
    const dt = new DataTransfer(); dt.setData('text/plain', '가\t1\r\n나\t2\r\n');
    document.querySelector('.xg-in').dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
  });
  await idle(page);
  await hasCell(page, '나');
  assert.equal(await nameBox(page), 'E2:F3', '붙인 범위를 고른다');
  // Delete: 고른 범위 비우기 → 되돌리기
  await keys(page, 'Delete');
  await page.waitForFunction(() => ![...document.querySelectorAll('.xg-c')].some((c) => c.textContent === '나'), null, { timeout: 10000 });
  await keys(page, 'Control+z');
  await hasCell(page, '나');

  // 저장: 다운로드 이름, 값·서식, 고치지 않은 시트 그대로
  const s = await save(page);
  assert.equal(s.name, '매출 (편집).xlsx');
  assert.equal(s.cell(0, 1, 1).value, 150);
  assert.equal(s.cell(0, 2, 1).value, 1105);
  assert.equal(s.cell(0, 1, 4).value, '가'); assert.equal(s.cell(0, 2, 5).value, 2);
  assert.equal(s.cell(0, 8, 0).value, '한글 입력');
  assert.equal(s.cell(0, 8, 2).value, 12345.6);
  assert.equal(s.cell(1, 0, 0).value, '열1', '고치지 않은 시트는 그대로');
  // 편집을 끄면 쪽 보기를 고친 내용으로 다시 그린다
  await page.click('#edit-btn');
  await page.waitForFunction(() => !document.body.dataset.editing && !document.body.dataset.editBusy, null, { timeout: 30000 });
  await page.waitForFunction(() => /반영/.test(document.getElementById('status').textContent), null, { timeout: 60000 });
  await page.waitForFunction(() => document.querySelector('.page[data-rendered="1"]'), null, { timeout: 30000 });
  // 쪽은 그림(<img>)이라 찾기로 확인한다: 새로 넣은 '한글 입력'이 다시 조판한 쪽에 있다
  await page.keyboard.press('Control+f');
  await page.fill('#search-input', '한글 입력');
  await page.waitForFunction(() => /\/ 1$/.test(document.getElementById('search-count').textContent), null, { timeout: 15000 });
  assert.equal(await page.locator('#stage').isVisible(), true);
  await done(page);
});

test('XLSX 편집: 수식(계산기는 그때 받음)·시트 사이 참조·시트 탭·스크롤, 잘못된 수식 안내, 편집 중 다른 문서 열기 확인', async () => {
  const page = await newPage();
  await openXlsx(page, 'formulas.xlsx', fx('formulas.xlsx'));
  await startEdit(page);
  const calcReq = () => page.__rec.requests.filter((u) => /xlsxcalc-.*\.wasm/.test(u)).length;
  // 수식이 있는 문서: 편집을 켜면 계산기를 받고, 계산 값이 없던 칸(openpyxl 파일)도 계산해 보인다
  await hasCell(page, '20,000', 60000);
  assert.equal(calcReq(), 1, '계산기 WASM을 한 번 받았다');
  assert.match(await page.locator('#edit-bar .edit-cap').innerText(), /새 파일로 저장/);
  // B2(수량 3) → 4: 금액·합계가 다시 계산된다
  await keys(page, 'ArrowDown', 'ArrowRight'); await at(page, 'B2');
  await type(page, '4');
  await hasCell(page, '4000'); await hasCell(page, '21,000');
  // 새 수식
  await page.click('.xg-scroll', { position: { x: 46 + 66 * 4 + 10, y: 22 + 20 + 5 } });
  await idle(page); await at(page, 'E2');
  await type(page, '=D2*2');
  await hasCell(page, '8000');
  await keys(page, 'ArrowUp'); await at(page, 'E2');
  await page.waitForFunction(() => document.querySelector('.xg-fx').value === '=D2*2', null, { timeout: 10000 });
  // 수식 입력줄로 고치기
  await page.fill('.xg-fx', '=D2*3'); await page.press('.xg-fx', 'Enter'); await idle(page);
  await hasCell(page, '12000');
  // 잘못된 수식은 받지 않고 알린다
  await type(page, '=SUM((');
  await page.waitForFunction(() => /수식을 해석하지 못했습니다/.test(document.getElementById('status').textContent), null, { timeout: 10000 });
  await keys(page, 'Escape');
  // 시트 탭: 요약 시트는 다시 계산된 값을 보인다
  await page.click('.xg-tab:has-text("요약")'); await idle(page);
  await hasCell(page, '21000'); await hasCell(page, '21,000');
  // 저장본: 수식·계산 값
  const s = await save(page);
  assert.equal(s.cell(0, 1, 4).value, 12000);
  assert.match(String(s.cell(0, 1, 4).f?.text ?? s.cell(0, 1, 4).f), /D2\*3/);
  assert.equal(s.cell(1, 0, 0).value, 21000);
  assert.equal(s.book.has('xl/calcChain.xml'), false);
  // 저장한 뒤 다시 고치고 다른 문서를 열면 확인을 묻는다(계속 편집을 고르면 그대로)
  await page.click('.xg-tab:has-text("매출")'); await idle(page);
  await type(page, '9');
  await page.setInputFiles('#file-input', { name: 'sample.xlsx', mimeType: 'application/octet-stream', buffer: fx('sample.xlsx') });
  await page.waitForSelector('dialog.dialog[open]', { timeout: 10000 });
  await page.click('dialog.dialog [data-no]');
  assert.equal(await page.locator('#file-name').innerText(), 'formulas.xlsx');
  assert.equal(await page.evaluate(() => document.body.dataset.editing), 'xlsx');
  await done(page);
});

test('XLSX 편집: 넓은 시트를 스크롤하면 칸을 더 받아 그린다, 머리글이 따라온다', async () => {
  const page = await newPage();
  await openXlsx(page, 'sample.xlsx', fx('sample.xlsx'));
  await startEdit(page);
  await page.click('.xg-tab:has-text("넓은 시트")'); await idle(page);
  await hasCell(page, '열1');
  const before = await page.evaluate(() => document.querySelectorAll('.xg-c').length);
  assert.ok(before < 1500, `보이는 칸만 그린다: ${before}`);
  await page.evaluate(() => { const s = document.querySelector('.xg-scroll'); s.scrollLeft = 36 * 66; s.scrollTop = 150 * 20; });
  await hasCell(page, '6360');   // 마지막 칸 AN159
  assert.ok(await page.evaluate(() => [...document.querySelectorAll('.xg-colhdr i')].some((i) => i.textContent === 'AN')));
  // Ctrl+Home으로 처음으로
  await keys(page, 'Control+Home');
  await at(page, 'A1');
  await hasCell(page, '열1');
  await done(page);
});
