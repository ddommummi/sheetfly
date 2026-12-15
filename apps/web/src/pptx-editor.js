// PPTX 슬라이드 편집 화면(4-5, D-069). PPTX에서 "편집"을 누를 때만 불러온다(지연 로딩).
// 슬라이드는 지금 쪽 보기 그대로 두고, 그 위에서 도형을 누르면 테두리·손잡이가 나와 끌어 옮기거나 크기를 바꾼다. 두 번 누르면 그 자리에 글 편집 상자를 띄운다.
// 편집 상태(덧칠 층·되돌리기)는 DOCX 엔진 Worker 안의 편집 세션(pptx/session.js)이 갖고, 고친 슬라이드만 다시 그린다.
// 인터페이스는 다른 편집기와 같다: start · stop · dispose · dirty · active · confirmSlow · confirmDiscard.

const T = {
  toolbar: 'PPTX 편집 도구', undo: '실행 취소 (Ctrl+Z)', redo: '다시 실행 (Ctrl+Y)',
  bold: '굵게 (Ctrl+B)', italic: '기울임 (Ctrl+I)', underline: '밑줄 (Ctrl+U)',
  color: '글자 색', size: '글자 크기', sizeAuto: '크기',
  image: '그림 바꾸기', imageTitle: '고른 그림을 다른 그림(PNG·JPEG·GIF)으로 바꾸기',
  save: '저장', saveTitle: '다른 이름으로 저장 (Ctrl+S)', saveName: 'PowerPoint 프레젠테이션',
  scope: '도형을 누르면 옮기고, 두 번 누르면 글을 고칩니다. 원본은 그대로 두고 새 파일로 저장합니다',
  editing: '글을 고치는 중입니다. 끝내려면 Esc를 누르거나 바깥을 누르세요',
  pickText: '글자를 먼저 고르세요.', pickShape: '도형을 먼저 고르세요.',
  rot: '회전한 도형은 옮기거나 크기를 바꿀 수 없습니다. 글은 고칠 수 있습니다.',
  noMove: '이 도형은 옮길 수 없습니다.', object: '차트·도표·개체는 고칠 수 없습니다.',
  noText: '이 도형에는 고칠 글이 없습니다.', notPic: '그림을 먼저 고르세요.', linked: '바깥 파일에 연결된 그림은 바꿀 수 없습니다.',
  locked: '이 문단에는 이 편집기가 고칠 수 없는 내용(수식 등)이 있어 그대로 둡니다.',
  warp: '모양이 바뀐 글(워드아트)은 고치는 동안 보이는 모양이 실제와 다릅니다.',
  imageBad: 'PNG·JPEG·GIF 그림만 넣을 수 있습니다.', imageDone: '그림을 바꿨습니다.', imageBig: '그림이 너무 큽니다(32MB까지).',
  undone: '되돌렸습니다.', redone: '다시 실행했습니다.', nothing: '되돌릴 것이 없습니다.',
  opFailed: '이 편집을 적용하지 못했습니다.', stale: '문서가 바뀌어 이 편집을 적용하지 못했습니다. 다시 골라 주세요.',
  saving: '저장 중…', saved: (n) => `${n} 저장했습니다.`, saveCancelled: '저장을 취소했습니다.', saveFailed: '저장하지 못했습니다.',
  verifyFail: '저장한 파일을 다시 읽어 확인하는 데 실패해 저장하지 않았습니다.',
  discardTitle: '저장하지 않은 변경 내용이 있습니다', discard: '변경 내용 버리기', stay: '계속 편집',
  discardBody: '이 문서를 닫으면 저장하지 않은 글·위치·그림 변경이 사라집니다.',
  slide: (k) => `${k + 1}번 슬라이드`,
};
const MIME = 'application/vnd.openxmlformats-officedocument.presentationml.presentation';
const EMU = 9525;              // 화면 1px(96dpi) = 9525 EMU
const SIZES = [8, 9, 10, 10.5, 11, 12, 14, 16, 18, 20, 24, 28, 32, 36, 40, 44, 48, 54, 60, 66, 72, 80, 96];
const HANDLES = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];
const MAX_IMAGE = 32 * 1024 * 1024;

