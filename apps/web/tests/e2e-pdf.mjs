// E2E(PDF, 4-3-1·4-3-2): tests/fixtures의 PDF를 실제 Chromium에서 (CSP 헤더 포함) 열어 사용자 시나리오를 검증한다.
//   node tests/e2e-pdf.mjs        (먼저 npm run build)
// 확인하는 것: 열기·쪽 크기·쪽 이동, 확대하면 더 큰 그림으로 다시 그림, 찾기 강조, 글 선택·복사, 인쇄(쪽 크기 섞임),
//   열기 암호, 머리만 PDF인 파일, 글꼴을 넣지 않은 한국어(CMap을 우리 사이트에서 받음), 엔진 멈춤 감시, 외부 요청·CSP 위반·페이지 오류 0.
//   4-3-2: 편집 단추, 형광펜(글 선택)·메모·글 상자·손글씨, 되돌리기, 폼 채우기, 다른 이름으로 저장(원본 앞부분 그대로, 다시 열어 확인).
//   4-3-3: 쪽 정리 화면(축소판, 고르기, 돌리기, 지우기, 옮기기, 다른 PDF 넣기), 적용·되돌리기·저장, 고른 쪽 따로 저장, PDFium은 적용할 때만 받음.
//   4-3-4: 글 고치기(원래 글꼴에 없는 글자는 나눔고딕 서브셋), 새 글, 영역 지우기, 밑줄, 원래 주석 지우기, 그림 넣기·끌어 옮기기, 되돌리기, 저장,
//          한국어 글 상자 모양(/AP), 글꼴은 필요할 때만 받음.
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
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, acceptDownloads: true });
  const page = await ctx.newPage();
  page.__rec = instrument(page, url);
  page.__ctx = ctx;
  await page.addInitScript(() => {
    delete window.showSaveFilePicker;   // 헤드리스는 저장 위치 선택창에 응답하지 않는다: 다운로드 경로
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

test('PDF 열기: 쪽 수, 쪽 크기(A4 세로·가로·돌린 쪽), PNG 쪽, 편집 단추, 안내 문구 없음', async () => {
  const page = await newPage();
  await openPdf(page, '시험.pdf', fx('sample.pdf'));
  assert.equal(await page.locator('.page').count(), 3);
  assert.match(await page.locator('#page-total').innerText(), /3/);
  assert.equal(await page.locator('#edit-btn').isVisible(), true, 'PDF도 편집(주석·폼) 단추가 있다');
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
  assert.ok(!reqs.some((u) => /pdfeditor-/.test(u)), 'PDF 편집 화면 코드는 편집을 켤 때 받는다');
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
  await waitText(page, 0, /\S/);   // 글 층은 쪽 그림보다 늦게 붙을 수 있어 기다린다(바로 읽으면 가끔 null)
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

// ── 주석·폼 편집(4-3-2) ─────────────────────────────────────────────────
const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
async function reopen(bytes) {
  const t = getDocument({ data: bytes.slice(), verbosity: 0 }); const d = await t.promise;
  const pages = [];
  for (let i = 1; i <= d.numPages; i++) pages.push(await (await d.getPage(i)).getAnnotations());
  await t.destroy();
  return pages;
}
async function startPdfEdit(page) {
  await page.click('#edit-btn');
  await page.waitForSelector('#edit-bar[role="toolbar"]:not([hidden])', { timeout: 30000 });
  await page.waitForFunction(() => document.body.dataset.editing === 'pdf' && document.querySelector('.pdf-edit-layer'), null, { timeout: 30000 });
}
const tool = (page, label) => page.click(`#edit-bar button[aria-label^="${label}:"]`);
async function waitStatus(page, re) {
  try {
    await page.waitForFunction((src) => new RegExp(src).test(document.getElementById('status').textContent), re.source, { timeout: 30000 });
  } catch (e) {
    throw new Error(`상태 글 ${re} 기다리다 끝남, 지금 상태 글: ${await page.locator('#status').innerText()}`);
  }
}
/** 편집 요청이 모두 끝날 때까지 기다린다(편집기가 처리 중이면 body[data-edit-busy]). */
async function settle(page) {
  await page.waitForTimeout(50);
  await page.waitForFunction(() => !document.body.dataset.editBusy, null, { timeout: 30000 });
}
async function savePdf(page) {
  const dl = page.waitForEvent('download', { timeout: 30000 });
  await page.click('#edit-bar .btn.primary');
  const d = await dl;
  await waitStatus(page, /저장했습니다/);
  return { bytes: new Uint8Array(readFileSync(await d.path())), name: d.suggestedFilename() };
}
const startsWith = (a, b) => a.length >= b.length && b.every((x, i) => a[i] === x);
/** 쪽 좌표(px) → 화면 좌표. 그 점이 화면 안에 오도록 먼저 굴린다(화면 밖 점은 누를 수 없다). */
async function at(page, i, x, y) {
  await page.evaluate(({ i, y }) => {
    const p = document.querySelectorAll('.page')[i], z = p.getBoundingClientRect().width / p.offsetWidth;
    const st = document.getElementById('stage') ?? p.closest('[id]');
    const r = p.getBoundingClientRect(), want = r.top + y * z;
    if (want < 80 || want > innerHeight - 80) st.scrollTop += want - innerHeight / 2;
  }, { i, y });
  await page.waitForTimeout(150);
  const box = await page.locator('.page').nth(i).boundingBox();
  const z = await page.evaluate((i) => { const p = document.querySelectorAll('.page')[i]; return p.getBoundingClientRect().width / p.offsetWidth; }, i);
  return [box.x + x * z, box.y + y * z];
}

test('주석: 글을 골라 형광펜, 글 상자, 손글씨, 되돌리기·다시 실행, 저장하면 원본 뒤에 덧붙는다', async () => {
  const page = await newPage();
  const orig = new Uint8Array(fx('sample.pdf'));
  await openPdf(page, '시험.pdf', fx('sample.pdf'));
  await waitText(page, 0, /정보화팀/);
  await startPdfEdit(page);
  // 형광펜: 글을 먼저 고르고 단추를 누른다
  await page.evaluate(() => {
    const span = [...document.querySelectorAll('.page .text-layer span')].find((s) => /정보화팀/.test(s.textContent));
    const r = document.createRange(); r.selectNodeContents(span);
    const s = getSelection(); s.removeAllRanges(); s.addRange(r);
  });
  await tool(page, '형광펜');
  await waitStatus(page, /형광펜을 칠했습니다/);
  assert.equal(await page.evaluate(() => document.body.hasAttribute('data-dirty')), true);
  // 글 상자: 도구를 켜고 쪽을 누른 뒤 글을 넣는다
  await tool(page, '글 상자');
  await page.mouse.click(...await at(page, 0, 120, 900));
  await page.waitForSelector('dialog[open] textarea', { timeout: 10000 });
  await page.fill('dialog[open] textarea', '검토했습니다 OK');
  await page.click('dialog[open] .btn.primary');
  await waitStatus(page, /글 상자를 넣었습니다/);
  // 손글씨: 끌어서 그린다
  await tool(page, '손글씨');
  const [sx, sy] = await at(page, 0, 150, 760);
  await page.mouse.move(sx, sy); await page.mouse.down();
  for (let k = 1; k <= 10; k++) await page.mouse.move(sx + k * 12, sy + (k % 2) * 15);
  await page.mouse.up();
  await waitStatus(page, /손글씨를 넣었습니다/);
  // 되돌리기·다시 실행(도구줄 밖에서 단축키)
  await page.keyboard.press('Escape');
  await page.keyboard.press('Control+z'); await waitStatus(page, /되돌렸습니다/);
  await page.keyboard.press('Control+y'); await waitStatus(page, /다시 실행했습니다/);
  const { bytes, name } = await savePdf(page);
  assert.equal(name, '시험 (편집).pdf');
  assert.ok(startsWith(bytes, orig), '원본 바이트가 저장본 앞에 그대로 있다');
  const a = (await reopen(bytes))[0].map((x) => x.subtype);
  assert.deepEqual(a.filter((t) => t !== 'Link').sort(), ['FreeText', 'Highlight', 'Ink']);
  const ft = (await reopen(bytes))[0].find((x) => x.subtype === 'FreeText');
  assert.equal(ft.contentsObj.str, '검토했습니다 OK');
  assert.equal(await page.evaluate(() => document.body.hasAttribute('data-dirty')), false, '저장하면 깨끗해진다');
  const reqs = await done(page);
  assert.ok(reqs.some((u) => /\/assets\/pdfeditor-[\w-]+\.js$/.test(u)), '편집 화면 코드는 편집을 켤 때 받는다');
});

test('주석: 지우기 도구로 이번에 넣은 주석을 지우고, 되돌리면 다시 생긴다', async () => {
  const page = await newPage();
  await openPdf(page, 'b.pdf', fx('sample.pdf'));
  await startPdfEdit(page);
  await tool(page, '손글씨');
  const [sx, sy] = await at(page, 0, 300, 300);
  await page.mouse.move(sx, sy); await page.mouse.down();
  for (let k = 1; k <= 6; k++) await page.mouse.move(sx + k * 15, sy + k * 10);
  await page.mouse.up();
  await waitStatus(page, /손글씨를 넣었습니다/);
  await tool(page, '지우기');
  await page.waitForSelector('.pdf-annot-box', { timeout: 10000 });
  await page.click('.pdf-annot-box');
  await waitStatus(page, /주석을 지웠습니다/);
  assert.equal(await page.locator('.pdf-annot-box').count(), 0);
  await page.keyboard.press('Control+z'); await waitStatus(page, /되돌렸습니다/);
  await page.waitForSelector('.pdf-annot-box', { timeout: 10000 });
  const { bytes } = await savePdf(page);
  assert.deepEqual((await reopen(bytes))[0].map((x) => x.subtype).filter((t) => t !== 'Link'), ['Ink']);
  await done(page);
});

test('폼: 글·체크·라디오·목록 칸을 채우고 저장하면 값이 남는다, 읽기 전용 칸은 건드리지 않는다', async () => {
  const page = await newPage();
  const orig = new Uint8Array(fx('form.pdf'));
  await openPdf(page, '신청서.pdf', fx('form.pdf'));
  await startPdfEdit(page);
  await page.waitForSelector('.pdf-field[aria-label="name"]', { timeout: 30000 });
  assert.equal(await page.locator('.pdf-field[aria-label="locked"]').count(), 0, '읽기 전용 칸은 입력란을 만들지 않는다');
  await page.fill('.pdf-field[aria-label="name"]', '김동욱');
  await page.locator('.pdf-field[aria-label="name"]').press('Tab');
  await page.fill('.pdf-field[aria-label="notes"]', '첫 줄\n둘째 줄');
  await page.locator('.pdf-field[aria-label="notes"]').press('Tab');
  await page.check('.pdf-field[aria-label="agree"]');
  await page.locator('.pdf-field[aria-label="size"]').first().check();
  await page.selectOption('.pdf-field[aria-label="city"]', 'Busan');
  await page.waitForFunction(() => document.body.hasAttribute('data-dirty'));
  // 되돌리기는 마지막 칸 값부터
  await page.evaluate(() => document.activeElement?.blur());
  await settle(page);
  await page.keyboard.press('Control+z'); await waitStatus(page, /되돌렸습니다/); await settle(page);
  assert.equal(await page.locator('.pdf-field[aria-label="city"]').inputValue(), 'Seoul');
  await page.keyboard.press('Control+y'); await waitStatus(page, /다시 실행했습니다/); await settle(page);
  assert.equal(await page.locator('.pdf-field[aria-label="city"]').inputValue(), 'Busan');
  const { bytes } = await savePdf(page);
  assert.ok(startsWith(bytes, orig));
  const f = Object.fromEntries((await reopen(bytes))[0].filter((a) => a.fieldName && !a.radioButton).map((a) => [a.fieldName, a.fieldValue]));
  assert.equal(f.name, '김동욱'); assert.equal(f.notes, '첫 줄\n둘째 줄'); assert.equal(f.agree, 'Yes');
  assert.deepEqual(f.city, ['Busan']); assert.equal(f.locked, 'read only');
  assert.ok((await reopen(bytes))[0].filter((a) => a.radioButton).every((a) => a.fieldValue === 'S'), '라디오는 S');
  await done(page);
});

test('편집 중 다른 문서를 열면 저장하지 않은 변경을 묻는다', async () => {
  const page = await newPage();
  await openPdf(page, 'c.pdf', fx('form.pdf'));
  await startPdfEdit(page);
  await page.waitForSelector('.pdf-field[aria-label="agree"]', { timeout: 30000 });
  await page.check('.pdf-field[aria-label="agree"]');
  await page.waitForFunction(() => document.body.hasAttribute('data-dirty'));
  await send(page, 'd.pdf', fx('sample.pdf'));
  await page.waitForSelector('dialog[open]', { timeout: 10000 });
  assert.match(await page.locator('dialog[open]').innerText(), /저장하지 않은 변경/);
  await page.click('dialog[open] [data-no]');
  assert.equal(await page.locator('#file-name').innerText(), 'c.pdf', '계속 편집하면 문서가 그대로');
  await done(page);
});

// ── 쪽 정리(4-3-3) ─────────────────────────────────────────────────────
async function shapeOf(bytes, password) {
  const t = getDocument({ data: bytes.slice(), password, verbosity: 0 }); const d = await t.promise;
  const out = [];
  for (let i = 1; i <= d.numPages; i++) {
    const p = await d.getPage(i);
    out.push([(await p.getTextContent()).items.map((x) => x.str).join(' ').trim().split(/\s+/).slice(0, 2).join(' '), p.rotate]);
  }
  await t.destroy();
  return out;
}
async function openOrganizer(page) {
  await page.click('#edit-bar button[data-tool="pages"]');
  await page.waitForSelector('dialog.organizer[open] .org-card', { timeout: 30000 });
  // 보이는 축소판은 그림이 들어온다
  await page.waitForFunction(() => document.querySelector('dialog.organizer .org-card img')?.naturalWidth > 0, null, { timeout: 30000 });
}
const card = (page, i) => page.locator('dialog.organizer .org-card').nth(i);
const orgBtn = (page, k) => page.click(`dialog.organizer [data-org="${k}"]`);
const caps = (page) => page.locator('dialog.organizer .org-cap').allInnerTexts();
async function orgIdle(page) {
  await page.waitForFunction(() => !document.querySelector('dialog.organizer')?.hasAttribute('data-busy'), null, { timeout: 60000 });
}

test('쪽 정리: 돌리기·지우기·옮기기·다른 PDF 넣기를 적용하고, 되돌리고, 저장한다', async () => {
  const page = await newPage();
  await openPdf(page, '보고서.pdf', fx('sample.pdf'));
  await startPdfEdit(page);
  await openOrganizer(page);
  assert.equal(await page.locator('dialog.organizer .org-card').count(), 3);
  assert.ok(!page.__rec.requests.some((u) => /pdfedit-|pdfpages-/.test(u)), '쪽 정리 엔진은 적용하기 전에는 받지 않는다');
  // 1쪽을 골라 오른쪽으로 돌리고(R), 2쪽(가로 쪽)을 지운다
  await card(page, 0).click();
  await page.keyboard.press('r');
  assert.match(await card(page, 0).getAttribute('aria-label'), /90도 돌림/);
  await card(page, 1).click();
  await orgBtn(page, 'del');
  assert.equal(await page.locator('dialog.organizer .org-card').count(), 2);
  // 남은 3쪽(돌린 쪽)을 맨 앞으로 옮긴다(Alt+←)
  await card(page, 1).click();
  await page.keyboard.press('Alt+ArrowLeft');
  assert.deepEqual((await caps(page)).map((c) => c.replace(/^\d+\.\s*/, '')), ['3쪽', '1쪽']);
  // 끝에 다른 PDF(신청서) 넣기: 고른 쪽 뒤에 들어간다
  await card(page, 1).click();
  await page.setInputFiles('dialog.organizer input[type="file"]', { name: '신청서.pdf', mimeType: 'application/pdf', buffer: fx('form.pdf') });
  await page.waitForFunction(() => document.querySelectorAll('dialog.organizer .org-card').length === 3, null, { timeout: 30000 });
  assert.match((await caps(page))[2], /신청서 1쪽/);
  // 쪽 정리 화면 안의 되돌리기
  await orgBtn(page, 'undo');
  assert.equal(await page.locator('dialog.organizer .org-card').count(), 2);
  await page.setInputFiles('dialog.organizer input[type="file"]', { name: '신청서.pdf', mimeType: 'application/pdf', buffer: fx('form.pdf') });
  await page.waitForFunction(() => document.querySelectorAll('dialog.organizer .org-card').length === 3, null, { timeout: 30000 });
  await orgBtn(page, 'apply');
  await waitStatus(page, /쪽 정리를 적용했습니다. 이제 3쪽/);
  await page.waitForFunction(() => !document.querySelector('dialog.organizer'), null, { timeout: 10000 });
  assert.equal(await page.locator('.page').count(), 3);
  assert.match(await page.locator('#page-total').innerText(), /3/);
  assert.ok(page.__rec.requests.some((u) => /pdfpages-/.test(u)), '적용할 때 쪽 정리 엔진을 받는다');
  await page.waitForFunction(() => document.body.hasAttribute('data-dirty'));
  await settle(page);
  // 저장: 다시 쓴 새 PDF
  let { bytes, name } = await savePdf(page);
  assert.equal(name, '보고서 (편집).pdf');
  assert.deepEqual(await shapeOf(bytes), [['Rotated page', 90], ['문서 열람', 90], ['Name: Notes:', 0]]);
  // 편집기의 되돌리기(Ctrl+Z)는 쪽 정리 전체를 되돌린다
  await page.keyboard.press('Control+z'); await waitStatus(page, /되돌렸습니다/); await settle(page);
  assert.equal(await page.locator('.page').count(), 3);
  ({ bytes } = await savePdf(page));
  assert.deepEqual(await shapeOf(bytes), [['문서 열람', 0], ['Landscape page', 0], ['Rotated page', 90]]);
  await page.keyboard.press('Control+y'); await waitStatus(page, /다시 실행했습니다/); await settle(page);
  ({ bytes } = await savePdf(page));
  assert.equal((await shapeOf(bytes))[2][0], 'Name: Notes:');
  await done(page);
});

test('쪽 정리: 고른 쪽만 새 PDF로 저장하고, 취소하면 문서는 그대로다', async () => {
  const page = await newPage();
  await openPdf(page, '보고서.pdf', fx('sample.pdf'));
  await startPdfEdit(page);
  await openOrganizer(page);
  await card(page, 1).click();
  await card(page, 2).click({ modifiers: ['Shift'] });
  assert.equal(await page.locator('dialog.organizer .org-card[aria-selected="true"]').count(), 2);
  const dl = page.waitForEvent('download', { timeout: 60000 });
  await orgBtn(page, 'extract');
  const d = await dl;
  assert.equal(d.suggestedFilename(), '보고서 (쪽 2-3).pdf');
  assert.deepEqual(await shapeOf(new Uint8Array(readFileSync(await d.path()))), [['Landscape page', 0], ['Rotated page', 90]]);
  await orgIdle(page);
  await card(page, 0).click();
  await orgBtn(page, 'del');
  await page.click('dialog.organizer .dialog-actions .btn:not(.primary)');
  await page.waitForFunction(() => !document.querySelector('dialog.organizer'), null, { timeout: 10000 });
  assert.equal(await page.locator('.page').count(), 3, '취소하면 쪽이 그대로');
  assert.equal(await page.evaluate(() => document.body.hasAttribute('data-dirty')), false);
  await done(page);
});

// ── 내용 편집(4-3-4) ───────────────────────────────────────────────────
const { deflateSync, crc32 } = await import('node:zlib');
function solidPng(wd, ht, rgb) {
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td) >>> 0);
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(wd, 0); ihdr.writeUInt32BE(ht, 4); ihdr[8] = 8; ihdr[9] = 2;
  const raw = Buffer.alloc((wd * 3 + 1) * ht);
  for (let y = 0; y < ht; y++) for (let x = 0; x < wd; x++) raw.set(rgb, y * (wd * 3 + 1) + 1 + x * 3);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
async function pageTexts(bytes) {
  const t = getDocument({ data: bytes.slice(), verbosity: 0 }); const d = await t.promise;
  const out = [];
  for (let i = 1; i <= d.numPages; i++) out.push((await (await d.getPage(i)).getTextContent()).items.map((x) => x.str).join('|'));
  await t.destroy();
  return out;
}
/** 쪽의 확대 배율(쪽 요소는 확대된 크기, 편집 층은 쪽 px 크기다). */
const zoomOf = (page, i) => page.evaluate((i) => {
  const p = document.querySelectorAll('.page')[i];
  return p.getBoundingClientRect().width / p.querySelector('.pdf-edit-layer').offsetWidth;
}, i);
/** 쪽 px(편집기·Worker와 같은 단위) → 화면 좌표. 위의 at()은 쪽 요소 크기 기준이라 확대 배율을 넣지 않는다. */
async function atPx(page, i, x, y) {
  const z = await zoomOf(page, i);
  return at(page, i, x * z, y * z);
}
async function drag(page, i, [x1, y1], [x2, y2]) {
  const z = await zoomOf(page, i);
  const [sx, sy] = await atPx(page, i, x1, y1);
  await page.mouse.move(sx, sy); await page.mouse.down();
  for (let k = 1; k <= 8; k++) await page.mouse.move(sx + ((x2 - x1) * z * k) / 8, sy + ((y2 - y1) * z * k) / 8);
  await page.mouse.up();
}
/** 대화상자를 기다린다. 안 열리면 그때의 상태 글을 알려 준다. */
async function waitDialog(page, sel) {
  try { await page.waitForSelector(sel, { timeout: 30000 }); }
  catch { throw new Error(`대화상자 ${sel} 기다리다 끝남, 지금 상태 글: ${await page.locator('#status').innerText()}`); }
}

test('내용 편집: 글 고치기·새 글·영역 지우기·밑줄·원래 주석 지우기, 저장하면 문서 내용이 바뀐다', async () => {
  const page = await newPage();
  await openPdf(page, '보고서.pdf', fx('sample.pdf'));
  await waitText(page, 0, /추진 배경/);
  await startPdfEdit(page);
  assert.ok(!page.__rec.requests.some((u) => /pdffont-/.test(u)), '글꼴은 편집을 켤 때 받지 않는다');
  // 글 고치기: 줄을 누르면 그 줄의 글이 대화상자에 나온다. 원래 글꼴에 없는 글자(뷁)는 나눔고딕으로 다시 쓴다
  await tool(page, '글 고치기');
  await page.mouse.click(...await atPx(page, 0, 90, 166));
  await waitDialog(page, 'dialog[open] input[type="text"]');
  assert.equal(await page.inputValue('dialog[open] input[type="text"]'), '1. 추진 배경');
  await page.fill('dialog[open] input[type="text"]', '1. 뷁 추진 배경');
  await page.click('dialog[open] .btn.primary');
  await waitStatus(page, /나눔고딕으로 다시 썼습니다/);
  await waitText(page, 0, /뷁 추진 배경/);
  assert.ok(page.__rec.requests.some((u) => /\/assets\/pdffont-[0-9a-f]+\.ttf$/.test(u)), '없는 글자를 쓸 때 글꼴을 받는다');
  // 새 글
  await tool(page, '새 글');
  await page.mouse.click(...await atPx(page, 0, 300, 700));
  await waitDialog(page, 'dialog[open] textarea');
  await page.fill('dialog[open] textarea', '새로 넣은 글');
  await page.click('dialog[open] .btn.primary');
  await waitStatus(page, /글을 넣었습니다/);
  await waitText(page, 0, /새로 넣은 글/);
  // 영역 지우기: 끌어서 고르고 확인한다
  await tool(page, '영역 지우기');
  await drag(page, 0, [74, 262], [396, 286]);
  await waitDialog(page, 'dialog[open] [data-yes]');
  await page.click('dialog[open] [data-yes]');
  await waitStatus(page, /고른 영역을 지웠습니다/);
  await page.waitForFunction(() => !/열기 암호/.test(document.querySelectorAll('.page')[0]?.querySelector('.text-layer')?.textContent || 'x열기 암호'), null, { timeout: 30000 });
  // 밑줄: 글을 고르고 단추
  await waitText(page, 0, /정보화팀/);
  await page.evaluate(() => {
    const span = [...document.querySelectorAll('.page .text-layer span')].find((s) => /정보화팀/.test(s.textContent));
    const r = document.createRange(); r.selectNodeContents(span);
    const s = getSelection(); s.removeAllRanges(); s.addRange(r);
  });
  await tool(page, '밑줄');
  await waitStatus(page, /밑줄을 그었습니다/);
  await settle(page);
  let { bytes } = await savePdf(page);
  let t = (await pageTexts(bytes))[0];
  assert.match(t, /1\. 뷁 추진 배경/); assert.match(t, /새로 넣은 글/); assert.ok(!/열기 암호/.test(t), t);
  assert.deepEqual((await reopen(bytes))[0].map((a) => a.subtype), ['Underline']);
  assert.ok(new TextDecoder('latin1').decode(bytes).includes('SheetflyKR-Regular'), '넣은 서브셋은 이름을 바꿨다');
  // 원래 주석(방금 저장한 밑줄) 지우기: 주석 옮기기 도구로 누르고 확인
  await tool(page, '주석 옮기기');
  const box = await page.evaluate(() => {
    const span = [...document.querySelectorAll('.page .text-layer span')].find((s) => /정보화팀/.test(s.textContent));
    const p = span.closest('.page'), r = span.getBoundingClientRect(), pr = p.getBoundingClientRect(), z = pr.width / p.querySelector('.pdf-edit-layer').offsetWidth;
    return [(r.left - pr.left) / z + 10, (r.bottom - pr.top) / z - 2];
  });
  await page.mouse.click(...await atPx(page, 0, ...box));
  await waitDialog(page, 'dialog[open] [data-yes]');
  await page.click('dialog[open] [data-yes]');
  await waitStatus(page, /주석을 지웠습니다/);
  await settle(page);
  ({ bytes } = await savePdf(page));
  assert.deepEqual((await reopen(bytes))[0].map((a) => a.subtype), []);
  // 되돌리기 두 번: 밑줄이 다시 생기고, 그 전으로
  await page.keyboard.press('Escape');
  await page.keyboard.press('Control+z'); await waitStatus(page, /되돌렸습니다/); await settle(page);
  ({ bytes } = await savePdf(page));
  assert.deepEqual((await reopen(bytes))[0].map((a) => a.subtype), ['Underline']);
  await done(page);
});

test('내용 편집: 그림 넣기·끌어 옮기기·되돌리기, 한국어 글 상자는 저장할 때 모양을 넣는다', async () => {
  const page = await newPage();
  await openPdf(page, '보고서.pdf', fx('sample.pdf'));
  await startPdfEdit(page);
  await tool(page, '그림');
  await page.mouse.click(...await atPx(page, 0, 450, 600));
  await waitDialog(page, 'dialog[open] input[type="file"]');
  await page.setInputFiles('dialog[open] input[type="file"]', { name: '도장.png', mimeType: 'image/png', buffer: solidPng(60, 30, [220, 0, 0]) });
  await page.click('dialog[open] .btn.primary');
  await waitStatus(page, /그림을 넣었습니다/);
  await settle(page);
  // 넣은 그림(60×30 → 쪽 px 80×40)을 끌어 옮긴다
  await drag(page, 0, [490, 620], [590, 720]);
  await waitStatus(page, /옮겼습니다/);
  await settle(page);
  // Node의 pdf.js는 그림을 그리지 않으므로 저장한 파일에서 넣은 그림(가로 60)을 센다
  const imgRect = async () => {
    const { bytes } = await savePdf(page);
    return new TextDecoder('latin1').decode(bytes).split('endobj').filter((o) => /\/Subtype\s*\/Image/.test(o) && /\/Width\s+60\b/.test(o)).length;
  };
  assert.equal(await imgRect(), 1, '그림 하나');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Control+z'); await waitStatus(page, /되돌렸습니다/); await settle(page);
  await page.keyboard.press('Control+z'); await waitStatus(page, /되돌렸습니다/); await settle(page);
  assert.equal(await imgRect(), 0, '되돌리면 그림이 없다');
  // 한국어 글 상자(4-3-2 주석): 저장할 때 모양(/AP)을 넣는다
  await tool(page, '글 상자');
  await page.mouse.click(...await atPx(page, 0, 120, 900));
  await waitDialog(page, 'dialog[open] textarea');
  await page.fill('dialog[open] textarea', '검토 완료');
  await page.click('dialog[open] .btn.primary');
  await waitStatus(page, /글 상자를 넣었습니다/);
  const { bytes } = await savePdf(page);
  const ft = (await reopen(bytes))[0].find((x) => x.subtype === 'FreeText');
  assert.equal(ft.contentsObj.str, '검토 완료');
  assert.ok(ft.hasAppearance, '모양이 있어 다른 PDF 프로그램에서도 보인다');
  await done(page);
});
