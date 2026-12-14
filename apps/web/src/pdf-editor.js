// PDF 주석·폼 편집 화면(4-3-2, D-063). PDF에서 "편집"을 누를 때만 불러온다(지연 로딩).
// 문서와 편집 내용은 PDF Worker(src/pdf/edit.js)가 갖고, 여기서는 도구줄, 쪽 위의 편집 층(폼 칸·손글씨 미리보기·지우개 상자),
// 되돌리기, 저장을 맡는다. 쪽 그림(PNG)은 Worker가 편집 내용을 넣어 다시 그린다.
// 인터페이스는 HWP/DOCX 편집기(editor.js)와 같다: start · stop · dispose · dirty · active · confirmSlow · confirmDiscard.
import { askForm } from './ed-ui.js';
import { openOrganizer } from './pdf/organizer.js';

const PX = 96 / 72;
const T = {
  toolbar: 'PDF 주석·폼 도구', undo: '실행 취소 (Ctrl+Z)', redo: '다시 실행 (Ctrl+Y)',
  tools: {
    select: ['고르기', '글을 고르고 폼 칸을 채웁니다'],
    highlight: ['형광펜', '글을 고르면 형광펜을 칠합니다'],
    note: ['메모', '고른 글에 형광펜과 메모를 붙입니다'],
    text: ['글 상자', '쪽을 누른 자리에 글 상자를 넣습니다'],
    ink: ['손글씨', '쪽 위에 펜으로 그립니다'],
    erase: ['지우기', '이번에 넣은 주석을 눌러 지웁니다'],
  },
  color: '색', width: '펜 굵기', widths: [['2', '가늘게'], ['4', '보통'], ['8', '굵게']],
  save: '저장', saveTitle: '다른 이름으로 저장 (Ctrl+S)', scope: '원본은 그대로 두고 주석·폼 값을 덧붙여 저장합니다',
  pages: ['쪽 정리', '쪽을 합치고 나누고 돌리고 순서를 바꿉니다'],
  pagesScope: '쪽을 정리한 새 PDF로 저장합니다(원본 파일은 그대로)',
  pagesLocked: '작성자가 쪽 바꾸기를 막아 둔 문서라 쪽 정리를 할 수 없습니다.',
  pagesDone: (n) => `쪽 정리를 적용했습니다. 이제 ${n}쪽입니다.`,
  pagesExpired: '오래된 쪽 정리라 되돌릴 수 없습니다.',
  ok: '확인', cancel: '취소',
  noteTitle: '메모', noteLabel: '메모 내용', textTitle: '글 상자', textLabel: '글', sizeLabel: '글자 크기(pt)',
  pickText: '먼저 칠할 글을 고르세요. 고른 뒤에 단추를 누르거나, 이 도구를 켠 채로 글을 고르면 됩니다.',
  added: { highlight: '형광펜을 칠했습니다.', note: '메모를 붙였습니다.', text: '글 상자를 넣었습니다.', ink: '손글씨를 넣었습니다.' },
  erased: '주석을 지웠습니다.', undone: '되돌렸습니다.', redone: '다시 실행했습니다.', nothing: '되돌릴 것이 없습니다.',
  opFailed: '이 편집을 적용하지 못했습니다.', field: '폼 칸',
  saving: '저장 중…', saved: (n) => `${n} 저장했습니다.`, saveCancelled: '저장을 취소했습니다.', saveFailed: '저장하지 못했습니다.',
  verifyFail: '저장한 파일을 다시 열어 확인하니 내용이 맞지 않아 저장하지 않았습니다.',
  discardTitle: '저장하지 않은 변경 내용이 있습니다', discard: '변경 내용 버리기', stay: '계속 편집',
  discardBody: '이 문서를 닫으면 저장하지 않은 주석과 폼 값이 사라집니다.',
  saveName: 'PDF 문서',
};
const COLORS = { highlight: '#ffeb00', note: '#ffeb00', text: '#000000', ink: '#e00000' };

