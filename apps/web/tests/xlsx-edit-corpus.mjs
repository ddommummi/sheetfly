// XLSX 편집 말뭉치 시험(4-4): 모든 파일을 편집 세션으로 열고, 칸 몇 개를 고치고 서식을 바꿔 저장한 뒤
// 우리 읽기(Book)로 다시 열어 고친 값이 그대로인지, 고치지 않은 칸은 그대로인지 본다. 잠긴 파일은 이유를 센다.
// 쓰기: node tests/xlsx-edit-corpus.mjs [말뭉치 폴더=/tmp/xcorpus] [--calc] [--out 폴더]   (말뭉치는 tools/xlsx-edit/fetch-xlsx-corpus.sh)
import { readFileSync, writeFileSync, readdirSync, statSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { XlsxSession } from '../src/xlsx/session.js';
import { Book } from '../src/xlsx/book.js';
import { key } from '../src/xlsx/ref.js';

const args = process.argv.slice(2);
const dir = args.find((a) => !a.startsWith('--') && !a.startsWith('/tmp/xout')) ?? '/tmp/xcorpus';
const useCalc = args.includes('--calc');
const outDir = args.includes('--out') ? args[args.indexOf('--out') + 1] : null;
if (outDir) mkdirSync(outDir, { recursive: true });
const walk = (d) => readdirSync(d).flatMap((n) => { const p = join(d, n); return statSync(p).isDirectory() ? walk(p) : /\.xlsx$/i.test(n) ? [p] : []; });
const files = walk(dir).sort();
const wasm = new URL('../src/wasm/xlsx_calc_bg.wasm', import.meta.url);
let calcMod = null;
const loadCalc = useCalc ? async () => { if (!calcMod) { calcMod = await import('../src/wasm/xlsx_calc.js'); calcMod.initSync({ module: readFileSync(wasm) }); } return calcMod; } : null;

const tally = { ok: 0, locked: {}, openFail: 0, saveFail: 0, mismatch: 0, calcFail: 0 };
const same = (a, b) => (typeof a === 'number' && typeof b === 'number' ? Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a)) : JSON.stringify(a) === JSON.stringify(b));
for (const f of files) {
  const name = f.slice(dir.length + 1);
  let s;
  try { s = await XlsxSession.open(new Uint8Array(readFileSync(f)), { loadCalc }); } catch (e) {
    if (e.code === 'edit_locked' || e.code === 'corrupt') { const why = String(e.message).slice(0, 40); tally.locked[why] = (tally.locked[why] ?? 0) + 1; continue; }
    tally.openFail++; console.log('OPEN', name, e.code, e.message); continue;
  }
  if (s.calcReady) { await s.calcReady; if (s.calcState === 'failed') { tally.calcFail++; console.log('CALC', name, s.calcError?.slice(0, 120)); } }
  try {
    // 첫 번째 고칠 수 있는 시트에서: 빈 곳(최대 행 +2)에 글·숫자, 첫 칸 서식
    const si = s.book.sheets.findIndex((x) => x.model && !x.model.readOnly && !x.model.protected);
    if (si < 0) { tally.locked['시트 없음'] = (tally.locked['시트 없음'] ?? 0) + 1; continue; }
    const info = s.sheetInfo(si);
    const r = Math.min(info.maxR + 2, 1048570);
    const edits = [{ r, c: 0, text: '시험 글 _x0041_' }, { r, c: 1, text: '12345.5' }, { r: r + 1, c: 2, text: 'TRUE' }];
    if (useCalc) edits.push({ r: r + 1, c: 0, text: '=B' + (r + 1) + '*2' });
    const res = await s.set(si, edits);
    if (res.skipped) { tally.locked[res.notice.slice(0, 40)] = (tally.locked[res.notice.slice(0, 40)] ?? 0) + 1; continue; }
    let formatted = false;
    if (!s.styles.locked && !s.lockReason(si, 0, 0)) { await s.format(si, { r0: 0, c0: 0, r1: 0, c1: 0 }, { b: true, color: 'C00000', numFmt: 'thousands' }); formatted = true; }
    // 고치기 전의 다른 칸 값
    // 계산기를 쓰면 수식 칸은 다시 계산되어 바뀔 수 있다(TODAY·열 전체 합계 등) — 값 칸만 본다
    const before = [...s.book.sheets[si].model.cells.values()].filter((cl) => !useCalc || !cl.f).slice(0, 200).map((cl) => [cl.r, cl.c, cl.value]);
    const out = await s.save();
    if (outDir) writeFileSync(join(outDir, name.replace(/[\\/]/g, '__')), out);
    const b2 = await Book.open(out);
    const sh = await b2.sheet(si);
    const v = (rr, cc) => sh.cells.get(key(rr, cc))?.value ?? null;
    const bad = [];
    if (v(r, 0) !== '시험 글 _x0041_') bad.push(['A', v(r, 0)]);
    if (v(r, 1) !== 12345.5) bad.push(['B', v(r, 1)]);
    if (v(r + 1, 2) !== true) bad.push(['C', v(r + 1, 2)]);
    if (useCalc && s.calc && v(r + 1, 0) !== 24691) bad.push(['F', v(r + 1, 0)]);
    for (const [rr, cc, val] of before) if (!(rr === 0 && cc === 0 && formatted) && !same(v(rr, cc), val)) { bad.push(['keep', rr, cc, val, v(rr, cc)]); break; }
    if (formatted) { const st = b2.styles.xfs[sh.cells.get(key(0, 0))?.s ?? 0]; const fo = b2.styles.fonts[st?.fontId ?? 0]; if (!fo?.b) bad.push(['bold']); }
    if (bad.length) { tally.mismatch++; console.log('DIFF', name, JSON.stringify(bad).slice(0, 200)); } else tally.ok++;
  } catch (e) { tally.saveFail++; console.log('SAVE', name, e.code, String(e.message).slice(0, 160)); }
}
console.log(JSON.stringify({ files: files.length, ...tally }, null, 1));
if (tally.openFail || tally.saveFail || tally.mismatch) process.exitCode = 1;
