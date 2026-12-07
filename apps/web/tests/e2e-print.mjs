// E2E(인쇄): 가짜 엔진 Worker로 실제 앱(main.js·index.html·styles.css, 배포와 같은 CSP 헤더)을 Chromium에서 띄워
// 인쇄 흐름을 검증한다. 엔진 WASM이 필요 없으므로 서브모듈 없이도 돈다.
//   node tests/e2e-print.mjs
// 확인하는 것: 인쇄 단추·Ctrl+P → 모든 쪽을 그려 #print-root에 채움 → window.print 호출 → afterprint에서 정리,
//             인쇄 미디어에서 화면용 UI가 숨겨지고 쪽 수·쪽 크기(가로/세로 섞임)가 PDF에 그대로 나온다, 취소, CSP 위반 없음.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, cpSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { build } from 'esbuild';
import { startServer, launch, instrument, web, waitState } from './helpers.mjs';

// 쪽 크기(px, 96dpi): A4 세로, A4 가로, A4 세로, 가로 긴 쪽
const PAGES = [[793.7, 1122.5], [1122.5, 793.7], [793.7, 1122.5], [1000, 500]];

const FAKE_WORKER = `
const PAGES = ${JSON.stringify(PAGES)};
self.onmessage = (e) => {
  const m = e.data;
  const ok = (extra = {}, tr = []) => self.postMessage({ id: m.id, ok: true, ...extra }, tr);
  if (m.type === 'open') {
    const sizes = new Float32Array(PAGES.flat());
    return ok({ pageCount: PAGES.length, sizes, meta: {} }, [sizes.buffer]);
  }
  if (m.type === 'render') {
    const [w, h] = PAGES[m.page];
    // 쪽마다 알아볼 수 있게 번호를 큰 글씨로 그린다. 느린 엔진을 흉내 내려고 약간 기다린다
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="' + w + '" height="' + h + '" viewBox="0 0 ' + w + ' ' + h + '"><rect width="100%" height="100%" fill="#fff"/><text x="40" y="120" font-size="96">P' + (m.page + 1) + '</text></svg>';
    const buf = new TextEncoder().encode(svg).buffer;
    return setTimeout(() => ok({ svg: buf }, [buf]), self.__delay || 0);
  }
  if (m.type === 'slow') { self.__delay = m.ms; return ok(); }
  if (m.type === 'cancelSearch') return;
  ok();
};
`;

let server, url, browser, dist;

before(async () => {
  dist = mkdtempSync(join(tmpdir(), 'sheetfly-print-'));
  mkdirSync(join(dist, 'assets'));
  writeFileSync(join(dist, 'assets', 'fake-worker.js'), FAKE_WORKER);
  await build({
    entryPoints: { main: join(web, 'src/main.js'), styles: join(web, 'src/styles.css') },
    bundle: true, format: 'esm', target: 'es2022', outdir: join(dist, 'assets'), logLevel: 'warning',
  });
  const html = readFileSync(join(web, 'index.html'), 'utf8')
    .replaceAll('%MAIN%', '/assets/main.js').replaceAll('%CSS%', '/assets/styles.css')
    .replaceAll('%WORKER%', '/assets/fake-worker.js').replaceAll('%DOCX_WORKER%', '/assets/fake-worker.js')
    .replace(/%[A-Z_]+%/g, '');
  writeFileSync(join(dist, 'index.html'), html);
  cpSync(join(web, 'public', '_headers'), join(dist, '_headers'));
  cpSync(join(web, '404.html'), join(dist, '404.html'));
  process.env.DIST = dist;
  ({ server, url } = await startServer(0));
  browser = await launch();
});
after(async () => { await browser?.close(); server?.close(); if (dist) rmSync(dist, { recursive: true, force: true }); });

