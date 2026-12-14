// XLSX 편집 세션(Worker 쪽, 4-4). 원본 모델(book.js)은 그대로 두고, 고친 칸은 시트별 덮어쓰기(overlay)에 담는다.
// 수식 계산은 GridCraft 계산기(crates/xlsx-calc, D-067)가 맡는다. 계산기는 편집을 켤 때 뒤에서 받고, 그 전에 고친 칸은 받은 뒤 한꺼번에 넘긴다.
// 계산기를 받지 못하면(오래된 브라우저 등) 계산하지 않고 저장된 값을 둔 채 엑셀이 열 때 다시 계산하게 표시한다(fullCalcOnLoad).
import { Book } from './book.js';
import { StyleEditor, NUMFMT_PRESETS } from './styles.js';
import { parseInput, cleanText } from './input.js';
import { formatValue, isDateFormat } from './numfmt.js';
import { key, keyRow, keyCol, addr, inRange, rangeName } from './ref.js';
import { saveBook } from './write.js';

export class EditError extends Error { constructor(code, message) { super(message); this.code = code; } }
const MAX_OP_CELLS = 200_000;      // 한 번에 고치는 칸 수 상한(열 전체 서식 등)
const MAX_UNDO = 200;
const stripPrefixes = (f) => f.replace(/_xlfn\.(_xlws\.)?/gi, '').replace(/_xlpm\./gi, '');

/** 값 → 화면 글(서식 코드 반영)과 기본 맞춤. */
export function display(v, code, date1904) {
  if (v == null || v === '') return { text: '', align: null };
  if (typeof v === 'object' && v.error) return { text: v.error, align: 'center' };
  if (typeof v === 'boolean') return { text: v ? 'TRUE' : 'FALSE', align: 'center' };
  if (typeof v === 'number') { const r = formatValue(v, code, date1904); return { text: r.text, color: r.color, align: 'right' }; }
  const r = formatValue(String(v), code, date1904);
  return { text: r.text, color: r.color, align: 'left' };
}

export class XlsxSession {
  /**
   * @param {Uint8Array} bytes 원본
   * @param {{loadCalc?: () => Promise<any>}} env loadCalc: GridCraft 계산기 모듈(xlsx_calc.js, 초기화한 것)을 돌려준다
   */
  static async open(bytes, env = {}) {
    const s = new XlsxSession();
    try { s.book = await Book.open(bytes); } catch (e) { throw new EditError(e.code === 'edit_locked' ? 'edit_locked' : e.code ?? 'corrupt', e.message); }
    s.env = env;
    s.styles = new StyleEditor(s.book.styles);
    s.overlay = s.book.sheets.map(() => new Map());   // 시트별: key → {s, content}
    s.undo = []; s.redo = [];
    s.edited = new Set();         // 사용자가 내용을 고친 칸 "시트:key" (계산기에 넘길 것)
    s.formulasChanged = false; s.valuesChanged = false;
    s.richWarned = false;
    // 모든 시트를 읽는다(잠금·수식 유무). 읽지 못하는 시트는 읽기 전용.
    s.hasFormulas = false;
    for (let i = 0; i < s.book.sheets.length; i++) {
      let sh;
      try { sh = await s.book.sheet(i); } catch (e) { if (e.code === 'too_big') throw new EditError('edit_locked', e.message); throw new EditError('corrupt', e.message); }
      if (!s.hasFormulas) for (const cl of sh.cells.values()) if (cl.f) { s.hasFormulas = true; break; }
    }
    s.calc = null; s.calcState = 'none'; s.calcError = null;
    if (s.hasFormulas) s.startCalc();
    return s;
  }

