// pdf.js 6.5.438 (Node + @napi-rs/canvas): node pdfjs.mjs <pdf> <outdir|-> <scale> <maxPages>
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
const req = createRequire('/tmp/pdfspike/js/');
const base = req.resolve('pdfjs-dist/package.json').replace('package.json', '');
const pdfjs = await import(base + 'legacy/build/pdf.mjs');
const { createCanvas } = req('@napi-rs/canvas');
pdfjs.GlobalWorkerOptions.workerSrc = base + 'legacy/build/pdf.worker.mjs';
const [path, out, scale, maxp] = process.argv.slice(2);
const t0 = performance.now();
const r = { open: 'ok', times: [], text: [] };
try {
  const doc = await pdfjs.getDocument({ data: new Uint8Array(readFileSync(path)), cMapUrl: base + 'cmaps/', cMapPacked: true, standardFontDataUrl: base + 'standard_fonts/', wasmUrl: base + 'wasm/', iccUrl: base + 'iccs/', isEvalSupported: false, enableXfa: false, verbosity: 0 }).promise;
  r.open_ms = +(performance.now() - t0).toFixed(1); r.pages = doc.numPages;
  if (out !== '-') mkdirSync(out, { recursive: true });
  for (let i = 1; i <= Math.min(doc.numPages, +maxp); i++) {
    const t = performance.now();
    try {
      const page = await doc.getPage(i);
      const vp = page.getViewport({ scale: +scale });
      const cv = createCanvas(Math.floor(vp.width), Math.floor(vp.height)), ctx = cv.getContext('2d');
      ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, cv.width, cv.height);
      await page.render({ canvasContext: ctx, canvas: cv, viewport: vp }).promise;
      r.times.push(+(performance.now() - t).toFixed(1));
      const tc = await page.getTextContent();
      r.text.push(tc.items.map((x) => x.str).join(''));
      if (out !== '-') writeFileSync(`${out}/${i - 1}.png`, cv.toBuffer('image/png'));
      page.cleanup();
    } catch (e) { r.times.push(-1); r.text.push(null); r.err = String(e.message || e).slice(0, 120); }
  }
  await (doc.destroy?.() ?? doc.loadingTask?.destroy?.());
} catch (e) { r.open = /password/i.test(e.name + e.message) ? 'password' : 'err'; r.msg = String(e.message || e).slice(0, 120); }
console.log(JSON.stringify(r));
process.exit(0);
