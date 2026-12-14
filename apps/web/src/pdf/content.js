// PDF 내용 편집(4-3-4, D-066): 글 줄 고치기·지우기, 새 글, 그림 넣기·바꾸기·옮기기·지우기, 영역 지우기, 밑줄·취소선,
// 원래 있던 주석 지우기·옮기기, 한국어 글 상자 모양(/AP). PDFium(@embedpdf/pdfium)으로 한다(src/pdf/pages.js와 같은 지연 로딩 묶음).
//
// 방식: 편집 하나 = 바이트 → 바이트. PDFium으로 지금 문서를 열고, 쪽 하나를 고치고(GenerateContent), 다시 쓰기로 저장한다.
// 결과가 맞는지는 PDF Worker가 pdf.js로 다시 열어 확인한다(고친 쪽의 글, 다른 쪽은 그대로). 좌표는 모두 PDF 사용자 공간(pt)이다.
// 화면 px ↔ PDF 좌표 바꾸기(쪽 돌림 포함)는 Worker가 pdf.js 뷰포트로 한다.
//
// 글 고치기: 원래 글꼴을 먼저 쓴다(그 줄 첫 글 객체에 새 글을 넣고 나머지 객체를 지움). 원래 글꼴에 없는 글자가 있으면
// PDFium은 오류 없이 엉뚱한 글자를 넣으므로, 넣은 뒤 다시 읽어 맞는지 본다. 틀리면 그 줄을 새 글 객체로 다시 쓴다:
// 라틴 글자만이면 PDF 기본 글꼴(Helvetica, 파일을 넣지 않음), 아니면 OFL 한국어 글꼴의 서브셋을 넣는다.
import { subset, missing } from './subset.js';

const FPDF_NO_INCREMENTAL = 2, FPDF_INCREMENTAL = 1;
const OBJ = { text: 1, path: 2, image: 3, shading: 4, form: 5 };
const AN = { text: 1, link: 2, freetext: 3, line: 4, square: 5, circle: 6, polygon: 7, polyline: 8, highlight: 9, underline: 10, squiggly: 11, strikeout: 12, stamp: 13, caret: 14, ink: 15, popup: 16, file: 17, widget: 20, redact: 28 };
// 지우기·옮기기를 허용하는 원래 주석 종류(폼 칸·링크·쪽지 창은 뺀다: 폼과 문서 구조에 묶여 있다)
const MOVABLE = new Set([AN.text, AN.freetext, AN.line, AN.square, AN.circle, AN.polygon, AN.polyline, AN.highlight, AN.underline, AN.squiggly, AN.strikeout, AN.stamp, AN.caret, AN.ink, AN.file]);
const NAMES = Object.fromEntries(Object.entries(AN).map(([k, v]) => [v, k]));
const ERR = ['', 'unknown', 'file', 'format', 'password', 'security', 'page'];
export const CLIMIT = { text: 2000, lines: 200, image: 30 * 1024 * 1024 };

export const cbad = (message, code = 'content_failed') => ({ code, message });

// WinAnsi로 그릴 수 있는 글자(PDF 기본 글꼴로 충분한가)
const WINANSI_EXTRA = '€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ';
const latinOnly = (s) => [...s].every((c) => { const n = c.codePointAt(0); return (n >= 0x20 && n <= 0x7e) || (n >= 0xa0 && n <= 0xff) || WINANSI_EXTRA.includes(c); });

/** 텍스트 비교용: 공백을 없앤다(PDFium이 객체 사이 공백을 다르게 읽을 수 있다). */
export const squash = (s) => String(s ?? '').replace(/[\s\u0000]+/g, '');

function env(P) {
  const M = P.pdfium;
  const heap = [];
  const alloc = (n) => { const p = M.wasmExports.malloc(Math.max(1, n)); if (!p) throw cbad('out of memory'); heap.push(p); return p; };
  const bytes = (b) => { const p = alloc(b.length); M.HEAPU8.set(b, p); return p; };
  const wstr = (s) => { const p = alloc((s.length + 1) * 2); for (let i = 0; i < s.length; i++) M.HEAPU16[(p >> 1) + i] = s.charCodeAt(i); M.HEAPU16[(p >> 1) + s.length] = 0; return p; };
  const floats = (a) => { const p = alloc(a.length * 4); M.HEAPF32.set(a, p >> 2); return p; };
  const f32 = (p, i = 0) => M.HEAPF32[(p >> 2) + i];
  const u32 = (p, i = 0) => M.HEAPU32[(p >> 2) + i];
  const free = () => { for (const p of heap) M.wasmExports.free(p); heap.length = 0; };
  return { M, alloc, bytes, wstr, floats, f32, u32, free };
}

