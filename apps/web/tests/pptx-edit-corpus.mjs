// PPTX 편집 크래시·왕복 시험(4-5): 공개 PPTX 파일마다 편집 세션을 열고 글 고치기·옮기기·서식·그림 바꾸기를 무작위로 한 뒤 저장한다.
//   node tests/pptx-edit-corpus.mjs <폴더> [--seed 1] [--ops 6] [--limit 0] [--pyp] [--lo 10]
// 확인: 예외 없음 · 저장 확인(다시 읽어 비교) 통과 · 고치지 않은 부분은 바이트까지 같음 · 고친 글이 다시 읽은 덱에 있음
//   --pyp: 저장본을 python-pptx로 연다(설치돼 있을 때)  --lo N: 저장본 N개를 LibreOffice로 PDF 변환해 본다
import { readFileSync, readdirSync, statSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { parsePptx } from '../src/docx/pptx.js';
import { openZip } from '../src/docx/zip.js';
import { PptxSession } from '../src/pptx/session.js';

const args = process.argv.slice(2);
const opt = (k, d) => { const i = args.indexOf(`--${k}`); return i < 0 ? d : args[i + 1]; };
const dir = args.find((a) => !a.startsWith('--') && !/^\d+$/.test(a));
if (!dir) { console.error('사용: node tests/pptx-edit-corpus.mjs <폴더> [--seed 1] [--ops 6] [--limit 0] [--pyp] [--lo 10]'); process.exit(2); }
let seed = Number(opt('seed', 1)) >>> 0;
const OPS = Number(opt('ops', 6)), LIMIT = Number(opt('limit', 0)), LO = Number(opt('lo', 0)), PYP = args.includes('--pyp');
const rand = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32; };
const pick = (a) => a[Math.floor(rand() * a.length)];
const PNG = Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAYAAAD0In+KAAAAEUlEQVR4nGP4z8DwnwEJMAEAH4IC/n8fGNIAAAAASUVORK5CYII=', 'base64'));

const files = [];
(function walk(d) { for (const n of readdirSync(d)) { const p = join(d, n); if (statSync(p).isDirectory()) walk(p); else if (/\.pptx$/i.test(n)) files.push(p); } })(dir);
files.sort();
const list = LIMIT ? files.slice(0, LIMIT) : files;
const tmp = mkdtempSync(join(tmpdir(), 'pptx-edit-'));
const flat = (ix) => { const out = []; const w = (a) => { for (const e of a ?? []) { out.push(e); w(e.kids); } }; w(ix); return out; };
const stat = { files: 0, notEditable: 0, edited: 0, ops: 0, skipped: 0, fail: 0, pyp: 0, lo: 0 };
const fails = [];
let loLeft = LO;

