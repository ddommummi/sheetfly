// pdf.js 자료 폴더 중 배포물(dist)에 넣는 파일 목록. 빌드(scripts/build.mjs)와 Node 시험 대역(tests/pdf-node-env.mjs)이 같이 쓴다.
// 넣는 것: CMap(글꼴을 넣지 않은 한중일 문서), 표준 글꼴(Foxit), 이미지 디코더 WASM(OpenJPEG·JBIG2), ICC.
// 넣지 않는 것: LiberationSans*.ttf(GPL-2.0 + 글꼴 예외 — 우리 라이선스 정책의 금지 목록, licensing/deny.toml),
//   스크립트용 QuickJS(PDF 안 자바스크립트는 돌리지 않는다), WASM 없는 대체 JS.
import { readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const web = join(dirname(fileURLToPath(import.meta.url)), '..');
export const pdfjsDir = dirname(createRequire(join(web, 'package.json')).resolve('pdfjs-dist/package.json'));
export const PDF_DATA_DIRS = ['cmaps', 'standard_fonts', 'wasm', 'iccs'];

export const pdfDataSkip = (dir, f) => (dir === 'standard_fonts' && /^(LiberationSans|LICENSE_LIBERATION)/.test(f))
  || (dir === 'wasm' && /quickjs|_nowasm_fallback\.js$/i.test(f));

/** 배포물에 넣는 [폴더, 파일] 목록(정렬됨). */
export function pdfDataFiles() {
  const out = [];
  for (const dir of PDF_DATA_DIRS) {
    for (const f of readdirSync(join(pdfjsDir, dir)).sort()) if (!pdfDataSkip(dir, f)) out.push([dir, f]);
  }
  return out;
}