/** 문서를 연다. 암호 문서는 같은 암호로. */
function openDoc(P, E, src, password) {
  const d = P.FPDF_LoadMemDocument(E.bytes(src), src.length, password || '');
  if (!d) throw cbad(`open: ${ERR[P.FPDF_GetLastError()] || 'error'}`);
  return d;
}

function saveDoc(P, E, D, flags = FPDF_NO_INCREMENTAL) {
  const w = P.PDFiumExt_OpenFileWriter();
  if (!w) throw cbad('writer');
  try {
    if (!P.FPDF_SaveAsCopy(D, w, flags)) throw cbad('save');
    const n = P.PDFiumExt_GetFileWriterSize(w);
    if (!n) throw cbad('save: empty');
    const buf = E.alloc(n);
    P.PDFiumExt_GetFileWriterData(w, buf, n);
    return E.M.HEAPU8.slice(buf, buf + n);
  } finally { P.PDFiumExt_CloseFileWriter(w); }
}

// ── 쪽 객체 읽기 ───────────────────────────────────────────────────────
function objText(P, E, tp, o) {
  const n = P.FPDFTextObj_GetText(o, tp, 0, 0);
  if (n <= 2) return '';
  const p = E.alloc(n);
  P.FPDFTextObj_GetText(o, tp, p, n);
  let s = '';
  for (let i = 0; i < n / 2 - 1; i++) s += String.fromCharCode(E.M.HEAPU16[(p >> 1) + i]);
  return s;
}
function bounds(P, E, o) { const p = E.alloc(16); P.FPDFPageObj_GetBounds(o, p, p + 4, p + 8, p + 12); return [E.f32(p), E.f32(p, 1), E.f32(p, 2), E.f32(p, 3)]; }
function matrix(P, E, o) { const p = E.alloc(24); P.FPDFPageObj_GetMatrix(o, p); return [0, 1, 2, 3, 4, 5].map((i) => E.f32(p, i)); }
function fill(P, E, o) { const p = E.alloc(16); if (!P.FPDFPageObj_GetFillColor(o, p, p + 4, p + 8, p + 12)) return [0, 0, 0, 255]; return [0, 1, 2, 3].map((i) => E.u32(p, i)); }
function fontSize(P, E, o) { const p = E.alloc(4); return P.FPDFTextObj_GetFontSize(o, p) ? E.f32(p) : 0; }

/** 쪽의 맨 위 단계 객체 목록. 글 객체는 글·글꼴 크기·행렬·색까지. */
function objects(P, E, page, tp) {
  const n = P.FPDFPage_CountObjects(page);
  const out = [];
  for (let i = 0; i < n; i++) {
    const o = P.FPDFPage_GetObject(page, i);
    const type = P.FPDFPageObj_GetType(o);
    const it = { i, o, type, b: bounds(P, E, o) };
    if (type === OBJ.text) {
      it.s = objText(P, E, tp, o);
      it.m = matrix(P, E, o);
      it.size = fontSize(P, E, o);
      it.mode = P.FPDFTextObj_GetTextRenderMode(o);
      it.h = it.size * Math.hypot(it.m[2], it.m[3]);   // 화면에 보이는 글자 높이(pt)
    }
    out.push(it);
  }
  return out;
}

const flat = (m) => Math.abs(m[1]) < 1e-3 * Math.abs(m[0] || 1) && Math.abs(m[2]) < 1e-3 * Math.abs(m[3] || 1);
const within = (b, x, y, pad = 0) => x >= b[0] - pad && x <= b[2] + pad && y >= b[1] - pad && y <= b[3] + pad;
const inside = (a, r, pad = 0.5) => a[0] >= r[0] - pad && a[1] >= r[1] - pad && a[2] <= r[2] + pad && a[3] <= r[3] + pad;

/** 글 객체 하나가 속한 줄: 같은 방향·같은 기준선에서 옆으로 이어진 글 객체들(왼쪽부터). */
function lineOf(items, seed) {
  if (!flat(seed.m)) return [seed];   // 기운 글은 객체 하나만
  const tol = Math.max(0.5, seed.h * 0.3);
  const same = items.filter((t) => t.type === OBJ.text && t.s && t.mode !== 3 && flat(t.m) && Math.sign(t.m[0]) === Math.sign(seed.m[0]) && Math.abs(t.m[5] - seed.m[5]) <= tol);
  same.sort((a, b) => a.b[0] - b.b[0]);
  // 씨앗에서 양쪽으로, 글자 높이 3배보다 먼 틈이 나오면 끊는다(다른 단의 글을 같은 줄로 묶지 않게)
  const k = same.indexOf(seed);
  const gap = Math.max(2, seed.h * 3);
  let lo = k, hi = k;
  while (lo > 0 && same[lo].b[0] - same[lo - 1].b[2] <= gap) lo--;
  while (hi < same.length - 1 && same[hi + 1].b[0] - same[hi].b[2] <= gap) hi++;
  return same.slice(lo, hi + 1);
}

