// PDF 주석·폼 편집(4-3-2, D-063). PDF Worker(src/pdf-worker.js) 안에서 돈다.
//
// 방식: 새 주석과 폼 값을 pdf.js의 annotationStorage에 넣고 doc.saveDocument()로 "증분 저장"한다.
// 증분 저장은 원본 바이트를 한 글자도 바꾸지 않고 끝에 바뀐 객체만 덧붙인다(무손실 저장 원칙).
// 저장한 뒤에는 결과를 다시 열어 쪽 수·주석·폼 값·원본 앞부분을 확인하고, 하나라도 다르면 파일을 내주지 않는다.
//
// 만들 수 있는 주석: 형광펜(Highlight), 메모(형광펜에 붙는 쪽지: Contents·Popup), 글 상자(FreeText), 손글씨(Ink).
// 밑줄·취소선·따로 선 메모(Text)는 pdf.js가 새로 쓰지 못해 뒤로 미뤘다(D-063).
// 모든 좌표는 화면 쪽 px(96dpi, 위가 0)로 받고 여기서 PDF 좌표(pt, 아래가 0, 쪽 /Rotate 반영)로 바꾼다.
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';

const T_FREETEXT = 3, T_HIGHLIGHT = 9, T_INK = 15;   // pdf.js AnnotationEditorType
const KEY = 'pdfjs_internal_editor_';                  // pdf.js가 "새 주석"으로 알아보는 저장소 키 머리
const LIMIT = { rects: 500, strokes: 200, points: 4000, text: 5000, note: 5000, value: 10000 };

const bad = (message) => ({ code: 'edit_failed', message });
const num = (v) => typeof v === 'number' && Number.isFinite(v);
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

function color(c, fallback) {
  if (!Array.isArray(c) || c.length !== 3 || !c.every(num)) return fallback;
  return c.map((v) => clamp(Math.round(v), 0, 255));
}

