// E2E(PPTX 슬라이드 편집, 4-5): 합성 덱(sample.pptx + 그룹·표·회전·필드가 있는 슬라이드)을 실제 Chromium에서 (CSP 헤더 포함) 열어 편집을 검증한다.
//   node tests/e2e-pptx-edit.mjs        (먼저 npm run build)
// 확인하는 것: 편집 단추(편집 모듈은 그때 받음), 도형 고르기·끌어 옮기기·되돌리기, 회전한 도형은 옮기지 않음, 두 번 눌러 글 고치기·Esc로 끝내기,
//   Ctrl+B(도형 전체 굵게), 그림 바꾸기, 다운로드 저장(다시 읽어 글·위치·그림 확인), 편집 끄기, 외부 요청·CSP 위반·페이지 오류 0.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';
import { startServer, launch, instrument, waitState } from './helpers.mjs';
import { parsePptx } from '../src/docx/pptx.js';
import { PptxSession } from '../src/pptx/session.js';
import { openZip } from '../src/docx/zip.js';
import { editDeck } from './pptx-edit-deck.mjs';

const EMU = 9525;
// 2×1 PNG(올바른 CRC·zlib). 브라우저의 createImageBitmap이 실제로 읽을 수 있어야 한다.
const PNG = (() => {
  const crcT = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = (b) => { let c = 0xffffffff; for (const x of b) c = crcT[(c ^ x) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (t, d) => { const h = Buffer.alloc(4); h.writeUInt32BE(d.length); const td = Buffer.concat([Buffer.from(t), d]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([h, td, c]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(2, 0); ihdr.writeUInt32BE(1, 4); ihdr[8] = 8; ihdr[9] = 6;
  const raw = Buffer.from([0, 255, 0, 0, 255, 0, 0, 255, 255]);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
})();
let server, url, browser;

before(async () => { ({ server, url } = await startServer(0)); browser = await launch(); });
after(async () => { await browser?.close(); server?.close(); });

async function newPage() {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, acceptDownloads: true });
  const page = await ctx.newPage();
  page.__rec = instrument(page, url);
  page.__ctx = ctx;
  await page.addInitScript(() => { delete window.showSaveFilePicker; });   // 헤드리스는 저장 위치 선택창에 응답하지 않는다: 다운로드 경로
  await page.goto(url + '/');
  return page;
}
async function done(page) {
  const { external, csp, errors } = page.__rec;
  await page.__ctx.close();
  assert.deepEqual(external, [], '외부 요청 없음');
  assert.deepEqual(csp, [], 'CSP 위반 없음');
  assert.deepEqual(errors, [], '페이지 오류 없음');
}
const idle = (page) => page.waitForFunction(() => !document.body.dataset.editBusy, null, { timeout: 30000 });
const statusText = (page) => page.textContent('#status');
/** 슬라이드 k의 EMU 좌표 → 화면 좌표(그 쪽을 화면에 보이게 한 뒤) */
async function at(page, k, x, y, W) {
  return page.evaluate(([k, x, y, W, EMU]) => {
    const el = document.querySelector(`.page[data-index="${k}"]`);
    el.scrollIntoView({ block: 'center' });
    const r = el.getBoundingClientRect(), z = r.width / (W / EMU);
    return { x: r.left + (x / EMU) * z, y: r.top + (y / EMU) * z };
  }, [k, x, y, W, EMU]);
}
const centre = (b) => [b.x + b.w / 2, b.y + b.h / 2];

test('PPTX 편집: 고르기·옮기기·되돌리기, 글 고치기, 굵게, 그림 바꾸기, 저장본 확인', async () => {
  const deck = await editDeck();
  const ref = await PptxSession.open(deck, { parsePptx });   // 도형 위치를 Node 쪽에서 미리 안다
  const W = ref.width;
  const body = ref.index(1)[0], rot = ref.index(1)[1];
  const pic = ref.index(3).find((e) => e.kind === 'pic');
  assert.ok(pic);

  const page = await newPage();
  await page.setInputFiles('#file-input', { name: 'deck.pptx', mimeType: 'application/octet-stream', buffer: Buffer.from(deck) });
  await waitState(page, 'ready', 60000);
  await page.waitForFunction(() => document.querySelector('.page[data-rendered="1"]'), null, { timeout: 30000 });
  assert.equal(await page.isVisible('#edit-btn'), true, 'PPTX에 편집 단추');
  const lazy = () => page.__rec.requests.filter((u) => /pptxedit(or)?-/.test(u)).length;
  assert.equal(lazy(), 0, '편집 모듈은 편집을 켤 때만 받는다');

  await page.click('#edit-btn');
  await page.waitForFunction(() => document.body.dataset.editing === 'pptx', null, { timeout: 30000 });
  assert.equal(lazy(), 2);

  // 고르기 → 끌어 옮기기 → 되돌리기
  let p = await at(page, 1, ...centre(body.box), W);
  await page.mouse.click(p.x, p.y);
  await page.waitForSelector('.pe-sel', { timeout: 5000 });
  await page.mouse.move(p.x, p.y); await page.mouse.down();
  await page.mouse.move(p.x + 30, p.y + 20, { steps: 5 }); await page.mouse.move(p.x + 60, p.y + 40, { steps: 5 });
  await page.mouse.up(); await idle(page);
  await page.waitForFunction(() => document.body.dataset.dirty === '1', null, { timeout: 10000 });
  await page.keyboard.press('Control+z'); await idle(page);
  await page.waitForFunction(() => !document.body.dataset.dirty, null, { timeout: 10000 });

  // 회전한 도형은 옮기지 않는다(화살표 키)
  p = await at(page, 1, ...centre(rot.box), W);
  await page.mouse.click(p.x, p.y);
  await page.keyboard.press('ArrowRight');
  await page.waitForFunction(() => /회전한 도형/.test(document.getElementById('status').textContent), null, { timeout: 5000 });

  // 화살표로 옮기기(본문 도형, Shift = 10px)
  p = await at(page, 1, ...centre(body.box), W);
  await page.mouse.click(p.x, p.y);
  await page.keyboard.press('Shift+ArrowDown');
  await page.waitForTimeout(700); await idle(page);

  // 두 번 눌러 글 고치기 → 끝에 덧붙이고 Esc
  await page.mouse.dblclick(p.x, p.y);
  await page.waitForSelector('.pe-text', { timeout: 10000 });
  await page.evaluate(() => {
    const el = document.querySelector('.pe-text');
    const last = [...el.querySelectorAll('div:not([data-keep])')].at(-1);
    const r = document.createRange(); r.selectNodeContents(last); r.collapse(false);
    const s = getSelection(); s.removeAllRanges(); s.addRange(r);
  });
  await page.keyboard.type('브라우저에서 씀');
  await page.keyboard.press('Escape'); await idle(page);
  assert.equal(await page.$('.pe-text'), null);

  // 도형을 고른 채 Ctrl+B: 도형 글 전체 굵게
  await page.keyboard.press('Control+b'); await idle(page);

  // 그림 바꾸기
  p = await at(page, 3, ...centre(pic.box), W);
  await page.mouse.click(p.x, p.y);
  await page.waitForSelector('.pe-sel', { timeout: 5000 });
  await page.setInputFiles('input[type=file][accept^="image/png"]', { name: 'x.png', mimeType: 'image/png', buffer: PNG });
  await page.waitForFunction(() => /그림을 바꿨습니다|PNG·JPEG·GIF|하지 못했습니다/.test(document.querySelector('#status')?.textContent ?? ''), null, { timeout: 15000 });
  assert.match(await statusText(page), /그림을 바꿨습니다/, '그림 교체');
  await idle(page);

  // 저장(다운로드) → 다시 읽어 확인
  const dl = page.waitForEvent('download', { timeout: 60000 });
  await page.click('#edit-bar .btn.primary');
  const d = await dl;
  assert.equal(d.suggestedFilename(), 'deck (편집).pptx');
  const out = new Uint8Array(readFileSync(await d.path()));
  const back = await PptxSession.open(out, { parsePptx });
  const t = await back.getText(1, '0', null);
  const all = t.paras.flatMap((x) => x.runs.map((r) => r.t)).join('');
  assert.match(all, /브라우저에서 씀/);
  assert.ok(t.paras.filter((x) => !x.locked).flatMap((x) => x.runs).filter((r) => r.k === 'r').every((r) => r.d.b), '굵게');
  assert.equal(t.paras[1].locked, true, '잠긴 문단 유지');
  const nb = back.index(1)[0].box;
  assert.ok(nb.y > body.box.y && nb.x === body.box.x, `화살표로 아래로 옮김 ${JSON.stringify(nb)}`);
  assert.ok(openZip(out).names().filter((n) => /^ppt\/media\//.test(n)).length > openZip(deck).names().filter((n) => /^ppt\/media\//.test(n)).length, '새 그림');
  assert.match(await statusText(page), /저장했습니다/);
  await page.waitForFunction(() => !document.body.dataset.dirty, null, { timeout: 5000 });

  // 편집 끄기
  await page.click('#edit-btn');
  await page.waitForFunction(() => !document.body.dataset.editing, null, { timeout: 10000 });
  await done(page);
});
