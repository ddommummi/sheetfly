// PDFium WASM (@embedpdf/pdfium 2.15.1): node pdfium.mjs <pdf> <outdir|-> <scale> <maxPages>
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
const req = createRequire('/tmp/pdfspike/js/');
const { init } = await import(req.resolve('@embedpdf/pdfium'));
const { PNG } = req('pngjs');
const [path, out, scale, maxp] = process.argv.slice(2);
const wasmBinary = readFileSync(req.resolve('@embedpdf/pdfium/pdfium.wasm'));
const ti = performance.now();
const P = await init({ wasmBinary }); P.PDFiumExt_Init();
const r = { open: 'ok', times: [], text: [], init_ms: +(performance.now() - ti).toFixed(1) };
const M = P.pdfium;
const data = readFileSync(path);
const t0 = performance.now();
const ptr = M.wasmExports.malloc(data.length); M.HEAPU8.set(data, ptr);
const doc = P.FPDF_LoadMemDocument(ptr, data.length, '');
if (!doc) { const e = P.FPDF_GetLastError(); r.open = e === 4 ? 'password' : 'err'; r.msg = 'FPDF error ' + e; console.log(JSON.stringify(r)); process.exit(0); }
r.open_ms = +(performance.now() - t0).toFixed(1); r.pages = P.FPDF_GetPageCount(doc);
if (out !== '-') mkdirSync(out, { recursive: true });
for (let i = 0; i < Math.min(r.pages, +maxp); i++) {
  const t = performance.now();
  const pg = P.FPDF_LoadPage(doc, i);
  if (!pg) { r.times.push(-1); r.text.push(null); continue; }
  const w = Math.floor(P.FPDF_GetPageWidthF(pg) * scale), h = Math.floor(P.FPDF_GetPageHeightF(pg) * scale);
  const bm = P.FPDFBitmap_Create(w, h, 1);
  P.FPDFBitmap_FillRect(bm, 0, 0, w, h, 0xffffffff);
  P.FPDF_RenderPageBitmap(bm, pg, 0, 0, w, h, 0, 0x01 | 0x10);   // FPDF_ANNOT | FPDF_LCD_TEXT 없음: 0x10 = FPDF_NO_NATIVETEXT
  r.times.push(+(performance.now() - t).toFixed(1));
  const tp = P.FPDFText_LoadPage(pg), n = P.FPDFText_CountChars(tp);
  const tb = M.wasmExports.malloc((n + 1) * 2); P.FPDFText_GetText(tp, 0, n, tb);
  r.text.push(Buffer.from(M.HEAPU8.slice(tb, tb + n * 2)).toString('utf16le')); M.wasmExports.free(tb); P.FPDFText_ClosePage(tp);
  if (out !== '-') {
    const buf = P.FPDFBitmap_GetBuffer(bm), src = M.HEAPU8.subarray(buf, buf + w * h * 4), png = new PNG({ width: w, height: h });
    for (let k = 0; k < w * h * 4; k += 4) { png.data[k] = src[k + 2]; png.data[k + 1] = src[k + 1]; png.data[k + 2] = src[k]; png.data[k + 3] = 255; }   // BGRA → RGBA
    writeFileSync(`${out}/${i}.png`, PNG.sync.write(png));
  }
  P.FPDFBitmap_Destroy(bm); P.FPDF_ClosePage(pg);
}
P.FPDF_CloseDocument(doc); M.wasmExports.free(ptr);
console.log(JSON.stringify(r));
