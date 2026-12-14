// XLSX 편집 계층(Worker 쪽, 4-4). 편집을 시작할 때만 불러온다(docx-worker.js가 동적으로 import) — 열기만 하는 사용자는 이 파일을 받지 않는다.
// 표 상태(원본 모델·덮어쓰기·되돌리기)는 편집 세션(xlsx/session.js)이 갖고, 여기서는 격자 편집기(xlsx-editor.js)가 보내는 메시지를 세션 호출로 바꾼다.
// 수식 계산기(GridCraft, crates/xlsx-calc, D-067)는 수식이 있는 문서에서만, 편집을 켠 뒤 뒤에서 받는다(약 1MB, 첫 화면 무게 원칙 D-032).
// 메시지: m.op = sheets sheetInfo styles range cell set clear format undo redo status save calcWait
import init, * as calcMod from './wasm/xlsx_calc.js';
import { XlsxSession, EditError } from './xlsx/session.js';

let calcLoad = null;
const loadCalc = (wasmUrl) => () => (calcLoad ??= init({ module_or_path: wasmUrl }).then(() => calcMod));

/** 편집 세션을 연다. 편집할 수 없으면 { code: 'edit_locked', message }를 던진다. */
export async function openEdit({ bytes, calcWasmUrl }) {
  try {
    const session = await XlsxSession.open(bytes, { loadCalc: calcWasmUrl ? loadCalc(calcWasmUrl) : null });
    return { session };
  } catch (e) {
    if (e instanceof EditError) throw { code: e.code === 'corrupt' ? 'corrupt' : 'edit_locked', message: e.message };
    throw e;
  }
}

const num = (v, lo, hi) => { if (!Number.isInteger(v) || v < lo || v > hi) throw { code: 'bad_request', message: 'bad number' }; return v; };
const range = (g) => {
  const r0 = num(g?.r0, 0, 1048575), c0 = num(g?.c0, 0, 16383), r1 = num(g?.r1, 0, 1048575), c1 = num(g?.c1, 0, 16383);
  return { r0: Math.min(r0, r1), c0: Math.min(c0, c1), r1: Math.max(r0, r1), c1: Math.max(c0, c1) };
};

export async function run(ctx, m) {
  const s = ctx.session;
  const si = m.sheet == null ? 0 : num(m.sheet, 0, s.book.sheets.length - 1);
  try {
    switch (m.op) {
      case 'sheets': return { sheets: s.sheets(), ...s.status() };
      case 'sheetInfo': return { info: s.sheetInfo(si) };
      case 'styles': return { styles: s.styleTable(m.from ?? 0) };
      case 'range': { const g = range(m); return { cells: s.range(si, g.r0, g.c0, g.r1, g.c1), styleCount: s.styles.xfCount() }; }
      case 'cell': return s.cell(si, num(m.r, 0, 1048575), num(m.c, 0, 16383));
      case 'set': {
        const edits = (m.edits ?? []).map((e) => ({ r: num(e.r, 0, 1048575), c: num(e.c, 0, 16383), text: String(e.text ?? '') }));
        const r = await s.set(si, edits);
        return { ...r, styleCount: s.styles.xfCount(), ...s.status() };
      }
      case 'clear': return { ...(await s.clear(si, range(m))), ...s.status() };
      case 'format': return { ...(await s.format(si, range(m), m.change ?? {})), styleCount: s.styles.xfCount(), ...s.status() };
      case 'undo': return { ...(await s.undoOp()), styleCount: s.styles.xfCount(), ...s.status() };
      case 'redo': return { ...(await s.redoOp()), styleCount: s.styles.xfCount(), ...s.status() };
      case 'status': return s.status();
      case 'calcWait': {
        // 계산기를 받은 뒤 그 전에 고친 칸의 결과를 돌려준다(격자가 '…'을 값으로 바꾼다)
        const changed = await (s.calcReady ?? Promise.resolve([]));
        return { changed: s.viewsOf(changed), ...s.status(), calcError: s.calcError };
      }
      case 'save': { const bytes = await s.save(); return { bytes }; }
      default: throw { code: 'bad_request', message: `unknown op ${m.op}` };
    }
  } catch (e) {
    if (e instanceof EditError) return { skipped: true, code: e.code, notice: e.message, ...s.status() };
    throw e;
  }
}