function joinLine(line) {
  let s = '';
  line.forEach((t, j) => {
    if (j && !/\s$/.test(s) && !/^\s/.test(t.s) && t.b[0] - line[j - 1].b[2] > line[j - 1].h * 0.2) s += ' ';
    s += t.s;
  });
  return s;
}

/** 줄·객체가 아직 그대로인지 확인할 표(신뢰할 수 없는 요청이 다른 객체를 가리키지 않게). */
const sigOf = (list) => list.map((t) => `${t.i}:${t.type}:${t.b.map((v) => Math.round(v)).join(',')}`).join('|');

function union(list) {
  return list.reduce((r, t) => [Math.min(r[0], t.b[0]), Math.min(r[1], t.b[1]), Math.max(r[2], t.b[2]), Math.max(r[3], t.b[3])], [Infinity, Infinity, -Infinity, -Infinity]);
}

function annots(P, E, page) {
  const n = P.FPDFPage_GetAnnotCount(page);
  const out = [];
  const r = E.alloc(16);
  for (let i = 0; i < n; i++) {
    const a = P.FPDFPage_GetAnnot(page, i);
    if (!a) continue;
    try {
      const sub = P.FPDFAnnot_GetSubtype(a);
      if (!P.FPDFAnnot_GetRect(a, r)) continue;
      const L = E.f32(r), T = E.f32(r, 1), R = E.f32(r, 2), B = E.f32(r, 3);
      out.push({ i, sub, kind: NAMES[sub] || 'other', b: [Math.min(L, R), Math.min(T, B), Math.max(L, R), Math.max(T, B)], movable: MOVABLE.has(sub) });
    } finally { P.FPDFPage_CloseAnnot(a); }
  }
  return out;
}

function withPage(P, E, D, index, fn) {
  if (!Number.isInteger(index) || index < 0 || index >= P.FPDF_GetPageCount(D)) throw cbad('bad page');
  const pg = P.FPDF_LoadPage(D, index);
  if (!pg) throw cbad('page');
  const tp = P.FPDFText_LoadPage(pg);
  try { return fn(pg, tp); } finally { if (tp) P.FPDFText_ClosePage(tp); P.FPDF_ClosePage(pg); }
}

/**
 * 누른 자리에 무엇이 있는지 본다(편집할 것 고르기). pt = [x, y] PDF 좌표.
 * 돌려줌: { line?: { text, rect, objs, sig, size, color, scan }, image?: { obj, rect, sig }, annot?: { index, kind, rect, sub, movable } }
 */
export function probe(P, src, password, pageIndex, pt) {
  const E = env(P);
  const D = openDoc(P, E, src, password);
  try {
    return withPage(P, E, D, pageIndex, (pg, tp) => {
      const [x, y] = pt.map(Number);
      if (!Number.isFinite(x) || !Number.isFinite(y)) throw cbad('bad point');
      const items = objects(P, E, pg, tp);
      const out = {};
      // 주석이 맨 위에 그려지므로 주석을 먼저 본다(뒤에 있는 것이 위)
      const an = annots(P, E, pg).filter((a) => a.sub !== AN.popup && within(a.b, x, y, 1));
      if (an.length) { const a = an[an.length - 1]; out.annot = { index: a.i, kind: a.kind, sub: a.sub, rect: a.b, movable: a.movable }; }
      // 위에 그려진 객체부터
      for (let k = items.length - 1; k >= 0; k--) {
        const t = items[k];
        if (!within(t.b, x, y, 1)) continue;
        if (t.type === OBJ.text && t.s && !out.line) {
          const line = lineOf(items, t);
          const c = fill(P, E, line[0].o);
          out.line = { text: joinLine(line), rect: union(line), objs: line.map((v) => v.i), sig: sigOf(line), size: line[0].h, color: c.slice(0, 3), scan: line.some((v) => v.mode === 3) };
          if (t.mode === 3) out.line.scan = true;
        } else if (t.type === OBJ.image && !out.image) {
          out.image = { obj: t.i, rect: t.b, sig: sigOf([t]) };
        }
        if (out.line && out.image) break;
      }
      return out;
    });
  } finally { P.FPDF_CloseDocument(D); E.free(); }
}

