// PPTX 편집 세션(4-5): 덧칠 층(바뀐 부품의 지금 원문)·되돌리기·잠금·다시 읽기·저장과 저장본 검증.
// 편집 하나 = 바뀐 부품들의 이전·이후 원문. 고친 슬라이드만 읽기 해석기(docx/pptx.js)로 다시 읽어 색인·IR을 바꾼다.
import { openZip } from '../docx/zip.js';
import { slideTree, findShape, txBodyOf, setXfrm, setBlip, EditError } from './deck.js';
import { readParas, writeParas, formatAll, parasRange } from './text.js';
import { overlayZip, relsPath, relTarget, addRel, ensureDefault, sniffImage, newMediaName, saveDeck, REL_IMAGE, MIME } from './write.js';
import { prefixFor, splice, NS_A } from './xml.js';

export { EditError };
const MAX_HISTORY = 200;
const MAX_IMAGE = 32 * 1024 * 1024;
const td = new TextDecoder();
const hexOf = (c) => (Array.isArray(c) ? c.map((v) => Math.max(0, Math.min(255, v | 0)).toString(16).padStart(2, '0')).join('').toUpperCase() : null);

/** IR 상자 → 글 요약(검증·시험용) */
export const boxText = (el) => (el?.content ?? []).map((b) => (b.type === 'table' ? b.rows.map((r) => r.cells.map((c) => c.content.map((p) => (p.content ?? []).map((x) => x.text ?? (x.type === 'line_break' ? '\n' : '')).join('')).join('\n')).join('\t')).join('\n') : (b.content ?? []).map((x) => x.text ?? (x.type === 'line_break' ? '\n' : '')).join(''))).join('\n');

export class PptxSession {
  /**
   * @param {Uint8Array} bytes 원본
   * @param {{ parsePptx: Function }} deps
   */
  static async open(bytes, deps) {
    const s = new PptxSession(bytes, deps);
    const zip = openZip(bytes);
    if (zip.names().some((n) => /\.(xml|rels)$/.test(n)) === false) throw new EditError('corrupt', 'not a package');
    const r = await deps.parsePptx(bytes, { index: true, imgCache: s.imgCache });
    s.sections = r.ir.sections; s.slides = r.slides; s.width = r.width; s.height = r.height;
    if (s.sections.length !== s.slides.length) throw new EditError('corrupt', 'slide count');
    return s;
  }

  constructor(bytes, deps) {
    this.bytes = bytes; this.deps = deps;
    this.over = new Map();       // 부품 이름 → 지금 원문(문자열) 또는 바이트(새 그림). null이면 없음.
    this.origCache = new Map();  // 부품 이름 → 원본 원문(없으면 null)
    this.bom = new Set();        // BOM이 있던 부품(저장 때 되살린다)
    this.imgCache = new Map();
    this.undoStack = []; this.redoStack = [];
    this.savedAt = 0; this.version = 0; this.nextId = 1;   // version: 지금 상태의 번호(되돌리면 예전 번호로 돌아가 저장한 상태와 같으면 dirty가 아니다)
  }

  // ── 부품 ────────────────────────────────────────────────────────
  async orig(name) {
    if (this.origCache.has(name)) return this.origCache.get(name);
    const z = this.zip0 ??= openZip(this.bytes);
    let t = null;
    if (z.has(name)) {
      const b = await z.read(name);
      if (b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf) this.bom.add(name);
      t = td.decode(b);
    }
    this.origCache.set(name, t);
    this.zip0 = null;   // openZip은 읽은 양을 누적해 상한을 둔다: 다음 읽기는 새로 연다
    return t;
  }
  async text(name) { return this.over.has(name) ? this.over.get(name) : this.orig(name); }
  async names() { return overlayZip(this.bytes, this.over).names(); }