const svgIcon = (d) => `<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d="${d}" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
const ICON = {
  undo: svgIcon('M6 4L3 7l3 3M3 7h6a4 4 0 010 8H7'), redo: svgIcon('M10 4l3 3-3 3M13 7H7a4 4 0 000 8h2'),
  save: svgIcon('M3 2.5h8l2.5 2.5v8.5H3zM5.5 2.5v3.5h5V2.5M5.5 13.5v-4h5v4'),
  image: svgIcon('M2.5 3.5h11v9h-11zM2.5 10.5l3-3 3 3 2-2 3 3M10 6.2a.8.8 0 100-.01'),
};
const sameSel = (a, b) => a && b && a.slide === b.slide && a.path === b.path;
const inBox = (b, x, y, tol = 0) => b && x >= b.x - tol && x <= b.x + b.w + tol && y >= b.y - tol && y <= b.y + b.h + tol;

/** 도형 목록을 평평하게(그룹 안까지) */
function walk(list, fn, parent = null) { for (const e of list ?? []) { fn(e, parent); if (e.kids) walk(e.kids, fn, e); } }
export function findEntry(list, path) { let f = null; walk(list, (e) => { if (e.path === path) f = e; }); return f; }
const parentPath = (p) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : null);

/**
 * 점(EMU)에 있는 도형. 위에 그린 것(뒤에 나온 것)이 먼저다. 그룹은 처음에 그룹 전체를 고르고, 이미 그 그룹(또는 그 안)을 골랐으면 안의 도형을 고른다.
 * @returns {object|null} 색인 항목
 */
export function hitShape(list, x, y, tol, current) {
  const top = (arr) => { for (let i = arr.length - 1; i >= 0; i--) { const e = arr[i]; if (e.box && inBox(e.box, x, y, tol)) return e; if (!e.box && e.kids) { const f = top(e.kids); if (f) return f; } } return null; };
  let hit = top(list);
  // 지금 고른 것이 이 그룹이거나 그 안이면 한 단계 더 들어간다
  while (hit && hit.kind === 'grpSp' && current && (current.path === hit.path || current.path.startsWith(`${hit.path}/`))) {
    const inner = top(hit.kids ?? []);
    if (!inner) break;
    if (current.path === hit.path) return inner;
    hit = inner;
  }
  return hit;
}

/** 편집 상자(contenteditable)의 DOM → 문단 모델(Worker의 writeParas가 받는 모양) */
export function readEditor(root) {
  const paras = [];
  let cur = null;
  const newPara = (pi, keep = false) => { cur = { pi, keep, runs: [] }; paras.push(cur); return cur; };
  const fmtOf = (node) => {
    const f = {}; let ref = null;
    for (let n = node; n && n !== root; n = n.parentNode) {
      if (n.nodeType !== 1) continue;
      const d = n.dataset ?? {};
      for (const k of ['b', 'i', 'u']) if (d[k] != null && f[k] == null) f[k] = d[k] === '1';
      if (d.sz != null && f.sz == null) f.sz = Number(d.sz);
      if (d.color != null && f.color == null) f.color = d.color;
      if (d.ref != null && ref == null) ref = d.ref.split('.').map(Number);
    }
    return { f, ref };
  };
  const push = (run) => {
    if (!cur) newPara(null);
    const last = cur.runs[cur.runs.length - 1];
    if (run.k === 'r' && last?.k === 'r' && String(last.ref) === String(run.ref) && JSON.stringify(last.fmt ?? {}) === JSON.stringify(run.fmt ?? {})) last.t += run.t;
    else cur.runs.push(run);
  };
  const visit = (node, top) => {
    for (const ch of [...node.childNodes]) {
      if (ch.nodeType === 3) { if (ch.data) { const { f, ref } = fmtOf(ch.parentNode); push({ k: 'r', t: ch.data.replace(/\n/g, ' '), ref, fmt: Object.keys(f).length ? f : undefined }); } continue; }
      if (ch.nodeType !== 1) continue;
      const d = ch.dataset ?? {};
      if (ch.tagName === 'BR') {
        // 문단 끝의 자리 채움 <br>(빈 문단을 보이게 하려고 브라우저·우리가 넣은 것)은 줄바꿈이 아니다
        if (d.ref == null && !ch.nextSibling && ch.parentNode !== root) continue;
        push({ k: 'br', ref: d.ref ? d.ref.split('.').map(Number) : null });
        continue;
      }
      if (d.k === 'fld') { push({ k: 'fld', ref: d.ref.split('.').map(Number) }); continue; }
      const block = ch.tagName === 'DIV' || ch.tagName === 'P';
      if (block) {
        if (d.keep === '1') { newPara(Number(d.pi), true); cur = null; continue; }
        newPara(d.pi != null && d.pi !== '' ? Number(d.pi) : (top ? null : cur?.pi ?? null));
        visit(ch, false);
        cur = null;
        continue;
      }
      visit(ch, top);
    }
  };
  visit(root, true);
  return paras;
}

export class PptxEditor {
  /** @param {{viewer, stage, worker, bar: HTMLElement, fileName: string, status: (m: string) => void, onDirty: (d: boolean) => void, init: object}} env */
  constructor(env) {
    Object.assign(this, env);
    this.dirty = false; this.active = false;
    this.q = Promise.resolve();
    this.cleanups = [];
    this.slides = env.init?.slides ?? [];
    this.canUndo = !!env.init?.canUndo; this.canRedo = !!env.init?.canRedo;
    this.sel = null;           // { slide, path, cell? }
    this.text = null;          // 글 편집 중: { slide, path, cell, el, changed }
    this.drag = null;
    this.nudge = null;         // 화살표 키로 옮기는 중(잠시 모았다가 한 번에 적용)
    this.warned = new Set();
    this.#buildToolbar();
    this.selEl = this.#mk('div', 'pe-sel');
    for (const h of HANDLES) { const d = this.#mk('div', `pe-h pe-h-${h}`); d.dataset.h = h; this.selEl.append(d); }
    this.hoverEl = this.#mk('div', 'pe-hover');
    this.file = document.createElement('input');
    this.file.type = 'file'; this.file.accept = 'image/png,image/jpeg,image/gif'; this.file.hidden = true;
    this.file.addEventListener('change', () => { const f = this.file.files?.[0]; this.file.value = ''; if (f) this.#replaceImage(f); });
    document.body.append(this.file);
  }

  #mk(tag, cls) { const e = document.createElement(tag); e.className = cls; return e; }

  // ── 시작·끝 ───────────────────────────────────────────────────────
  start() {
    this.active = true;
    this.bar.hidden = false;
    document.body.dataset.editing = 'pptx';
    const pages = this.viewer.pagesEl;
    this.#on(pages, 'pointerdown', (e) => this.#down(e));
    this.#on(pages, 'pointermove', (e) => this.#hover(e));
    this.#on(pages, 'pointerleave', () => { this.hoverEl.remove(); });
    this.#on(pages, 'dblclick', (e) => this.#dbl(e));
    this.#on(window, 'pointermove', (e) => this.#move(e));
    this.#on(window, 'pointerup', (e) => this.#up(e));
    this.#on(window, 'keydown', (e) => this.#key(e));
    this.#on(this.viewer, 'zoomchange', () => { if (this.text) this.#endText(); this.#draw(); });
    this.cap.textContent = T.scope;
    this.#syncTools();
  }
  stop() {
    if (this.text) this.#endText();
    this.#flushNudge();
    this.active = false;
    this.#select(null);
    this.hoverEl.remove();
    for (const [t, type, fn, o] of this.cleanups) t.removeEventListener(type, fn, o);
    this.cleanups = [];
    this.bar.hidden = true;
    delete document.body.dataset.editing;
  }
  dispose() {
    if (this.active) this.stop();
    this.text?.el.remove(); this.text = null;
    this.bar.replaceChildren(); this.bar.hidden = true;
    this.file.remove(); this.selEl.remove(); this.hoverEl.remove();
    delete document.body.dataset.editing;
  }
  async confirmSlow() { return true; }
  async confirmDiscard() {
    if (this.text) this.#endText();
    await this.q;
    if (!this.dirty) return true;
    return this.#ask(T.discardTitle, [T.discardBody], T.discard, T.stay);
  }

  #on(t, type, fn, o) { t.addEventListener(type, fn, o); this.cleanups.push([t, type, fn, o]); }
  #setDirty(d) { if (this.dirty !== d) { this.dirty = d; this.onDirty?.(d); } }
  #run(fn) {
    const p = this.q.then(fn);
    this.q = p.catch(() => {});
    this.busy = (this.busy ?? 0) + 1; document.body.dataset.editBusy = '1';
    this.q.then(() => { if (--this.busy === 0) delete document.body.dataset.editBusy; });
    return p;
  }
  #req(m) { return this.worker.request('edit', m); }

  // ── 도구줄 ───────────────────────────────────────────────────────
  #btn(cls, title, onClick, html) {
    const b = document.createElement('button');
    b.type = 'button'; b.className = `btn ${cls}`; b.title = title; b.setAttribute('aria-label', title);
    b.innerHTML = html;
    b.addEventListener('mousedown', (e) => e.preventDefault());   // 글 편집 상자의 선택을 빼앗지 않는다
    b.addEventListener('click', onClick);
    return b;
  }
  #buildToolbar() {
    const bar = this.bar;
    bar.replaceChildren();
    bar.setAttribute('role', 'toolbar'); bar.setAttribute('aria-label', T.toolbar);
    const row = this.#mk('div', 'edit-tabs');
    const hg = this.#mk('div', 'group'); hg.setAttribute('role', 'group');
    this.undoBtn = this.#btn('icon', T.undo, () => this.undo(), ICON.undo);
    this.redoBtn = this.#btn('icon', T.redo, () => this.redo(), ICON.redo);
    hg.append(this.undoBtn, this.redoBtn);
    const fg = this.#mk('div', 'group'); fg.setAttribute('role', 'group');
    this.fmtBtns = {
      b: this.#btn('icon fmt-b', T.bold, () => this.format('b'), 'B'),
      i: this.#btn('icon fmt-i', T.italic, () => this.format('i'), 'I'),
      u: this.#btn('icon fmt-u', T.underline, () => this.format('u'), 'U'),
    };
    for (const b of Object.values(this.fmtBtns)) fg.append(b);
    const c = document.createElement('input');
    c.type = 'color'; c.className = 'edit-color'; c.title = T.color; c.setAttribute('aria-label', T.color); c.value = '#000000';
    c.addEventListener('mousedown', () => this.#saveRange());
    c.addEventListener('change', () => this.format('color', c.value.slice(1).toUpperCase()));
    this.colorIn = c;
    const s = document.createElement('select');
    s.className = 'select'; s.title = T.size; s.setAttribute('aria-label', T.size);
    const o0 = document.createElement('option'); o0.value = ''; o0.textContent = T.sizeAuto; s.append(o0);
    for (const v of SIZES) { const o = document.createElement('option'); o.value = String(v); o.textContent = `${v}pt`; s.append(o); }
    s.addEventListener('mousedown', () => this.#saveRange());
    s.addEventListener('change', () => { const v = s.value; s.value = ''; if (v) this.format('sz', Number(v)); });
    this.sizeSel = s;
    this.imageBtn = this.#btn('ic', T.imageTitle, () => this.pickImage(), `${ICON.image}<span>${T.image}</span>`);
    this.cap = this.#mk('span', 'edit-cap');
    const sp = this.#mk('span', 'spacer');
    this.saveBtn = this.#btn('primary ic', T.saveTitle, () => this.save(), `${ICON.save}<span>${T.save}</span>`);
    row.append(hg, fg, this.colorIn, this.sizeSel, this.imageBtn, this.cap, sp, this.saveBtn);
    bar.append(row);
  }
  #syncTools() {
    this.undoBtn.disabled = !this.canUndo; this.redoBtn.disabled = !this.canRedo;
    const e = this.#entry();
    const hasText = !!this.text || !!(e && (e.text || e.cells?.some((c) => c.text)));
    for (const b of Object.values(this.fmtBtns)) b.disabled = !hasText;
    this.colorIn.disabled = !hasText; this.sizeSel.disabled = !hasText;
    this.imageBtn.disabled = !(e?.kind === 'pic' && e.pic) || !!this.text;
    this.cap.textContent = this.text ? T.editing : T.scope;
  }
  #entry() { return this.sel ? findEntry(this.slides[this.sel.slide], this.sel.path) : null; }

  // ── 좌표 ────────────────────────────────────────────────────────
  #pageAt(e) {
    const el = e.target.closest?.('.page');
    if (!el) return null;
    const k = Number(el.dataset.index);
    const r = el.getBoundingClientRect(), z = this.viewer.zoom;
    return { k, el, x: ((e.clientX - r.left) / z) * EMU, y: ((e.clientY - r.top) / z) * EMU };
  }
  /** EMU 상자 → 쪽 안 px 위치 */
  #place(el, b) {
    const z = this.viewer.zoom;
    el.style.left = `${(b.x / EMU) * z}px`; el.style.top = `${(b.y / EMU) * z}px`;
    el.style.width = `${Math.max(1, (b.w / EMU) * z)}px`; el.style.height = `${Math.max(1, (b.h / EMU) * z)}px`;
  }

  // ── 고르기 ──────────────────────────────────────────────────────
  #select(sel) {
    if (this.text && !sameSel(this.text, sel)) this.#endText();
    this.#flushNudge();
    this.sel = sel;
    this.#draw();
    this.#syncTools();
  }
  #draw() {
    const e = this.#entry();
    if (!this.sel || !e?.box) { this.selEl.remove(); return; }
    const page = this.viewer.pageEls[this.sel.slide];
    if (!page) { this.selEl.remove(); return; }
    const box = this.sel.cell ? e.cells?.find((c) => c.r === this.sel.cell.r && c.c === this.sel.cell.c)?.box ?? e.box : e.box;
    const b = this.drag?.moved ? this.drag.box : this.pending ? this.pending : this.nudge ? { ...box, x: box.x + this.nudge.dx, y: box.y + this.nudge.dy } : box;
    this.#place(this.selEl, b);
    this.selEl.classList.toggle('fixed', !e.move || !!this.sel.cell);
    this.selEl.classList.toggle('text-on', !!this.text);
    if (this.selEl.parentNode !== page) page.append(this.selEl);
  }
  #hover(e) {
    if (this.drag || !this.active) return;
    const p = this.#pageAt(e);
    const hit = p ? hitShape(this.slides[p.k] ?? [], p.x, p.y, (4 / this.viewer.zoom) * EMU, this.sel?.slide === p.k ? this.sel : null) : null;
    if (!hit || (this.sel && this.sel.slide === p.k && this.sel.path === hit.path)) { this.hoverEl.remove(); return; }
    this.#place(this.hoverEl, hit.box);
    if (this.hoverEl.parentNode !== p.el) p.el.append(this.hoverEl);
  }

  #down(e) {
    if (!this.active || e.button !== 0) return;
    if (this.text && this.text.el.contains(e.target)) return;   // 글 편집 상자 안은 브라우저가 맡는다
    const p = this.#pageAt(e);
    if (!p) return;
    const h = e.target.dataset?.h;
    const e0 = this.#entry();
    if (h && e0 && this.sel.slide === p.k) {
      e.preventDefault();
      if (this.text) this.#endText();
      if (!e0.move || this.sel.cell) { this.status(this.#why(e0)); return; }
      this.drag = { mode: h, sx: e.clientX, sy: e.clientY, box0: { ...e0.box }, box: { ...e0.box }, moved: false, id: e.pointerId };
      return;
    }
    const tol = (4 / this.viewer.zoom) * EMU;
    const cur = this.sel?.slide === p.k ? this.sel : null;
    // 이미 고른 도형 안을 누르면 그대로 끌기를 시작한다(그룹 안으로 들어가는 것은 두 번째 누름에서)
    const insideSel = e0 && cur && inBox(e0.box, p.x, p.y, tol) && !this.sel.cell;
    let hit = insideSel && e0.kind !== 'grpSp' ? e0 : hitShape(this.slides[p.k] ?? [], p.x, p.y, tol, cur);
    if (insideSel && e0.kind === 'grpSp') { const inner = hitShape(this.slides[p.k] ?? [], p.x, p.y, tol, cur); hit = e.detail > 1 ? inner : e0; }
    if (this.text) this.#endText();
    if (!hit) { this.#select(null); return; }
    e.preventDefault();
    this.stage.focus({ preventScroll: true });
    if (!sameSel(this.sel, { slide: p.k, path: hit.path }) || this.sel.cell) this.#select({ slide: p.k, path: hit.path });
    if (hit.move) this.drag = { mode: 'move', sx: e.clientX, sy: e.clientY, box0: { ...hit.box }, box: { ...hit.box }, moved: false, id: e.pointerId };
  }
  #move(e) {
    const d = this.drag;
    if (!d || e.pointerId !== d.id) return;
    const z = this.viewer.zoom;
    const dx = ((e.clientX - d.sx) / z) * EMU, dy = ((e.clientY - d.sy) / z) * EMU;
    if (!d.moved && Math.hypot(e.clientX - d.sx, e.clientY - d.sy) < 3) return;
    d.moved = true;
    const b = { ...d.box0 };
    if (d.mode === 'move') { b.x += dx; b.y += dy; }
    else {
      const m = d.mode, min = EMU;
      if (m.includes('w')) { b.x = Math.min(d.box0.x + d.box0.w - min, d.box0.x + dx); b.w = d.box0.x + d.box0.w - b.x; }
      if (m.includes('e')) b.w = Math.max(min, d.box0.w + dx);
      if (m.includes('n')) { b.y = Math.min(d.box0.y + d.box0.h - min, d.box0.y + dy); b.h = d.box0.y + d.box0.h - b.y; }
      if (m.includes('s')) b.h = Math.max(min, d.box0.h + dy);
      if (e.shiftKey && m.length === 2 && d.box0.w > 0 && d.box0.h > 0) {
        // 모서리 손잡이 + Shift: 가로세로 비율 유지(더 많이 끈 쪽을 따른다)
        const k = Math.max(b.w / d.box0.w, b.h / d.box0.h);
        const w = d.box0.w * k, hh = d.box0.h * k;
        if (m.includes('w')) b.x = d.box0.x + d.box0.w - w;
        if (m.includes('n')) b.y = d.box0.y + d.box0.h - hh;
        b.w = w; b.h = hh;
      }
    }
    d.box = b;
    this.#draw();
  }
  #up(e) {
    const d = this.drag;
    if (!d || e.pointerId !== d.id) return;
    this.drag = null;
    if (!d.moved) { this.#draw(); return; }
    const sel = this.sel;
    this.#apply({ op: 'box', slide: sel.slide, path: sel.path, box: { x: d.box.x, y: d.box.y, w: d.box.w, h: d.box.h } }, d.box);
  }
  #dbl(e) {
    if (!this.active) return;
    if (this.text && this.text.el.contains(e.target)) return;
    const p = this.#pageAt(e);
    if (!p) return;
    const ent = this.#entry();
    if (!ent || this.sel.slide !== p.k) return;
    if (ent.kind === 'tbl') {
      const c = ent.cells?.find((x) => inBox(x.box, p.x, p.y));
      if (c) { this.sel = { slide: p.k, path: ent.path, cell: { r: c.r, c: c.c } }; this.#beginText({ x: e.clientX, y: e.clientY }); }
      return;
    }
    if (ent.kind === 'grpSp') return;   // 두 번째 누름이 그룹 안 도형을 고른다(#down)
    if (ent.text) this.#beginText({ x: e.clientX, y: e.clientY });
    else if (ent.kind === 'pic' && ent.pic) this.pickImage();
  }
  #why(ent) {
    if (!ent) return T.pickShape;
    if (ent.lock === 'object') return T.object;
    if (ent.why === 'rot') return T.rot;
    return T.noMove;
  }

  // ── 키 ─────────────────────────────────────────────────────────
  #key(e) {
    if (!this.active || document.querySelector('dialog[open]')) return;
    const mod = e.ctrlKey || e.metaKey, k = e.key.toLowerCase();
    if (mod && k === 's') { e.preventDefault(); this.save(); return; }
    if (this.text) {
      if (e.key === 'Escape') { e.preventDefault(); const sel = { ...this.sel }; this.#endText(); this.sel = sel; this.#draw(); this.stage.focus({ preventScroll: true }); return; }
      if (mod && (k === 'b' || k === 'i' || k === 'u') && !e.shiftKey && !e.altKey) { e.preventDefault(); this.format(k); }
      return;   // 그 밖의 키(되돌리기 포함)는 편집 상자 안에서 브라우저가 맡는다
    }
    const typing = /^(INPUT|SELECT|TEXTAREA)$/.test(document.activeElement?.tagName ?? '') || document.activeElement?.isContentEditable;
    if (typing) return;
    if (mod && k === 'z' && !e.shiftKey) { e.preventDefault(); this.undo(); return; }
    if (mod && (k === 'y' || (k === 'z' && e.shiftKey))) { e.preventDefault(); this.redo(); return; }
    if (mod && (k === 'b' || k === 'i' || k === 'u')) { e.preventDefault(); this.format(k); return; }
    if (mod || e.altKey) return;
    const ent = this.#entry();
    if (e.key === 'Escape' && this.sel) {
      e.preventDefault();
      const pp = !this.sel.cell && parentPath(this.sel.path);
      this.#select(pp ? { slide: this.sel.slide, path: pp } : null);   // 그룹 안이면 그룹으로 나온다
      return;
    }
    if ((e.key === 'Enter' || e.key === 'F2') && ent) {
      e.preventDefault();
      if (ent.kind === 'grpSp' && ent.kids?.length) this.#select({ slide: this.sel.slide, path: ent.kids[0].path });
      else if (ent.kind === 'tbl') { const c = ent.cells?.find((x) => x.text); if (c) { this.sel = { ...this.sel, cell: { r: c.r, c: c.c } }; this.#beginText(null); } }
      else if (ent.text) this.#beginText(null);
      else this.status(T.noText);
      return;
    }
    if (e.key === 'Tab') {
      // 같은 슬라이드(또는 같은 그룹) 안의 다음 도형
      const k0 = this.sel?.slide ?? this.viewer.current;
      const pp = this.sel ? parentPath(this.sel.path) : null;
      const list = (pp ? findEntry(this.slides[k0], pp)?.kids : this.slides[k0])?.filter((x) => x.box) ?? [];
      if (!list.length) return;
      e.preventDefault();
      const i = this.sel ? list.findIndex((x) => x.path === this.sel.path) : -1;
      const n = list[(i + (e.shiftKey ? -1 : 1) + list.length) % list.length];
      this.#select({ slide: k0, path: n.path });
      return;
    }
    const arrows = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
    if (arrows[e.key] && ent) {
      e.preventDefault();
      if (!ent.move) { this.status(this.#why(ent)); return; }
      const step = (e.shiftKey ? 10 : 1) * EMU;
      this.nudge ??= { dx: 0, dy: 0, sel: { ...this.sel } };
      this.nudge.dx += arrows[e.key][0] * step; this.nudge.dy += arrows[e.key][1] * step;
      clearTimeout(this.nudgeTimer);
      this.nudgeTimer = setTimeout(() => this.#flushNudge(), 450);
      this.#draw();
    }
  }
  #flushNudge() {
    clearTimeout(this.nudgeTimer);
    const n = this.nudge; this.nudge = null;
    if (!n || (!n.dx && !n.dy)) return;
    const ent = findEntry(this.slides[n.sel.slide], n.sel.path);
    if (!ent?.box) return;
    const b = { x: ent.box.x + n.dx, y: ent.box.y + n.dy, w: ent.box.w, h: ent.box.h };
    this.#apply({ op: 'box', slide: n.sel.slide, path: n.sel.path, box: b }, b);
  }

  // ── Worker에 편집 보내기 ─────────────────────────────────────────
  /** 편집 하나를 보내고 결과(다시 그릴 슬라이드·색인·되돌리기 상태)를 반영한다. preview: 응답 전까지 보일 상자. */
  #apply(m, preview = null) {
    if (preview) { this.pending = preview; }
    return this.#run(async () => {
      const r = await this.#req(m);
      this.#take(r);
      if (r.skipped) this.status(r.code === 'stale' ? T.stale : r.code === 'locked' ? (m.op === 'box' ? this.#why(this.#entry()) : T.noText) : T.opFailed);
      return r;
    }).catch((err) => { console.warn('pptx edit', err); this.status(T.opFailed); return null; })
      .finally(() => { this.pending = null; this.#draw(); this.#syncTools(); });
  }
  #take(r) {
    if (!r) return;
    if (r.index) for (const [k, list] of Object.entries(r.index)) this.slides[Number(k)] = list;
    if (r.slides?.length) this.viewer.refreshPages(r.slides);
    if ('canUndo' in r) { this.canUndo = !!r.canUndo; this.canRedo = !!r.canRedo; }
    if ('dirty' in r) this.#setDirty(!!r.dirty);
    if (this.sel && !findEntry(this.slides[this.sel.slide], this.sel.path)) this.sel = null;
  }

  async undo() {
    if (this.text) this.#endText();
    this.#flushNudge();
    const r = await this.#apply({ op: 'undo' });
    if (r) this.status(r.none ? T.nothing : T.undone);
  }
  async redo() {
    if (this.text) this.#endText();
    this.#flushNudge();
    const r = await this.#apply({ op: 'redo' });
    if (r) this.status(r.none ? T.nothing : T.redone);
  }

  // ── 글 편집 ─────────────────────────────────────────────────────
  async #beginText(at) {
    const sel = { ...this.sel };
    const ent = this.#entry();
    if (!ent) return;
    let r;
    try { r = await this.#run(() => this.#req({ op: 'text', slide: sel.slide, path: sel.path, cell: sel.cell ?? null })); }
    catch (err) { console.warn('pptx text', err); this.status(T.opFailed); return; }
    if (r.skipped) { this.status(T.noText); return; }
    if (!sameSel(this.sel, sel) || this.text) return;
    const box = sel.cell ? ent.cells?.find((c) => c.r === sel.cell.r && c.c === sel.cell.c)?.box : ent.box;
    if (!box) return;
    const el = this.#mk('div', 'pe-text');
    el.contentEditable = 'true'; el.spellcheck = false;
    el.setAttribute('role', 'textbox'); el.setAttribute('aria-multiline', 'true'); el.setAttribute('aria-label', T.slide(sel.slide));
    const z = this.viewer.zoom, px = (pt) => (pt * 96 / 72) * z;
    this.#place(el, box);
    el.style.height = 'auto'; el.style.minHeight = `${Math.max(1, (box.h / EMU) * z)}px`;
    const [l, t, rr, b] = r.inset ?? [91440, 45720, 91440, 45720];
    el.style.padding = `${(t / EMU) * z}px ${(rr / EMU) * z}px ${(b / EMU) * z}px ${(l / EMU) * z}px`;
    el.style.justifyContent = r.anchor === 'ctr' ? 'center' : r.anchor === 'b' ? 'flex-end' : 'flex-start';
    const style = (node, d) => {
      if (!d) return;
      node.style.fontSize = `${px(d.sz)}px`;
      if (d.b) node.style.fontWeight = '700';
      if (d.i) node.style.fontStyle = 'italic';
      if (d.u) node.style.textDecoration = 'underline';
      if (d.color) node.style.color = `#${d.color}`;
      if (d.font) node.style.fontFamily = `"${d.font.replace(/"/g, '')}", sans-serif`;
      for (const k of ['b', 'i', 'u']) node.dataset[`d${k}`] = d[k] ? '1' : '0';
    };
    style(el, r.def);
    for (const p of r.paras) {
      const div = document.createElement('div');
      div.dataset.pi = String(p.pi);
      div.style.textAlign = p.align === 'center' ? 'center' : p.align === 'right' ? 'right' : p.align === 'justify' ? 'justify' : 'left';
      if (p.locked) { div.dataset.keep = '1'; div.contentEditable = 'false'; div.className = 'pe-locked'; div.title = T.locked; }
      const base = p.d ?? r.def;
      style(div, base);
      for (const run of p.runs) {
        if (run.k === 'br') { const br = document.createElement('br'); br.dataset.ref = run.ref.join('.'); div.append(br); continue; }
        const span = document.createElement('span');
        span.dataset.ref = run.ref.join('.');
        if (run.k === 'fld') { span.dataset.k = 'fld'; span.contentEditable = 'false'; span.className = 'pe-fld'; }
        style(span, run.d ?? base);
        span.textContent = run.t;
        div.append(span);
      }
      if (!div.lastChild || div.lastChild.tagName === 'BR') div.append(document.createElement('br'));   // 빈 문단·끝 줄바꿈이 보이게
      el.append(div);
    }
    // 글자가 대부분 밝은 색(어두운 슬라이드의 흰 글씨 등)이면 편집 상자 바탕을 어둡게 한다
    const cols = r.paras.flatMap((p) => p.runs.map((x) => (x.d ?? p.d ?? r.def)?.color)).filter(Boolean);
    const lum = (h) => { const n = parseInt(h, 16); return (0.299 * (n >> 16) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) / 255; };
    if (cols.length && cols.filter((c) => lum(c) > 0.6).length * 2 > cols.length) el.classList.add('dark');
    if (!r.paras.length) { const div = document.createElement('div'); div.dataset.pi = '0'; div.append(document.createElement('br')); el.append(div); }
    el.addEventListener('input', () => { if (this.text) this.text.changed = true; });
    el.addEventListener('paste', (ev) => this.#paste(ev));
    el.addEventListener('drop', (ev) => ev.preventDefault());
    const page = this.viewer.pageEls[sel.slide];
    page.append(el);
    this.text = { ...sel, el, changed: false };
    this.#draw(); this.#syncTools();
    el.focus({ preventScroll: true });
    // 누른 자리에 글 커서를 놓는다(없으면 끝)
    const s = window.getSelection();
    let range = at && document.caretRangeFromPoint ? document.caretRangeFromPoint(at.x, at.y) : null;
    if (!range || !el.contains(range.startContainer)) { range = document.createRange(); range.selectNodeContents(el); range.collapse(false); }
    s.removeAllRanges(); s.addRange(range);
    if (r.warp && !this.warned.has('warp')) { this.warned.add('warp'); this.status(T.warp); }
    else if (r.paras.some((p) => p.locked)) this.status(T.locked);
  }

  #endText() {
    const t = this.text;
    if (!t) return;
    this.text = null;
    const model = t.changed ? readEditor(t.el) : null;
    t.el.remove();
    this.savedRange = null;
    if (model) this.#apply({ op: 'setText', slide: t.slide, path: t.path, cell: t.cell ?? null, paras: model });
    if (this.sel?.cell) this.sel = { slide: this.sel.slide, path: this.sel.path };
    this.#draw(); this.#syncTools();
  }

  #paste(ev) {
    ev.preventDefault();
    const s = ev.clipboardData?.getData('text/plain') ?? '';
    if (!s) return;
    const lines = s.replace(/\r\n?/g, '\n').split('\n');
    lines.forEach((line, i) => {
      if (i) document.execCommand('insertParagraph');
      if (line) document.execCommand('insertText', false, line.replace(/\t/g, ' '));
    });
    if (this.text) this.text.changed = true;
  }

  /** 도구줄을 누르기 전 편집 상자의 선택(글자 색·크기 고르기는 초점을 가져간다) */
  #saveRange() {
    if (!this.text) return;
    const s = window.getSelection();
    if (s.rangeCount && this.text.el.contains(s.getRangeAt(0).commonAncestorContainer)) this.savedRange = s.getRangeAt(0).cloneRange();
  }

  /** 고른 글자에 서식을 입힌다(편집 상자 안). 선택을 글 조각 경계로 쪼개 <span data-b …>로 감싼다. */
  #formatRange(key, value) {
    const el = this.text.el;
    const s = window.getSelection();
    let range = s.rangeCount && el.contains(s.getRangeAt(0).commonAncestorContainer) ? s.getRangeAt(0) : this.savedRange;
    if (!range || range.collapsed) { this.status(T.pickText); return; }
    const nodes = [];
    const it = document.createNodeIterator(el, NodeFilter.SHOW_TEXT);
    for (let n; (n = it.nextNode());) if (n.data && range.intersectsNode(n) && !n.parentNode.closest('[contenteditable="false"]')) nodes.push(n);
    if (!nodes.length) { this.status(T.pickText); return; }
    // 쪼개기: 시작·끝 노드를 선택 경계에서 나눈다
    const first = nodes[0], last = nodes[nodes.length - 1];
    let so = range.startContainer === first ? range.startOffset : 0, eo = range.endContainer === last ? range.endOffset : last.data.length;
    if (first === last) {
      const mid = so > 0 ? first.splitText(so) : first;
      if (eo - so < mid.data.length) mid.splitText(eo - so);
      nodes[0] = mid; nodes.length = 1;
    } else {
      if (so > 0) nodes[0] = first.splitText(so);
      if (eo < last.data.length) last.splitText(eo);
    }
    const isOn = (n, k) => { for (let p = n.parentNode; p && p !== el.parentNode; p = p.parentNode) { const d = p.dataset ?? {}; if (d[k] != null) return d[k] === '1'; if (d[`d${k}`] != null) return d[`d${k}`] === '1'; } return false; };
    let v = value;
    if (key === 'b' || key === 'i' || key === 'u') v = !nodes.every((n) => isOn(n, key));
    const z = this.viewer.zoom;
    for (const n of nodes.filter((x) => x.data)) {
      const wrap = document.createElement('span');
      n.parentNode.insertBefore(wrap, n); wrap.append(n);
      if (key === 'b') { wrap.dataset.b = v ? '1' : '0'; wrap.style.fontWeight = v ? '700' : '400'; }
      if (key === 'i') { wrap.dataset.i = v ? '1' : '0'; wrap.style.fontStyle = v ? 'italic' : 'normal'; }
      if (key === 'u') { wrap.dataset.u = v ? '1' : '0'; wrap.style.textDecoration = v ? 'underline' : 'none'; }
      if (key === 'color') { wrap.dataset.color = v; wrap.style.color = `#${v}`; }
      if (key === 'sz') { wrap.dataset.sz = String(v); wrap.style.fontSize = `${(v * 96 / 72) * z}px`; }
    }
    // 선택을 서식을 입힌 글자로 되돌린다(연달아 다른 서식을 입힐 수 있게)
    const nr = document.createRange();
    nr.setStartBefore(nodes[0]); nr.setEndAfter(nodes[nodes.length - 1]);
    s.removeAllRanges(); s.addRange(nr);
    this.text.changed = true;
    this.text.el.focus({ preventScroll: true });
  }

  /** 서식 단추: 글 편집 중이면 고른 글자에, 도형만 골랐으면 그 도형의 글 전체에 */
  format(key, value) {
    if (this.text) { this.#formatRange(key, value); return; }
    const ent = this.#entry();
    if (!ent) { this.status(T.pickShape); return; }
    if (!(ent.text || ent.cells?.some((c) => c.text))) { this.status(T.noText); return; }
    const fmt = { [key]: key === 'b' || key === 'i' || key === 'u' ? 'toggle' : value };
    this.#apply({ op: 'format', slide: this.sel.slide, path: this.sel.path, cell: this.sel.cell ?? null, fmt });
  }

  // ── 그림 바꾸기 ─────────────────────────────────────────────────
  pickImage() {
    const ent = this.#entry();
    if (ent?.kind !== 'pic') { this.status(T.notPic); return; }
    if (!ent.pic) { this.status(T.linked); return; }
    this.file.click();
  }
  async #replaceImage(f) {
    const sel = this.sel && { ...this.sel };
    if (!sel) return;
    if (f.size > MAX_IMAGE) { this.status(T.imageBig); return; }
    // 파일 읽기·크기 확인까지 한 작업으로 묶어, 끝날 때까지 바쁨 표시가 유지되게 한다
    await this.#run(async () => {
      const buf = await f.arrayBuffer();
      const u8 = new Uint8Array(buf, 0, Math.min(8, buf.byteLength));
      const ok = (u8[0] === 0x89 && u8[1] === 0x50) || (u8[0] === 0xff && u8[1] === 0xd8) || (u8[0] === 0x47 && u8[1] === 0x49);
      if (!ok) { this.status(T.imageBad); return; }
      let size = null;
      try { const bmp = await createImageBitmap(new Blob([buf])); size = { w: bmp.width, h: bmp.height }; bmp.close?.(); } catch { this.status(T.imageBad); return; }
      const r = await this.worker.request('edit', { op: 'image', slide: sel.slide, path: sel.path, data: buf, size }, [buf]);
      this.#take(r);
      if (r.skipped) this.status(r.code === 'bad_request' ? T.imageBad : T.opFailed);
      else this.status(T.imageDone);
    }).catch((err) => { console.warn('pptx image', err); this.status(T.opFailed); })
      .finally(() => { this.#draw(); this.#syncTools(); });
  }

  // ── 저장 ───────────────────────────────────────────────────────────
  async save() {
    if (this.saving) return;
    if (this.text) this.#endText();
    this.#flushNudge();
    this.saving = true; this.saveBtn.disabled = true;
    this.status(T.saving);
    try {
      const r = await this.#run(() => this.#req({ op: 'save' }));
      const blob = new Blob([r.bytes], { type: MIME });
      const where = await this.#write(blob, `${this.fileName.replace(/\.(pptx|pptm|ppt)$/i, '')} (편집).pptx`);
      if (where === null) { this.status(T.saveCancelled); return; }
      this.#setDirty(false);
      this.status(T.saved(where));
    } catch (e) {
      console.warn('save', e);
      this.status(e?.code === 'save_failed' && /verify/.test(e.message) ? T.verifyFail : T.saveFailed);
    } finally {
      this.saving = false; this.saveBtn.disabled = false;
    }
  }
  async #write(blob, name) {
    if (typeof window.showSaveFilePicker === 'function') {
      try {
        const h = await window.showSaveFilePicker({ suggestedName: name, types: [{ description: T.saveName, accept: { [MIME]: ['.pptx'] } }] });
        const w = await h.createWritable();
        await w.write(blob); await w.close();
        return h.name;
      } catch (e) {
        if (e && e.name === 'AbortError') return null;
      }
    }
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = name;
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 30000);
    return name;
  }

  #ask(title, lines, yes, no) {
    return new Promise((resolve) => {
      const dlg = document.createElement('dialog');
      dlg.className = 'dialog';
      dlg.innerHTML = '<form method="dialog"><h2></h2><ul class="dialog-list"></ul><div class="dialog-actions"><button type="button" class="btn" data-no></button><button type="button" class="btn primary" data-yes></button></div></form>';
      dlg.querySelector('h2').textContent = title;
      const ul = dlg.querySelector('ul');
      for (const t of lines) { const li = document.createElement('li'); li.textContent = t; ul.append(li); }
      dlg.querySelector('[data-no]').textContent = no; dlg.querySelector('[data-yes]').textContent = yes;
      const done = (v) => { dlg.close(); dlg.remove(); resolve(v); };
      dlg.querySelector('[data-no]').addEventListener('click', () => done(false));
      dlg.querySelector('[data-yes]').addEventListener('click', () => done(true));
      dlg.addEventListener('cancel', (e) => { e.preventDefault(); done(false); });
      document.body.append(dlg);
      dlg.showModal();
      dlg.querySelector('[data-no]').focus();
    });
  }
}

export function createEditor(env) { return new PptxEditor(env); }
