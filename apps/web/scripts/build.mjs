// 웹 앱 빌드: esbuild로 번들(해시 파일명) → dist/ 구성.
//   dist/index.html, licenses.html, 404.html, favicon.svg, _headers
//   dist/assets/{main,worker,theme}-<hash>.js, styles-<hash>.css, rhwp_bg-<hash>.wasm
//   dist/assets/pdfworker-<hash>.js, pdfeditor-<hash>.js(4-3-2), dist/assets/pdfdata-<hash>/{cmaps,standard_fonts,wasm,iccs}/  ← PDF(4-3-1, 지연 로딩)
//   dist/assets/pdfpages-<hash>.js, pdfedit-<hash>.wasm  ← PDF 쪽 정리(4-3-3, PDFium, 쪽 정리를 적용할 때만)
//   dist/assets/xlsxedit-<hash>.js, xlsxeditor-<hash>.js, xlsxcalc-<hash>.wasm  ← XLSX 칸 편집(4-4, 편집을 켤 때만; 계산기는 수식이 있을 때만)
//   dist/assets/pptxedit-<hash>.js, pptxeditor-<hash>.js  ← PPTX 슬라이드 편집(4-5, 편집을 켤 때만)
//   dist/{LICENSE,NOTICE,THIRD_PARTY_LICENSES}.txt  ← 최소화로 소스 주석이 사라지므로 별도 파일로 제공 (PRD 8.3)
import { build } from 'esbuild';
import { pdfDataFiles, pdfjsDir } from './pdf-data.mjs';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const web = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const repo = resolve(web, '../..');
const dist = join(web, 'dist');
const wasmDir = join(web, 'src/wasm');
const require = createRequire(join(web, 'package.json'));

for (const [f, script] of [['rhwp.js', 'build-wasm.sh'], ['rhwp_bg.wasm', 'build-wasm.sh'], ['fmt_docx.js', 'build-docx-wasm.sh'], ['fmt_docx_bg.wasm', 'build-docx-wasm.sh'], ['xlsx_calc.js', 'build-xlsx-calc-wasm.sh'], ['xlsx_calc_bg.wasm', 'build-xlsx-calc-wasm.sh']]) {
  if (!existsSync(join(wasmDir, f))) {
    console.error(`src/wasm/${f}가 없다. 먼저 scripts/${script}를 실행하라 (npm run build:wasm).`);
    process.exit(1);
  }
}

rmSync(dist, { recursive: true, force: true });
mkdirSync(join(dist, 'assets'), { recursive: true });

const result = await build({
  entryPoints: {
    main: join(web, 'src/main.js'),
    worker: join(web, 'src/worker.js'),
    docxworker: join(web, 'src/docx-worker.js'),
    editor: join(web, 'src/editor.js'),        // 편집(지연 로딩): 첫 화면 예산에 들어가지 않는다
    hwpedit: join(web, 'src/hwp-edit.js'),
    docxedit: join(web, 'src/docx-edit.js'),   // DOCX 편집(지연 로딩): 편집을 시작할 때만 받는다
    pdfworker: join(web, 'src/pdf-worker.js'), // PDF 엔진(pdf.js, 지연 로딩): PDF를 열 때만 받는다
    pdfeditor: join(web, 'src/pdf-editor.js'), // PDF 주석·폼 편집 화면(4-3-2, 지연 로딩): PDF에서 편집을 누를 때만 받는다
    xlsxedit: join(web, 'src/xlsx-edit.js'),     // XLSX 칸 편집 계층(4-4, Worker 쪽, 지연 로딩): 편집을 켤 때만 받는다
    xlsxeditor: join(web, 'src/xlsx-editor.js'), // XLSX 격자 편집 화면(4-4, 지연 로딩)
    pptxedit: join(web, 'src/pptx-edit.js'),     // PPTX 편집 계층(4-5, Worker 쪽, 지연 로딩)
    pptxeditor: join(web, 'src/pptx-editor.js'), // PPTX 슬라이드 편집 화면(4-5, 지연 로딩)
    pdfpages: join(web, 'src/pdf/pages.js'),   // PDF 쪽 정리 엔진 붙임(4-3-3, PDFium, 지연 로딩): 쪽 정리를 적용할 때만 받는다
    theme: join(web, 'src/theme.js'),
    styles: join(web, 'src/styles.css'),
  },
  bundle: true,
  format: 'esm',
  target: 'es2022',
  minify: true,
  legalComments: 'none',
  sourcemap: false,
  entryNames: '[name]-[hash]',
  outdir: join(dist, 'assets'),
  metafile: true,
  logLevel: 'warning',
});

