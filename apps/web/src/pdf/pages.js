// PDF 쪽 조작(4-3-3): 합치기·나누기·돌리기·순서 바꾸기·지우기를 PDFium(@embedpdf/pdfium, WASM)으로 한다.
// 엔진 역할(D-064): 보기는 pdf.js, 편집·저장은 PDFium. 이 파일은 PDF Worker가 쪽 정리를 "적용"하거나 고른 쪽을 따로 저장할 때만
// import()로 불러온다(지연 로딩). PDFium WASM(약 4.6MB, brotli 약 1.65MB)도 그때 우리 사이트에서 받는다.
//
// 방식: 첫 원본(src 0, 지금 연 문서)을 PDFium으로 열고 그 문서를 직접 고친다(다른 파일의 쪽은 끝에 가져온 뒤 순서를 맞춘다).
// 그래서 문서 단위의 것(책갈피·폼 목록·메타데이터·암호·뷰어 설정)이 그대로 남는다. 저장은 증분 저장이 아니라 다시 쓰기다:
// 지운 쪽과 나눠 낸 나머지 쪽의 내용이 파일에 남지 않게 한다(증분 저장은 지운 쪽을 파일 뒤에 그대로 남긴다).
// 결과가 맞는지(쪽 수·쪽마다 글·크기·돌림·주석)는 PDF Worker가 pdf.js로 다시 열어 확인한다(src/pdf/organize.js).
import { init } from '@embedpdf/pdfium';

const FPDF_NO_INCREMENTAL = 2;   // 다시 쓰기(쓰지 않는 객체는 빠진다). 암호 처리기는 그대로 둔다(FPDF_REMOVE_SECURITY가 아니므로)
const ERR = ['', 'unknown', 'file', 'format', 'password', 'security', 'page'];   // FPDF_GetLastError
export const LIMIT = { pages: 10000, sources: 20 };

const bad = (message) => ({ code: 'pages_failed', message });

/** PDFium을 띄운다. wasmBinary: pdfium.wasm 바이트(우리 사이트에서 받은 것). */
export async function load(wasmBinary) {
  const P = await init({ wasmBinary });
  P.PDFiumExt_Init();
  return P;
}

/** 쪽 계획을 확인한다(신뢰할 수 없는 입력). counts[src] = 그 원본의 쪽 수. 같은 쪽을 두 번 쓰면 거절한다. */
export function checkPlan(plan, counts) {
  if (!Array.isArray(plan) || !plan.length || plan.length > LIMIT.pages) throw bad('bad plan');
  const seen = new Set();
  for (const e of plan) {
    if (!e || !Number.isInteger(e.src) || e.src < 0 || e.src >= counts.length) throw bad('bad source');
    if (!Number.isInteger(e.page) || e.page < 0 || e.page >= counts[e.src]) throw bad('bad page');
    if (!Number.isInteger(e.rot) || e.rot < 0 || e.rot > 3) throw bad('bad rotation');
    const k = `${e.src}:${e.page}`;
    if (seen.has(k)) throw bad('duplicate page');
    seen.add(k);
  }
}

/**
 * 계획대로 쪽을 다시 짠 PDF 바이트를 돌려준다.
 * @param P load()가 돌려준 PDFium
 * @param sources [{ bytes: Uint8Array, password?: string }] — 0번이 바탕 문서(결과는 이 문서의 암호·책갈피·폼을 물려받는다)
 * @param plan [{ src, page, rot }] — 결과 쪽 순서. rot은 더 돌릴 90도 횟수(시계 방향, 0~3)
 */