/** 편집 상태를 만든다. getPassword: 저장본을 다시 열 때 쓸 암호. */
export function createEdits(doc, PX, getPassword) {
  const storage = doc.annotationStorage;
  const views = new Map();     // 쪽 → { vp, view, rotate }
  const fields = new Map();    // 위젯 id → { page, type, name, on }
  const annots = new Map();    // 키 → { page, kind, value(저장소에 넣은 객체) }
  const parked = new Map();    // 지운 주석(되돌리기용): 키 → 같은 모양
  let seq = 0;

  async function view(page) {
    if (!Number.isInteger(page) || page < 0 || page >= doc.numPages) throw bad('bad page');
    let v = views.get(page);
    if (!v) {
      const p = await doc.getPage(page + 1);
      v = { vp: p.getViewport({ scale: PX }), view: p.view, rotate: p.rotate, page: p };
      views.set(page, v);
    }
    return v;
  }

  // 쪽 px 사각형 [x, y, w, h] → PDF 사각형 [x1, y1, x2, y2](네 꼭짓점을 바꿔 최소·최대. 90도 단위로 돌린 쪽도 맞다)
  function toPdfRect(vp, r) {
    if (!Array.isArray(r) || r.length !== 4 || !r.every(num) || r[2] < 0 || r[3] < 0) throw bad('bad rect');
    const [x, y, w, h] = r;
    const pts = [[x, y], [x + w, y], [x, y + h], [x + w, y + h]].map(([a, b]) => vp.convertToPdfPoint(a, b));
    const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
    return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
  }
  function toPxRect(vp, r) {
    const [a, b] = vp.convertToViewportPoint(r[0], r[1]), [c, d] = vp.convertToViewportPoint(r[2], r[3]);
    return [Math.min(a, c), Math.min(b, d), Math.abs(c - a), Math.abs(d - b)];
  }
  const union = (rs) => [Math.min(...rs.map((r) => r[0])), Math.min(...rs.map((r) => r[1])),
    Math.max(...rs.map((r) => r[2])), Math.max(...rs.map((r) => r[3]))];

  // ── 폼 ──────────────────────────────────────────────────────────────
  function kindOf(a) {
    if (a.fieldType === 'Tx') return 'text';
    if (a.fieldType === 'Btn') return a.checkBox ? 'check' : a.radioButton ? 'radio' : null;   // 누름 단추는 스크립트용이라 뺀다
    if (a.fieldType === 'Ch') return 'choice';
    return null;   // 서명(Sig) 칸은 채우지 않는다
  }
  function initial(a, type) {
    const v = a.fieldValue;
    if (type === 'text') return typeof v === 'string' ? v : '';
    if (type === 'check') return v != null && v !== 'Off' && v === a.exportValue;
    if (type === 'radio') return v != null && v !== 'Off' && v === a.buttonValue;
    return (Array.isArray(v) ? v : v ? [v] : []).map(String);
  }

  async function forms({ page }) {
    const { vp, page: p } = await view(page);
    const list = [];
    for (const a of await p.getAnnotations({ intent: 'display' })) {
      if (a.annotationType !== 20 || a.hidden || !Array.isArray(a.rect)) continue;   // 20 = Widget
      const type = kindOf(a);
      if (!type) continue;
      const on = type === 'check' ? a.exportValue : type === 'radio' ? a.buttonValue : null;
      fields.set(a.id, { page, type, name: a.fieldName || a.id, on });
      const stored = storage.getRawValue(a.id);
      const value = stored && 'value' in stored ? stored.value : initial(a, type);
      list.push({
        id: a.id, type, name: a.fieldName || '', value, rect: toPxRect(vp, a.rect),
        readOnly: !!a.readOnly, multiLine: !!a.multiLine, maxLen: a.maxLen || 0, comb: !!a.comb,
        options: type === 'choice' ? (a.options || []).map((o) => ({ value: String(o.exportValue), label: String(o.displayValue ?? o.exportValue) })) : undefined,
        multiSelect: !!a.multiSelect, combo: !!a.combo,
        fontSize: num(a.textFieldFontSize) ? a.textFieldFontSize : (a.defaultAppearanceData?.fontSize || 0),
        rotate: (a.rotation || 0),
      });
    }
    return { fields: list };
  }

  // 폼 값 하나를 바꾼다. 같은 이름의 라디오·체크 상자는 하나만 켜진다. 바뀐 위젯 목록을 돌려준다.
  // field: 위젯 id("6R"). 메시지의 id는 요청 번호라 이름을 달리 한다
  async function setField({ field: id, value }) {
    const f = fields.get(id);
    if (!f) throw bad('unknown field');
    const changed = [];
    const put = (k, v) => { storage.setValue(k, { value: v }); changed.push({ id: k, value: v }); };
    if (f.type === 'text') {
      if (typeof value !== 'string' || value.length > LIMIT.value) throw bad('bad value');
      put(id, value);
    } else if (f.type === 'check' || f.type === 'radio') {
      const on = !!value;
      put(id, on);
      if (on) for (const [k, g] of fields) if (k !== id && g.name === f.name && (g.type === 'check' || g.type === 'radio')) put(k, false);
    } else {
      if (!Array.isArray(value) || value.length > 1000 || !value.every((v) => typeof v === 'string')) throw bad('bad value');
      put(id, value.slice());
    }
    return { changed, page: f.page };
  }

  // ── 주석 ────────────────────────────────────────────────────────────
  async function addAnnot(m) {
    const { vp, view: box, rotate } = await view(m.page);
    const opacity = num(m.opacity) ? clamp(m.opacity, 0.05, 1) : 1;
    let value;
    if (m.kind === 'highlight') {
      if (!Array.isArray(m.rects) || !m.rects.length || m.rects.length > LIMIT.rects) throw bad('bad rects');
      const rs = m.rects.map((r) => toPdfRect(vp, r));
      const quadPoints = [], outlines = [];
      for (const [x1, y1, x2, y2] of rs) {
        quadPoints.push(x1, y2, x2, y2, x1, y1, x2, y1);   // 위 왼쪽, 위 오른쪽, 아래 왼쪽, 아래 오른쪽
        outlines.push([x1, y1, x1, y2, x2, y2, x2, y1]);
      }
      const rect = union(rs);
      value = { annotationType: T_HIGHLIGHT, pageIndex: m.page, rect, rotation: 0,
        color: color(m.color, [255, 235, 0]), opacity: num(m.opacity) ? opacity : 0.4, thickness: 12, quadPoints: new Float32Array(quadPoints), outlines };
      const note = typeof m.note === 'string' ? m.note.slice(0, LIMIT.note) : '';
      if (note.trim()) {
        // 메모: 형광펜에 쪽지(Contents)를 붙인다. 쪽지 창(Popup)은 형광펜 오른쪽 위, 쪽 안에 둔다
        const w = 180, h = 90;
        const px = clamp(rect[2] + 8, box[0], Math.max(box[0], box[2] - w)), py = clamp(rect[3] - h, box[1], Math.max(box[1], box[3] - h));
        value.popup = { contents: note, deleted: false, rect: [px, py, px + w, py + h] };
      }
    } else if (m.kind === 'ink') {
      if (!Array.isArray(m.strokes) || !m.strokes.length || m.strokes.length > LIMIT.strokes) throw bad('bad strokes');
      const thickness = num(m.thickness) ? clamp(m.thickness, 0.5, 40) / PX : 2;
      const lines = [], points = [];
      let all = [];
      for (const s of m.strokes) {
        if (!Array.isArray(s) || s.length < 2 || s.length % 2 || s.length > LIMIT.points * 2 || !s.every(num)) throw bad('bad stroke');
        const line = [], pts = [];
        for (let i = 0; i < s.length; i += 2) {
          const [x, y] = vp.convertToPdfPoint(s[i], s[i + 1]);
          line.push(NaN, NaN, NaN, NaN, x, y);   // NaN 넷 = 곡선이 아닌 직선 마디(pdf.js 형식)
          pts.push(x, y);
        }
        lines.push(line); points.push(pts);
        all = all.concat(pts);
      }
      const xs = all.filter((_, i) => i % 2 === 0), ys = all.filter((_, i) => i % 2 === 1);
      const pad = thickness;
      value = { annotationType: T_INK, pageIndex: m.page, rotation: 0,
        rect: [Math.min(...xs) - pad, Math.min(...ys) - pad, Math.max(...xs) + pad, Math.max(...ys) + pad],
        color: color(m.color, [0, 0, 0]), opacity, thickness, paths: { lines, points } };
    } else if (m.kind === 'freetext') {
      const text = typeof m.text === 'string' ? m.text.replace(/\r\n?/g, '\n').slice(0, LIMIT.text) : '';
      if (!text.trim()) throw bad('empty text');
      const fontSize = num(m.fontSize) ? clamp(m.fontSize, 4, 96) : 12;
      value = { annotationType: T_FREETEXT, pageIndex: m.page, rect: toPdfRect(vp, m.box), rotation: rotate,
        color: color(m.color, [0, 0, 0]), fontSize, value: text };
    } else {
      throw bad('unknown kind');
    }
    const key = `${KEY}${seq++}`;
    storage.setValue(key, value);
    annots.set(key, { page: m.page, kind: m.kind, value });
    return { key, page: m.page, rect: toPxRect(vp, value.rect) };
  }

  function removeAnnot({ key }) {
    const a = annots.get(key);
    if (!a) throw bad('unknown annotation');
    storage.remove(key);
    annots.delete(key); parked.set(key, a);
    return { page: a.page };
  }
  function restoreAnnot({ key }) {
    const a = parked.get(key);
    if (!a) throw bad('unknown annotation');
    storage.setValue(key, a.value);
    parked.delete(key); annots.set(key, a);
    return { page: a.page };
  }

  // ── 저장 ────────────────────────────────────────────────────────────
  async function save() {
    const orig = await doc.getData();
    if (!storage.size) return { bytes: orig, verify: { ok: true, unchanged: true } };
    let bytes;
    try { bytes = await doc.saveDocument(); } catch (e) { throw { code: 'save_failed', message: String(e?.message || e) }; }
    const verify = await check(orig, bytes);
    if (!verify.ok) throw { code: 'save_failed', message: `verify: ${verify.problem}` };
    return { bytes, verify };
  }

  // 저장본을 다시 열어 확인한다: 원본 앞부분이 그대로인가, 쪽 수, 새 주석 수, 폼 값
  async function check(orig, bytes) {
    const out = { ok: false, prefix: false, pages: 0, annots: 0, fields: 0 };
    if (bytes.length < orig.length) return { ...out, problem: 'shorter than original' };
    for (let i = 0; i < orig.length; i++) if (bytes[i] !== orig[i]) return { ...out, problem: `original byte ${i} changed` };
    out.prefix = true;
    const t = getDocument({ data: bytes.slice(), password: getPassword() || undefined, verbosity: 0, enableXfa: false, isEvalSupported: false, stopAtErrors: false });
    try {
      const d = await t.promise;
      out.pages = d.numPages;
      if (d.numPages !== doc.numPages) return { ...out, problem: 'page count' };
      const want = new Map();   // 쪽 → 종류별 개수
      for (const a of annots.values()) {
        const m = want.get(a.page) || { Highlight: 0, Ink: 0, FreeText: 0 };
        m[{ highlight: 'Highlight', ink: 'Ink', freetext: 'FreeText' }[a.kind]]++;
        want.set(a.page, m);
      }
      const fieldPages = new Set([...fields.values()].map((f) => f.page));
      for (const page of new Set([...want.keys(), ...fieldPages])) {
        const got = await (await d.getPage(page + 1)).getAnnotations();
        const before = await (await doc.getPage(page + 1)).getAnnotations();
        const w = want.get(page);
        if (w) for (const [sub, n] of Object.entries(w)) {
          const diff = got.filter((a) => a.subtype === sub).length - before.filter((a) => a.subtype === sub).length;
          if (diff !== n) return { ...out, problem: `${sub} on page ${page + 1}: ${diff} != ${n}` };
          out.annots += n;
        }
        for (const a of got) {
          const f = fields.get(a.id);
          const s = storage.getRawValue(a.id);
          if (!f || !s || !('value' in s)) continue;
          const v = initial(a, f.type);
          const same = Array.isArray(s.value) ? JSON.stringify([...v].sort()) === JSON.stringify([...s.value].sort()) : v === s.value;
          if (!same) return { ...out, problem: `field ${f.name}` };
          out.fields++;
        }
      }
      out.ok = true;
      return out;
    } catch (e) {
      return { ...out, problem: `reopen: ${String(e?.message || e)}` };
    } finally {
      try { await t.destroy(); } catch { /* 이미 닫힘 */ }
    }
  }

  /** 라틴 글자가 아닌 글 상자가 있는가(pdf.js가 모양 없이 저장한다 — 저장할 때 PDFium으로 모양을 넣는다, 4-3-4). */
  function needsAppearance() {
    return [...annots.values()].some((a) => a.kind === 'freetext' && /[^\n\x20-\x7e\u00a0-\u00ff]/.test(a.value.value));
  }

  return { forms, setField, addAnnot, removeAnnot, restoreAnnot, save, needsAppearance };
}