/** 요청한 객체 번호들이 아직 그 객체인지 본다. */
function pick(items, idx, sig) {
  if (!Array.isArray(idx) || !idx.length || idx.length > 4000) throw cbad('bad objects');
  const list = idx.map((i) => items.find((t) => t.i === i));
  if (list.some((t) => !t) || sigOf(list) !== sig) throw cbad('stale objects');
  return list;
}

function readBack(P, E, pg, o) {
  P.FPDFPage_GenerateContent(pg);
  const tp = P.FPDFText_LoadPage(pg);
  try { return objText(P, E, tp, o); } finally { P.FPDFText_ClosePage(tp); }
}

function setText(P, E, o, s) { return P.FPDFText_SetText(o, E.wstr(s)); }

/** 새 글 객체 하나(글꼴 F, 크기 size, 행렬 m, 색 rgb)를 쪽에 넣는다. */
function newText(P, E, D, pg, F, text, size, m, rgb, at = -1) {
  const o = P.FPDFPageObj_CreateTextObj(D, F, size);
  if (!o) throw cbad('text object');
  if (!setText(P, E, o, text)) { P.FPDFPageObj_Destroy(o); throw cbad('set text'); }
  P.FPDFPageObj_SetFillColor(o, rgb[0], rgb[1], rgb[2], 255);
  P.FPDFPageObj_SetMatrix(o, E.floats(m));
  // 고친 줄은 원래 자리(그리는 순서·읽는 순서)에 넣는다
  if (at >= 0 && at <= P.FPDFPage_CountObjects(pg)) P.FPDFPage_InsertObjectAtIndex(pg, o, at); else P.FPDFPage_InsertObject(pg, o);
  return o;
}

/** 글에 맞는 글꼴: 라틴 글자만이면 Helvetica(파일 없음), 아니면 한국어 글꼴 서브셋. 글꼴 파일이 필요한데 없으면 font_needed. */
function fontFor(P, E, D, text, font, cache) {
  if (latinOnly(text)) return (cache.helv ??= P.FPDFText_LoadStandardFont(D, 'Helvetica'));
  if (!font) throw cbad('font file needed', 'font_needed');
  const miss = missing(font, text);
  if (miss.length) throw { code: 'font_missing', message: 'characters not in font', chars: miss.slice(0, 20).join('') };
  const sub = subset(font, text).bytes;
  const F = P.FPDFText_LoadFont(D, E.bytes(sub), sub.length, 2, true);
  if (!F) throw cbad('load font');
  return F;
}

function cleanText(s, max = CLIMIT.text) {
  if (typeof s !== 'string') throw cbad('bad text');
  // 제어 문자는 뺀다(줄바꿈은 부른 쪽이 나눈다)
  return s.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '').slice(0, max);
}
const rgbOf = (c) => (Array.isArray(c) && c.length >= 3 ? c.slice(0, 3).map((v) => Math.max(0, Math.min(255, Math.round(Number(v) || 0)))) : [0, 0, 0]);
const finiteM = (m) => Array.isArray(m) && m.length === 6 && m.every(Number.isFinite) && Math.abs(m[0] * m[3] - m[1] * m[2]) > 1e-9;
const finiteR = (r) => Array.isArray(r) && r.length === 4 && r.every(Number.isFinite) && r[2] > r[0] && r[3] > r[1];

