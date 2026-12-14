// XLSX 격자 편집 화면(4-4, D-067). XLSX에서 "편집"을 누를 때만 불러온다(지연 로딩).
// 표 상태는 DOCX 엔진 Worker 안의 편집 세션(xlsx/session.js)이 갖고, 여기서는 격자(보이는 칸만 그린다), 수식 입력줄,
// 도구줄(되돌리기·굵게·기울임·밑줄·글자 색·채우기·가로 맞춤·숫자 서식·저장), 시트 탭을 맡는다.
// 편집을 끄면 고친 내용으로 쪽 보기를 다시 그린다(Worker의 xlsxRelayout).
// 인터페이스는 다른 편집기와 같다: start · stop · dispose · dirty · active · confirmSlow · confirmDiscard.

const T = {
  toolbar: 'XLSX 편집 도구', undo: '실행 취소 (Ctrl+Z)', redo: '다시 실행 (Ctrl+Y)',
  bold: '굵게 (Ctrl+B)', italic: '기울임 (Ctrl+I)', underline: '밑줄 (Ctrl+U)',
  color: '글자 색', fill: '채우기 색', align: '가로 맞춤', numFmt: '숫자 서식',
  aligns: [['', '맞춤 기본'], ['left', '왼쪽'], ['center', '가운데'], ['right', '오른쪽']],
  numFmts: [['general', '일반'], ['number', '숫자 0.00'], ['thousands', '천 단위 #,##0'], ['won', '원 ₩#,##0'], ['percent', '백분율 %'], ['date', '날짜 yyyy-mm-dd']],
  otherFmt: '다른 서식',
  save: '저장', saveTitle: '다른 이름으로 저장 (Ctrl+S)', saveName: 'Excel 통합 문서',
  name: '칸 주소', fx: '수식 입력줄', grid: '시트 격자', tabs: '시트',
  scope: '원본은 그대로 두고 고친 새 파일로 저장합니다',
  calcLoading: '수식 계산기를 받는 중…', calcFailed: '수식 계산기를 쓸 수 없어 수식 결과를 새로 계산하지 못합니다.',
  calcReady: '수식 계산기를 받았습니다.',
  rich: '서식이 섞인 글이 있던 칸이라 글 서식은 칸 서식 하나로 바뀌었습니다.',
  locked: (why) => `고칠 수 없는 칸입니다: ${why}`,
  undone: '되돌렸습니다.', redone: '다시 실행했습니다.', nothing: '되돌릴 것이 없습니다.',
  opFailed: '이 편집을 적용하지 못했습니다.',
  saving: '저장 중…', saved: (n) => `${n} 저장했습니다.`, saveCancelled: '저장을 취소했습니다.', saveFailed: '저장하지 못했습니다.',
  relayout: '고친 내용으로 쪽 보기를 다시 그리는 중…', relayoutDone: '쪽 보기에 고친 내용을 반영했습니다.', relayoutFailed: '쪽 보기를 다시 그리지 못했습니다. 저장한 파일에는 고친 내용이 들어갑니다.',
  discardTitle: '저장하지 않은 변경 내용이 있습니다', discard: '변경 내용 버리기', stay: '계속 편집',
  discardBody: '이 문서를 닫으면 저장하지 않은 칸 내용과 서식이 사라집니다.',
  limits: '틀 고정은 그리지 않고, 칸을 넘치는 글은 잘라 보입니다.',
};
const MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const HDR_W = 46, HDR_H = 22;      // 행 번호 칸 너비, 열 이름 줄 높이(px)
const MAX_R = 1048576, MAX_C = 16384;
const PAD_R = 40, PAD_C = 8;       // 보이는 범위 바깥으로 미리 받아 둘 행·열

const svgIcon = (d) => `<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d="${d}" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
const ICON = {
  undo: svgIcon('M6 4L3 7l3 3M3 7h6a4 4 0 010 8H7'), redo: svgIcon('M10 4l3 3-3 3M13 7H7a4 4 0 000 8h2'),
  save: svgIcon('M3 2.5h8l2.5 2.5v8.5H3zM5.5 2.5v3.5h5V2.5M5.5 13.5v-4h5v4'),
};
export const colName = (c) => { let s = ''; c += 1; while (c > 0) { const m = (c - 1) % 26; s = String.fromCharCode(65 + m) + s; c = Math.floor((c - 1) / 26); } return s; };
const addr = (r, c) => `${colName(c)}${r + 1}`;
const colPx = (w) => (w <= 0 ? 0 : Math.round(w * 7 + 5));   // 열 너비(글자 수) → px (Calibri 11 기준, 8.43 → 64)
const rowPx = (pt) => (pt <= 0 ? 0 : Math.round(pt * 4 / 3));
const toHex = (c) => (c ? `#${c.toLowerCase()}` : null);
const kOf = (r, c) => r * MAX_C + c;
/** 위치를 style 객체로 준 <i> (HTML style 속성은 CSP가 막는다). */
function posEl(text, pos, on = false) {
  const i = document.createElement('i');
  if (on) i.className = 'on';
  for (const k in pos) i.style[k] = `${pos[k]}px`;
  if (text) i.textContent = text;
  return i;
}