  // ── 색인 ────────────────────────────────────────────────────────
  slideOf(k) { const s = this.slides[k]; if (!s) throw new EditError('bad_request', 'bad slide'); return s; }
  entryOf(k, path) {
    const walk = (list) => { for (const e of list) { if (e.path === path) return e; if (e.kids) { const f = walk(e.kids); if (f) return f; } } return null; };
    const e = walk(this.slideOf(k).shapes);
    if (!e) throw new EditError('stale', 'no shape');
    return e;
  }
  /** 메인에 보낼 가벼운 색인(IR 참조 없이). 옮기기 잠금 이유를 단다. */
  index(k) {
    const lite = (e, rotParent) => {
      const rot = rotParent || !!e.rot;
      const o = { path: e.path, kind: e.kind, box: e.box, ph: e.ph, text: !!e.text };
      o.move = !!e.box && !rot && e.lock !== 'deep' && !(e.kind === 'grpSp' && e.box && e.box.w === 0 && e.box.h === 0);
      if (rot) o.why = 'rot';
      if (e.lock) o.lock = e.lock;
      if (e.warp) o.warp = true;
      if (e.kind === 'pic') o.pic = !e.linked;
      if (e.cells) o.cells = e.cells.map((c) => ({ r: c.r, c: c.c, box: c.box, text: c.text }));
      if (e.kids) o.kids = e.kids.map((x) => lite(x, rot));
      return o;
    };
    return this.slideOf(k).shapes.map((e) => lite(e, false));
  }
  indexAll() { return this.slides.map((_, k) => this.index(k)); }