// ── 편집 하나 ─────────────────────────────────────────────────────────
const OPS = {
  /** 줄 하나를 새 글로(빈 글이면 그 줄을 지운다). */
  editLine(P, E, D, pg, tp, op, font) {
    const items = objects(P, E, pg, tp);
    const line = pick(items, op.objs, op.sig);
    if (line.some((t) => t.type !== OBJ.text)) throw cbad('not text');
    if (line.some((t) => t.mode === 3)) throw cbad('scanned text', 'content_scan');
    const text = cleanText(op.text).replace(/\n/g, ' ');
    const first = line[0];
    const remove = (list) => { for (const t of list) { P.FPDFPage_RemoveObject(pg, t.o); P.FPDFPageObj_Destroy(t.o); } };
    if (!squash(text)) { remove(line); return { how: 'removed' }; }
    // 1) 원래 글꼴로: 첫 객체에 넣어 보고 다시 읽는다
    const before = first.s;
    if (setText(P, E, first.o, text) && squash(readBack(P, E, pg, first.o)) === squash(text)) {
      remove(line.slice(1));
      return { how: 'original' };
    }
    setText(P, E, first.o, before);
    // 2) 새 글 객체로 다시 쓰기: 같은 자리·크기·색, 기울기는 원래 행렬 그대로
    const F = fontFor(P, E, D, text, font, {});
    const rgb = fill(P, E, first.o).slice(0, 3);
    const o = newText(P, E, D, pg, F, text, first.size, first.m, rgb, first.i);
    remove(line);
    if (squash(readBack(P, E, pg, o)) !== squash(text)) throw cbad('text check');
    return { how: latinOnly(text) ? 'standard' : 'embedded' };
  },

  /** 새 글: lines = [{ text, m }], 행렬은 Worker가 화면 방향에 맞춰 준다(크기 1pt 기준 방향 + 자리). */
  addText(P, E, D, pg, tp, op, font) {
    if (!Array.isArray(op.lines) || !op.lines.length || op.lines.length > CLIMIT.lines) throw cbad('bad lines');
    const size = Number(op.size);
    if (!(size >= 2 && size <= 400)) throw cbad('bad size');
    const all = op.lines.map((l) => cleanText(l?.text ?? '')).join('');
    if (!squash(all)) throw cbad('empty text');
    const F = fontFor(P, E, D, all, font, {});
    const rgb = rgbOf(op.color);
    let n = 0;
    for (const l of op.lines) {
      const t = cleanText(l.text);
      if (!squash(t)) continue;
      if (!finiteM(l.m)) throw cbad('bad matrix');
      const o = newText(P, E, D, pg, F, t, size, l.m, rgb);
      if (squash(readBack(P, E, pg, o)) !== squash(t)) throw cbad('text check');
      n++;
    }
    return { lines: n };
  },

  /** 그림 넣기: data = PNG 또는 JPEG 바이트, m = 단위 정사각형 → 쪽 행렬. */
  addImage(P, E, D, pg, tp, op) {
    if (!finiteM(op.m)) throw cbad('bad matrix');
    const o = P.FPDFPageObj_NewImageObj(D);
    if (!o) throw cbad('image object');
    try { loadImage(P, E, pg, o, op); } catch (e) { P.FPDFPageObj_Destroy(o); throw e; }
    P.FPDFPageObj_SetMatrix(o, E.floats(op.m));
    P.FPDFPage_InsertObject(pg, o);
    return {};
  },

  replaceImage(P, E, D, pg, tp, op) {
    const [t] = pick(objects(P, E, pg, tp), [op.obj], op.sig);
    if (t.type !== OBJ.image) throw cbad('not an image');
    loadImage(P, E, pg, t.o, op);
    return {};
  },

  /** 객체 옮기기(그림·글·도형): dx, dy는 pt. */
  moveObj(P, E, D, pg, tp, op) {
    const objs = pick(objects(P, E, pg, tp), Array.isArray(op.objs) ? op.objs : [op.obj], op.sig);
    const dx = Number(op.dx), dy = Number(op.dy);
    if (!Number.isFinite(dx) || !Number.isFinite(dy) || Math.abs(dx) > 1e5 || Math.abs(dy) > 1e5) throw cbad('bad offset');
    for (const t of objs) P.FPDFPageObj_Transform(t.o, 1, 0, 0, 1, dx, dy);
    return {};
  },

  removeObj(P, E, D, pg, tp, op) {
    const objs = pick(objects(P, E, pg, tp), Array.isArray(op.objs) ? op.objs : [op.obj], op.sig);
    for (const t of objs) { P.FPDFPage_RemoveObject(pg, t.o); P.FPDFPageObj_Destroy(t.o); }
    return {};
  },

  /**
   * 영역 지우기: 고른 사각형(rect = [x1, y1, x2, y2]) 안의 글·그림을 실제로 없앤다(가리기만 하지 않는다).
   * 영역 안에 다 들어간 객체(도형·그림·묶음 포함)는 통째로 지우고, 걸친 글·그림은 PDFium 가리기 적용(redaction)으로 그 부분만 없앤다.
   * 걸친 도형(선·면)은 남는다(한계).
   */
  erase(P, E, D, pg, tp, op) {
    if (!finiteR(op.rect)) throw cbad('bad rect');
    const r = op.rect;
    let whole = 0;
    for (const t of objects(P, E, pg, tp).reverse()) {
      if (inside(t.b, r)) { P.FPDFPage_RemoveObject(pg, t.o); P.FPDFPageObj_Destroy(t.o); whole++; }
    }
    P.FPDFPage_GenerateContent(pg);
    const a = P.FPDFPage_CreateAnnot(pg, AN.redact);
    if (!a) throw cbad('redact');
    try { P.FPDFAnnot_SetRect(a, E.floats([r[0], r[3], r[2], r[1]])); } finally { P.FPDFPage_CloseAnnot(a); }
    if (!P.EPDFPage_ApplyRedactions(pg)) {
      // 걸친 것이 없으면 거짓을 돌려줄 수 있다. 남은 가리기 주석은 지운다
      for (let i = P.FPDFPage_GetAnnotCount(pg) - 1; i >= 0; i--) {
        const x = P.FPDFPage_GetAnnot(pg, i);
        const sub = x ? P.FPDFAnnot_GetSubtype(x) : 0;
        if (x) P.FPDFPage_CloseAnnot(x);
        if (sub === AN.redact) P.FPDFPage_RemoveAnnot(pg, i);
      }
    }
    return { whole };
  },

  /** 밑줄·취소선: quads = [[x1 y1 x2 y2 x3 y3 x4 y4], ...](PDF 순서: 왼쪽 위, 오른쪽 위, 왼쪽 아래, 오른쪽 아래). */
  markup(P, E, D, pg, tp, op) {
    const sub = op.mark === 'underline' ? AN.underline : op.mark === 'strikeout' ? AN.strikeout : 0;
    if (!sub) throw cbad('bad kind');
    if (!Array.isArray(op.quads) || !op.quads.length || op.quads.length > 500) throw cbad('bad quads');
    const a = P.FPDFPage_CreateAnnot(pg, sub);
    if (!a) throw cbad('annot');
    try {
      const xs = [], ys = [];
      for (const q of op.quads) {
        if (!Array.isArray(q) || q.length !== 8 || !q.every(Number.isFinite)) throw cbad('bad quad');
        if (!P.FPDFAnnot_AppendAttachmentPoints(a, E.floats(q))) throw cbad('quad');
        for (let i = 0; i < 8; i += 2) { xs.push(q[i]); ys.push(q[i + 1]); }
      }
      P.FPDFAnnot_SetRect(a, E.floats([Math.min(...xs), Math.max(...ys), Math.max(...xs), Math.min(...ys)]));
      const c = rgbOf(op.color);
      P.FPDFAnnot_SetColor(a, 0, c[0], c[1], c[2], 255);
      P.FPDFAnnot_SetFlags(a, 4);   // 인쇄
      if (!P.EPDFAnnot_GenerateAppearance(a)) throw cbad('appearance');
    } finally { P.FPDFPage_CloseAnnot(a); }
    return {};
  },

  /** 원래 있던 주석 지우기(붙은 쪽지 창도 함께). */
  removeAnnot(P, E, D, pg, tp, op) {
    const a = annotAt(P, E, pg, op);
    const popup = P.FPDFAnnot_GetLinkedAnnot(a.h, 'Popup');
    let pi = -1;
    if (popup) { pi = P.FPDFPage_GetAnnotIndex(pg, popup); P.FPDFPage_CloseAnnot(popup); }
    P.FPDFPage_CloseAnnot(a.h);
    // 번호가 큰 것부터 지운다
    for (const i of [op.index, pi].filter((v) => v >= 0).sort((x, y) => y - x)) if (!P.FPDFPage_RemoveAnnot(pg, i)) throw cbad('remove annot');
    return {};
  },

  /** 원래 있던 주석 옮기기: 사각형과(있으면) 글 위치 점을 함께 옮긴다. 모양(/AP)은 사각형을 따라 그려진다. */
  moveAnnot(P, E, D, pg, tp, op) {
    const dx = Number(op.dx), dy = Number(op.dy);
    if (!Number.isFinite(dx) || !Number.isFinite(dy) || Math.abs(dx) > 1e5 || Math.abs(dy) > 1e5) throw cbad('bad offset');
    const a = annotAt(P, E, pg, op);
    try {
      const r = E.alloc(16);
      P.FPDFAnnot_GetRect(a.h, r);
      P.FPDFAnnot_SetRect(a.h, E.floats([E.f32(r) + dx, E.f32(r, 1) + dy, E.f32(r, 2) + dx, E.f32(r, 3) + dy]));
      const n = P.FPDFAnnot_CountAttachmentPoints(a.h);
      const q = E.alloc(32);
      for (let i = 0; i < n; i++) {
        if (!P.FPDFAnnot_GetAttachmentPoints(a.h, i, q)) continue;
        P.FPDFAnnot_SetAttachmentPoints(a.h, i, E.floats([0, 1, 2, 3, 4, 5, 6, 7].map((k) => E.f32(q, k) + (k % 2 ? dy : dx))));
      }
      const popup = P.FPDFAnnot_GetLinkedAnnot(a.h, 'Popup');
      if (popup) {
        try { if (P.FPDFAnnot_GetRect(popup, r)) P.FPDFAnnot_SetRect(popup, E.floats([E.f32(r) + dx, E.f32(r, 1) + dy, E.f32(r, 2) + dx, E.f32(r, 3) + dy])); }
        finally { P.FPDFPage_CloseAnnot(popup); }
      }
    } finally { P.FPDFPage_CloseAnnot(a.h); }
    return {};
  },
};