async function openDoc({ delay = 0, early = false } = {}) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await ctx.newPage();
  page.__rec = instrument(page, url);
  page.__ctx = ctx;
  if (delay) await page.route('**/fake-worker.js', async (r) => r.fulfill({ contentType: 'text/javascript', body: FAKE_WORKER.replace('self.__delay || 0', String(delay)) }));
  // window.print를 가로채 기록한다. 인쇄 영역 상태도 그 순간에 찍어 둔다(대화상자가 열려 있는 동안의 상태).
  await page.addInitScript((early) => {
    window.__prints = [];
    window.print = () => {
      const root = document.getElementById('print-root');
      window.__prints.push({
        printing: document.body.dataset.printing === '1',
        pages: root.querySelectorAll('.print-page').length,
        loaded: [...root.querySelectorAll('img')].every((i) => i.complete && i.naturalWidth > 0),
        names: [...root.querySelectorAll('.print-page')].map((p) => p.style.getPropertyValue('page')),
      });
      if (early) window.dispatchEvent(new Event('afterprint'));   // 안드로이드 Chrome: print()가 곧바로 돌아오고 afterprint도 곧바로 온다
    };
  }, early);
  await page.goto(url + '/');
  await page.setInputFiles('#file-input', { name: 'a.hwp', mimeType: 'application/octet-stream', buffer: Buffer.from('x') });
  await waitState(page, 'ready', 15000);
  return page;
}
// 대화상자가 닫혔다: afterprint 뒤 사용자가 화면을 다시 만지면(유예 시간 뒤) 정리된다
const afterprint = async (page) => {
  await page.evaluate(() => window.dispatchEvent(new Event('afterprint')));
  await page.waitForTimeout(600);
  await page.evaluate(() => window.dispatchEvent(new Event('pointerdown')));
};
const printState = (page) => page.evaluate(() => ({
  printing: document.body.dataset.printing ?? null,
  children: document.getElementById('print-root').children.length,
  progressHidden: document.getElementById('print-progress').hidden,
  pageSheets: document.adoptedStyleSheets.length,
}));
async function finish(page) {
  const { external, csp, errors } = page.__rec;
  await page.__ctx.close();
  assert.deepEqual(external, [], '외부 요청 없음');
  assert.deepEqual(csp, [], 'CSP 위반 없음');
  assert.deepEqual(errors, [], '페이지 오류 없음');
}

test('인쇄 단추: 모든 쪽(보이지 않는 쪽 포함)을 준비해 인쇄 대화상자를 열고 afterprint에서 정리한다', async () => {
  const page = await openDoc();
  assert.equal(await page.locator('#print-btn').isVisible(), true);
  await page.click('#print-btn');
  await page.waitForFunction(() => window.__prints.length === 1, null, { timeout: 10000 });
  const p = (await page.evaluate(() => window.__prints))[0];
  assert.equal(p.printing, true);
  assert.equal(p.pages, PAGES.length);
  assert.equal(p.loaded, true, '모든 쪽 그림이 해독된 뒤 대화상자가 열린다');
  assert.equal(new Set(p.names).size, 3, '쪽 크기 3종 → 이름 붙은 @page 3개');
  assert.equal((await printState(page)).progressHidden, true);
  await afterprint(page);
  await page.waitForFunction(() => !document.body.dataset.printing);
  const s = await printState(page);
  assert.deepEqual([s.printing, s.children, s.pageSheets], [null, 0, 0], '정리됨');
  await finish(page);
});

test('Ctrl+P: 브라우저 기본 인쇄 대신 같은 흐름을 탄다 (검색 입력창에서도)', async () => {
  const page = await openDoc();
  await page.click('#search-btn');
  await page.focus('#search-input');
  await page.keyboard.press('Control+p');
  await page.waitForFunction(() => window.__prints.length === 1, null, { timeout: 10000 });
  assert.equal((await page.evaluate(() => window.__prints))[0].pages, PAGES.length);
  await afterprint(page);
  await finish(page);
});

test('인쇄 미디어: 화면용 UI는 숨기고 쪽 수·쪽 크기(가로/세로)가 PDF에 그대로 나온다', async () => {
  const page = await openDoc();
  await page.click('#print-btn');
  await page.waitForFunction(() => window.__prints.length === 1, null, { timeout: 10000 });
  // 대화상자가 열려 있는 동안 상태 그대로 PDF를 뽑는다(인쇄 미디어 에뮬레이션)
  const pdf = (await page.pdf({ preferCSSPageSize: true, printBackground: true })).toString('latin1');
  const boxes = [...pdf.matchAll(/\/MediaBox\s*\[\s*([\d.]+)\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)\s*\]/g)].map((m) => [Number(m[3]) - Number(m[1]), Number(m[4]) - Number(m[2])]);
  assert.equal(boxes.length, PAGES.length, `PDF 쪽 수 ${boxes.length}`);
  PAGES.forEach(([w, h], i) => {
    // px(96dpi) → pt(72dpi)
    assert.ok(Math.abs(boxes[i][0] - (w * 0.75)) < 1.5 && Math.abs(boxes[i][1] - (h * 0.75)) < 1.5, `${i + 1}쪽 크기 ${boxes[i]} ≠ ${[w * 0.75, h * 0.75]}`);
  });
  await afterprint(page);
  await finish(page);
});

