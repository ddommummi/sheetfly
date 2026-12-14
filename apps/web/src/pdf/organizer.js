// PDF 쪽 정리 화면(4-3-3): 축소판을 보며 쪽을 고르고, 돌리고, 지우고, 순서를 바꾸고, 다른 PDF의 쪽을 넣는다.
// 화면은 쪽 계획([{ src, page, rot }])만 만든다. "적용"을 누르면 PDF Worker가 PDFium으로 새 PDF를 만들고 pdf.js로 쪽마다
// 확인한 뒤에만 그 문서로 바꾼다(src/pdf-worker.js, src/pdf/pages.js). "고른 쪽 따로 저장"(나누기)은 지금 문서를 바꾸지 않는다.
// PDF 편집 화면(src/pdf-editor.js)이 "쪽 정리" 단추로 연다. 이 파일도 그 편집 화면과 함께 지연 로딩된다.
import { askForm } from '../ed-ui.js';

const T = {
  title: '쪽 정리',
  hint: '쪽을 눌러 고르고(Ctrl·Shift로 여러 쪽), 끌어서 순서를 바꿉니다. 적용하기 전까지 문서는 그대로입니다.',
  list: '쪽 목록',
  rotL: ['왼쪽으로 돌리기', '고른 쪽을 왼쪽으로 90도 돌립니다 (Shift+R)'],
  rotR: ['오른쪽으로 돌리기', '고른 쪽을 오른쪽으로 90도 돌립니다 (R)'],
  earlier: ['앞으로', '고른 쪽을 한 칸 앞으로 옮깁니다 (Alt+←)'],
  later: ['뒤로', '고른 쪽을 한 칸 뒤로 옮깁니다 (Alt+→)'],
  del: ['지우기', '고른 쪽을 뺍니다 (Delete)'],
  insert: ['PDF 넣기', '다른 PDF의 쪽을 고른 쪽 뒤(없으면 끝)에 넣습니다'],
  extract: ['고른 쪽 저장', '고른 쪽만 새 PDF로 저장합니다(지금 문서는 그대로)'],
  undo: ['되돌리기', '쪽 정리 화면에서 한 일을 되돌립니다 (Ctrl+Z)'],
  apply: '적용', cancel: '취소', ok: '확인',
  page: (n) => `${n}쪽`,
  srcPage: (name, n) => `${name} ${n}쪽`,
  count: (n, sel) => `${n}쪽${sel ? ` · ${sel}쪽 고름` : ''}`,
  empty: '남은 쪽이 없습니다. 적어도 한 쪽은 있어야 적용할 수 있습니다.',
  pickFirst: '먼저 쪽을 고르세요.',
  working: (stage, done, total) => `${{ load: '편집 엔진을 받는 중', check: '원본 쪽 확인 중', apply: '새 PDF 만드는 중', verify: '결과 확인 중' }[stage] ?? '처리 중'}… ${total ? `${Math.min(100, Math.round((done / total) * 100))}%` : ''}`,
  loadingEngine: '편집 엔진을 받는 중…',
  pwTitle: (name) => `${name}의 열기 암호`, pwLabel: '암호', pwWrong: '암호가 맞지 않습니다. 다시 넣어 주세요.',
  notPdf: 'PDF 파일이 아닙니다.', srcFailed: '이 PDF를 읽지 못했습니다.', srcLocked: '작성자가 쪽 가져가기를 막아 둔 PDF라 넣을 수 없습니다.',
  tooMany: '한 번에 넣을 수 있는 PDF 수를 넘었습니다.',
  failed: '쪽 정리를 적용하지 못했습니다. 문서는 그대로입니다.',
  verifyFail: '만든 PDF를 다시 열어 확인하니 내용이 맞지 않아 적용하지 않았습니다. 문서는 그대로입니다.',
  locked: '작성자가 쪽 바꾸기를 막아 둔 문서입니다.',
  extractFailed: '고른 쪽을 저장하지 못했습니다.',
  signTitle: '전자 서명이 있는 문서입니다',
  signBody: ['쪽을 바꾸면 문서 안의 서명이 더는 맞지 않게 됩니다(서명이 깨진 것으로 보입니다).', '원본 파일은 그대로 남습니다.'],
  signYes: '그래도 적용', signNo: '돌아가기',
  rotated: (k) => `${k * 90}도 돌림`,
};