function annotAt(P, E, pg, op) {
  const list = annots(P, E, pg);
  const a = list.find((x) => x.i === op.index);
  if (!a || a.sub !== op.sub || a.b.some((v, k) => Math.abs(v - Number(op.rect?.[k])) > 0.6)) throw cbad('stale annotation');
  if (!a.movable) throw cbad('annotation kind');
  const h = P.FPDFPage_GetAnnot(pg, op.index);
  if (!h) throw cbad('annotation');
  return { ...a, h };
}

function loadImage(P, E, pg, o, op) {
  const data = op.data;
  if (!(data instanceof Uint8Array) || data.length < 8 || data.length > CLIMIT.image) throw cbad('bad image');
  const png = data[0] === 0x89 && data[1] === 0x50 && data[2] === 0x4e && data[3] === 0x47;
  const jpg = data[0] === 0xff && data[1] === 0xd8;
  if (!png && !jpg) throw cbad('image type');
  const p = E.bytes(data);
  const ok = png ? P.EPDFImageObj_SetPng(pg, 0, o, p, data.length) : P.EPDFImageObj_SetJpeg(pg, 0, o, p, data.length);
  if (!ok) throw cbad('image decode');
}

/**
 * 편집 하나를 적용한 새 PDF 바이트를 돌려준다(다시 쓰기 저장).
 * @param op { kind, page, ... } — 위 OPS 참고(신뢰할 수 없는 입력: 다 확인한다)
 * @param font 한국어 글꼴 파일 바이트(없으면 null: 필요할 때 font_needed 오류)
 */