  // ── 계산기 ─────────────────────────────────────────────────────────
  startCalc() {
    if (this.calcState !== 'none' || !this.env.loadCalc) return this.calcReady;
    this.calcState = 'loading';
    this.calcReady = (async () => {
      try {
        const mod = await this.env.loadCalc();
        const CalcBook = mod.Book;
        const calc = new CalcBook(this.book.bytes);
        const names = calc.sheet_names().split('\n');
        // 계산기는 일반 시트만 안다(차트 시트 등은 빠진다): 이름으로 짝짓는다
        const s2c = this.book.sheets.map((sh) => (sh.model ? names.indexOf(sh.name) : -1));
        const c2s = names.map((n) => this.book.sheets.findIndex((sh) => sh.name === n));
        if (c2s.some((i) => i < 0) || s2c.filter((i) => i >= 0).length !== names.length) throw new Error('시트 목록이 계산기와 다르다');
        this.s2c = s2c; this.c2s = c2s; this.origF = new Map();
        this.calc = calc; this.CalcBook = CalcBook; this.calcModule = mod; this.calcState = 'ready';
        // 계산 값이 없는 수식 칸이 있으면(엑셀이 아닌 프로그램이 쓴 파일) 한 번 모두 계산한다: 고친 칸에 걸린 것만 계산하면 그 칸들이 빈 값으로 더해진다
        let out = [];
        if (this.#staleFormulas()) out = this.#applyCalc(calc.recalc_all());
        // 계산기를 받기 전에 고친 칸을 넘긴다
        const pending = [...this.edited].map((s) => s.split(':').map(Number));
        if (pending.length) { for (const [si, k] of pending) this.#putCalc(si, k); out = out.concat(this.#applyCalc(calc.commit())); }
        return out;
      } catch (e) {
        console.warn('xlsx calc', e);
        this.calc = null; this.calcState = 'failed'; this.calcError = String(e?.message ?? e);
        return [];
      }
    })();
    return this.calcReady;
  }

  #staleFormulas() {
    for (const sh of this.book.sheets) for (const cl of sh.model?.cells.values() ?? []) if (cl.f && cl.value == null) return true;
    return false;
  }

  #putCalc(si, k) {
    const e = this.overlay[si].get(k);
    const r = keyRow(k), c = keyCol(k);
    const ct = e?.content;
    const cs = this.s2c[si];
    if (cs < 0) return;
    const o = this.#orig(si, k), id = `${si}:${k}`;
    // 원래 수식은 처음 계산기에 넣기 전에 기억한다(되돌릴 때 다시 넣는다; 공유 수식의 딸린 칸은 파일에 글이 없다)
    if (o?.f && !this.origF.has(id)) this.origF.set(id, this.calc.formula(cs, r, c) || stripPrefixes(o.f.text ?? ''));
    if (!ct || ct.keepF) { if (o?.f) this.calc.put(cs, r, c, 4, this.origF.get(id)); else this.calc.put(cs, r, c, ...this.#calcKind(o?.value)); return; }
    if (ct.userF != null) { this.calc.put(cs, r, c, 4, ct.userF); return; }
    this.calc.put(cs, r, c, ...this.#calcKind(ct.kind === 'blank' ? null : ct.v));
  }
  #calcKind(v) {
    if (v == null || v === '') return [0, ''];
    if (typeof v === 'number') return [1, String(v)];
    if (typeof v === 'boolean') return [3, v ? '1' : '0'];
    if (typeof v === 'object' && v.error) return [5, v.error];
    return [2, String(v)];
  }
  /** 계산기 결과(JSON) → 덮어쓰기에 값 반영. 바뀐 칸 [시트, key] 목록. */
  #applyCalc(json) {
    const out = [];
    for (const [cs, r, c, t, v] of JSON.parse(json)) {
      const si = this.c2s[cs];
      const k = key(r, c);
      const val = t === 'n' ? v : t === 's' ? v : t === 'b' ? v : t === 'e' ? { error: v } : null;
      const cur = this.overlay[si].get(k);
      const o = this.#orig(si, k);
      if (cur?.content) {
        if (cur.content.userF != null || cur.content.keepF) cur.content.v = val;
        else continue;   // 값 칸(계산기가 넘친 배열 칸으로 본 것 등)은 사용자가 친 값을 둔다
      } else if (o?.f || (o && !cur)) {
        if (!o.f && !this.#spillCell(si, r, c)) continue;
        if (sameVal(o.value, val) && !cur) continue;
        const e = cur ?? { s: o.s };
        e.content = { kind: 'calc', v: val, keepF: !!o.f };
        this.overlay[si].set(k, e);
      } else if (!o) {
        // 넘친 배열이 새 칸으로 퍼졌다(동적 배열). 파일에는 값 칸으로 쓴다.
        const e = cur ?? { s: 0 };
        e.content = { kind: 'calc', v: val };
        this.overlay[si].set(k, e);
      }
      this.valuesChanged = true;
      out.push([si, k]);
    }
    return out;
  }
  #spillCell(si, r, c) { return !!this.calc; }

  // ── 읽기 ───────────────────────────────────────────────────────────
  #sheet(si) { const s = this.book.sheets[si]?.model; if (!s) throw new EditError('bad_request', 'no sheet'); return s; }
  #orig(si, k) { return this.#sheet(si).cells.get(k) ?? null; }
  /** 칸의 지금 상태 {s, v, f(보이는 수식, = 없음) | null} */
  state(si, k) {
    const o = this.#orig(si, k), e = this.overlay[si].get(k);
    const s = e ? e.s : o?.s ?? this.#rowColStyle(si, k);
    if (e?.content) {
      const ct = e.content;
      const f = ct.userF != null ? ct.userF : ct.keepF ? this.#formulaText(si, k, o) : null;
      return { s, v: ct.kind === 'blank' ? null : ct.v, f };
    }
    return { s, v: o?.value ?? null, f: o?.f ? this.#formulaText(si, k, o) : null, rich: !!o?.rich };
  }
  #rowColStyle() { return 0; }
  #formulaText(si, k, o) {
    if (this.calc && this.s2c[si] >= 0) { const t = this.calc.formula(this.s2c[si], keyRow(k), keyCol(k)); if (t) return t; }
    if (o?.f?.text) return stripPrefixes(o.f.text);
    return null;   // 공유 수식의 자식 칸: 계산기를 받을 때까지 모른다
  }

  sheets() {
    return this.book.sheets.map((s) => ({ name: s.name, state: s.state, readOnly: s.model?.readOnly ?? null }));
  }

  /** 시트 하나의 틀: 크기·열 너비·행 높이·병합·고정 칸·잠긴 범위. */
  sheetInfo(si) {
    const sh = this.#sheet(si);
    let maxR = sh.maxR, maxC = sh.maxC;
    for (const k of this.overlay[si].keys()) { maxR = Math.max(maxR, keyRow(k)); maxC = Math.max(maxC, keyCol(k)); }
    return {
      name: this.book.sheets[si].name, readOnly: sh.readOnly ?? null, protected: !!sh.protected,
      maxR, maxC, defW: sh.defW, defH: sh.defH, cols: sh.cols, rowH: [...sh.rowH], hiddenRows: [...sh.hiddenRows],
      merges: sh.merges, frozen: sh.frozen ?? null, locks: sh.locks,
    };
  }

  /** 서식 표: 번호 from부터 끝까지(격자는 받은 뒤 새로 생긴 것만 더 받는다). */
  styleTable(from = 0) {
    const out = [];
    for (let i = from; i < this.styles.xfCount(); i++) out.push(this.styles.view(i));
    return out;
  }

  /** 칸 하나의 화면 값: [r, c, 글, 서식 번호, 맞춤, 글자 색(서식 코드 [Red] 등)] */
  cellView(si, k) {
    const st = this.state(si, k);
    const code = this.styles.code(this.styles.xf(st.s)?.numFmtId ?? 0);
    let d = display(st.v, code, this.book.date1904);
    if (st.f != null && st.v == null && this.calcState === 'loading') d = { text: '…', align: 'center' };
    return [keyRow(k), keyCol(k), d.text, st.s, d.align, d.color ?? null];
  }

  /** 보이는 범위의 칸들(내용이나 서식이 있는 것만). */
  range(si, r0, c0, r1, c1) {
    const sh = this.#sheet(si), out = [];
    const area = (r1 - r0 + 1) * (c1 - c0 + 1);
    const seen = new Set();
    const add = (k) => { if (seen.has(k)) return; seen.add(k); const r = keyRow(k), c = keyCol(k); if (r >= r0 && r <= r1 && c >= c0 && c <= c1) out.push(this.cellView(si, k)); };
    if (area < sh.cells.size) { for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) { const k = key(r, c); if (sh.cells.has(k) || this.overlay[si].has(k)) add(k); } }
    else { for (const k of sh.cells.keys()) add(k); for (const k of this.overlay[si].keys()) add(k); }
    return out;
  }

  /** 수식 입력줄과 잠금: {input, locked, s} */
  cell(si, r, c) {
    const k = key(r, c), st = this.state(si, k);
    let input;
    if (st.f != null) input = '=' + st.f;
    else if (this.#orig(si, k)?.f && st.f == null) input = '=…';
    else if (st.v == null) input = '';
    else if (typeof st.v === 'object') input = st.v.error;
    else if (typeof st.v === 'boolean') input = st.v ? 'TRUE' : 'FALSE';
    else if (typeof st.v === 'number') input = this.#numberInput(st.v, st.s);
    else input = parseInput(st.v).kind !== 's' || st.v.startsWith("'") ? "'" + st.v : st.v;
    return { input, locked: this.lockReason(si, r, c), s: st.s, rich: !!st.rich };
  }
  #numberInput(v, s) {
    const code = this.styles.code(this.styles.xf(s)?.numFmtId ?? 0);
    if (isDateFormat(code) && Number.isInteger(v) && v > 0) { const t = formatValue(v, 'yyyy-mm-dd', this.book.date1904).text; if (/^\d{4}-\d\d-\d\d$/.test(t)) return t; }
    if (/%/.test(code.replace(/"[^"]*"|\\./g, ''))) return `${+(v * 100).toPrecision(15)}%`;
    return String(+v.toPrecision(15));
  }

  /** 칸을 고칠 수 없는 이유(없으면 null). */
  lockReason(si, r, c) {
    const sh = this.#sheet(si);
    if (sh.readOnly) return `읽기 전용 시트(${sh.readOnly})`;
    for (const l of sh.locks) if (inRange(l.g, r, c)) return l.why;
    for (const g of sh.merges) if (inRange(g, r, c) && (r !== g.r0 || c !== g.c0)) return '병합된 칸';
    const k = key(r, c), o = this.#orig(si, k);
    if (o?.extra) return '동적 배열·데이터 형식 칸';
    if (sh.protected) { const st = this.state(si, k); if (this.styles.xf(st.s)?.locked !== false) return '보호된 시트'; }
    if (o?.f?.t === 'shared' && o.f.ref && !this.calc) {
      // 공유 수식의 기준 칸: 고치면 딸린 칸의 수식을 풀어 써야 하는데, 그 글은 계산기가 안다
      return this.calcState === 'loading' ? '계산기를 받는 중' : '공유 수식(계산기를 쓸 수 없음)';
    }
    return null;
  }

  // ── 고치기 ─────────────────────────────────────────────────────────
  #check(si, cells) {
    if (cells.length > MAX_OP_CELLS) throw new EditError('too_many', `칸이 ${MAX_OP_CELLS}개를 넘습니다`);
    for (const [r, c] of cells) {
      const why = this.lockReason(si, r, c);
      if (why) throw new EditError('edit_locked', `${addr(r, c)}: ${why}`);
    }
  }

  /** 한 번의 고침(되돌리기 단위)을 기록하며 적용. fn(put)으로 칸을 바꾼다. */
  async #op(si, label, fn) {
    const before = new Map();
    const touch = (k) => { if (!before.has(k)) { const e = this.overlay[si].get(k); before.set(k, e ? clone(e) : undefined); } };
    const contentKeys = [];
    const put = (k, next, isContent) => { touch(k); if (next) this.overlay[si].set(k, next); else this.overlay[si].delete(k); if (isContent) contentKeys.push(k); };
    fn(put);
    // 계산
    let calcTouched = [];
    if (contentKeys.length) {
      for (const k of contentKeys) this.edited.add(`${si}:${k}`);
      if (this.calc) {
        // 계산이 바꿀 칸의 이전 상태도 기록해야 되돌릴 수 있다: 바뀐 뒤에 알게 되므로 계산 전 덮어쓰기를 통째로 기억한다
        const snap = this.overlay.map((m) => m);
        const prev = new Map();
        for (const k of contentKeys) this.#putCalc(si, k);
        const json = this.calc.commit();
        for (const [cs, r, c] of JSON.parse(json)) { const csi = this.c2s[cs], kk = key(r, c), id = `${csi}:${kk}`; if (!prev.has(id) && !(csi === si && before.has(kk))) { const e = snap[csi].get(kk); prev.set(id, e ? clone(e) : undefined); } }
        calcTouched = this.#applyCalc(json);
        this.#lastCalcPrev = prev;
      } else if (this.hasFormulas || contentKeys.some((k) => this.overlay[si].get(k)?.content?.userF != null)) {
        this.hasFormulas = true;
        this.startCalc();
      }
    }
    const calcPrev = this.#lastCalcPrev ?? new Map(); this.#lastCalcPrev = null;
    const rec = { si, label, before, after: new Map([...before.keys()].map((k) => [k, clone(this.overlay[si].get(k))])), calcPrev, contentKeys };
    rec.calcAfter = new Map([...calcPrev.keys()].map((id) => { const [csi, kk] = id.split(':').map(Number); return [id, clone(this.overlay[csi].get(kk))]; }));
    this.undo.push(rec); if (this.undo.length > MAX_UNDO) this.undo.shift();
    this.redo = [];
    const changed = [...before.keys()].map((k) => [si, k]).concat(calcTouched);
    return changed;
  }
  #lastCalcPrev = null;

  /** 칸들에 친 글 넣기: edits [{r, c, text}] (붙여 넣기도 이것). */
  async set(si, edits) {
    this.#check(si, edits.map((e) => [e.r, e.c]));
    const parsed = edits.map((e) => ({ ...e, p: parseInput(e.text, { date1904: this.book.date1904 }) }));
    // 수식 해석 확인(계산기가 있을 때): 해석되지 않거나 파일 철자를 아직 못 쓰는 수식은 받지 않는다
    for (const e of parsed) if (e.p.kind === 'f') {
      if (this.CalcBook && !this.CalcBook.parses(e.p.f)) throw new EditError('bad_formula', `${addr(e.r, e.c)}: 수식을 해석하지 못했습니다`);
      if (this.calcModule?.needs_unsupported_spelling?.(e.p.f)) throw new EditError('bad_formula', `${addr(e.r, e.c)}: LET·LAMBDA·표 참조·# 넘침 범위는 아직 저장하지 못합니다`);
    }
    const rich = parsed.some((e) => this.#orig(si, key(e.r, e.c))?.rich);
    const changed = await this.#op(si, 'set', (put) => {
      for (const e of parsed) {
        const k = key(e.r, e.c), st = this.state(si, k), o = this.#orig(si, k);
        let s = st.s;
        if (e.p.autoFmt) { const code = this.styles.code(this.styles.xf(s)?.numFmtId ?? 0); if (code === 'General') s = this.styles.derive(s, { numFmt: e.p.autoFmt }); }
        let content;
        if (e.p.kind === 'blank') content = { kind: 'blank', v: null };
        else if (e.p.kind === 'f') content = { kind: 'f', userF: e.p.f, v: null };
        else content = { kind: e.p.kind, v: e.p.v };
        if (o?.f || content.userF != null) this.formulasChanged = true;
        this.valuesChanged = true;
        const unchanged = content.kind === 'blank' && !o && s === (o?.s ?? 0);
        put(k, unchanged ? null : { s, content }, true);
        // 공유 수식 기준 칸을 고치면 딸린 칸들은 각자 수식을 풀어 쓴다(파일에서 기준이 사라지므로)
        if (o?.f?.t === 'shared' && o.f.ref && this.calc) this.#expandShared(si, o.f.si, k, put);
      }
    });
    return { changed: this.#views(changed), warn: rich && !this.richWarned ? ((this.richWarned = true), 'rich') : null };
  }

  #expandShared(si, sid, masterK, put) {
    const sh = this.#sheet(si);
    for (const [k, cl] of sh.cells) {
      if (k === masterK || cl.f?.t !== 'shared' || cl.f.si !== sid) continue;
      const cur = this.overlay[si].get(k);
      if (cur?.content && !cur.content.keepF) continue;   // 이미 따로 고친 칸
      const ft = this.s2c[si] >= 0 ? this.calc.formula(this.s2c[si], cl.r, cl.c) : '';
      if (!ft) continue;
      put(k, { s: cur ? cur.s : cl.s, content: { kind: 'f', userF: ft, v: cur?.content?.v ?? cl.value, expanded: true } }, false);
    }
  }