const svgIcon = (d) => `<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d="${d}" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
const ICON = {
  undo: svgIcon('M6 4L3 7l3 3M3 7h6a4 4 0 010 8H7'), redo: svgIcon('M10 4l3 3-3 3M13 7H7a4 4 0 000 8h2'),
  save: svgIcon('M3 2.5h8l2.5 2.5v8.5H3zM5.5 2.5v3.5h5V2.5M5.5 13.5v-4h5v4'),
  select: svgIcon('M3 2.5l9 5-4 1-1.5 4z'),
  highlight: svgIcon('M9.5 2.5l4 4-6 6H3.5v-4zM2 14.5h12'),
  note: svgIcon('M2.5 2.5h11v8h-5l-3 3v-3h-3z'),
  text: svgIcon('M3 3.5h10M8 3.5v9.5M6 13h4'),
  ink: svgIcon('M2 12c2-5 4-7 5-5s0 5 2 4 3-6 5-7'),
  erase: svgIcon('M6 13.5h8M2.5 9.5l6-6 5 5-5 5h-3z'),
  pages: svgIcon('M2.5 2.5h4.5v5H2.5zM9 2.5h4.5v5H9zM2.5 9.5h4.5v4H2.5zM9 9.5h4.5v4H9z'),
};
const hex = (c) => [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16));

export class PdfEditor {
  /** @param {{viewer, stage, worker, bar: HTMLElement, fileName: string, status: (m: string) => void, onDirty: (d: boolean) => void}} env */
  constructor(env) {
    Object.assign(this, env);
    this.dirty = false; this.active = false;
    this.tool = 'select';
    this.colors = { ...COLORS };
    this.penWidth = 4;
    this.q = Promise.resolve();
    this.undoStack = []; this.redoStack = [];
    this.annots = new Map();   // 이번에 넣은 주석: 키 → { page, rect(쪽 px), kind, note }
    this.gone = new Map();     // 지운 주석(되돌리기용)
    this.values = new Map();   // 폼 칸 id → 지금 값
    this.layers = new Map();   // 쪽 → 편집 층
    this.formsLoaded = new Map();   // 쪽 → 폼 칸 목록(Promise)
    this.cleanups = [];
    this.#buildToolbar();
    this.#bind();
  }

  // ── 시작·끝 ───────────────────────────────────────────────────────
  start() {
    this.active = true;
    this.bar.hidden = false;
    document.body.dataset.editing = 'pdf';
    this.#setTool(this.tool);
    this.#buildLayers();
  }
  stop() {
    this.active = false;
    this.bar.hidden = true;
    delete document.body.dataset.editing; delete document.body.dataset.pdfTool;
    if (document.activeElement?.classList?.contains('pdf-field')) document.activeElement.blur();
    this.io?.disconnect(); this.io = null;
    for (const l of this.layers.values()) l.remove();
    this.layers.clear(); this.formsLoaded.clear();
  }
  dispose() {
    this.stop();
    for (const [t, type, fn, o] of this.cleanups) t.removeEventListener(type, fn, o);
    this.cleanups = [];
    this.bar.replaceChildren();
  }
  /** PDF 편집은 문서를 다시 조판하지 않으므로 느린 문서라고 따로 묻지 않는다. */
  async confirmSlow() { return true; }
  async confirmDiscard() {
    if (!this.dirty) return true;
    return this.#ask(T.discardTitle, [T.discardBody], T.discard, T.stay);
  }

  #on(t, type, fn, o) { t.addEventListener(type, fn, o); this.cleanups.push([t, type, fn, o]); }
  #setDirty(d) { if (this.dirty !== d) { this.dirty = d; this.onDirty?.(d); } }
  /** 작업을 하나씩 차례로 실행한다(Worker 요청이 서로 엇갈리지 않게). */
  #run(fn) {
    const p = this.q.then(fn);
    this.q = p.catch(() => {});
    this.busy = (this.busy ?? 0) + 1; document.body.dataset.editBusy = '1';   // 시험이 "처리가 끝났는지" 볼 수 있게 한다(editor.js와 같다)
    this.q.then(() => { if (--this.busy === 0) delete document.body.dataset.editBusy; });
    return p;
  }
  #req(type, payload = {}) { return this.worker.request(type, payload); }

  // ── 도구줄 ───────────────────────────────────────────────────────
  #btn(cls, title, onClick, html) {
    const b = document.createElement('button');
    b.type = 'button'; b.className = `btn ${cls}`.trim(); b.title = title; b.setAttribute('aria-label', title);
    b.innerHTML = html;
    b.addEventListener('pointerdown', (e) => e.preventDefault());   // 글 선택이 사라지지 않게
    b.addEventListener('click', onClick);
    return b;
  }
  #buildToolbar() {
    const bar = this.bar;
    bar.replaceChildren();
    bar.setAttribute('role', 'toolbar'); bar.setAttribute('aria-label', T.toolbar);
    const row = document.createElement('div'); row.className = 'edit-tabs';
    const hg = document.createElement('div'); hg.className = 'group'; hg.setAttribute('role', 'group');
    this.undoBtn = this.#btn('icon', T.undo, () => this.undo(), ICON.undo);
    this.redoBtn = this.#btn('icon', T.redo, () => this.redo(), ICON.redo);
    hg.append(this.undoBtn, this.redoBtn);
    const tg = document.createElement('div'); tg.className = 'group'; tg.setAttribute('role', 'group');
    this.toolBtns = {};
    for (const [k, [label, title]] of Object.entries(T.tools)) {
      const b = this.#btn('ic', `${label}: ${title}`, () => this.#pickTool(k), `${ICON[k]}<span>${label}</span>`);
      b.dataset.tool = k; b.setAttribute('aria-pressed', 'false');
      this.toolBtns[k] = b; tg.append(b);
    }
    this.colorIn = document.createElement('input');
    this.colorIn.type = 'color'; this.colorIn.className = 'edit-color'; this.colorIn.title = T.color; this.colorIn.setAttribute('aria-label', T.color);
    this.colorIn.addEventListener('input', () => { if (this.colors[this.tool]) this.colors[this.tool] = this.colorIn.value; });
    this.widthSel = document.createElement('select');
    this.widthSel.className = 'select'; this.widthSel.title = T.width; this.widthSel.setAttribute('aria-label', T.width);
    for (const [v, t] of T.widths) { const o = document.createElement('option'); o.value = v; o.textContent = t; this.widthSel.append(o); }
    this.widthSel.value = String(this.penWidth);
    this.widthSel.addEventListener('change', () => { this.penWidth = Number(this.widthSel.value) || 4; });
    const cap = this.cap = document.createElement('span'); cap.className = 'edit-cap'; cap.textContent = T.scope;
    const sp = document.createElement('span'); sp.className = 'spacer';
    this.pagesBtn = this.#btn('ic', `${T.pages[0]}: ${T.pages[1]}`, () => this.organize(), `${ICON.pages}<span>${T.pages[0]}</span>`);
    this.pagesBtn.dataset.tool = 'pages';
    this.saveBtn = this.#btn('primary ic', T.saveTitle, () => this.save(), `${ICON.save}<span>${T.save}</span>`);
    row.append(hg, tg, this.colorIn, this.widthSel, this.pagesBtn, cap, sp, this.saveBtn);
    bar.append(row);
    this.#syncUndo();
  }
  #syncUndo() { this.undoBtn.disabled = !this.undoStack.length; this.redoBtn.disabled = !this.redoStack.length; }

  /** 형광펜·메모 단추는 글이 골라져 있으면 바로 칠한다. 아니면 그 도구를 켠다. */
  #pickTool(k) {
    if ((k === 'highlight' || k === 'note') && this.#selectionRects()) { this.#setTool(k); this.#markSelection(k); return; }
    this.#setTool(this.tool === k && k !== 'select' ? 'select' : k);
    if (k === 'highlight' || k === 'note') this.status(T.tools[k][1]);
  }
  #setTool(k) {
    this.tool = k;
    for (const [n, b] of Object.entries(this.toolBtns)) b.setAttribute('aria-pressed', String(n === k));
    if (this.active) document.body.dataset.pdfTool = k;
    this.colorIn.hidden = !this.colors[k];
    if (this.colors[k]) this.colorIn.value = this.colors[k];
    this.widthSel.hidden = k !== 'ink';
    for (const p of this.layers.keys()) this.#drawBoxes(p);
  }

  // ── 쪽 위의 편집 층 ───────────────────────────────────────────────
  #buildLayers() {
    this.io = new IntersectionObserver((entries) => {
      for (const en of entries) if (en.isIntersecting) this.#loadForms(Number(en.target.dataset.index));
    }, { root: this.stage, rootMargin: '60% 0px' });
    this.viewer.pageEls.forEach((el, i) => {
      const size = this.viewer.sizes[i];
      const layer = document.createElement('div');
      layer.className = 'pdf-edit-layer';
      layer.dataset.page = String(i);
      layer.style.width = `${size.w}px`; layer.style.height = `${size.h}px`;
      el.append(layer);
      this.layers.set(i, layer);
      this.#drawBoxes(i);
      this.io.observe(el);
    });
  }

  /** 쪽 좌표(쪽 px). 편집 층은 --zoom으로 늘린 쪽 px 크기라 getBoundingClientRect를 배율로 나눈다. */
  #pagePoint(page, e) {
    const r = this.viewer.pageEls[page].getBoundingClientRect();
    const z = this.viewer.zoom;
    return [(e.clientX - r.left) / z, (e.clientY - r.top) / z];
  }

  // 이번에 넣은 주석의 자리: 지우기 도구에서는 누를 상자, 메모에는 내용을 보는 표시
  #drawBoxes(page) {
    const layer = this.layers.get(page);
    if (!layer) return;
    for (const b of layer.querySelectorAll('.pdf-annot-box, .pdf-note-mark')) b.remove();
    for (const [key, a] of this.annots) {
      if (a.page !== page) continue;
      const [x, y, w, h] = a.rect;
      if (this.tool === 'erase') {
        const b = document.createElement('button');
        b.type = 'button'; b.className = 'pdf-annot-box'; b.dataset.key = key;
        b.title = T.tools.erase[0]; b.setAttribute('aria-label', `${T.tools.erase[0]}: ${T.added[a.kind] ?? ''}`);
        Object.assign(b.style, { left: `${x}px`, top: `${y}px`, width: `${Math.max(6, w)}px`, height: `${Math.max(6, h)}px` });
        b.addEventListener('click', (e) => { e.stopPropagation(); this.#erase(key); });
        layer.append(b);
      } else if (a.note) {
        const m = document.createElement('span');
        m.className = 'pdf-note-mark'; m.title = a.note; m.setAttribute('role', 'note'); m.setAttribute('aria-label', `${T.noteTitle}: ${a.note}`);
        Object.assign(m.style, { left: `${x + w}px`, top: `${y}px` });
        layer.append(m);
      }
    }
  }

  // ── 폼 ───────────────────────────────────────────────────────────
  #loadForms(page) {
    if (this.formsLoaded.has(page)) return;
    const p = this.#run(() => this.#req('forms', { page })).then((r) => {
      const layer = this.layers.get(page);
      if (!layer || !this.active) return;
      for (const f of r.fields) this.#buildField(page, layer, f);
    }).catch((e) => { console.warn('forms', e); });
    this.formsLoaded.set(page, p);
  }

  #buildField(page, layer, f) {
    this.values.set(f.id, f.value);
    if (f.readOnly) return;   // 읽기 전용 칸은 그림 그대로 둔다
    let el;
    if (f.type === 'text') {
      el = document.createElement(f.multiLine ? 'textarea' : 'input');
      if (!f.multiLine) el.type = 'text';
      el.value = f.value;
      if (f.maxLen > 0) el.maxLength = f.maxLen;
      el.spellcheck = false;
      const fs = f.fontSize > 0 ? f.fontSize * PX : Math.min(16, Math.max(8, (f.multiLine ? 14 : f.rect[3] * 0.62)));
      el.style.fontSize = `${fs}px`;
      el.addEventListener('change', () => this.#commitField(page, f.id, el.value));
    } else if (f.type === 'check' || f.type === 'radio') {
      el = document.createElement('input');
      el.type = f.type === 'check' ? 'checkbox' : 'radio';
      if (f.type === 'radio') el.name = `pdf-radio-${f.name}`;
      el.checked = !!f.value;
      el.addEventListener('change', () => this.#commitField(page, f.id, el.checked));
    } else {
      el = document.createElement('select');
      el.multiple = f.multiSelect;
      if (!f.combo) el.size = Math.max(2, Math.min(f.options.length, 8));
      for (const o of f.options) {
        const opt = document.createElement('option'); opt.value = o.value; opt.textContent = o.label; opt.selected = f.value.includes(o.value);
        el.append(opt);
      }
      if (!f.multiSelect && f.combo && !f.value.length) el.selectedIndex = -1;
      el.addEventListener('change', () => this.#commitField(page, f.id, [...el.selectedOptions].map((o) => o.value)));
    }
    el.className = `pdf-field pdf-${f.type}`;
    el.dataset.id = f.id;
    el.title = f.name || T.field;
    el.setAttribute('aria-label', f.name || T.field);
    const [x, y, w, h] = f.rect;
    Object.assign(el.style, { left: `${x}px`, top: `${y}px`, width: `${w}px`, height: `${h}px` });
    layer.append(el);
  }

  #commitField(page, id, value) {
    const old = this.values.get(id);
    if (JSON.stringify(old) === JSON.stringify(value)) return;
    this.#run(async () => {
      const r = await this.#req('setField', { field: id, value });
      const items = r.changed.map((c) => ({ id: c.id, old: this.values.get(c.id), now: c.value }));
      this.#applyValues(r.changed);
      this.#push({ t: 'field', page, items });
      this.viewer.refreshPages([page]);
    }).catch((e) => { console.warn('setField', e); this.status(T.opFailed); this.#showValue(id); });
  }
  #applyValues(list) {
    for (const { id, value } of list) { this.values.set(id, value); this.#showValue(id); }
  }
  /** 화면의 폼 칸을 지금 값에 맞춘다(라디오의 다른 칸, 되돌리기 뒤). */
  #showValue(id) {
    const v = this.values.get(id);
    for (const layer of this.layers.values()) {
      const el = layer.querySelector(`.pdf-field[data-id="${CSS.escape(id)}"]`);
      if (!el) continue;
      if (el.type === 'checkbox' || el.type === 'radio') el.checked = !!v;
      else if (el.tagName === 'SELECT') for (const o of el.options) o.selected = Array.isArray(v) && v.includes(o.value);
      else el.value = v ?? '';
    }
  }

  // ── 주석 넣기 ────────────────────────────────────────────────────
  /** 지금 고른 글의 사각형을 쪽별로 모은다(쪽 px). 없으면 null. */
  #selectionRects() {
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || !sel.rangeCount) return null;
    const pages = [...new Set([...this.viewer.visible, this.viewer.current])].filter((i) => this.viewer.pageEls[i]);
    const boxes = pages.map((i) => [i, this.viewer.pageEls[i].getBoundingClientRect()]);
    const z = this.viewer.zoom;
    const raw = [];
    for (let k = 0; k < sel.rangeCount; k++) {
      const range = sel.getRangeAt(k);
      const anc = range.commonAncestorContainer;
      const host = anc.nodeType === 1 ? anc : anc.parentElement;
      if (!host?.closest('.page') && !host?.closest('.pages')) continue;   // 쪽 밖(도구줄 등)의 선택은 쓰지 않는다
      for (const cr of range.getClientRects()) {
        if (cr.width < 1 || cr.height < 1) continue;
        const cx = cr.left + cr.width / 2, cy = cr.top + cr.height / 2;
        const hit = boxes.find(([, b]) => cx >= b.left && cx <= b.right && cy >= b.top && cy <= b.bottom);
        if (!hit) continue;
        const [i, b] = hit;
        const s = this.viewer.sizes[i];
        const x1 = Math.max(0, (cr.left - b.left) / z), y1 = Math.max(0, (cr.top - b.top) / z);
        const x2 = Math.min(s.w, (cr.right - b.left) / z), y2 = Math.min(s.h, (cr.bottom - b.top) / z);
        if (x2 - x1 >= 0.5 && y2 - y1 >= 0.5) raw.push({ page: i, r: [x1, y1, x2 - x1, y2 - y1] });
      }
    }
    // 요소 상자와 그 안의 글 상자가 겹쳐 나온다: 다른 상자를 품은 큰 상자는 뺀다(같은 상자는 하나만 남긴다)
    const inside = (a, b) => a[0] >= b[0] - 1 && a[1] >= b[1] - 1 && a[0] + a[2] <= b[0] + b[2] + 1 && a[1] + a[3] <= b[1] + b[3] + 1;
    const keep = raw.filter((a, ia) => !raw.some((b, ib) => ib !== ia && b.page === a.page && inside(b.r, a.r) && (!inside(a.r, b.r) || ib < ia)));
    if (!keep.length) return null;
    const byPage = new Map();
    for (const { page, r } of keep) { if (!byPage.has(page)) byPage.set(page, []); byPage.get(page).push(r); }
    return byPage;
  }

  async #markSelection(kind) {
    if (this.marking) return;   // 두 번 누름(낱말 고르기) 등으로 겹쳐 불려도 한 번만
    this.marking = true;
    try { await this.#markSelectionNow(kind); } finally { this.marking = false; }
  }
  async #markSelectionNow(kind) {
    const byPage = this.#selectionRects();
    if (!byPage) { this.status(T.pickText); return; }
    let note = '';
    if (kind === 'note') {
      const v = await askForm(T.noteTitle, [{ key: 'note', label: T.noteLabel, type: 'textarea', value: '' }], { ok: T.ok, cancel: T.cancel });
      if (!v || !v.note.trim()) return;
      note = v.note;
    }
    window.getSelection()?.removeAllRanges();
    const color = hex(this.colors[kind]);
    await this.#addMany(kind, [...byPage].map(([page, rects], n) => ({ page, kind: 'highlight', rects, color, opacity: 0.4, note: n === 0 ? note : '' })), note);
  }

  async #addMany(kind, list, note = '') {
    return this.#run(async () => {
      const keys = [];
      try {
        for (const m of list) {
          const r = await this.#req('addAnnot', m);
          this.annots.set(r.key, { page: r.page, rect: r.rect, kind, note: m.note || '' });
          keys.push(r.key);
        }
      } finally {
        if (keys.length) {
          this.#push({ t: 'add', keys });
          const pages = [...new Set(keys.map((k) => this.annots.get(k).page))];
          for (const p of pages) this.#drawBoxes(p);
          this.viewer.refreshPages(pages);
        }
      }
      this.status(T.added[kind]);
      return note;
    }).catch((e) => { console.warn('addAnnot', e); this.status(T.opFailed); });
  }

  async #addText(page, x, y) {
    const v = await askForm(T.textTitle, [
      { key: 'text', label: T.textLabel, type: 'textarea', value: '' },
      { key: 'size', label: T.sizeLabel, type: 'number', value: 12, min: 6, max: 72 },
    ], { ok: T.ok, cancel: T.cancel });
    if (!v || !v.text.trim()) return;
    const fs = v.size * PX;   // 쪽 px
    const ctx = (PdfEditor.measure ??= document.createElement('canvas').getContext('2d'));
    ctx.font = `${fs}px sans-serif`;
    const lines = v.text.replace(/\r\n?/g, '\n').split('\n');
    const s = this.viewer.sizes[page];
    const w = Math.min(Math.max(...lines.map((l) => ctx.measureText(l).width)) + fs * 0.6, s.w - x);
    const h = Math.min(lines.length * fs * 1.35 + fs * 0.3, s.h - y);
    if (w < 4 || h < 4) return;
    await this.#addMany('text', [{ page, kind: 'freetext', box: [x, y, w, h], text: v.text, fontSize: v.size, color: hex(this.colors.text) }]);
  }

  // 손글씨: 누른 채 끄는 동안 SVG로 미리 보이고, 뗄 때 주석 하나가 된다
  #inkDown(page, e) {
    const layer = this.layers.get(page);
    const s = this.viewer.sizes[page];
    const NS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('class', 'pdf-ink-preview'); svg.setAttribute('viewBox', `0 0 ${s.w} ${s.h}`);
    const line = document.createElementNS(NS, 'polyline');
    line.setAttribute('fill', 'none'); line.setAttribute('stroke', this.colors.ink); line.setAttribute('stroke-width', String(this.penWidth));
    line.setAttribute('stroke-linecap', 'round'); line.setAttribute('stroke-linejoin', 'round');
    svg.append(line); layer.append(svg);
    const pts = [...this.#pagePoint(page, e)];
    const draw = () => line.setAttribute('points', pts.join(' '));
    draw();
    layer.setPointerCapture(e.pointerId);
    const move = (ev) => {
      if (ev.pointerId !== e.pointerId) return;
      const [x, y] = this.#pagePoint(page, ev);
      const lx = pts[pts.length - 2], ly = pts[pts.length - 1];
      if (Math.hypot(x - lx, y - ly) >= 1.5 && pts.length < 8000) { pts.push(Math.min(s.w, Math.max(0, x)), Math.min(s.h, Math.max(0, y))); draw(); }
    };
    const up = (ev) => {
      if (ev.pointerId !== e.pointerId) return;
      layer.removeEventListener('pointermove', move); layer.removeEventListener('pointerup', up); layer.removeEventListener('pointercancel', up);
      if (pts.length === 2) pts.push(pts[0] + 0.5, pts[1] + 0.5);   // 점 하나도 보이게
      // 미리보기는 쪽이 새로 그려질 때 걷는다
      const img = this.viewer.pageEls[page].querySelector('img');
      const clear = () => svg.remove();
      img?.addEventListener('load', clear, { once: true });
      setTimeout(clear, 4000);
      this.#addMany('ink', [{ page, kind: 'ink', strokes: [pts], color: hex(this.colors.ink), thickness: this.penWidth, opacity: 1 }]);
    };
    layer.addEventListener('pointermove', move); layer.addEventListener('pointerup', up); layer.addEventListener('pointercancel', up);
  }

  #erase(key) {
    this.#run(async () => {
      const r = await this.#req('removeAnnot', { key });
      this.gone.set(key, this.annots.get(key)); this.annots.delete(key);
      this.#push({ t: 'remove', keys: [key] });
      this.#drawBoxes(r.page);
      this.viewer.refreshPages([r.page]);
      this.status(T.erased);
    }).catch((e) => { console.warn('removeAnnot', e); this.status(T.opFailed); });
  }

  // ── 되돌리기 ─────────────────────────────────────────────────────
  #push(op) { this.undoStack.push(op); this.redoStack = []; this.#setDirty(true); this.#syncUndo(); }
  undo() { return this.#step(this.undoStack, this.redoStack, true); }
  redo() { return this.#step(this.redoStack, this.undoStack, false); }
  #step(from, to, back) {
    return this.#run(async () => {
      const op = from.pop();
      if (!op) { this.status(T.nothing); return; }
      const pages = new Set();
      if (op.t === 'pages') {
        // 쪽 정리(4-3-3)를 되돌리면 문서가 통째로 바뀐다: 그 전후의 주석·폼 기록은 더 쓸 수 없다
        const r = await this.#req('pagesUndo', { history: op.history, back });
        this.#replacePages(r);
        to.push(op);
        this.#setDirty(true);
        this.#syncUndo();
        this.status(back ? T.undone : T.redone);
        return;
      }
      if (op.t === 'field') {
        for (const it of back ? [...op.items].reverse() : op.items) {
          const r = await this.#req('setField', { field: it.id, value: back ? it.old : it.now });
          this.#applyValues(r.changed);
        }
        pages.add(op.page);
      } else {
        const removing = (op.t === 'add') === back;
        for (const key of op.keys) {
          const r = await this.#req(removing ? 'removeAnnot' : 'restoreAnnot', { key });
          if (removing) { this.gone.set(key, this.annots.get(key)); this.annots.delete(key); } else { this.annots.set(key, this.gone.get(key)); this.gone.delete(key); }
          pages.add(r.page);
        }
        for (const p of pages) this.#drawBoxes(p);
      }
      to.push(op);
      this.#setDirty(true);
      this.#syncUndo();
      this.viewer.refreshPages([...pages]);
      this.status(back ? T.undone : T.redone);
    }).catch((e) => { console.warn('undo', e); this.status(/history expired/.test(e?.message) ? T.pagesExpired : T.opFailed); this.#syncUndo(); });
  }

  // ── 쪽 정리(4-3-3) ───────────────────────────────────────────────
  async organize() {
    if (this.organizing || !this.active) return;
    this.organizing = true;
    if (document.activeElement?.classList?.contains('pdf-field')) document.activeElement.blur();
    try {
      const info = await this.#run(() => this.#req('pagesInfo'));
      if (info.locked) { this.status(T.pagesLocked); return; }
      // 대화상자가 열린 동안 다른 편집 요청이 끼어들지 않게 대기열 안에서 연다
      const r = await this.#run(() => openOrganizer({
        worker: this.worker, sizes: this.viewer.sizes.map((s) => ({ ...s })), fileName: this.fileName, signed: info.signed,
        status: this.status, write: (b, n) => this.#write(b, n), ask: (...a) => this.#ask(...a),
      }));
      if (!r) return;
      this.#replacePages(r);
      this.#push({ t: 'pages', history: r.history });
      this.status(T.pagesDone(r.pageCount));
    } catch (e) {
      console.warn('organize', e); this.status(T.opFailed);
    } finally {
      this.organizing = false;
    }
  }

  /** 쪽이 통째로 바뀌었다(쪽 정리를 적용하거나 되돌림): 화면·편집 층·기록을 새 문서에 맞춘다. */
  #replacePages(r) {
    this.io?.disconnect(); this.io = null;
    for (const l of this.layers.values()) l.remove();
    this.layers.clear(); this.formsLoaded.clear();
    // 이번에 넣은 주석과 폼 값은 이제 파일 안에 있다(쪽과 함께 옮겨졌다). 주석·폼 되돌리기 기록은 비운다
    this.annots.clear(); this.gone.clear(); this.values.clear();
    for (const s of [this.undoStack, this.redoStack]) { const keep = s.filter((o) => o.t === 'pages'); s.length = 0; s.push(...keep); }
    this.cap.textContent = T.pagesScope;
    this.viewer.dropText?.();
    this.viewer.refresh(r.sizes, { from: 0 });
    if (this.active) this.#buildLayers();
    this.onPages?.();
  }

  // ── 입력 연결 ────────────────────────────────────────────────────
  #bind() {
    // 그리기·글 상자·지우기 도구: 편집 층이 누름을 받는다
    this.#on(this.stage, 'pointerdown', (e) => {
      if (!this.active || e.button !== 0) return;
      const layer = e.target.closest?.('.pdf-edit-layer');
      if (!layer || e.target !== layer) return;
      const page = Number(layer.dataset.page);
      if (this.tool === 'ink') { e.preventDefault(); this.#inkDown(page, e); }
      else if (this.tool === 'text') { e.preventDefault(); const [x, y] = this.#pagePoint(page, e); this.#addText(page, x, y); }
    });
    // 형광펜·메모 도구: 글을 다 고르면(손을 떼면) 칠한다
    this.#on(document, 'pointerup', (e) => {
      if (!this.active || (this.tool !== 'highlight' && this.tool !== 'note')) return;
      if (!e.target.closest?.('.pages')) return;
      setTimeout(() => { if (this.#selectionRects()) this.#markSelection(this.tool); }, 0);
    });
    this.#on(window, 'keydown', (e) => {
      if (!this.active) return;
      const mod = e.ctrlKey || e.metaKey;
      const k = e.key.toLowerCase();
      if (mod && k === 's') { e.preventDefault(); this.save(); return; }
      const typing = /^(INPUT|SELECT|TEXTAREA)$/.test(document.activeElement?.tagName ?? '') || document.querySelector('dialog[open]');
      if (typing) return;   // 폼 칸 안의 Ctrl+Z는 브라우저가 칸 안의 글을 되돌린다
      if (mod && k === 'z' && !e.shiftKey) { e.preventDefault(); this.undo(); }
      else if (mod && (k === 'y' || (k === 'z' && e.shiftKey))) { e.preventDefault(); this.redo(); }
      else if (e.key === 'Escape' && this.tool !== 'select') { e.preventDefault(); this.#setTool('select'); }
    });
  }

  // ── 저장 ─────────────────────────────────────────────────────────
  async save() {
    if (this.saving || document.body.dataset.organizer) return;   // 쪽 정리 화면이 열린 동안은 저장하지 않는다
    this.saving = true;
    this.saveBtn.disabled = true;
    // 쓰는 중인 폼 칸의 값을 먼저 넣는다(change가 대기열에 들어간 뒤 저장이 그 뒤에 선다)
    if (document.activeElement?.classList?.contains('pdf-field')) document.activeElement.blur();
    this.status(T.saving);
    try {
      const r = await this.#run(() => this.#req('save'));
      const blob = new Blob([r.bytes], { type: 'application/pdf' });
      const where = await this.#write(blob, `${this.fileName.replace(/\.pdf$/i, '')} (편집).pdf`);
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

  /** 파일로 쓴다. 저장 위치 선택(File System Access API)이 되면 그것을, 아니면 다운로드를 쓴다. 취소하면 null. */
  async #write(blob, name) {
    if (typeof window.showSaveFilePicker === 'function') {
      try {
        const h = await window.showSaveFilePicker({ suggestedName: name, types: [{ description: T.saveName, accept: { 'application/pdf': ['.pdf'] } }] });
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

  /** 확인 대화상자. 계속하면 true. */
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

export function createEditor(env) { return new PdfEditor(env); }