export function edit(P, src, password, op, font = null) {
  const fn = op && Object.hasOwn(OPS, op.kind) ? OPS[op.kind] : null;
  if (!fn) throw cbad('unknown edit');
  const E = env(P);
  const D = openDoc(P, E, src, password);
  try {
    const info = withPage(P, E, D, op.page, (pg, tp) => {
      const r = fn(P, E, D, pg, tp, op, font);
      if (!P.FPDFPage_GenerateContent(pg)) throw cbad('generate');
      return r;
    });
    return { bytes: saveDoc(P, E, D), info };
  } finally { P.FPDF_CloseDocument(D); E.free(); }
}

// ── 한국어 글 상자 모양(4-3-2에서 미룬 것) ─────────────────────────────
// pdf.js는 라틴 글자가 아닌 글 상자(FreeText)를 모양(/AP) 없이 저장한다. 다른 PDF 프로그램이 글자를 못 그릴 수 있어서,
// 저장할 때 그런 글 상자에 모양을 넣는다. PDFium의 "쪽에서 모양 만들기"는 글꼴 리소스를 빠뜨려(2.15.1) 쓰지 않고,
// 글자 윤곽선을 경로로 그린 모양을 넣는다(리소스가 필요 없다). 글 자체(/Contents)는 그대로다.

/** DA 문자열에서 글자 크기와 색. 예: "/Helv 12 Tf 0 0 1 rg" */
function parseDA(da) {
  const size = Number(/([\d.]+)\s+Tf/.exec(da)?.[1]) || 12;
  let rgb = [0, 0, 0];
  const c3 = /([\d.]+)\s+([\d.]+)\s+([\d.]+)\s+rg/.exec(da);
  const c1 = /(?:^|\s)([\d.]+)\s+g(?:\s|$)/.exec(da);
  if (c3) rgb = [c3[1], c3[2], c3[3]].map(Number); else if (c1) rgb = [c1[1], c1[1], c1[1]].map(Number);
  return { size: Math.max(2, Math.min(200, size)), rgb: rgb.map((v) => Math.max(0, Math.min(1, v || 0))) };
}

function getString(P, E, a, key) {
  const n = P.FPDFAnnot_GetStringValue(a, key, 0, 0);
  if (n <= 2) return '';
  const p = E.alloc(n);
  P.FPDFAnnot_GetStringValue(a, key, p, n);
  let s = '';
  for (let i = 0; i < n / 2 - 1; i++) s += String.fromCharCode(E.M.HEAPU16[(p >> 1) + i]);
  return s;
}

const n2 = (x) => (Math.round(x * 100) / 100).toString();

