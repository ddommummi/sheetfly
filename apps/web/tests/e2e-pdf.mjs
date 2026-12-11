// E2E(PDF, 4-3-1): tests/fixtures의 PDF를 실제 Chromium에서 (CSP 헤더 포함) 열어 사용자 시나리오를 검증한다.
//   node tests/e2e-pdf.mjs        (먼저 npm run build)
// 확인하는 것: 열기·쪽 크기·쪽 이동, 확대하면 더 큰 그림으로 다시 그림, 찾기 강조, 글 선택·복사, 인쇄(쪽 크기 섞임),
//   열기 암호, 머리만 PDF인 파일, 글꼴을 넣지 않은 한국어(CMap을 우리 사이트에서 받음), 엔진 멈춤 감시, 외부 요청·CSP 위반·페이지 오류 0.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { startServer, launch, instrument, waitState, web } from './helpers.mjs';

const fx = (n) => readFileSync(join(web, 'tests/fixtures', n));
let server, url, browser;

before(async () => { ({ server, url } = await startServer(0)); browser = await launch(); });
after(async () => { await browser?.close(); server?.close(); });

async function newPage() {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await ctx.newPage();
  page.__rec = instrument(page, url);
  page.__ctx = ctx;
  await page.addInitScript(() => {
    window.__prints = [];
    window.print = () => {
      const root = document.getElementById('print-root');
      window.__prints.push({
        pages: root.querySelectorAll('.print-page').length,
        loaded: [...root.querySelectorAll('img')].every((i) => i.complete && i.naturalWidth > 0),
        widths: [...root.querySelectorAll('img')].map((i) => i.naturalWidth),
        names: [...root.querySelectorAll('.print-page')].map((p) => p.style.getPropertyValue('page')),
      });
    };
  });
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
const send = (page, name, buffer) => page.setInputFiles('#file-input', { name, mimeType: 'application/pdf', buffer });
async function openPdf(page, name, buffer) {
  await send(page, name, buffer);
  await waitState(page, 'ready', 60000);
  await page.waitForFunction((n) => document.getElementById('file-name').textContent === n, name, { timeout: 60000 });
  await page.waitForFunction(() => document.querySelector('.page[data-rendered="1"]'), null, { timeout: 30000 });
}
const textOf = (page, i) => page.evaluate((i) => {
  const l = document.querySelectorAll('.page')[i]?.querySelector('.text-layer');
  return l ? l.textContent : null;
}, i);
async function waitText(page, i, re) {
  await page.waitForFunction(({ i, src }) => new RegExp(src).test(document.querySelectorAll('.page')[i]?.querySelector('.text-layer')?.textContent || ''), { i, src: re.source }, { timeout: 30000 });
}

test('PDF 열기: 쪽 수, 쪽 크기(A4 세로·가로·돌린 쪽), PNG 쪽, 편집 단추 없음, 안내 문구 없음', async () => {
  const page = await newPage();
  await openPdf(page, '시험.pdf', fx('sample.pdf'));
  assert.equal(await page.locator('.page').count(), 3);
  assert.match(await page.locator('#page-total').innerText(), /3/);
  assert.equal(await page.locator('#edit-btn').isHidden(), true, 'PDF는 읽기 전용');
  assert.equal(await page.locator('#doc-note').isHidden(), true);
  const ratios = await page.evaluate(() => [...document.querySelectorAll('.page')].map((p) => { const r = p.getBoundingClientRect(); return r.height / r.width; }));
  const a4 = 841.8898 / 595.2756;
  assert.ok(Math.abs(ratios[0] - a4) < 0.01 && Math.abs(ratios[1] - 1 / a4) < 0.01 && Math.abs(ratios[2] - 1 / a4) < 0.01, `비율 ${ratios}`);
  const img = await page.evaluate(() => { const i = document.querySelector('.page[data-rendered="1"] img'); return { src: i.src.slice(0, 5), w: i.naturalWidth }; });
  assert.equal(img.src, 'blob:');
  assert.ok(img.w > 500);
  assert.equal(await page.evaluate(() => document.querySelector('.page').getAttribute('role')), 'group', '글 층이 있는 쪽');
  await page.fill('#page-input', '2'); await page.press('#page-input', 'Enter');
  await page.waitForFunction(() => document.querySelectorAll('.page')[1]?.dataset.rendered === '1', null, { timeout: 15000 });
  const reqs = await done(page);
  assert.ok(reqs.some((u) => /\/assets\/pdfworker-[\w-]+\.js$/.test(u)), 'PDF 엔진은 PDF를 열 때 받는다');
  assert.ok(!reqs.some((u) => /docxworker|docx-/.test(u)), 'DOCX 엔진은 받지 않는다');
});

test('확대: 배율이 크게 바뀌면 더 큰 그림으로 다시 그리고, 글 층은 같은 자리에 늘어난다', async () => {
  const page = await newPage();
  await openPdf(page, 'a.pdf', fx('sample.pdf'));
  await page.selectOption('#zoom-select', '1');
  await page.waitForFunction(() => { const i = document.querySelector('.page img'); return i.naturalWidth > 0 && Math.abs(i.naturalWidth - 794 * devicePixelRatio) < 794 * 0.16 * devicePixelRatio; }, null, { timeout: 20000 });
  const w0 = await page.evaluate(() => document.querySelector('.page img').naturalWidth);
  await page.selectOption('#zoom-select', '2');
  await page.waitForFunction((w0) => document.querySelector('.page img').naturalWidth > w0 * 1.6, w0, { timeout: 20000 });
  await waitText(page, 0, /문서 열람/);
  const fit = await page.evaluate(() => {
    const p = document.querySelector('.page').getBoundingClientRect();
    const l = document.querySelector('.page .text-layer').getBoundingClientRect();
    return [l.width / p.width, l.height / p.height];
  });
  assert.ok(Math.abs(fit[0] - 1) < 0.02 && Math.abs(fit[1] - 1) < 0.02, `글 층이 쪽과 같은 크기 ${fit}`);
  await done(page);
});

test('찾기: 한국어·영문, 대소문자, 강조 사각형', async () => {
  const page = await newPage();
  await openPdf(page, 'a.pdf', fx('sample.pdf'));
  await page.click('#search-btn');
  await page.fill('#search-input', '열람');
  await page.press('#search-input', 'Enter');
  await page.waitForFunction(() => /\d+ \/ \d+/.test(document.getElementById('search-count').textContent), null, { timeout: 15000 });
  assert.match(await page.locator('#search-count').innerText(), /\/ [2-9]$/);
  assert.ok(await page.locator('.hl').count() >= 2);
  await page.fill('#search-input', 'SHEETFLY');
  await page.press('#search-input', 'Enter');
  await page.waitForFunction(() => /^1 \/ 1$/.test(document.getElementById('search-count').textContent), null, { timeout: 15000 });
  await page.check('#search-case');
  await page.waitForFunction(() => document.getElementById('search-count').textContent === '결과 없음', null, { timeout: 15000 });
  await done(page);
});

test('글 선택·복사: 글 층의 글을 고르면 그대로 복사된다', async () => {
  const page = await newPage();
  await openPdf(page, 'a.pdf', fx('sample.pdf'));
  await waitText(page, 0, /정보화팀/);
  const sel = await page.evaluate(() => {
    const l = document.querySelector('.page .text-layer');
    const r = document.createRange(); r.selectNodeContents(l);
    const s = getSelection(); s.removeAllRanges(); s.addRange(r);
    return s.toString();
  });
  assert.match(sel, /문서 열람 환경 개선 계획/);
  assert.match(sel, /정보화팀/);
  // 키보드 복사(Ctrl+C)가 이 선택을 그대로 복사하는지: copy 사건 순간의 선택 글을 기록한다
  await page.evaluate(() => { window.__copied = null; document.addEventListener('copy', () => { window.__copied = getSelection().toString(); }, { once: true }); });
  await page.keyboard.press('Control+c');
  await page.waitForFunction(() => window.__copied !== null, null, { timeout: 5000 });
  assert.match(await page.evaluate(() => window.__copied), /문서 열람/);
  await done(page);
});

test('인쇄: 모든 쪽을 인쇄 해상도로 그리고, 가로·세로 쪽마다 @page를 따로 둔다', async () => {
  const page = await newPage();
  await openPdf(page, 'a.pdf', fx('sample.pdf'));
  await page.click('#print-btn');
  await page.waitForFunction(() => window.__prints.length === 1, null, { timeout: 30000 });
  const p = (await page.evaluate(() => window.__prints))[0];
  assert.equal(p.pages, 3);
  assert.equal(p.loaded, true);
  assert.equal(new Set(p.names).size, 2, '세로·가로 → 이름 붙은 @page 2개');
  assert.ok(p.widths[0] >= 794 * 1.5, `인쇄 그림 폭 ${p.widths[0]}(150dpi 이상)`);
  await page.evaluate(() => window.dispatchEvent(new Event('afterprint')));
  await done(page);
});

test('열기 암호: 틀리면 다시 묻고, 맞으면 연다', async () => {
  const page = await newPage();
  await send(page, 'secret.pdf', fx('encrypted.pdf'));
  await page.waitForSelector('#pw-dialog[open]', { timeout: 30000 });
  await page.fill('#pw-input', 'wrong-password');
  await page.click('#pw-form button[type=submit]');
  await page.waitForFunction(() => !document.getElementById('pw-error').hidden, null, { timeout: 30000 });
  await page.fill('#pw-input', 'sheetfly');
  await page.click('#pw-form button[type=submit]');
  await waitState(page, 'ready', 30000);
  assert.equal(await page.locator('.page').count(), 1);
  assert.equal(await page.evaluate(() => document.getElementById('pw-dialog').open), false);
  await waitText(page, 0, /Secret page/);
  await done(page);
});

test('손상: 머리만 PDF인 파일은 손상 안내, 다음 PDF는 정상으로 연다', async () => {
  const page = await newPage();
  await send(page, 'fake.pdf', Buffer.from('%PDF-1.7 xxx'));
  await page.waitForFunction(() => !document.getElementById('error').hidden, null, { timeout: 30000 });
  assert.match(await page.locator('#error-text').innerText(), /손상되었거나 지원하지 않는 형식/);
  await openPdf(page, 'a.pdf', fx('sample.pdf'));
  await done(page);
});

test('글꼴을 넣지 않은 한국어: CMap을 우리 사이트(/assets/pdfdata-…)에서 받아 글을 읽는다', async () => {
  const page = await newPage();
  await openPdf(page, 'cid.pdf', fx('sample-cid.pdf'));
  await waitText(page, 0, /문서 열람 환경 개선 계획/);
  const reqs = await done(page);
  assert.ok(reqs.some((u) => /\/assets\/pdfdata-[0-9a-f]+\/cmaps\/.+\.bcmap$/.test(u)), 'CMap 요청');
});

test('확장자가 없어도 내용이 PDF면 PDF로 연다', async () => {
  const page = await newPage();
  await openPdf(page, '이름없음', fx('sample.pdf'));
  assert.equal(await page.locator('.page').count(), 3);
  assert.equal(await textOf(page, 0) !== null, true);
  await done(page);
});

test('엔진 멈춤: 그리기가 끝나지 않는 PDF는 멈춤 감시가 Worker를 끝내고 안내한다, 다음 PDF는 정상으로 연다', async () => {
  // hang.pdf: pdfjs-dist 6.5.438이 CID 글꼴 /W의 2^53 번호에서 동기 무한 반복에 빠진다(공개 시험 bug2099432_w.pdf와 같은 결함).
  const page = await newPage();
  await send(page, 'hang.pdf', fx('hang.pdf'));
  await waitState(page, 'ready', 60000);
  await page.waitForFunction(() => !document.getElementById('error').hidden, null, { timeout: 90000 });
  assert.match(await page.locator('#error-text').innerText(), /응답하지 않아/);
  await openPdf(page, 'a.pdf', fx('sample.pdf'));
  assert.equal(await page.locator('.page').count(), 3);
  await done(page);
});