const out = {};
for (const file of Object.keys(result.metafile.outputs)) {
  const name = basename(file);
  out[name.split('-')[0]] = `/assets/${name}`;
}

const wasmBytes = readFileSync(join(wasmDir, 'rhwp_bg.wasm'));
const wasmHash = createHash('sha256').update(wasmBytes).digest('hex');
// 배포 산출물의 파일명에는 업스트림 이름을 쓰지 않는다 (PRD 8.8). 출처 표기는 /licenses에 있다.
const wasmName = `engine-${wasmHash.slice(0, 10)}.wasm`;
writeFileSync(join(dist, 'assets', wasmName), wasmBytes);
out.wasm = `/assets/${wasmName}`;

// DOCX 엔진(fmt-docx = office_oxide 어댑터). 지연 로딩이라 첫 화면 전송량에는 들어가지 않는다.
const docxBytes = readFileSync(join(wasmDir, 'fmt_docx_bg.wasm'));
const docxName = `docx-${createHash('sha256').update(docxBytes).digest('hex').slice(0, 10)}.wasm`;
writeFileSync(join(dist, 'assets', docxName), docxBytes);
out.docxwasm = `/assets/${docxName}`;

// XLSX 수식 계산기(GridCraft 고정 커밋, crates/xlsx-calc, D-067). 수식이 있는 문서에서 편집을 켰을 때만 Worker가 받는다.
const calcBytes = readFileSync(join(wasmDir, 'xlsx_calc_bg.wasm'));
const calcName = `xlsxcalc-${createHash('sha256').update(calcBytes).digest('hex').slice(0, 10)}.wasm`;
writeFileSync(join(dist, 'assets', calcName), calcBytes);
out.xlsxcalcwasm = `/assets/${calcName}`;

// PDF 자료(pdf.js가 필요할 때만 받는다). 무엇을 넣고 빼는지는 scripts/pdf-data.mjs.
// 폴더 이름에 내용 해시를 붙여 장기 캐시(/assets/*)를 그대로 쓴다. 업스트림 이름은 파일명에 쓰지 않는다(PRD 8.8).
const pdfFiles = pdfDataFiles();
const pdfHash = createHash('sha256');
for (const [dir, f] of pdfFiles) pdfHash.update(`${dir}/${f}\0`).update(readFileSync(join(pdfjsDir, dir, f)));
const pdfDataName = `pdfdata-${pdfHash.digest('hex').slice(0, 10)}`;
for (const [dir, f] of pdfFiles) {
  mkdirSync(join(dist, 'assets', pdfDataName, dir), { recursive: true });
  cpSync(join(pdfjsDir, dir, f), join(dist, 'assets', pdfDataName, dir, f));
}
out.pdfdata = `/assets/${pdfDataName}/`;

// PDF 쪽 정리 엔진(PDFium WASM, 4-3-3). 쪽 정리를 적용할 때만 받는다. 업스트림 이름은 파일명에 쓰지 않는다(PRD 8.8).
const pdfiumBytes = readFileSync(join(dirname(require.resolve('@embedpdf/pdfium')), 'pdfium.wasm'));
const pdfiumName = `pdfedit-${createHash('sha256').update(pdfiumBytes).digest('hex').slice(0, 10)}.wasm`;
writeFileSync(join(dist, 'assets', pdfiumName), pdfiumBytes);
out.pdfpageswasm = `/assets/${pdfiumName}`;