/** 글자 윤곽선을 PDF 경로 연산으로. 글리프 경로 좌표는 1em 단위라 크기를 곱한다. */
function glyphOps(P, E, F, text, size, x0, y0, out) {
  let x = x0;
  const w = E.alloc(4), xy = E.alloc(8);
  for (const ch of text) {
    const cp = ch.codePointAt(0);
    const gp = P.FPDFFont_GetGlyphPath(F, cp, size);
    if (gp) {
      const n = P.FPDFGlyphPath_CountGlyphSegments(gp);
      let bz = [];
      for (let i = 0; i < n; i++) {
        const s = P.FPDFGlyphPath_GetGlyphPathSegment(gp, i);
        P.FPDFPathSegment_GetPoint(s, xy, xy + 4);
        const pt = `${n2(x + size * E.f32(xy))} ${n2(y0 + size * E.f32(xy, 1))}`;
        const t = P.FPDFPathSegment_GetType(s);   // 0 선, 1 곡선(점 셋), 2 옮기기
        if (t === 2) out.push(`${pt} m`);
        else if (t === 0) out.push(`${pt} l`);
        else { bz.push(pt); if (bz.length === 3) { out.push(`${bz.join(' ')} c`); bz = []; } }
        if (P.FPDFPathSegment_GetClose(s)) out.push('h');
      }
    }
    if (P.FPDFFont_GetGlyphWidth(F, cp, size, w)) x += E.f32(w);
  }
}

/**
 * 모양이 없는 글 상자에 윤곽선 모양을 넣는다. 증분 저장이라 앞부분(원래 파일 + pdf.js가 덧붙인 것)은 그대로다.
 * 고칠 것이 없으면 null. 글꼴 파일이 필요한데 없으면 font_needed.
 */
export function freeTextAppearance(P, src, password, font) {
  const E = env(P);
  const D = openDoc(P, E, src, password);
  let tmp = 0;
  try {
    let fixed = 0;
    const want = [];
    const pages = P.FPDF_GetPageCount(D);
    for (let p = 0; p < pages; p++) {
      const pg = P.FPDF_LoadPage(D, p);
      if (!pg) continue;
      try {
        const n = P.FPDFPage_GetAnnotCount(pg);
        for (let i = 0; i < n; i++) {
          const a = P.FPDFPage_GetAnnot(pg, i);
          if (!a) continue;
          try {
            if (P.FPDFAnnot_GetSubtype(a) !== AN.freetext) continue;
            if (P.FPDFAnnot_GetAP(a, 0, 0, 0) > 2) continue;   // 모양이 이미 있다
            const text = getString(P, E, a, 'Contents').replace(/\r\n?/g, '\n');
            if (!squash(text) || text.length > CLIMIT.text) continue;
            want.push({ p, i, text, da: getString(P, E, a, 'DA') });
          } finally { P.FPDFPage_CloseAnnot(a); }
        }
      } finally { P.FPDF_ClosePage(pg); }
    }
    if (!want.length) return null;
    // 윤곽선을 얻을 글꼴은 따로 만든 빈 문서에 넣는다(이 문서에 쓰지 않는 글꼴이 남지 않게)
    const all = want.map((w) => w.text).join('').replace(/\n/g, '');
    tmp = P.FPDF_CreateNewDocument();
    const F = fontFor(P, E, tmp, all, font, {});
    for (const w of want) {
      const pg = P.FPDF_LoadPage(D, w.p);
      try {
        const a = P.FPDFPage_GetAnnot(pg, w.i);
        try {
          const r = E.alloc(16);
          P.FPDFAnnot_GetRect(a, r);
          const L = Math.min(E.f32(r), E.f32(r, 2)), T = Math.max(E.f32(r, 1), E.f32(r, 3));
          const { size, rgb } = parseDA(w.da);
          const ops = [`q ${rgb.map(n2).join(' ')} rg`];
          // 화면 도구(pdf-editor.js)가 잡은 상자에 맞춘다: 왼쪽 여백 0.3em, 줄 간격 1.35em
          w.text.split('\n').forEach((ln, k) => glyphOps(P, E, F, ln, size, L + size * 0.3, T - size * (1.05 + 1.35 * k), ops));
          ops.push('f Q');
          if (!P.FPDFAnnot_SetAP(a, 0, E.wstr(ops.join('\n')))) throw cbad('set appearance');
          fixed++;
        } finally { P.FPDFPage_CloseAnnot(a); }
      } finally { P.FPDF_ClosePage(pg); }
    }
    return { bytes: saveDoc(P, E, D, FPDF_INCREMENTAL), fixed };
  } finally {
    if (tmp) P.FPDF_CloseDocument(tmp);
    P.FPDF_CloseDocument(D); E.free();
  }
}