  /** 범위 지우기(내용만, 서식은 남긴다). */
  async clear(si, g) {
    const cells = [];
    const sh = this.#sheet(si);
    for (const k of new Set([...sh.cells.keys(), ...this.overlay[si].keys()])) { const r = keyRow(k), c = keyCol(k); if (inRange(g, r, c)) { const st = this.state(si, k); if (st.v != null || st.f != null) cells.push([r, c]); } }
    if (!cells.length) return { changed: [] };
    return this.set(si, cells.map(([r, c]) => ({ r, c, text: '' })));
  }

  /** 범위 서식 바꾸기. change는 StyleEditor.derive와 같다. 빈 칸에도 서식을 단다(범위 안 모든 칸, 상한 있음). */
  async format(si, g, change) {
    if (this.styles.locked) throw new EditError('edit_locked', this.styles.locked);
    const n = (g.r1 - g.r0 + 1) * (g.c1 - g.c0 + 1);
    if (n > MAX_OP_CELLS) throw new EditError('too_many', `칸이 ${MAX_OP_CELLS}개를 넘습니다`);
    const cells = [];
    for (let r = g.r0; r <= g.r1; r++) for (let c = g.c0; c <= g.c1; c++) cells.push([r, c]);
    this.#check(si, cells);
    if (change.numFmt) { const p = NUMFMT_PRESETS.find((x) => x.key === change.numFmt); if (!p) throw new EditError('bad_request', 'numFmt'); change = { ...change, numFmt: { id: p.id, code: p.code } }; }
    const changed = await this.#op(si, 'format', (put) => {
      for (const [r, c] of cells) {
        const k = key(r, c), st = this.state(si, k);
        const s = this.styles.derive(st.s, change);
        if (s === st.s) continue;
        const cur = this.overlay[si].get(k);
        put(k, cur ? { ...clone(cur), s } : { s, content: null }, false);
      }
    });
    return { changed: this.#views(changed), styles: true };
  }

  async undoOp() { return this.#replay(this.undo, this.redo, 'before', 'calcPrev'); }
  async redoOp() { return this.#replay(this.redo, this.undo, 'after', 'calcAfter'); }
  async #replay(from, to, side, calcSide) {
    const rec = from.pop();
    if (!rec) return { changed: [] };
    const changed = [];
    for (const [k, e] of rec[side]) { if (e) this.overlay[rec.si].set(k, clone(e)); else this.overlay[rec.si].delete(k); changed.push([rec.si, k]); }
    for (const [id, e] of rec[calcSide]) { const [csi, kk] = id.split(':').map(Number); if (e) this.overlay[csi].set(kk, clone(e)); else this.overlay[csi].delete(kk); changed.push([csi, kk]); }
    if (this.calc && rec.contentKeys.length) {
      // 계산기 안의 내용도 되돌린 뒤 다시 계산한다. 결과는 되돌린 덮어쓰기와 같아야 하고, 다르면 계산기 쪽을 따른다.
      for (const k of rec.contentKeys) this.#putCalc(rec.si, k);
      changed.push(...this.#applyCalc(this.calc.commit()));
    }
    to.push(rec);
    return { changed: this.#views(changed) };
  }

  viewsOf(list) { return this.#views(list ?? []); }
  #views(list) {
    const seen = new Set(), out = [];
    for (const [si, k] of list) { const id = `${si}:${k}`; if (seen.has(id)) continue; seen.add(id); out.push([si, ...this.cellView(si, k)]); }
    return out;
  }

  get dirty() { return this.overlay.some((m) => m.size > 0); }
  status() { return { canUndo: this.undo.length > 0, canRedo: this.redo.length > 0, dirty: this.dirty, calc: this.calcState }; }

  /** 저장: 새 XLSX 바이트. 계산기를 받는 중이면 기다린다(이전 고침의 값이 들어가게). */
  async save() {
    if (this.calcState === 'loading') await this.calcReady;
    const edits = new Map();
    this.overlay.forEach((m, i) => {
      if (!m.size) return;
      const out = new Map();
      for (const [k, e] of m) {
        const ct = e.content;
        let content = null;
        if (ct) {
          const f = ct.userF != null ? this.#fileFormula(ct.userF) : null;
          content = { kind: ct.kind, v: ct.v, f, keepF: !!ct.keepF };
        }
        out.set(k, { s: e.s, content });
      }
      edits.set(i, out);
    });
    const bytes = await saveBook(this.book, edits, { styles: this.styles, formulasChanged: this.formulasChanged, valuesChanged: this.valuesChanged, hasFormulas: this.hasFormulas });
    await this.#verify(bytes, edits);
    return bytes;
  }
  /** 저장본을 우리 읽기 모델로 다시 열어 고친 칸이 그대로 들어갔는지 본다. 어긋나면 저장하지 않는다. */
  async #verify(bytes, edits) {
    let b2;
    try { b2 = await Book.open(bytes); } catch (e) { throw new EditError('save_failed', `저장본을 다시 열지 못했습니다: ${e.message}`); }
    for (const [si, m] of edits) {
      const sh = await b2.sheet(si);
      for (const [k, e] of m) {
        const got = sh.cells.get(k);
        const ct = e.content;
        let ok;
        if (!ct) ok = true;                                   // 서식만 바꾼 칸: 내용은 원래 그대로
        else if (ct.f != null || ct.keepF) ok = !!got?.f;
        else if (ct.kind === 'blank' || ct.v == null) ok = got?.value == null && !got?.f;
        else ok = !got?.f && sameVal(got?.value, ct.v);
        if (ok && e.s != null) ok = (got?.s ?? 0) === e.s;
        if (!ok) throw new EditError('save_failed', `${addr(keyRow(k), keyCol(k))}: 저장본에서 고친 내용이 달라 저장하지 않았습니다`);
      }
    }
  }
  #fileFormula(t) { return this.CalcBook ? this.CalcBook.file_formula(t) : t.replace(/^=/, ''); }
}

const clone = (e) => (e ? { s: e.s, content: e.content ? { ...e.content } : null } : undefined);
function sameVal(a, b) {
  if (a && typeof a === 'object' && b && typeof b === 'object') return a.error === b.error;
  if (typeof a === 'number' && typeof b === 'number') return a === b || Math.abs(a - b) <= 1e-12 * Math.max(1, Math.abs(a));
  return (a ?? null) === (b ?? null);
}
export { rangeName, cleanText };
