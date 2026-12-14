// dist의 자산 압축 크기(brotli q11)를 보고한다. 상한은 두지 않는다(D-055: 같은 품질 안에서 최대한 적게가 목표). 상한이 필요해지면 tools/measure/budgets*.json의 brotliBytes에 넣는다.
// 예산 수치는 1단계 실측 기반 잠정값이며 오너가 승인했다 (docs/decisions.md D-007).
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const web = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const dist = join(web, 'dist');
const assets = JSON.parse(readFileSync(join(dist, 'BUILD_ASSETS.json'), 'utf8'));
const budgets = join(web, '../../tools/measure/budgets.json');
const file = (k) => join(dist, assets[k]);
const r = spawnSync(process.execPath, [
  join(web, '../../tools/measure/check-budget.mjs'), budgets,
  `wasm=${file('wasm')}`, `js_main=${file('main')}`, `js_worker=${file('worker')}`, `css=${file('styles')}`,
], { stdio: 'inherit' });
// 지연 로딩 자산(DOCX 엔진)은 첫 화면 합계와 따로 센다
const docx = spawnSync(process.execPath, [
  join(web, '../../tools/measure/check-budget.mjs'), join(web, '../../tools/measure/budgets-docx.json'),
  `docxwasm=${file('docxwasm')}`, `docxworker=${file('docxworker')}`,
], { stdio: 'inherit' });
// 편집 코드(지연 로딩)도 따로 센다
const edit = spawnSync(process.execPath, [
  join(web, '../../tools/measure/check-budget.mjs'), join(web, '../../tools/measure/budgets-edit.json'),
  `editor=${file('editor')}`, `hwpedit=${file('hwpedit')}`,
], { stdio: 'inherit' });
// DOCX 편집(지연 로딩): 공통 편집기 묶음 + DOCX 편집 계층의 종류별 합계
const docxEdit = spawnSync(process.execPath, [
  join(web, '../../tools/measure/check-budget.mjs'), join(web, '../../tools/measure/budgets-docxedit.json'),
  `editor=${file('editor')}`, `docxedit=${file('docxedit')}`,
], { stdio: 'inherit' });
// PDF(지연 로딩, 4-3-1): pdf.js Worker 묶음과 이미지 디코더 WASM, 주석·폼 편집 화면(4-3-2, 편집을 누를 때만),
// 쪽 정리 엔진(4-3-3, PDFium: 쪽 정리를 적용할 때만), 내용 편집용 한국어 글꼴(4-3-4, 원래 글꼴에 없는 글자를 쓸 때만). CMap·표준 글꼴은 필요한 파일만 받으므로 따로 세지 않는다.
const pdfData = join(dist, assets.pdfdata);
const pdf = spawnSync(process.execPath, [
  join(web, '../../tools/measure/check-budget.mjs'), join(web, '../../tools/measure/budgets-pdf.json'),
  `pdfworker=${file('pdfworker')}`, `pdfeditor=${file('pdfeditor')}`, `openjpeg=${join(pdfData, 'wasm/openjpeg.wasm')}`, `jbig2=${join(pdfData, 'wasm/jbig2.wasm')}`,
  `pdfpages=${file('pdfpages')}`, `pdfedit=${file('pdfpageswasm')}`, `pdffont=${file('pdffont')}`,
], { stdio: 'inherit' });
process.exit((r.status ?? 1) || (docx.status ?? 1) || (edit.status ?? 1) || (docxEdit.status ?? 1) || (pdf.status ?? 1));