/** 붙여 넣은 글(TSV, 따옴표로 싼 칸 안의 줄바꿈 허용) → 행 × 열 */
export function parseTsv(text) {
  const rows = [[]]; let cell = '', i = 0, q = false;
  text = text.replace(/\r\n?/g, '\n');
  if (text.endsWith('\n')) text = text.slice(0, -1);
  while (i < text.length) {
    const ch = text[i];
    if (q) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i += 2; continue; }
      if (ch === '"') { q = false; i++; continue; }
      cell += ch; i++; continue;
    }
    if (ch === '"' && cell === '') { q = true; i++; continue; }
    if (ch === '\t') { rows[rows.length - 1].push(cell); cell = ''; i++; continue; }
    if (ch === '\n') { rows[rows.length - 1].push(cell); rows.push([]); cell = ''; i++; continue; }
    cell += ch; i++;
  }
  rows[rows.length - 1].push(cell);
  return rows;
}
export const toTsv = (rows) => rows.map((r) => r.map((t) => (/[\t\n"]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t)).join('\t')).join('\n');

/** 누적 위치 표(크기 n개 → n+1개 경계)에서 px가 들어가는 번호 */
function find(off, n, px) {
  let lo = 0, hi = n - 1;
  while (lo < hi) { const m = (lo + hi + 1) >> 1; if (off[m] <= px) lo = m; else hi = m - 1; }
  return lo;
}

export class XlsxEditor {
  /** @param {{viewer, stage, worker, bar: HTMLElement, fileName: string, status: (m: string) => void, onDirty: (d: boolean) => void, init: object}} env */
  constructor(env) {
    Object.assign(this, env);
    this.dirty = false; this.active = false;
    this.q = Promise.resolve();
    this.cleanups = [];
    this.sheetList = env.init?.sheets ?? [];
    this.calc = env.init?.calc ?? 'none';
    this.canUndo = !!env.init?.canUndo; this.canRedo = !!env.init?.canRedo;
    this.styles = [];
    this.si = Math.max(0, this.sheetList.findIndex((s) => s.state === 'visible'));
    this.sel = { r: 0, c: 0, ar: 0, ac: 0 };   // 활성 칸(r,c)과 범위의 다른 끝(ar,ac)
    this.cache = new Map(); this.loaded = null;   // 지금 시트에서 받아 둔 칸(보이는 범위 둘레)
    this.editing = false; this.editFrom = null;  // 'grid' | 'fx'
    this.changedSinceLayout = false;
    this.#buildToolbar();
    this.#buildGrid();
  }

  // ── 시작·끝 ───────────────────────────────────────────────────────
  start() {
    this.active = true;
    this.bar.hidden = false; this.host.hidden = false;
    document.body.dataset.editing = 'xlsx';
    this.#run(async () => {
      await this.#loadStyles();
      await this.#openSheet(this.si);
    });
    if (this.calc === 'loading') this.#waitCalc();
    this.#syncCap();
    this.input.focus({ preventScroll: true });
  }
  stop() {
    if (this.editing) this.#commit();
    this.active = false;
    this.bar.hidden = true; this.host.hidden = true;
    delete document.body.dataset.editing;
    if (this.changedSinceLayout) {
      this.changedSinceLayout = false;
      this.status(T.relayout);
      this.#run(() => this.#req('xlsxRelayout')).then((r) => {
        this.viewer.refresh(r.sizes, { from: 0 });
        this.status(T.relayoutDone);
      }).catch((e) => { console.warn('relayout', e); this.changedSinceLayout = true; this.status(T.relayoutFailed); });
    }
  }
  dispose() {
    this.active = false;
    for (const [t, type, fn, o] of this.cleanups) t.removeEventListener(type, fn, o);
    this.cleanups = [];
    this.bar.replaceChildren(); this.bar.hidden = true;
    this.host.remove();
    delete document.body.dataset.editing;
  }
  async confirmSlow() { return true; }
  async confirmDiscard() {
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
  #req(type, payload = {}) { return this.worker.request(type, payload); }
  #edit(m) { return this.#req('edit', { sheet: this.si, ...m }); }

  // ── 도구줄 ───────────────────────────────────────────────────────
  #btn(cls, title, onClick, html) {
    const b = document.createElement('button');
    b.type = 'button'; b.className = `btn ${cls}`; b.title = title; b.setAttribute('aria-label', title);
    b.innerHTML = html;
    b.addEventListener('mousedown', (e) => e.preventDefault());   // 격자의 입력 칸에서 초점을 빼앗지 않는다
    b.addEventListener('click', onClick);
    return b;
  }
  #select(title, opts, onChange) {
    const s = document.createElement('select');
    s.className = 'select'; s.title = title; s.setAttribute('aria-label', title);
    for (const [v, t] of opts) { const o = document.createElement('option'); o.value = v; o.textContent = t; s.append(o); }
    s.addEventListener('change', () => { onChange(s.value); this.input.focus({ preventScroll: true }); });
    return s;
  }
  #color(title, onPick) {
    const c = document.createElement('input');
    c.type = 'color'; c.className = 'edit-color'; c.title = title; c.setAttribute('aria-label', title);
    c.addEventListener('change', () => { onPick(c.value.slice(1).toUpperCase()); this.input.focus({ preventScroll: true }); });
    return c;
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
    const fg = document.createElement('div'); fg.className = 'group'; fg.setAttribute('role', 'group');
    this.fmtBtns = {
      b: this.#btn('icon fmt-b', T.bold, () => this.#toggle('b'), 'B'),
      i: this.#btn('icon fmt-i', T.italic, () => this.#toggle('i'), 'I'),
      u: this.#btn('icon fmt-u', T.underline, () => this.#toggle('u'), 'U'),
    };
    for (const b of Object.values(this.fmtBtns)) { b.setAttribute('aria-pressed', 'false'); fg.append(b); }
    this.colorIn = this.#color(T.color, (hex) => this.format({ color: hex }));
    this.fillIn = this.#color(T.fill, (hex) => this.format({ fill: hex }));
    this.alignSel = this.#select(T.align, T.aligns, (v) => this.format({ h: v || null }));
    this.fmtSel = this.#select(T.numFmt, T.numFmts, (v) => { if (v) this.format({ numFmt: v }); });
    const other = document.createElement('option'); other.value = ''; other.textContent = T.otherFmt; other.disabled = true; other.hidden = true;
    this.fmtSel.append(other);
    this.cap = document.createElement('span'); this.cap.className = 'edit-cap';
    const sp = document.createElement('span'); sp.className = 'spacer';
    this.saveBtn = this.#btn('primary ic', T.saveTitle, () => this.save(), `${ICON.save}<span>${T.save}</span>`);
    row.append(hg, fg, this.colorIn, this.fillIn, this.alignSel, this.fmtSel, this.cap, sp, this.saveBtn);
    bar.append(row);
    this.#syncUndo();
  }
  #syncUndo() { this.undoBtn.disabled = !this.canUndo; this.redoBtn.disabled = !this.canRedo; }
  #syncCap() {
    this.cap.textContent = this.calc === 'loading' ? T.calcLoading : this.calc === 'failed' ? T.calcFailed : T.scope;
  }
  /** 활성 칸의 서식을 도구줄에 보인다. */
  #syncFormat() {
    const v = this.#styleOf(this.sel.r, this.sel.c);
    for (const k of ['b', 'i', 'u']) this.fmtBtns[k].setAttribute('aria-pressed', String(!!v[k]));
    this.colorIn.value = toHex(v.color) ?? '#000000';
    this.fillIn.value = toHex(v.bg) ?? '#ffffff';
    this.alignSel.value = v.h && ['left', 'center', 'right'].includes(v.h) ? v.h : '';
    const preset = { General: 'general', '0.00': 'number', '#,##0': 'thousands', '"₩"#,##0': 'won', '0%': 'percent', 'yyyy-mm-dd': 'date' }[v.fmt ?? 'General'];
    this.fmtSel.value = preset ?? '';
  }
  #styleOf(r, c) { const e = this.cache.get(kOf(r, c)); return this.styles[e?.[1] ?? 0] ?? this.styles[0] ?? {}; }

  // ── 격자 ─────────────────────────────────────────────────────────
  #buildGrid() {
    const host = this.host = document.createElement('div');
    host.className = 'xg'; host.hidden = true;
    host.innerHTML = '<div class="xg-formula"><input class="xg-name" readonly><span class="xg-fx-label" aria-hidden="true">fx</span><input class="xg-fx" spellcheck="false" autocomplete="off"></div>'
      + '<div class="xg-view"><div class="xg-pane"><div class="xg-gridlines"></div><div class="xg-cells"></div><div class="xg-sel"></div><div class="xg-act"></div>'
      + '<textarea class="xg-in" rows="1" spellcheck="false" autocomplete="off"></textarea></div>'
      + '<div class="xg-colhdr"></div><div class="xg-rowhdr"></div><div class="xg-corner"></div>'
      + '<div class="xg-scroll" tabindex="-1"><div class="xg-size"></div></div></div>'
      + '<div class="xg-tabs" role="tablist"></div>';
    const $ = (s) => host.querySelector(s);
    this.nameBox = $('.xg-name'); this.nameBox.setAttribute('aria-label', T.name);
    this.fx = $('.xg-fx'); this.fx.setAttribute('aria-label', T.fx);
    this.view = $('.xg-view'); this.pane = $('.xg-pane'); this.scroller = $('.xg-scroll'); this.sizer = $('.xg-size');
    this.lines = $('.xg-gridlines'); this.cellsEl = $('.xg-cells'); this.selEl = $('.xg-sel'); this.actEl = $('.xg-act');
    this.colHdr = $('.xg-colhdr'); this.rowHdr = $('.xg-rowhdr'); this.tabs = $('.xg-tabs');
    this.tabs.setAttribute('aria-label', T.tabs);
    this.input = $('.xg-in'); this.input.setAttribute('aria-label', T.grid);
    this.stage.after(host);

    this.#on(this.scroller, 'scroll', () => this.#paint());
    this.#on(window, 'resize', () => { if (this.active) this.#paint(); });
    this.#on(this.scroller, 'mousedown', (e) => this.#mouseDown(e));
    this.#on(this.scroller, 'dblclick', (e) => { const p = this.#hit(e); if (p && p.r >= 0 && p.c >= 0) this.#beginEdit(true); });
    this.#on(this.input, 'keydown', (e) => this.#key(e));
    this.#on(this.input, 'compositionstart', () => { if (!this.editing) this.#beginEdit(false, true); });
    this.#on(this.input, 'input', () => { if (!this.editing) this.#beginEdit(false, true); else if (this.editFrom === 'grid') this.fx.value = this.input.value; });
    this.#on(this.input, 'copy', (e) => this.#copy(e, false));
    this.#on(this.input, 'cut', (e) => this.#copy(e, true));
    this.#on(this.input, 'paste', (e) => this.#paste(e));
    this.#on(this.input, 'blur', () => { if (this.editing && this.editFrom === 'grid' && document.activeElement !== this.fx) this.#commit(); });
    this.#on(this.fx, 'focus', () => { if (!this.editing) { this.editing = true; this.editFrom = 'fx'; this.fxBefore = this.fx.value; } });
    this.#on(this.fx, 'keydown', (e) => {
      if (e.isComposing) return;
      if (e.key === 'Enter') { e.preventDefault(); this.#commit(e.shiftKey ? -1 : 1, 0); this.input.focus({ preventScroll: true }); }
      else if (e.key === 'Escape') { e.preventDefault(); this.#cancel(); this.input.focus({ preventScroll: true }); }
      else if (e.key === 'Tab') { e.preventDefault(); this.#commit(0, e.shiftKey ? -1 : 1); this.input.focus({ preventScroll: true }); }
    });
    this.#on(this.fx, 'blur', () => { if (this.editing && this.editFrom === 'fx' && document.activeElement !== this.input) this.#commit(); });
  }

  async #loadStyles(count) {
    if (count != null && count <= this.styles.length) return;
    const r = await this.#req('edit', { op: 'styles', from: this.styles.length });
    this.styles.push(...r.styles);
  }

  async #openSheet(si) {
    this.si = si;
    const r = await this.#edit({ op: 'sheetInfo' });
    const info = this.info = r.info ?? { maxR: -1, maxC: -1, defW: 8.43, defH: 15, cols: [], rowH: [], hiddenRows: [], merges: [], locks: [] };
    this.rowH = new Map(info.rowH); this.hiddenRows = new Set(info.hiddenRows);
    this.nR = Math.min(MAX_R, Math.max(info.maxR + 100, 200));
    this.nC = Math.min(MAX_C, Math.max(info.maxC + 20, 26));
    this.#measure();
    this.cache.clear(); this.loaded = null;
    this.sel = { r: 0, c: 0, ar: 0, ac: 0 };
    this.scroller.scrollTop = 0; this.scroller.scrollLeft = 0;
    this.#buildTabs();
    await this.#ensure();
    this.#paint();
    this.#selected();
    if (info.readOnly) this.status(T.locked(info.readOnly));
  }

  /** 열·행 경계 위치를 만든다(nC·nR이 늘면 다시). */
  #measure() {
    const info = this.info;
    const colW = new Float64Array(this.nC).fill(colPx(info.defW));
    for (const col of info.cols) for (let c = col.min; c <= Math.min(col.max, this.nC - 1); c++) colW[c] = col.hidden ? 0 : colPx(col.width ?? info.defW);
    this.colX = new Float64Array(this.nC + 1);
    for (let c = 0; c < this.nC; c++) this.colX[c + 1] = this.colX[c] + colW[c];
    const defH = rowPx(info.defH);
    this.rowY = new Float64Array(this.nR + 1);
    for (let r = 0; r < this.nR; r++) this.rowY[r + 1] = this.rowY[r] + (this.hiddenRows.has(r) ? 0 : this.rowH.has(r) ? rowPx(this.rowH.get(r)) : defH);
    this.sizer.style.width = `${HDR_W + this.colX[this.nC]}px`;
    this.sizer.style.height = `${HDR_H + this.rowY[this.nR]}px`;
  }
  #grow(r, c) {
    let g = false;
    if (r >= this.nR - 20 && this.nR < MAX_R) { this.nR = Math.min(MAX_R, Math.max(this.nR + 200, r + 100)); g = true; }
    if (c >= this.nC - 5 && this.nC < MAX_C) { this.nC = Math.min(MAX_C, Math.max(this.nC + 20, c + 20)); g = true; }
    if (g) this.#measure();
  }
  #visible() {
    const W = this.scroller.clientWidth - HDR_W, H = this.scroller.clientHeight - HDR_H;
    const x = this.scroller.scrollLeft, y = this.scroller.scrollTop;
    const c0 = find(this.colX, this.nC, x), c1 = find(this.colX, this.nC, x + Math.max(W, 1));
    const r0 = find(this.rowY, this.nR, y), r1 = find(this.rowY, this.nR, y + Math.max(H, 1));
    return { r0, r1, c0, c1, x, y, W, H };
  }
  /** 보이는 범위의 칸을 받아 둔다. */
  async #ensure() {
    const v = this.#visible(), L = this.loaded;
    if (L && v.r0 >= L.r0 && v.r1 <= L.r1 && v.c0 >= L.c0 && v.c1 <= L.c1) return;
    const g = { r0: Math.max(0, v.r0 - PAD_R), c0: Math.max(0, v.c0 - PAD_C), r1: Math.min(MAX_R - 1, v.r1 + PAD_R), c1: Math.min(MAX_C - 1, v.c1 + PAD_C) };
    const r = await this.#edit({ op: 'range', ...g });
    if (r.skipped) { this.cache.clear(); this.loaded = g; return; }
    await this.#loadStyles(r.styleCount);
    this.cache.clear();
    for (const [rr, cc, text, s, align, color] of r.cells) this.cache.set(kOf(rr, cc), [text, s, align, color]);
    this.loaded = g;
  }

  /** 보이는 칸·머리글·선택을 그린다. 받아 두지 않은 범위면 받고 나서 다시 그린다. */
  #paint() {
    if (!this.active || !this.info) return;
    const v = this.#visible();
    this.#grow(v.r1, v.c1);
    const L = this.loaded;
    if (!L || v.r0 < L.r0 || v.r1 > L.r1 || v.c0 < L.c0 || v.c1 > L.c1) {
      if (!this.fetching) { this.fetching = true; this.#run(() => this.#ensure()).finally(() => { this.fetching = false; this.#paint(); }); }
    }
    // 칸 층(pane)과 머리글은 좌표를 스크롤 위치만큼 당겨 그린다: 화면에 보이는 칸만 DOM에 있다
    const ox = -v.x, oy = -v.y;
    const W = Math.max(0, this.scroller.clientWidth - HDR_W), H = Math.max(0, this.scroller.clientHeight - HDR_H);
    Object.assign(this.pane.style, { width: `${W}px`, height: `${H}px` });
    this.colHdr.style.width = `${W}px`; this.rowHdr.style.height = `${H}px`;
    // 눈금선
    // CSP(style-src 'self')는 HTML의 style 속성을 막으므로 요소를 만들고 style 객체로 위치를 준다
    const lines = document.createDocumentFragment();
    for (let c = v.c0; c <= v.c1 + 1 && c <= this.nC; c++) lines.append(posEl('', { left: this.colX[c] + ox - 1, top: 0, width: 1, height: H }));
    for (let r = v.r0; r <= v.r1 + 1 && r <= this.nR; r++) lines.append(posEl('', { top: this.rowY[r] + oy - 1, left: 0, height: 1, width: W }));
    this.lines.replaceChildren(lines);
    // 병합
    const covered = new Set(), frag = document.createDocumentFragment();
    for (const g of this.info.merges) {
      if (g.r1 < v.r0 || g.r0 > v.r1 || g.c1 < v.c0 || g.c0 > v.c1) continue;
      for (let r = Math.max(g.r0, v.r0); r <= Math.min(g.r1, v.r1); r++) for (let c = Math.max(g.c0, v.c0); c <= Math.min(g.c1, v.c1); c++) covered.add(kOf(r, c));
      frag.append(this.#cellEl(g.r0, g.c0, this.colX[g.c0] + ox, this.rowY[g.r0] + oy, this.colX[g.c1 + 1] - this.colX[g.c0], this.rowY[g.r1 + 1] - this.rowY[g.r0], true));
    }
    for (let r = v.r0; r <= v.r1; r++) {
      const h = this.rowY[r + 1] - this.rowY[r];
      if (!h) continue;
      for (let c = v.c0; c <= v.c1; c++) {
        const k = kOf(r, c);
        if (covered.has(k) || !this.cache.has(k)) continue;
        const w = this.colX[c + 1] - this.colX[c];
        if (w) frag.append(this.#cellEl(r, c, this.colX[c] + ox, this.rowY[r] + oy, w, h, false));
      }
    }
    this.cellsEl.replaceChildren(frag);
    // 머리글
    const sr0 = Math.min(this.sel.r, this.sel.ar), sr1 = Math.max(this.sel.r, this.sel.ar), sc0 = Math.min(this.sel.c, this.sel.ac), sc1 = Math.max(this.sel.c, this.sel.ac);
    const ch = document.createDocumentFragment();
    for (let c = v.c0; c <= v.c1; c++) { const w = this.colX[c + 1] - this.colX[c]; if (w) ch.append(posEl(colName(c), { left: this.colX[c] + ox, width: w }, c >= sc0 && c <= sc1)); }
    this.colHdr.replaceChildren(ch);
    const rh = document.createDocumentFragment();
    for (let r = v.r0; r <= v.r1; r++) { const h = this.rowY[r + 1] - this.rowY[r]; if (h) rh.append(posEl(String(r + 1), { top: this.rowY[r] + oy, height: h }, r >= sr0 && r <= sr1)); }
    this.rowHdr.replaceChildren(rh);
    // 선택
    const box = (el, r0, c0, r1, c1) => {
      const m = this.#mergeAt(r0, c0);
      if (m && r0 === r1 && c0 === c1) { r1 = m.r1; c1 = m.c1; }
      Object.assign(el.style, { left: `${this.colX[c0] + ox - 1}px`, top: `${this.rowY[r0] + oy - 1}px`, width: `${this.colX[c1 + 1] - this.colX[c0] + 1}px`, height: `${this.rowY[r1 + 1] - this.rowY[r0] + 1}px` });
    };
    this.selEl.hidden = sr0 === sr1 && sc0 === sc1;
    box(this.selEl, sr0, sc0, sr1, sc1);
    box(this.actEl, this.sel.r, this.sel.c, this.sel.r, this.sel.c);
    // 입력 칸은 활성 칸 위에 둔다(한국어 입력기 조합 글이 칸 위에 보이게)
    const a = this.actEl.style;
    Object.assign(this.input.style, { left: a.left, top: a.top, minWidth: a.width, height: a.height });
  }
  #mergeAt(r, c) { for (const g of this.info.merges) if (r >= g.r0 && r <= g.r1 && c >= g.c0 && c <= g.c1) return g; return null; }
  #cellEl(r, c, x, y, w, h, merged) {
    const d = document.createElement('div');
    d.className = 'xg-c';
    const e = this.cache.get(kOf(r, c));
    const st = this.styles[e?.[1] ?? 0] ?? {};
    const s = d.style;
    s.left = `${x}px`; s.top = `${y}px`; s.width = `${w - 1}px`; s.height = `${h - 1}px`;
    if (st.bg) s.background = `#${st.bg}`;
    else if (merged) s.background = 'var(--xg-bg)';
    if (st.b) s.fontWeight = '700';
    if (st.i) s.fontStyle = 'italic';
    const deco = [st.u && 'underline', st.s && 'line-through'].filter(Boolean).join(' ');
    if (deco) s.textDecoration = deco;
    const color = e?.[3] ? { Red: '#e00000', Blue: '#0000ff', Green: '#008000' }[e[3]] ?? null : null;
    if (color || st.color) s.color = color ?? `#${st.color}`;
    if (st.sz && st.sz !== 11) s.fontSize = `${Math.round(st.sz * 4 / 3)}px`;
    const h2 = st.h && st.h !== 'general' ? st.h : e?.[2];
    if (h2 === 'center' || h2 === 'centerContinuous') s.justifyContent = 'center';
    else if (h2 === 'right') s.justifyContent = 'flex-end';
    if (st.v === 'top') s.alignItems = 'flex-start'; else if (st.v === 'center') s.alignItems = 'center';
    if (st.wrap) d.classList.add('wrap');
    d.textContent = e?.[0] ?? '';
    return d;
  }

  #buildTabs() {
    const frag = document.createDocumentFragment();
    this.sheetList.forEach((s, i) => {
      if (s.state !== 'visible') return;
      const b = document.createElement('button');
      b.type = 'button'; b.className = 'xg-tab'; b.textContent = s.name; b.setAttribute('role', 'tab');
      b.setAttribute('aria-selected', String(i === this.si));
      b.addEventListener('mousedown', (e) => e.preventDefault());
      b.addEventListener('click', () => { if (i === this.si) return; if (this.editing) this.#commit(); this.#run(() => this.#openSheet(i)).then(() => this.input.focus({ preventScroll: true })); });
      frag.append(b);
    });
    this.tabs.replaceChildren(frag);
  }

  // ── 고르기 ───────────────────────────────────────────────────────
  #hit(e) {
    const rc = this.scroller.getBoundingClientRect();
    const px = e.clientX - rc.left, py = e.clientY - rc.top;
    if (px > this.scroller.clientWidth || py > this.scroller.clientHeight) return null;   // 스크롤 막대
    const x = px - HDR_W + this.scroller.scrollLeft, y = py - HDR_H + this.scroller.scrollTop;
    return { r: py < HDR_H ? -1 : find(this.rowY, this.nR, y), c: px < HDR_W ? -1 : find(this.colX, this.nC, x) };
  }
  #mouseDown(e) {
    if (e.button !== 0) return;
    const p = this.#hit(e);
    if (!p) return;
    e.preventDefault();
    if (this.editing) this.#commit();
    const lastR = Math.max(this.info.maxR, 0), lastC = Math.max(this.info.maxC, 0);
    if (p.r < 0 && p.c < 0) { this.#setSel(0, 0, lastR, lastC); }
    else if (p.r < 0) { this.#setSel(0, p.c, Math.max(lastR, this.#visible().r1), p.c, e.shiftKey); }
    else if (p.c < 0) { this.#setSel(p.r, 0, p.r, Math.max(lastC, this.#visible().c1), e.shiftKey); }
    else if (e.shiftKey) { this.sel.ar = p.r; this.sel.ac = p.c; this.#paint(); }
    else this.#setSel(p.r, p.c, p.r, p.c);
    this.input.focus({ preventScroll: true });
    const move = (ev) => {
      const q = this.#hit(ev);
      if (!q) return;
      if (p.r >= 0 && q.r >= 0) this.sel.ar = q.r;
      if (p.c >= 0 && q.c >= 0) this.sel.ac = q.c;
      this.#paint();
    };
    const up = () => { window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', up); };
    window.addEventListener('mousemove', move); window.addEventListener('mouseup', up);
  }
  #setSel(r, c, ar, ac, keepAnchor = false) {
    if (keepAnchor) { this.sel.ar = ar; this.sel.ac = ac; }
    else this.sel = { r, c, ar, ac };
    this.#selected();
  }
  /** 활성 칸이 바뀌면 이름 상자·수식 입력줄·도구줄을 맞춘다. */
  #selected() {
    const { r, c } = this.sel;
    this.nameBox.value = this.sel.r === this.sel.ar && this.sel.c === this.sel.ac ? addr(r, c) : `${addr(Math.min(r, this.sel.ar), Math.min(c, this.sel.ac))}:${addr(Math.max(r, this.sel.ar), Math.max(c, this.sel.ac))}`;
    this.#scrollTo(this.sel.ar, this.sel.ac);
    this.#paint();
    this.#syncFormat();
    const tok = this.cellTok = (this.cellTok ?? 0) + 1;
    this.#run(() => this.#edit({ op: 'cell', r, c })).then((info) => {
      if (tok !== this.cellTok || this.editing) return;
      this.cur = info;
      this.fx.value = info.input ?? '';
      this.fx.readOnly = !!info.locked;
    }).catch(() => {});
  }
  #scrollTo(r, c) {
    const s = this.scroller, W = s.clientWidth - HDR_W, H = s.clientHeight - HDR_H;
    const x0 = this.colX[c], x1 = this.colX[c + 1], y0 = this.rowY[r], y1 = this.rowY[r + 1];
    if (x0 < s.scrollLeft) s.scrollLeft = x0; else if (x1 > s.scrollLeft + W) s.scrollLeft = x1 - W;
    if (y0 < s.scrollTop) s.scrollTop = y0; else if (y1 > s.scrollTop + H) s.scrollTop = y1 - H;
  }
  #move(dr, dc, extend) {
    const from = extend ? { r: this.sel.ar, c: this.sel.ac } : { r: this.sel.r, c: this.sel.c };
    // 병합 칸은 한 칸처럼 건너뛴다
    const m = !extend && this.#mergeAt(from.r, from.c);
    let r = from.r + dr, c = from.c + dc;
    if (m) { if (dr > 0) r = m.r1 + 1; if (dc > 0) c = m.c1 + 1; }
    // 숨긴 행·열은 건너뛴다
    while (dr && r > 0 && r < this.nR && this.rowY[r + 1] === this.rowY[r]) r += dr;
    while (dc && c > 0 && c < this.nC && this.colX[c + 1] === this.colX[c]) c += dc;
    r = Math.max(0, Math.min(MAX_R - 1, r)); c = Math.max(0, Math.min(MAX_C - 1, c));
    this.#grow(r, c);
    const m2 = this.#mergeAt(r, c);
    if (m2 && !extend) { r = m2.r0; c = m2.c0; }
    if (extend) this.#setSel(this.sel.r, this.sel.c, r, c, true);
    else this.#setSel(r, c, r, c);
  }
  #range() {
    return { r0: Math.min(this.sel.r, this.sel.ar), c0: Math.min(this.sel.c, this.sel.ac), r1: Math.max(this.sel.r, this.sel.ar), c1: Math.max(this.sel.c, this.sel.ac) };
  }

  // ── 글 넣기 ───────────────────────────────────────────────────────
  /** 칸 위에서 쓰기 시작. keep: 지금 내용을 이어 쓴다(F2·두 번 누르기), typed: 친 글자가 이미 입력 칸에 있다. */
  #beginEdit(keep, typed = false) {
    if (this.info?.readOnly || this.cur?.locked) {
      this.status(T.locked(this.info?.readOnly ?? this.cur.locked));
      if (typed) this.input.value = '';
      return;
    }
    this.editing = true; this.editFrom = 'grid';
    this.fxBefore = this.fx.value;
    if (!typed) this.input.value = keep ? this.fx.value : '';
    this.input.classList.add('on');
    this.fx.value = this.input.value;
    if (keep) { const n = this.input.value.length; this.input.setSelectionRange(n, n); }
  }
  #cancel() {
    if (!this.editing) return;
    this.editing = false; this.editFrom = null;
    this.input.value = ''; this.input.classList.remove('on');
    this.fx.value = this.fxBefore ?? '';
  }
  /** 쓴 글을 활성 칸에 넣고 dr·dc만큼 옮긴다. */
  #commit(dr = 0, dc = 0) {
    if (!this.editing) return;
    const text = this.editFrom === 'fx' ? this.fx.value : this.input.value;
    const { r, c } = this.sel;
    const unchanged = text === this.fxBefore;
    this.editing = false; this.editFrom = null;
    this.input.value = ''; this.input.classList.remove('on');
    if (!unchanged) this.#apply({ op: 'set', edits: [{ r, c, text }] });
    if (dr || dc) this.#move(dr, dc, false);
    else if (!unchanged) this.#selected();
  }

  /** 편집 요청을 보내고 결과(바뀐 칸)를 격자에 반영한다. */
  #apply(m, okMsg) {
    const si = this.si;
    return this.#run(async () => {
      const r = await this.#req('edit', { sheet: si, ...m });
      this.canUndo = !!r.canUndo; this.canRedo = !!r.canRedo; this.#syncUndo();
      if (r.calc && r.calc !== this.calc) { const was = this.calc; this.calc = r.calc; this.#syncCap(); if (r.calc === 'loading' && was !== 'loading') this.#waitCalc(); }
      if (r.skipped) { this.status(r.code === 'edit_locked' ? T.locked(r.notice) : r.notice || T.opFailed); return r; }
      await this.#loadStyles(r.styleCount);
      this.#takeViews(r.changed);
      if (r.changed?.length) { this.#setDirty(true); this.changedSinceLayout = true; }
      if (r.warn === 'rich') this.status(T.rich);
      else if (okMsg) this.status(r.changed?.length ? okMsg : T.nothing);
      this.#paint(); this.#syncFormat();
      return r;
    }).catch((e) => { console.warn('xlsx edit', e); this.status(T.opFailed); });
  }
  #takeViews(list) {
    for (const [si, r, c, text, s, align, color] of list ?? []) if (si === this.si) this.cache.set(kOf(r, c), [text, s, align, color]);
  }
  #waitCalc() {
    this.#req('edit', { op: 'calcWait' }).then((r) => {
      this.calc = r.calc; this.#syncCap();
      this.#takeViews(r.changed);
      this.#paint();
      if (r.calc === 'ready') { this.status(T.calcReady); this.#selected(); }
    }).catch(() => {});
  }

  format(change) {
    if (this.editing) this.#commit();
    return this.#apply({ op: 'format', ...this.#range(), change });
  }
  #toggle(k) { const v = this.#styleOf(this.sel.r, this.sel.c); return this.format({ [k]: !v[k] }); }
  undo() { if (this.editing) this.#cancel(); return this.#apply({ op: 'undo' }, T.undone).then(() => this.#selected()); }
  redo() { if (this.editing) this.#cancel(); return this.#apply({ op: 'redo' }, T.redone).then(() => this.#selected()); }
  clear() { return this.#apply({ op: 'clear', ...this.#range() }).then(() => this.#selected()); }

  // ── 자판 ───────────────────────────────────────────────────────────
  #key(e) {
    if (e.isComposing || e.keyCode === 229) return;
    const mod = e.ctrlKey || e.metaKey, k = e.key;
    if (mod && !e.altKey) {
      const lk = k.toLowerCase();
      if (lk === 's') { e.preventDefault(); this.save(); return; }
      if (this.editing) return;
      if (lk === 'z') { e.preventDefault(); if (e.shiftKey) this.redo(); else this.undo(); return; }
      if (lk === 'y') { e.preventDefault(); this.redo(); return; }
      if (lk === 'b' || lk === 'i' || lk === 'u') { e.preventDefault(); this.#toggle(lk); return; }
      if (k === 'Home') { e.preventDefault(); this.#setSel(0, 0, 0, 0); return; }
      return;   // 복사·잘라내기·붙여 넣기는 입력 칸의 copy·cut·paste가 맡는다
    }
    if (this.editing) {
      if (k === 'Enter' && e.altKey) { e.preventDefault(); this.input.setRangeText('\n', this.input.selectionStart, this.input.selectionEnd, 'end'); this.fx.value = this.input.value; return; }
      if (k === 'Enter') { e.preventDefault(); this.#commit(e.shiftKey ? -1 : 1, 0); return; }
      if (k === 'Tab') { e.preventDefault(); this.#commit(0, e.shiftKey ? -1 : 1); return; }
      if (k === 'Escape') { e.preventDefault(); this.#cancel(); return; }
      return;
    }
    const step = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] }[k];
    if (step) { e.preventDefault(); this.#move(step[0], step[1], e.shiftKey); return; }
    if (k === 'Enter') { e.preventDefault(); this.#move(e.shiftKey ? -1 : 1, 0, false); return; }
    if (k === 'Tab') { e.preventDefault(); this.#move(0, e.shiftKey ? -1 : 1, false); return; }
    if (k === 'F2') { e.preventDefault(); this.#beginEdit(true); return; }
    if (k === 'Delete' || k === 'Backspace') { e.preventDefault(); this.clear(); return; }
    if (k === 'PageDown' || k === 'PageUp') {
      e.preventDefault();
      const v = this.#visible(), n = Math.max(1, v.r1 - v.r0 - 1);
      this.#move(k === 'PageDown' ? n : -n, 0, e.shiftKey); return;
    }
    if (k === 'Home') { e.preventDefault(); this.#setSel(this.sel.r, 0, this.sel.r, 0); return; }
  }

  // ── 복사·붙여 넣기 ────────────────────────────────────────────────
  #copy(e, cut) {
    if (this.editing) return;   // 쓰는 중에는 입력 칸의 글을 그대로 복사한다
    e.preventDefault();
    const g = this.#range(), L = this.loaded;
    const build = () => {
      const rows = [];
      for (let r = g.r0; r <= g.r1; r++) { const row = []; for (let c = g.c0; c <= g.c1; c++) row.push(this.cache.get(kOf(r, c))?.[0] ?? ''); rows.push(row); }
      return toTsv(rows);
    };
    const done = () => { if (cut) this.clear(); };
    if (L && g.r0 >= L.r0 && g.r1 <= L.r1 && g.c0 >= L.c0 && g.c1 <= L.c1) { e.clipboardData.setData('text/plain', build()); done(); return; }
    // 받아 두지 않은 범위: 받아서 클립보드 API로 쓴다
    this.#run(async () => {
      const r = await this.#edit({ op: 'range', ...g });
      if (r.skipped) { this.status(r.notice); return; }
      const m = new Map(r.cells.map(([rr, cc, t]) => [kOf(rr, cc), [t]]));
      const rows = [];
      for (let rr = g.r0; rr <= g.r1; rr++) { const row = []; for (let cc = g.c0; cc <= g.c1; cc++) row.push(m.get(kOf(rr, cc))?.[0] ?? ''); rows.push(row); }
      await navigator.clipboard.writeText(toTsv(rows));
      done();
    }).catch(() => this.status(T.opFailed));
  }
  #paste(e) {
    if (this.editing) return;
    e.preventDefault();
    const text = e.clipboardData?.getData('text/plain') ?? '';
    if (!text) return;
    const rows = parseTsv(text);
    const g = this.#range();
    // 한 칸 값을 여러 칸 범위에 붙이면 범위를 채운다(엑셀과 같다)
    const fill = rows.length === 1 && rows[0].length === 1 && (g.r1 > g.r0 || g.c1 > g.c0);
    const edits = [];
    if (fill) { for (let r = g.r0; r <= g.r1; r++) for (let c = g.c0; c <= g.c1; c++) edits.push({ r, c, text: rows[0][0] }); }
    else rows.forEach((row, i) => row.forEach((t, j) => { const r = g.r0 + i, c = g.c0 + j; if (r < MAX_R && c < MAX_C) edits.push({ r, c, text: t }); }));
    const r1 = fill ? g.r1 : g.r0 + rows.length - 1, c1 = fill ? g.c1 : g.c0 + Math.max(...rows.map((x) => x.length)) - 1;
    this.#grow(r1, c1);
    this.#apply({ op: 'set', edits }).then((r) => { if (r && !r.skipped) this.#setSel(g.r0, g.c0, Math.min(r1, MAX_R - 1), Math.min(c1, MAX_C - 1)); });
  }

  // ── 저장 ───────────────────────────────────────────────────────────
  async save() {
    if (this.saving) return;
    if (this.editing) this.#commit();
    this.saving = true; this.saveBtn.disabled = true;
    this.status(T.saving);
    try {
      const r = await this.#run(() => this.#req('edit', { op: 'save' }));
      const blob = new Blob([r.bytes], { type: MIME });
      const where = await this.#write(blob, `${this.fileName.replace(/\.(xlsx|xlsm|xls)$/i, '')} (편집).xlsx`);
      if (where === null) { this.status(T.saveCancelled); return; }
      this.#setDirty(false);
      this.status(T.saved(where));
    } catch (e) {
      console.warn('save', e);
      this.status(T.saveFailed);
    } finally {
      this.saving = false; this.saveBtn.disabled = false;
      if (this.active) this.input.focus({ preventScroll: true });
    }
  }
  async #write(blob, name) {
    if (typeof window.showSaveFilePicker === 'function') {
      try {
        const h = await window.showSaveFilePicker({ suggestedName: name, types: [{ description: T.saveName, accept: { [MIME]: ['.xlsx'] } }] });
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

export function createEditor(env) { return new XlsxEditor(env); }