// PDF 내용 편집용 한국어 글꼴(나눔고딕, OFL 1.1, 4-3-4·D-066). 원래 글꼴에 없는 글자를 쓸 때만 받는다.
// 파일은 수정 없이 내보내고, 문서에는 쓴 글자만 서브셋으로 넣는다(이름은 바꿈). 업스트림 이름은 파일명에 쓰지 않는다(PRD 8.8).
const fontBytes = readFileSync(join(web, 'fonts', 'NanumGothic-Regular.ttf'));
const fontName = `pdffont-${createHash('sha256').update(fontBytes).digest('hex').slice(0, 10)}.ttf`;
writeFileSync(join(dist, 'assets', fontName), fontBytes);
out.pdffont = `/assets/${fontName}`;

let buildInfo = '';
try {
  const bi = JSON.parse(readFileSync(join(wasmDir, 'BUILD_INFO.json'), 'utf8'));
  buildInfo = `엔진 빌드: rhwp ${bi.rhwpCommit.slice(0, 7)}${bi.rhwpPatches?.length ? `+패치${bi.rhwpPatches.length}` : ''} · wasm ${bi.wasmSha256.slice(0, 10)}`;
} catch { buildInfo = `엔진 빌드: wasm ${wasmHash.slice(0, 10)}`; }

const fill = (s) => s
  .replaceAll('%MAIN%', out.main).replaceAll('%WORKER%', out.worker).replaceAll('%THEME%', out.theme)
  .replaceAll('%CSS%', out.styles).replaceAll('%WASM%', out.wasm)
  .replaceAll('%EDITOR%', out.editor).replaceAll('%HWP_EDIT%', out.hwpedit).replaceAll('%DOCX_EDIT%', out.docxedit).replaceAll('%DOCX_WORKER%', out.docxworker).replaceAll('%DOCX_WASM%', out.docxwasm).replaceAll('%PDF_WORKER%', out.pdfworker).replaceAll('%PDF_DATA%', out.pdfdata).replaceAll('%PDF_EDITOR%', out.pdfeditor).replaceAll('%PDF_PAGES%', out.pdfpages).replaceAll('%PDF_PAGES_WASM%', out.pdfpageswasm).replaceAll('%PDF_FONT%', out.pdffont).replaceAll('%XLSX_EDIT%', out.xlsxedit).replaceAll('%XLSX_EDITOR%', out.xlsxeditor).replaceAll('%XLSX_CALC_WASM%', out.xlsxcalcwasm).replaceAll('%PPTX_EDIT%', out.pptxedit).replaceAll('%PPTX_EDITOR%', out.pptxeditor).replaceAll('%BUILD_INFO%', buildInfo);
for (const f of ['index.html', 'licenses.html', '404.html']) {
  writeFileSync(join(dist, f), fill(readFileSync(join(web, f), 'utf8')));
}
for (const f of readdirSync(join(web, 'public'))) cpSync(join(web, 'public', f), join(dist, f));
for (const f of ['LICENSE', 'NOTICE', 'THIRD_PARTY_LICENSES']) {
  cpSync(join(repo, f), join(dist, `${f}.txt`));
}

// 크기 요약
const size = (p) => statSync(p).size;
const lines = [];
const dirSize = (d) => readdirSync(d, { withFileTypes: true }).reduce((n, e) => n + (e.isDirectory() ? dirSize(join(d, e.name)) : statSync(join(d, e.name)).size), 0);
for (const [k, v] of Object.entries(out)) lines.push(`${k.padEnd(7)} ${String(v.endsWith('/') ? dirSize(join(dist, v)) : size(join(dist, v))).padStart(10)}  ${v}`);
console.log(lines.join('\n'));
writeFileSync(join(dist, 'BUILD_ASSETS.json'), JSON.stringify(out, null, 2));
console.log('dist 준비 완료');
// 배포물에 LGPL 개발 의존성 흔적이 없는지 확인한다 (D-028). 있으면 빌드 실패.
await import('./check-dist.mjs');