for (const f of list) {
  stat.files++;
  const name = f.slice(dir.length + 1);
  const bytes = new Uint8Array(readFileSync(f));
  let s;
  try { s = await PptxSession.open(bytes, { parsePptx }); } catch { stat.notEditable++; continue; }   // 직접 읽기가 못 여는 덱은 편집 대상이 아니다(읽기 전용)
  try {
    const marks = [];
    for (let i = 0; i < OPS && s.slides.length; i++) {
      const k = Math.floor(rand() * s.slides.length);
      const shapes = flat(s.index(k));
      if (!shapes.length) continue;
      const e = pick(shapes);
      const op = pick(['text', 'text', 'box', 'format', 'image', 'undo']);
      let r = null;
      if (op === 'text' && (e.text || e.cells?.some((c) => c.text))) {
        const cell = e.cells ? pick(e.cells.filter((c) => c.text)) : null;
        const t = await s.getText(k, e.path, cell && { r: cell.r, c: cell.c });
        const mark = `✎${stat.ops}<&>`;
        const paras = t.paras.map((p) => (p.locked ? { pi: p.pi, keep: true, runs: [] } : { pi: p.pi, runs: p.runs.map((x) => ({ k: x.k, t: x.t, ref: x.ref })) }));
        const target = paras.find((p) => !p.keep);
        if (!target) { stat.skipped++; continue; }
        target.runs.push({ k: 'r', t: mark, ref: null, fmt: rand() < 0.5 ? { b: true, color: 'C00000' } : undefined });
        if (rand() < 0.3) paras.push({ pi: null, runs: [{ k: 'r', t: '새 문단', ref: null }] });
        r = await s.setText(k, e.path, cell && { r: cell.r, c: cell.c }, paras);
        if (!r.skipped) marks.push(mark);
      } else if (op === 'box' && e.move && e.box) {
        r = await s.setBox(k, e.path, { x: e.box.x + 457200, y: e.box.y + 228600, w: Math.max(9525, e.box.w * 0.9), h: Math.max(9525, e.box.h * 1.1) });
      } else if (op === 'format' && (e.text || e.cells?.some((c) => c.text))) {
        r = await s.formatShape(k, e.path, null, pick([{ b: 'toggle' }, { i: 'toggle' }, { u: 'toggle' }, { sz: 24 }, { color: '1F4E79' }]));
      } else if (op === 'image' && e.kind === 'pic' && e.pic) {
        r = await s.setImage(k, e.path, PNG, { w: 2, h: 1 });
      } else if (op === 'undo') {
        r = await s.undo();
        if (r && marks.length) marks.length = 0;   // 무엇이 되돌려졌는지 따지지 않고 글 확인만 건너뛴다
      } else { stat.skipped++; continue; }
      stat.ops++;
    }
    const out = await s.save();   // 안에서 다시 읽어 요약을 비교한다(다르면 예외)
    stat.edited++;
    const zo = openZip(bytes), zn = openZip(out);
    const changed = new Set([...s.over.keys()]);
    for (const n of zo.names()) {
      if (changed.has(n)) continue;
      const a = Buffer.from(await zo.read(n)), b = Buffer.from(await zn.read(n));
      if (!a.equals(b)) throw new Error(`바꾸지 않은 부분이 달라짐: ${n}`);
    }
    if (marks.length) {
      const back = await parsePptx(out);
      const all = JSON.stringify(back.ir.sections);
      for (const m of marks) if (!all.includes(JSON.stringify(m).slice(1, -1))) throw new Error(`고친 글이 없음: ${m}`);
    }
    if (PYP || loLeft > 0) {
      const p = join(tmp, `${stat.edited}.pptx`);
      writeFileSync(p, out);
      if (PYP) {
        const py = (file) => execFileSync('python3', ['-c', 'import sys,pptx; d=pptx.Presentation(sys.argv[1]); [sh.has_text_frame and sh.text_frame.text for s in d.slides for sh in s.shapes]', file], { stdio: 'pipe' });
        try { py(p); stat.pyp++; } catch (e) {
          // 원본부터 python-pptx가 못 여는 덱(일부러 깨뜨린 시험 파일)은 셈하지 않는다
          let origBad = false; try { py(f); } catch { origBad = true; }
          if (!origBad) throw e;
          stat.pypOrigBad = (stat.pypOrigBad ?? 0) + 1;
        }
      }
      if (loLeft > 0) {
        loLeft--;
        execFileSync('soffice', ['--headless', '--convert-to', 'pdf', '--outdir', tmp, p], { stdio: 'pipe', timeout: 120000 });
        if (!statSync(p.replace(/\.pptx$/, '.pdf')).size) throw new Error('LibreOffice 변환 실패');
        stat.lo++;
      }
    }
  } catch (e) {
    stat.fail++;
    fails.push(`${name}: ${e?.message ?? e?.code ?? e}`);
  }
}
rmSync(tmp, { recursive: true, force: true });
console.log(JSON.stringify(stat));
for (const l of fails) console.log('  ✗', l);
process.exit(stat.fail ? 1 : 0);