test('취소: 준비 중에 취소하면 인쇄 대화상자 없이 정리되고, 다시 인쇄할 수 있다', async () => {
  const page = await openDoc({ delay: 150 });   // 쪽마다 150ms: 진행 창이 떠 있는 동안 취소한다
  await page.click('#print-btn');
  await page.waitForFunction(() => !document.getElementById('print-progress').hidden);
  assert.match(await page.locator('#print-progress-text').innerText(), /인쇄 준비 중/);
  await page.click('#print-cancel');
  await page.waitForFunction(() => document.getElementById('print-progress').hidden);
  await page.waitForTimeout(600);   // 이미 시작된 쪽 그리기가 끝나도 대화상자는 열리지 않아야 한다
  assert.equal(await page.evaluate(() => window.__prints.length), 0, '대화상자가 열리지 않는다');
  const s = await printState(page);
  assert.deepEqual([s.printing, s.children, s.pageSheets], [null, 0, 0]);
  await page.click('#print-btn');
  await page.waitForFunction(() => window.__prints.length === 1, null, { timeout: 10000 });
  await afterprint(page);
  await finish(page);
});

test('afterprint를 주지 않는 브라우저: 정리 없이 다시 인쇄해도 단추가 살아 있고 쪽이 겹쳐 쌓이지 않는다', async () => {
  const page = await openDoc();
  await page.click('#print-btn');
  await page.waitForFunction(() => window.__prints.length === 1, null, { timeout: 10000 });
  await page.click('#print-btn');   // afterprint 없이 곧바로 다시
  await page.waitForFunction(() => window.__prints.length === 2, null, { timeout: 10000 });
  assert.equal((await page.evaluate(() => window.__prints))[1].pages, PAGES.length, '쪽이 두 배로 쌓이지 않는다');
  assert.equal(await page.evaluate(() => document.querySelectorAll('.print-page').length), PAGES.length);
  assert.equal((await printState(page)).pageSheets, 1, '@page 규칙도 하나만');
  await afterprint(page);
  await finish(page);
});

test('안드로이드 Chrome 흉내: afterprint가 print() 직후 와도 인쇄 영역이 남아, 뒤늦게 만들어지는 미리보기가 문서 쪽만 찍는다 (사이트 전체가 찍히던 회귀)', async () => {
  const page = await openDoc({ early: true });
  await page.click('#print-btn');
  await page.waitForFunction(() => window.__prints.length === 1, null, { timeout: 10000 });
  await page.waitForTimeout(300);   // 시스템 미리보기는 afterprint보다 한참 뒤에 화면을 읽는다
  const s = await printState(page);
  assert.equal(s.printing, '1', 'afterprint만으로는 정리하지 않는다');
  assert.equal(s.children, PAGES.length);
  const pdf = (await page.pdf({ preferCSSPageSize: true, printBackground: true })).toString('latin1');
  assert.equal([...pdf.matchAll(/\/MediaBox/g)].length, PAGES.length, '앱 화면이 아니라 문서 쪽만 찍힌다');
  // 대화상자가 끝난 뒤 사용자가 화면을 만지면 정리된다
  await page.waitForTimeout(300);
  await page.evaluate(() => window.dispatchEvent(new Event('pointerdown')));
  await page.waitForFunction(() => !document.body.dataset.printing);
  assert.equal((await printState(page)).children, 0);
  await finish(page);
});

test('인쇄 직후의 입력(인쇄 단추를 누른 손가락)은 정리 신호가 아니고, 다음 인쇄·문서 전환 때는 남은 영역이 치워진다', async () => {
  const page = await openDoc({ early: true });
  await page.click('#print-btn');   // 이 클릭의 pointerdown은 print() 호출 전이다
  await page.waitForFunction(() => window.__prints.length === 1, null, { timeout: 10000 });
  await page.evaluate(() => window.dispatchEvent(new Event('pointerdown')));   // 유예 시간 안의 입력
  assert.equal((await printState(page)).printing, '1');
  await page.waitForTimeout(600);
  // 다른 문서를 열면 남은 인쇄 영역이 치워진다
  await page.setInputFiles('#file-input', { name: 'b.hwp', mimeType: 'application/octet-stream', buffer: Buffer.from('y') });
  await page.waitForFunction(() => document.getElementById('file-name').textContent === 'b.hwp');
  const s = await printState(page);
  assert.deepEqual([s.printing, s.children, s.pageSheets], [null, 0, 0]);
  await finish(page);
});

test('문서가 없을 때는 인쇄 단추가 보이지 않고 Ctrl+P도 아무 일을 하지 않는다', async () => {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await ctx.newPage();
  await page.addInitScript(() => { window.__prints = 0; window.print = () => { window.__prints++; }; });
  await page.goto(url + '/');
  assert.equal(await page.locator('#print-btn').isVisible(), false);
  await page.keyboard.press('Control+p');
  await page.waitForTimeout(200);
  assert.equal(await page.evaluate(() => document.getElementById('print-progress').hidden), true);
  await ctx.close();
});