export function apply(P, sources, plan) {
  if (!Array.isArray(sources) || !sources.length || sources.length > LIMIT.sources) throw bad('bad sources');
  const M = P.pdfium;
  const heap = [];       // 해제할 WASM 메모리
  const docs = [];       // 닫을 문서
  const alloc = (n) => { const p = M.wasmExports.malloc(Math.max(1, n)); if (!p) throw bad('out of memory'); heap.push(p); return p; };
  const ints = (a) => { const p = alloc(a.length * 4); M.HEAP32.set(a, p >> 2); return p; };
  try {
    const opened = sources.map((s, i) => {
      if (!(s?.bytes instanceof Uint8Array)) throw bad('bad source bytes');
      const ptr = alloc(s.bytes.length);
      M.HEAPU8.set(s.bytes, ptr);
      const d = P.FPDF_LoadMemDocument(ptr, s.bytes.length, s.password || '');
      if (!d) throw bad(`open ${i}: ${ERR[P.FPDF_GetLastError()] || 'error'}`);
      docs.push(d);
      return d;
    });
    const counts = opened.map((d) => P.FPDF_GetPageCount(d));
    checkPlan(plan, counts);
    const D = opened[0];

    // 1) 다른 원본의 쪽을 바탕 문서 끝에 가져온다(계획에 나오는 순서대로). at[i] = 계획 i번째 쪽의 지금 번호
    const at = plan.map((e) => (e.src === 0 ? e.page : -1));
    for (let s = 1; s < opened.length; s++) {
      const want = plan.map((e, i) => [e, i]).filter(([e]) => e.src === s);
      if (!want.length) continue;
      const start = P.FPDF_GetPageCount(D);
      if (!P.FPDF_ImportPagesByIndex(D, opened[s], ints(want.map(([e]) => e.page)), want.length, start)) throw bad(`import ${s}`);
      if (P.FPDF_GetPageCount(D) !== start + want.length) throw bad(`import ${s}: count`);
      want.forEach(([, i], k) => { at[i] = start + k; });
    }

    // 2) 돌리기: 쪽의 /Rotate에 더한다
    plan.forEach((e, i) => {
      if (!e.rot) return;
      const pg = P.FPDF_LoadPage(D, at[i]);
      if (!pg) throw bad(`page ${i}`);
      try { P.FPDFPage_SetRotation(pg, (P.FPDFPage_GetRotation(pg) + e.rot) % 4); } finally { P.FPDF_ClosePage(pg); }
    });

    // 3) 계획에 없는 쪽을 뒤에서부터 지운다. 지운 만큼 번호를 당긴다
    const total = P.FPDF_GetPageCount(D);
    const keep = new Set(at);
    const shift = new Int32Array(total);
    let gone = 0;
    for (let i = 0; i < total; i++) { shift[i] = gone; if (!keep.has(i)) gone++; }
    for (let i = total - 1; i >= 0; i--) if (!keep.has(i)) P.FPDFPage_Delete(D, i);
    const order = at.map((i) => i - shift[i]);
    if (P.FPDF_GetPageCount(D) !== plan.length) throw bad('delete: count');

    // 4) 순서: 모든 쪽을 계획 순서대로 0번 자리로 옮긴다(이미 그 순서면 건너뛴다)
    if (order.some((v, i) => v !== i) && !P.FPDF_MovePages(D, ints(order), order.length, 0)) throw bad('move');

    // 5) 다시 쓰기 저장
    const w = P.PDFiumExt_OpenFileWriter();
    if (!w) throw bad('writer');
    try {
      if (!P.FPDF_SaveAsCopy(D, w, FPDF_NO_INCREMENTAL)) throw bad('save');
      const n = P.PDFiumExt_GetFileWriterSize(w);
      if (!n) throw bad('save: empty');
      const buf = alloc(n);
      P.PDFiumExt_GetFileWriterData(w, buf, n);
      return M.HEAPU8.slice(buf, buf + n);
    } finally { P.PDFiumExt_CloseFileWriter(w); }
  } finally {
    for (const d of docs) P.FPDF_CloseDocument(d);
    for (const p of heap) M.wasmExports.free(p);
  }
}

// 내용 편집(4-3-4)도 같은 지연 로딩 묶음에 넣는다(PDFium을 한 번만 띄운다)
export { probe, edit, freeTextAppearance, squash, CLIMIT } from './content.js';