const svgIcon = (d) => `<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d="${d}" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
const ICON = {
  rotL: svgIcon('M3 3v3.5h3.5M3.4 6.4A5 5 0 1 1 3 9'),
  rotR: svgIcon('M13 3v3.5H9.5M12.6 6.4A5 5 0 1 0 13 9'),
  earlier: svgIcon('M10 3L5 8l5 5'), later: svgIcon('M6 3l5 5-5 5'),
  del: svgIcon('M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.7 9h5.6l.7-9'),
  insert: svgIcon('M4 2.5h5l3 3v8H4zM8 7v5M5.5 9.5h5'),
  extract: svgIcon('M4 2.5h5l3 3v8H4zM8 12V7M5.5 9.5 8 12l2.5-2.5'),
  undo: svgIcon('M6 4L3 7l3 3M3 7h6a4 4 0 010 8H7'),
};
const THUMB = 120;   // 축소판 긴 변(CSS px)

/**
 * 쪽 정리 화면을 연다. 적용하면 Worker의 결과({ pageCount, sizes, history })를, 그냥 닫으면 null을 돌려준다.
 * @param {{ worker, sizes: {w:number,h:number}[], fileName: string, signed: boolean, status: (m: string) => void,
 *   write: (blob: Blob, name: string) => Promise<string|null>, ask: (title: string, lines: string[], yes: string, no: string) => Promise<boolean> }} env
 */
export function openOrganizer(env) {
  return new Promise((resolve) => new Organizer(env, resolve).show());
}

class Organizer {
  constructor(env, resolve) {
    Object.assign(this, env);
    this.resolve = resolve;
    this.items = env.sizes.map((_, i) => ({ src: 0, page: i, rot: 0, key: `0:${i}` }));
    this.sel = new Set();
    this.anchor = -1;
    this.focusIdx = 0;
    this.undoStack = [];
    this.srcInfo = new Map([[0, { name: '', sizes: env.sizes }]]);
    this.thumbs = new Map();   // key → objectURL 또는 Promise
    this.busy = false;
  }

  // ── 화면 ─────────────────────────────────────────────────────────
  show() {
    const dlg = this.dlg = document.createElement('dialog');
    dlg.className = 'dialog organizer';
    dlg.setAttribute('aria-labelledby', 'org-title');
    const h = document.createElement('h2'); h.id = 'org-title'; h.textContent = T.title;
    const hint = document.createElement('p'); hint.className = 'org-hint muted'; hint.textContent = T.hint;
    const bar = document.createElement('div'); bar.className = 'org-bar'; bar.setAttribute('role', 'toolbar'); bar.setAttribute('aria-label', T.title);
    const btn = (k, fn) => {
      const b = document.createElement('button');
      b.type = 'button'; b.className = 'btn ic'; b.dataset.org = k;
      b.title = T[k][1]; b.setAttribute('aria-label', T[k][0]);
      b.innerHTML = `${ICON[k]}<span>${T[k][0]}</span>`;
      b.addEventListener('click', fn);
      bar.append(b);
      return b;
    };
    this.btns = {
      rotL: btn('rotL', () => this.rotate(3)), rotR: btn('rotR', () => this.rotate(1)),
      earlier: btn('earlier', () => this.move(-1)), later: btn('later', () => this.move(1)),
      del: btn('del', () => this.remove()),
    };
    const sp = document.createElement('span'); sp.className = 'spacer'; bar.append(sp);
    this.btns.insert = btn('insert', () => this.pickFile());
    this.btns.extract = btn('extract', () => this.extract());
    this.btns.undo = btn('undo', () => this.undo());
    this.grid = document.createElement('div');
    this.grid.className = 'org-grid';
    this.grid.setAttribute('role', 'listbox'); this.grid.setAttribute('aria-multiselectable', 'true'); this.grid.setAttribute('aria-label', T.list);
    this.grid.tabIndex = -1;
    this.info = document.createElement('p'); this.info.className = 'org-info'; this.info.setAttribute('aria-live', 'polite');
    const actions = document.createElement('div'); actions.className = 'dialog-actions';
    this.cancelBtn = document.createElement('button'); this.cancelBtn.type = 'button'; this.cancelBtn.className = 'btn'; this.cancelBtn.textContent = T.cancel;
    this.applyBtn = document.createElement('button'); this.applyBtn.type = 'button'; this.applyBtn.className = 'btn primary'; this.applyBtn.textContent = T.apply;
    this.applyBtn.dataset.org = 'apply';
    actions.append(this.info, this.cancelBtn, this.applyBtn);
    this.fileIn = document.createElement('input'); this.fileIn.type = 'file'; this.fileIn.accept = '.pdf,application/pdf'; this.fileIn.hidden = true;
    this.fileIn.addEventListener('change', () => { const f = this.fileIn.files?.[0]; this.fileIn.value = ''; if (f) this.insert(f); });
    dlg.append(h, hint, bar, this.grid, actions, this.fileIn);

    this.cancelBtn.addEventListener('click', () => this.close(null));
    this.applyBtn.addEventListener('click', () => this.apply());
    dlg.addEventListener('cancel', (e) => { e.preventDefault(); if (!this.busy) this.close(null); });
    dlg.addEventListener('keydown', (e) => this.onKey(e));
    this.bindGrid();
    this.io = new IntersectionObserver((entries) => {
      for (const en of entries) if (en.isIntersecting) this.loadThumb(en.target);
    }, { root: this.grid, rootMargin: '200px 0px' });
    document.body.append(dlg);
    document.body.dataset.organizer = '1';
    dlg.showModal();
    this.draw();
    this.focusCard(0);
  }

  close(result) {
    this.io.disconnect();
    for (const u of this.thumbs.values()) if (typeof u === 'string') URL.revokeObjectURL(u);
    for (const s of this.srcInfo.keys()) if (s) this.worker.request('dropSource', { src: s }).catch(() => {});
    this.dlg.close(); this.dlg.remove();
    delete document.body.dataset.organizer;
    this.resolve(result);
  }

  label(it) {
    return it.src === 0 ? T.page(it.page + 1) : T.srcPage(this.srcInfo.get(it.src).name, it.page + 1);
  }

  /** 쪽 칸을 모두 다시 그린다(축소판 그림은 캐시를 다시 쓴다). */
  draw() {
    this.io.disconnect();
    const frag = document.createDocumentFragment();
    this.items.forEach((it, i) => {
      const c = document.createElement('div');
      c.className = 'org-card';
      c.setAttribute('role', 'option');
      c.setAttribute('aria-selected', String(this.sel.has(it.key)));
      c.tabIndex = i === this.focusIdx ? 0 : -1;
      c.draggable = true;
      c.dataset.idx = String(i); c.dataset.key = it.key;
      if (it.src) c.dataset.inserted = '1';
      const box = document.createElement('div'); box.className = 'org-thumb';
      const sz = this.srcInfo.get(it.src).sizes[it.page];
      const k = THUMB / Math.max(sz.w, sz.h);
      const img = document.createElement('img');
      img.alt = ''; img.draggable = false;
      img.style.width = `${Math.round(sz.w * k)}px`; img.style.height = `${Math.round(sz.h * k)}px`;
      img.style.transform = it.rot ? `rotate(${it.rot * 90}deg)` : '';
      const u = this.thumbs.get(`${it.src}:${it.page}`);
      if (typeof u === 'string') img.src = u;
      box.append(img);
      const cap = document.createElement('span'); cap.className = 'org-cap';
      cap.textContent = `${i + 1}. ${this.label(it)}`;
      c.setAttribute('aria-label', `${i + 1}번째: ${this.label(it)}${it.rot ? `, ${T.rotated(it.rot)}` : ''}`);
      c.append(box, cap);
      frag.append(c);
      this.io.observe(c);
    });
    this.grid.replaceChildren(frag);
    this.sync();
  }

  sync() {
    const n = this.items.length, s = this.sel.size;
    this.info.textContent = n ? T.count(n, s) : T.empty;
    for (const k of ['rotL', 'rotR', 'earlier', 'later', 'del', 'extract']) this.btns[k].disabled = this.busy || !s;
    this.btns.insert.disabled = this.busy;
    this.btns.undo.disabled = this.busy || !this.undoStack.length;
    this.applyBtn.disabled = this.busy || !n;
    this.cancelBtn.disabled = this.busy;
    this.dlg.toggleAttribute('data-busy', this.busy);
  }

  async loadThumb(card) {
    const it = this.items[Number(card.dataset.idx)];
    if (!it || card.dataset.key !== it.key) return;
    const key = `${it.src}:${it.page}`;
    let u = this.thumbs.get(key);
    if (!u) {
      const sz = this.srcInfo.get(it.src).sizes[it.page];
      const scale = (THUMB / Math.max(sz.w, sz.h)) * Math.min(2, window.devicePixelRatio || 1);
      u = this.worker.request('thumb', { src: it.src, page: it.page, scale })
        .then((r) => { const url = URL.createObjectURL(r.png); this.thumbs.set(key, url); return url; })
        .catch(() => { this.thumbs.delete(key); return null; });
      this.thumbs.set(key, u);
    }
    const url = await u;
    if (!url) return;
    for (const c of this.grid.querySelectorAll(`.org-card[data-key="${it.key}"] img`)) c.src = url;
  }

  // ── 고르기 ───────────────────────────────────────────────────────
  focusCard(i) {
    if (!this.items.length) { this.grid.focus(); return; }
    this.focusIdx = Math.max(0, Math.min(this.items.length - 1, i));
    const cards = this.grid.children;
    for (const c of cards) c.tabIndex = -1;
    const c = cards[this.focusIdx];
    if (c) { c.tabIndex = 0; c.focus({ preventScroll: true }); c.scrollIntoView({ block: 'nearest' }); }
  }
  select(i, { toggle = false, range = false } = {}) {
    const it = this.items[i];
    if (!it) return;
    if (range && this.anchor >= 0) {
      if (!toggle) this.sel.clear();
      const [a, b] = [Math.min(this.anchor, i), Math.max(this.anchor, i)];
      for (let k = a; k <= b; k++) this.sel.add(this.items[k].key);
    } else if (toggle) {
      if (this.sel.has(it.key)) this.sel.delete(it.key); else this.sel.add(it.key);
      this.anchor = i;
    } else {
      this.sel.clear(); this.sel.add(it.key); this.anchor = i;
    }
    for (const c of this.grid.children) c.setAttribute('aria-selected', String(this.sel.has(c.dataset.key)));
    this.focusCard(i);
    this.sync();
  }
  selectedIdx() { return this.items.map((it, i) => (this.sel.has(it.key) ? i : -1)).filter((i) => i >= 0); }

  // ── 바꾸기(되돌릴 수 있게 앞 상태를 쌓는다) ──────────────────────
  change(fn) {
    if (this.busy) return;
    this.undoStack.push(this.items.map((it) => ({ ...it })));
    if (this.undoStack.length > 200) this.undoStack.shift();
    fn();
    this.draw();
    const first = this.selectedIdx()[0];
    this.focusCard(first ?? this.focusIdx);
  }
  undo() {
    if (this.busy || !this.undoStack.length) return;
    this.items = this.undoStack.pop();
    const keys = new Set(this.items.map((it) => it.key));
    for (const k of [...this.sel]) if (!keys.has(k)) this.sel.delete(k);
    this.draw();
    this.focusCard(this.focusIdx);
  }
  rotate(by) {
    if (!this.sel.size) { this.status(T.pickFirst); return; }
    this.change(() => { for (const it of this.items) if (this.sel.has(it.key)) it.rot = (it.rot + by) % 4; });
  }
  remove() {
    if (!this.sel.size) { this.status(T.pickFirst); return; }
    const first = this.selectedIdx()[0];
    this.change(() => { this.items = this.items.filter((it) => !this.sel.has(it.key)); this.sel.clear(); });
    this.focusCard(Math.min(first, this.items.length - 1));
  }
  /** 고른 쪽을 한 칸 앞(-1)이나 뒤(+1)로. */
  move(dir) {
    const idx = this.selectedIdx();
    if (!idx.length) { this.status(T.pickFirst); return; }
    if ((dir < 0 && idx[0] === 0) || (dir > 0 && idx[idx.length - 1] === this.items.length - 1)) return;
    this.change(() => {
      const a = this.items;
      const order = dir < 0 ? idx : [...idx].reverse();
      for (const i of order) [a[i], a[i + dir]] = [a[i + dir], a[i]];
    });
  }
  /** 고른 쪽(없으면 끌고 있는 쪽)을 to 자리 앞으로 옮긴다. */
  moveTo(keys, to) {
    this.change(() => {
      const moving = this.items.filter((it) => keys.has(it.key));
      let at = to;
      for (let i = 0; i < to; i++) if (keys.has(this.items[i].key)) at--;
      const rest = this.items.filter((it) => !keys.has(it.key));
      rest.splice(at, 0, ...moving);
      this.items = rest;
    });
  }

  // ── 입력 ─────────────────────────────────────────────────────────
  bindGrid() {
    this.grid.addEventListener('click', (e) => {
      const c = e.target.closest('.org-card');
      if (!c || this.busy) return;
      this.select(Number(c.dataset.idx), { toggle: e.ctrlKey || e.metaKey, range: e.shiftKey });
    });
    let drag = null;
    this.grid.addEventListener('dragstart', (e) => {
      const c = e.target.closest('.org-card');
      if (!c || this.busy) { e.preventDefault(); return; }
      const key = c.dataset.key;
      if (!this.sel.has(key)) this.select(Number(c.dataset.idx));
      drag = new Set(this.sel);
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', key);
    });
    const spot = (e) => {
      const c = e.target.closest('.org-card');
      if (!c) return this.items.length;
      const r = c.getBoundingClientRect();
      return Number(c.dataset.idx) + (e.clientX > r.left + r.width / 2 ? 1 : 0);
    };
    this.grid.addEventListener('dragover', (e) => {
      if (!drag) return;
      e.preventDefault();
      const at = spot(e);
      for (const c of this.grid.children) { c.classList.toggle('drop-before', Number(c.dataset.idx) === at); c.classList.toggle('drop-after', at === this.items.length && Number(c.dataset.idx) === at - 1); }
    });
    const clear = () => { for (const c of this.grid.children) c.classList.remove('drop-before', 'drop-after'); };
    this.grid.addEventListener('dragleave', (e) => { if (!this.grid.contains(e.relatedTarget)) clear(); });
    this.grid.addEventListener('drop', (e) => {
      if (!drag) return;
      e.preventDefault(); clear();
      const keys = drag; drag = null;
      this.moveTo(keys, spot(e));
    });
    this.grid.addEventListener('dragend', () => { drag = null; clear(); });
  }

  /** 한 줄에 몇 칸이 있는지(위·아래 화살표용). */
  perRow() {
    const cards = [...this.grid.children];
    if (cards.length < 2) return 1;
    const top = cards[0].offsetTop;
    const n = cards.findIndex((c) => c.offsetTop !== top);
    return n < 0 ? cards.length : n;
  }

  onKey(e) {
    if (this.busy) return;
    if (!e.target.closest?.('.org-grid, .org-bar') && e.target !== this.dlg) return;
    const mod = e.ctrlKey || e.metaKey;
    const k = e.key;
    if (mod && k.toLowerCase() === 'z') { e.preventDefault(); this.undo(); return; }
    if (mod && k.toLowerCase() === 'a' && e.target.closest?.('.org-grid')) {
      e.preventDefault(); this.sel = new Set(this.items.map((it) => it.key)); this.anchor = 0; this.draw(); this.focusCard(this.focusIdx); return;
    }
    if (!e.target.closest?.('.org-grid')) return;
    const nav = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -this.perRow(), ArrowDown: this.perRow(), Home: -Infinity, End: Infinity }[k];
    if (nav !== undefined) {
      e.preventDefault();
      if (e.altKey && (k === 'ArrowLeft' || k === 'ArrowRight')) { this.move(nav); return; }
      const to = Math.max(0, Math.min(this.items.length - 1, this.focusIdx + (Number.isFinite(nav) ? nav : nav < 0 ? -this.items.length : this.items.length)));
      if (e.shiftKey) this.select(to, { range: true, toggle: mod }); else if (mod) this.focusCard(to); else this.select(to);
      return;
    }
    if (k === ' ' || k === 'Enter') { e.preventDefault(); this.select(this.focusIdx, { toggle: mod || k === ' ' }); return; }
    if (k === 'Delete' || k === 'Backspace') { e.preventDefault(); this.remove(); return; }
    if (k.toLowerCase() === 'r' && !mod) { e.preventDefault(); this.rotate(e.shiftKey ? 3 : 1); }
  }

  // ── 다른 PDF 넣기 ─────────────────────────────────────────────────
  pickFile() { if (!this.busy) this.fileIn.click(); }

  async insert(file) {
    const bytes = await file.arrayBuffer();
    const head = new Uint8Array(bytes, 0, Math.min(1024, bytes.byteLength));
    if (!new TextDecoder('latin1').decode(head).includes('%PDF-')) { this.status(T.notPdf); return; }
    let password = '';
    let wrong = false;
    this.setBusy(true);
    try {
      for (;;) {
        try {
          const r = await this.worker.request('addSource', { buffer: bytes.slice(0), password });
          const sizes = [];
          for (let i = 0; i < r.pageCount; i++) sizes.push({ w: r.sizes[i * 2], h: r.sizes[i * 2 + 1] });
          this.srcInfo.set(r.src, { name: file.name.replace(/\.pdf$/i, ''), sizes });
          const idx = this.selectedIdx();
          const at = idx.length ? idx[idx.length - 1] + 1 : this.items.length;
          const added = sizes.map((_, i) => ({ src: r.src, page: i, rot: 0, key: `${r.src}:${i}` }));
          this.setBusy(false);
          this.change(() => { this.items.splice(at, 0, ...added); this.sel = new Set(added.map((it) => it.key)); this.anchor = at; });
          this.focusCard(at);
          return;
        } catch (e) {
          if (e.code !== 'password_required' && e.code !== 'wrong_password') throw e;
          this.setBusy(false);
          const v = await askForm(T.pwTitle(file.name), [{ key: 'pw', label: T.pwLabel, type: 'text', hint: wrong || e.code === 'wrong_password' ? T.pwWrong : undefined }], { ok: T.ok, cancel: T.cancel });
          if (!v) return;
          password = v.pw; wrong = true;
          this.setBusy(true);
        }
      }
    } catch (e) {
      console.warn('addSource', e);
      this.status(e.code === 'pages_locked' ? T.srcLocked : /too many/.test(e.message) ? T.tooMany : T.srcFailed);
    } finally {
      this.setBusy(false);
    }
  }

  setBusy(b, text) {
    this.busy = b;
    if (text) this.info.textContent = text;
    this.sync();
    if (b && text) this.info.textContent = text;
  }

  plan(items = this.items) { return items.map(({ src, page, rot }) => ({ src, page, rot })); }

  // ── 나누기: 고른 쪽만 새 파일로 ─────────────────────────────────────
  async extract() {
    const idx = this.selectedIdx();
    if (!idx.length) { this.status(T.pickFirst); return; }
    const items = idx.map((i) => this.items[i]);
    this.setBusy(true, T.loadingEngine);
    try {
      const r = await this.worker.request('extract', { plan: this.plan(items) }, [], (p) => { if (p.stage) this.info.textContent = T.working(p.stage, p.done, p.total); });
      this.setBusy(false);
      const base = this.fileName.replace(/\.pdf$/i, '');
      const name = `${base} (${pageRange(items)}).pdf`;
      const where = await this.write(new Blob([r.bytes], { type: 'application/pdf' }), name);
      if (where) this.status(`${where} 저장했습니다.`);
    } catch (e) {
      console.warn('extract', e);
      this.status(e.code === 'pages_failed' && /verify/.test(e.message) ? T.verifyFail : e.code === 'pages_locked' ? T.locked : T.extractFailed);
    } finally {
      this.setBusy(false);
    }
  }

  // ── 적용 ─────────────────────────────────────────────────────────
  async apply() {
    if (!this.items.length) { this.status(T.empty); return; }
    const plan = this.plan();
    const same = plan.length === this.sizes.length && plan.every((e, i) => e.src === 0 && e.page === i && !e.rot);
    if (same) { this.close(null); return; }
    if (this.signed && !(await this.ask(T.signTitle, T.signBody, T.signYes, T.signNo))) return;
    this.setBusy(true, T.loadingEngine);
    try {
      const r = await this.worker.request('organize', { plan }, [], (p) => { if (p.stage) this.info.textContent = T.working(p.stage, p.done, p.total); });
      this.busy = false;
      this.close(r);
    } catch (e) {
      console.warn('organize', e);
      this.setBusy(false);
      const msg = e.code === 'pages_failed' && /verify/.test(e.message) ? T.verifyFail : e.code === 'pages_locked' ? T.locked : T.failed;
      this.status(msg);
      this.info.textContent = msg;
    }
  }
}

/** 새 파일 이름에 넣을 쪽 표시: "쪽 2-4", "쪽 1, 3", 다른 PDF가 섞이면 "쪽 5개". */
export function pageRange(items) {
  if (items.some((it) => it.src !== 0)) return `쪽 ${items.length}개`;
  const n = items.map((it) => it.page + 1);
  const parts = [];
  for (let i = 0; i < n.length; i++) {
    let j = i;
    while (j + 1 < n.length && n[j + 1] === n[j] + 1) j++;
    parts.push(j > i ? `${n[i]}-${n[j]}` : `${n[i]}`);
    i = j;
  }
  const s = `쪽 ${parts.join(', ')}`;
  return s.length > 40 ? `쪽 ${items.length}개` : s;
}
