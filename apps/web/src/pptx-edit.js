// PPTX 편집 계층(Worker 쪽, 4-5). 편집을 시작할 때만 불러온다(docx-worker.js가 동적으로 import) — 열기만 하는 사용자는 이 파일을 받지 않는다.
// 편집 상태(덧칠 층·되돌리기)는 편집 세션(pptx/session.js)이 갖고, 여기서는 슬라이드 편집 화면(pptx-editor.js)이 보내는 메시지를 세션 호출로 바꾼 뒤
// 고친 슬라이드만 다시 조판해 쪽 목록(docx-worker의 pages)을 갈아 끼운다.
// 메시지: m.op = index text setText format box image undo redo status save
import { PptxSession, EditError } from './pptx/session.js';

/** 편집 세션을 연다. deps = { parsePptx, layoutDocument, measure, setPage(k, page) } */
export async function openEdit({ bytes, deps }) {
  try {
    const session = await PptxSession.open(bytes, { parsePptx: deps.parsePptx });
    return { session, deps };
  } catch (e) {
    if (e instanceof EditError) throw { code: e.code === 'corrupt' ? 'corrupt' : 'edit_locked', message: e.message };
    throw e;
  }
}

const int = (v, lo, hi) => { if (!Number.isInteger(v) || v < lo || v > hi) throw { code: 'bad_request', message: 'bad number' }; return v; };
const cellOf = (c) => (c == null ? null : { r: int(c.r, 0, 100000), c: int(c.c, 0, 100000) });
const pathOf = (p) => { if (typeof p !== 'string' || !/^\d+(\/\d+){0,15}$/.test(p)) throw { code: 'bad_request', message: 'bad path' }; return p; };

/** 바뀐 슬라이드를 다시 조판해 쪽을 바꾸고, 메인이 쓸 색인을 붙인다. */
function relayout(ctx, r) {
  const s = ctx.session;
  for (const k of r.slides ?? []) {
    const res = ctx.deps.layoutDocument({ metadata: { format: 'pptx' }, sections: [s.sections[k]] }, ctx.deps.measure);
    if (res.pages[0]) ctx.deps.setPage(k, res.pages[0]);
  }
  return { ...r, index: Object.fromEntries((r.slides ?? []).map((k) => [k, s.index(k)])) };
}

export async function run(ctx, m) {
  const s = ctx.session;
  const k = m.slide == null ? 0 : int(m.slide, 0, s.slides.length - 1);
  try {
    switch (m.op) {
      case 'index': return { slides: s.indexAll(), width: s.width, height: s.height, ...s.status() };
      case 'text': return s.getText(k, pathOf(m.path), cellOf(m.cell));
      case 'setText': return relayout(ctx, await s.setText(k, pathOf(m.path), cellOf(m.cell), m.paras));
      case 'format': return relayout(ctx, await s.formatShape(k, pathOf(m.path), cellOf(m.cell), m.fmt ?? {}));
      case 'box': return relayout(ctx, await s.setBox(k, pathOf(m.path), m.box));
      case 'image': return relayout(ctx, await s.setImage(k, pathOf(m.path), m.data, m.size));
      case 'undo': { const r = await s.undo(); return r ? { ...relayout(ctx, r), ...s.status() } : { none: true, ...s.status() }; }
      case 'redo': { const r = await s.redo(); return r ? { ...relayout(ctx, r), ...s.status() } : { none: true, ...s.status() }; }
      case 'status': return s.status();
      case 'save': { const bytes = await s.save(); return { bytes, ...s.status() }; }
      default: throw { code: 'bad_request', message: `unknown op ${m.op}` };
    }
  } catch (e) {
    if (e instanceof EditError) {
      if (e.code === 'save_verify') throw { code: 'save_failed', message: 'verify: saved deck differs' };
      return { skipped: true, code: e.code, notice: e.message, ...s.status() };
    }
    throw e;
  }
}