  // ── 편집 적용·되돌리기 ───────────────────────────────────────────
  /** changes: Map(이름 → 새 값). 바뀐 슬라이드를 다시 읽고 { slides: [번호…] }를 돌려준다. */
  async #commit(changes, kind) {
    const step = new Map();
    for (const [name, v] of changes) step.set(name, { before: this.over.has(name) ? this.over.get(name) : await this.orig(name), after: v, had: this.over.has(name) });
    this.undoStack.push({ step, kind, from: this.version, to: this.nextId++ });
    if (this.undoStack.length > MAX_HISTORY) this.undoStack.shift();
    this.redoStack = [];
    return this.#apply(step, 'after', this.undoStack.at(-1).to);
  }
  async #apply(step, which, version) {
    for (const [name, v] of step) {
      const val = v[which];
      if (which === 'before' && !v.had) this.over.delete(name); else this.over.set(name, val);
      this.imgCache.delete(name);   // 되돌린 뒤 같은 이름으로 다른 그림이 들어올 수 있다
    }
    this.version = version;
    const touched = new Set();
    for (const name of step.keys()) {
      this.slides.forEach((s, k) => { if (s.part === name || relsPath(s.part) === name) touched.add(k); });
    }
    for (const k of touched) await this.#rerender(k);
    return { slides: [...touched] };
  }
  async #rerender(k) {
    const zip = overlayZip(this.bytes, this.over);
    const r = await this.deps.parsePptx(null, { zip, only: this.slides[k].part, index: true, imgCache: this.imgCache });
    if (r.ir.sections.length !== 1) throw new EditError('corrupt', 'rerender');
    this.sections[k] = r.ir.sections[0];
    this.slides[k] = r.slides[0];
  }
  async undo() { const u = this.undoStack.pop(); if (!u) return null; this.redoStack.push(u); return { ...(await this.#apply(u.step, 'before', u.from)), kind: u.kind }; }
  async redo() { const u = this.redoStack.pop(); if (!u) return null; this.undoStack.push(u); return { ...(await this.#apply(u.step, 'after', u.to)), kind: u.kind }; }
  status() { return { canUndo: this.undoStack.length > 0, canRedo: this.redoStack.length > 0, dirty: this.version !== this.savedAt }; }

  // ── 글 ──────────────────────────────────────────────────────────
  async #shapeXml(k, path) {
    const part = this.slideOf(k).part;
    const xml = await this.text(part);
    if (xml == null) throw new EditError('corrupt', 'no slide part');
    const { spTree } = slideTree(xml);
    return { part, xml, shape: findShape(spTree, path) };
  }

  /** 편집 상자에 띄울 문단·조각과 보이는 서식(읽기 해석기가 푼 값). */
  async getText(k, path, cell) {
    const e = this.entryOf(k, path);
    const { xml, shape } = await this.#shapeXml(k, path);
    const tb = txBodyOf(shape, cell);
    if (!tb) throw new EditError('locked', 'no text body');
    const paras = readParas(xml, tb);
    const el = cell ? e.cells?.find((c) => c.r === cell.r && c.c === cell.c)?.el : e.el;
    const irParas = cell ? el?.content ?? [] : (el?.content ?? []).filter((b) => b.type === 'paragraph');
    const byP = new Map(irParas.filter((p) => p.src != null).map((p) => [p.src, p]));
    let def = null;
    for (const p of irParas) for (const r of p.content ?? []) if (r.type === 'text') { def ??= r; }
    const disp = (r) => (r ? { sz: r.font_size_half_pt / 2, b: !!r.bold, i: !!r.italic, u: !!r.underline, color: hexOf(r.color), font: r.font_name ?? null } : null);
    const out = paras.map((p, pi) => {
      const ip = byP.get(pi);
      const runs = p.order.map((ki) => {
        const o = p.kids.get(ki);
        const ir = ip?.content?.find((x) => x.src === ki);
        return { k: o.k, ref: [pi, ki], t: o.t, d: disp(ir) };
      });
      const first = ip?.content?.find((x) => x.type === 'text');
      return { pi, locked: p.locked, align: ip?.alignment ?? 'left', runs, d: disp(first) };
    });
    return { paras: out, def: disp(def) ?? { sz: 18, b: false, i: false, u: false, color: '000000', font: null }, anchor: el?.anchor ?? 't', inset: el?.inset ?? [91440, 45720, 91440, 45720], warp: !!e.warp };
  }

  async setText(k, path, cell, model) {
    if (!Array.isArray(model) || model.length > 20000) throw new EditError('bad_request', 'bad model');
    const { part, xml, shape } = await this.#shapeXml(k, path);
    const tb = txBodyOf(shape, cell);
    if (!tb) throw new EditError('locked', 'no text body');
    const orig = readParas(xml, tb);
    const aPx = orig[0]?.px ?? prefixFor(xml, NS_A) ?? 'a';
    const range = parasRange(tb);
    const next = splice(xml, [{ a: range.a, b: range.b, s: writeParas(orig, model, aPx) }]);
    if (next === xml) return { slides: [], same: true, ...this.status() };
    return { ...(await this.#commit(new Map([[part, next]]), 'text')), ...this.status() };
  }

  /** 도형(또는 표 칸) 전체 글에 서식. fmt의 값이 'toggle'이면 지금 보이는 서식이 모두 켜져 있을 때 끄고 아니면 켠다. */
  async formatShape(k, path, cell, fmt) {
    const e = this.entryOf(k, path);
    const { part, xml, shape } = await this.#shapeXml(k, path);
    const cells = cell ? [cell] : e.cells ? e.cells.filter((c) => c.text).map((c) => ({ r: c.r, c: c.c })) : [null];
    const f = { ...fmt };
    // 토글은 바꿀 문단(잠기지 않은 문단)의 글자만 보고 정한다: 잠긴 문단은 그대로 두므로 셈에 넣으면 같은 값을 거듭 쓴다
    const lockedOf = (c) => { const tb = txBodyOf(shape, c); return new Set(tb ? readParas(xml, tb).flatMap((p, i) => (p.locked ? [i] : [])) : []); };
    for (const key of ['b', 'i', 'u']) {
      if (f[key] !== 'toggle') continue;
      const els = cell || e.cells ? cells.map((c) => [e.cells?.find((x) => x.r === c.r && x.c === c.c)?.el, lockedOf(c)]) : [[e.el, lockedOf(null)]];
      const runs = els.flatMap(([el, locked]) => (el?.content ?? []).flatMap((b) => (b.type === 'paragraph' && !locked.has(b.src) ? b.content : [])).filter((r) => r?.type === 'text'));
      const on = runs.length > 0 && runs.every((r) => (key === 'b' ? r.bold : key === 'i' ? r.italic : r.underline));
      f[key] = !on;
    }
    const edits = [];
    for (const c of cells) {
      const tb = txBodyOf(shape, c);
      if (!tb) continue;
      const orig = readParas(xml, tb);
      if (!orig.length) continue;
      const aPx = orig[0].px ?? 'a';
      const range = parasRange(tb);
      edits.push({ a: range.a, b: range.b, s: formatAll(orig, f, aPx) });
    }
    if (!edits.length) throw new EditError('locked', 'no text');
    const next = splice(xml, edits);
    if (next === xml) return { slides: [], same: true, ...this.status() };
    return { ...(await this.#commit(new Map([[part, next]]), 'format')), applied: f, ...this.status() };
  }

  // ── 위치·크기 ────────────────────────────────────────────────────
  /** b = { x, y, w, h }: 슬라이드 절대 좌표(EMU). 그룹 안 도형은 그룹 변환을 거꾸로 적용한다. */
  async setBox(k, path, b) {
    const e = this.entryOf(k, path);
    const lite = this.#findLite(k, path);
    if (!lite?.move) throw new EditError('locked', lite?.why === 'rot' ? 'rotated' : 'cannot move');
    for (const v of [b?.x, b?.y, b?.w, b?.h]) if (!Number.isFinite(v) || Math.abs(v) > 2e10) throw new EditError('bad_request', 'bad box');
    const T = e.T;
    const loc = { x: (b.x - T.tx) / T.sx, y: (b.y - T.ty) / T.sy, cx: Math.max(0, b.w) / T.sx, cy: Math.max(0, b.h) / T.sy };
    const { part, xml, shape } = await this.#shapeXml(k, path);
    const next = setXfrm(xml, shape, loc);
    if (next === xml) return { slides: [], same: true, ...this.status() };
    return { ...(await this.#commit(new Map([[part, next]]), 'move')), ...this.status() };
  }
  #findLite(k, path) {
    const walk = (list) => { for (const e of list) { if (e.path === path) return e; if (e.kids) { const f = walk(e.kids); if (f) return f; } } return null; };
    return walk(this.index(k));
  }

  // ── 그림 바꾸기 ─────────────────────────────────────────────────
  /** 그림 도형의 그림을 바꾼다. size = { w, h }(새 그림 px): 상자 안에 비율을 맞춰 가운데 놓는다(회전한 그림은 상자 그대로). */
  async setImage(k, path, data, size) {
    const e = this.entryOf(k, path);
    if (e.kind !== 'pic' || e.linked) throw new EditError('locked', 'not a picture');
    const u8 = data instanceof Uint8Array ? data : new Uint8Array(data ?? []);
    if (!u8.length || u8.length > MAX_IMAGE) throw new EditError('bad_request', 'image size');
    const ext = sniffImage(u8);
    if (!ext) throw new EditError('bad_request', 'image type');
    const { part, xml, shape } = await this.#shapeXml(k, path);
    const media = newMediaName(await this.names(), ext);
    const rp = relsPath(part);
    const { xml: rels, id } = addRel(await this.text(rp), REL_IMAGE, relTarget(part, media));
    const ct = ensureDefault(await this.text('[Content_Types].xml') ?? '', ext === 'jpeg' ? 'jpeg' : ext, MIME[ext]);
    let next = setBlip(xml, shape, id);
    const lite = this.#findLite(k, path);
    if (lite?.move && size?.w > 0 && size?.h > 0 && e.box) {
      const s = Math.min(e.box.w / size.w, e.box.h / size.h), w = size.w * s, h = size.h * s;
      const fitted = { x: e.box.x + (e.box.w - w) / 2, y: e.box.y + (e.box.h - h) / 2, w, h };
      const T = e.T;
      const { spTree } = slideTree(next);
      next = setXfrm(next, findShape(spTree, path), { x: (fitted.x - T.tx) / T.sx, y: (fitted.y - T.ty) / T.sy, cx: fitted.w / T.sx, cy: fitted.h / T.sy });
    }
    const changes = new Map([[part, next], [rp, rels], [media, u8]]);
    if (ct !== (await this.text('[Content_Types].xml'))) changes.set('[Content_Types].xml', ct);
    return { ...(await this.#commit(changes, 'image')), ...this.status() };
  }

  // ── 저장 ────────────────────────────────────────────────────────
  /** 저장본 바이트. 저장 직후 우리 읽기로 다시 열어 모든 슬라이드의 도형·글·위치가 세션과 같은지 본다(다르면 저장하지 않는다). */
  async save() {
    const over = new Map();
    for (const [n, v] of this.over) over.set(n, typeof v === 'string' && this.bom.has(n) ? `﻿${v}` : v);
    const out = await saveDeck(this.bytes, over, async (n) => { const t = await this.orig(n); return t != null && this.bom.has(n) ? `﻿${t}` : t; });
    const back = await this.deps.parsePptx(out, { index: true });
    const a = summary(back.ir.sections, back.slides), b = summary(this.sections, this.slides);
    if (a !== b) throw new EditError('save_verify', 'saved deck differs');
    this.savedAt = this.version;
    return out;
  }
}

/** 슬라이드·도형 요약(위치는 EMU 정수, 글은 IR에서): 저장 검증과 시험이 쓴다. */
export function summary(sections, slides) {
  const one = (e) => ({ p: e.path, k: e.kind, b: e.box ? [e.box.x, e.box.y, e.box.w, e.box.h].map(Math.round) : null, t: e.cells ? e.cells.map((c) => boxText(c.el)).join('|') : boxText(e.el), img: e.el?.picture ? (e.el.content?.[0]?.data?.length ?? 0) : undefined, kids: e.kids?.map(one) });
  return JSON.stringify(slides.map((s, k) => ({ part: s.part, bg: sections[k]?.background_color, shapes: s.shapes.map(one) })));
}
