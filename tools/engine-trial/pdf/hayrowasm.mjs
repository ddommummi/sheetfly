// hayro WASM(크기 측정본, 표준 글꼴 내장)으로 첫 쪽 그리기 시간: node hayrowasm.mjs <목록 파일>
import { readFileSync } from 'node:fs';
const { instance } = await WebAssembly.instantiate(readFileSync('/tmp/pdfspike/hw-fonts.opt.wasm'), {});
const X = instance.exports;
const out = {};
for (const f of readFileSync(process.argv[2], 'utf8').trim().split('\n')) {
  const d = readFileSync(f);
  const p = X.alloc(d.length); new Uint8Array(X.memory.buffer, p, d.length).set(d);
  const lp = X.alloc(8);
  const t = performance.now();
  let r;
  try { r = X.render_page(p, d.length, 0, 1, lp); } catch (e) { out[f] = -2; continue; }
  out[f] = r ? +(performance.now() - t).toFixed(1) : -1;
}
console.log(JSON.stringify(out));
