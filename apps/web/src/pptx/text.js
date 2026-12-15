// PPTX 글 상자의 문단·조각 읽기와 되쓰기(4-5, docs/phase4/design-pptx.md 4절 ③).
// 문단마다 원래 <a:pPr>·<a:endParaRPr> 원문을, 조각마다 원래 <a:rPr> 원문을 들고 다닌다. 필드(<a:fld>: 쪽 번호·날짜)는 한 덩어리로 지킨다.
// 우리가 모르는 자식(수식 a14:m, mc:AlternateContent 등)이 든 문단은 잠가 원문 그대로 둔다.
import { xtree, kid, kidsOf, inner, openTag, unesc, esc, setAttr, qn, xmlSafe } from './xml.js';
import { EditError } from './deck.js';

const RUN_OK = new Set(['rPr', 't']);

/**
 * txBody 노드 → 문단 모델.
 * [{ locked, raw, pPr, end, kids: Map(자식 번호 → { k: 'r'|'br'|'fld', t, rPr, raw }) , order: [자식 번호…] }]
 * 자식 번호는 문단 요소의 자식 요소 순서(pPr 포함)다. 읽기 해석기가 IR 조각에 단 src와 같다.
 */
export function readParas(xml, txBody) {
  return kidsOf(txBody, 'p').map((p) => {
    const para = { locked: false, raw: xml.slice(p.start, p.end), pPr: '', end: '', kids: new Map(), order: [], px: p.px };
    p.kids.forEach((k, i) => {
      const raw = xml.slice(k.start, k.end);
      if (k.name === 'pPr') para.pPr = raw;
      else if (k.name === 'endParaRPr') para.end = raw;
      else if (k.name === 'r') {
        if (k.kids.some((x) => !RUN_OK.has(x.name))) para.locked = true;
        const t = kid(k, 't'), rPr = kid(k, 'rPr');
        para.kids.set(i, { k: 'r', t: t ? unesc(inner(xml, t)) : '', rPr: rPr ? xml.slice(rPr.start, rPr.end) : '', raw });
        para.order.push(i);
      } else if (k.name === 'br') { const rPr = kid(k, 'rPr'); para.kids.set(i, { k: 'br', t: '\n', rPr: rPr ? xml.slice(rPr.start, rPr.end) : '', raw }); para.order.push(i); }
      else if (k.name === 'fld') {
        const t = kid(k, 't'), rPr = kid(k, 'rPr');
        para.kids.set(i, { k: 'fld', t: t ? unesc(inner(xml, t)) : '', rPr: rPr ? xml.slice(rPr.start, rPr.end) : '', raw });
        para.order.push(i);
      } else para.locked = true;
    });
    return para;
  });
}

const FILLS = new Set(['noFill', 'solidFill', 'gradFill', 'blipFill', 'pattFill', 'grpFill']);
const HEX = /^[0-9A-Fa-f]{6}$/;

/**
 * 글자 서식을 rPr(또는 endParaRPr) 원문에 적용한다. fmt = { b, i, u: bool, sz: pt, color: 'RRGGBB' } 중 있는 것만.
 * rPr이 없으면('') 새로 만든다. 속성 순서·다른 자식은 그대로 둔다.
 */
export function applyFmt(rPr, fmt, aPx, tag = 'rPr') {
  if (!fmt || !Object.keys(fmt).length) return rPr;
  let s = rPr || `<${qn(aPx, tag)}/>`;
  const root = xtree(s).kids[0];
  let open = openTag(s, root);
  if (fmt.b != null) open = setAttr(open, 'b', fmt.b ? '1' : '0');
  if (fmt.i != null) open = setAttr(open, 'i', fmt.i ? '1' : '0');
  if (fmt.u != null) open = setAttr(open, 'u', fmt.u ? 'sng' : 'none');
  if (fmt.sz != null) {
    const v = Math.round(Number(fmt.sz) * 100);
    if (!(v >= 100 && v <= 400000)) throw new EditError('bad_request', 'bad size');
    open = setAttr(open, 'sz', String(v));
  }
  if (fmt.color == null) return open + s.slice(root.openEnd);
  if (!HEX.test(fmt.color)) throw new EditError('bad_request', 'bad color');
  const fill = `<${qn(aPx, 'solidFill')}><${qn(aPx, 'srgbClr')} val="${fmt.color.toUpperCase()}"/></${qn(aPx, 'solidFill')}>`;
  if (root.self) return `${open.replace(/\s*\/>$/, '>')}${fill}</${root.raw}>`;
  const old = root.kids.find((k) => FILLS.has(k.name));
  if (old) return open + s.slice(root.openEnd, old.start) + fill + s.slice(old.end);
  const ln = kid(root, 'ln');
  const at = ln ? ln.end : root.openEnd;
  return open + s.slice(root.openEnd, at) + fill + s.slice(at);
}

/** endParaRPr 원문을 새 조각의 rPr로 쓴다(이름만 바꾼다). */
const endToRPr = (end, aPx) => {
  if (!end) return '';
  const root = xtree(end).kids[0];
  const name = qn(root.px, 'rPr');
  const open = `<${name}${openTag(end, root).slice(root.raw.length + 1)}`;
  return root.self ? open : `${open}${end.slice(root.openEnd, root.closeStart)}</${name}>`;
};

/**
 * 고친 문단 목록 → <a:p>들의 원문.
 * model: [{ pi: 원래 문단 번호|null, keep: 잠긴 문단을 그대로, runs: [{ k: 'r', t, ref: [pi, ki]|null, fmt }, { k: 'br', ref }, { k: 'fld', ref }] }]
 * 새 문단은 앞 문단(없으면 첫 문단)의 pPr·endParaRPr를, 새 조각은 같은 문단의 앞 조각(없으면 뒤 조각, 없으면 endParaRPr)의 rPr를 물려받는다.
 */
export function writeParas(orig, model, aPx) {
  const pName = qn(aPx, 'p'), rName = qn(aPx, 'r'), tName = qn(aPx, 't');
  const refOf = (ref) => (Array.isArray(ref) ? orig[ref[0]]?.kids.get(ref[1]) ?? null : null);
  let lastSrc = orig[0] ?? null;
  const out = [];
  const list = model.length ? model : [{ pi: 0, runs: [] }];
  for (const para of list) {
    const src = (para.pi != null && orig[para.pi]) || lastSrc;
    if (para.keep) {
      if (!src?.locked || para.pi == null) throw new EditError('bad_request', 'keep needs a locked paragraph');
      out.push(src.raw); lastSrc = src; continue;
    }
    lastSrc = src;
    // 조각마다 쓸 rPr: 원래 조각 → (새 조각) 앞 조각 → 뒤 조각 → 문단 끝 서식
    const runs = (para.runs ?? []).map((r) => ({ ...r, o: refOf(r.ref) }));
    const rPrs = runs.map((r) => (r.o && r.o.k !== 'fld' ? r.o.rPr : null));
    for (let i = 0; i < runs.length; i++) if (rPrs[i] == null && i > 0 && rPrs[i - 1] != null) rPrs[i] = rPrs[i - 1];
    for (let i = runs.length - 1; i >= 0; i--) if (rPrs[i] == null && i + 1 < runs.length && rPrs[i + 1] != null) rPrs[i] = rPrs[i + 1];
    const fallback = endToRPr(src?.end ?? '', aPx);
    let body = '';
    runs.forEach((r, i) => {
      if (r.k === 'fld') { if (r.o?.k === 'fld') body += r.o.raw; return; }
      if (r.k === 'br') {
        if (r.o?.k === 'br') body += r.o.raw;
        else { const rp = rPrs[i] ?? fallback; const br = qn(aPx, 'br'); body += rp ? `<${br}>${rp}</${br}>` : `<${br}/>`; }
        return;
      }
      const t = xmlSafe(String(r.t ?? ''));
      if (!t) return;
      const rPr = applyFmt(rPrs[i] ?? fallback, r.fmt, aPx);
      body += `<${rName}>${rPr}<${tName}>${esc(t)}</${tName}></${rName}>`;
    });
    out.push(`<${pName}>${src?.pPr ?? ''}${body}${src?.end ?? ''}</${pName}>`);
  }
  return out.join('');
}

/** 모든 조각·문단 끝 서식에 같은 서식을 적용한 문단 원문들(도형을 고른 채 서식 단추를 누른 경우). */
export function formatAll(orig, fmt, aPx) {
  return orig.map((p) => {
    if (p.locked) return p.raw;
    let s = p.raw;
    // 뒤에서부터 바꿔 앞쪽 위치가 밀리지 않게 한다
    const root = xtree(s).kids[0];
    const edits = [];
    for (const k of root.kids) {
      if (k.name === 'endParaRPr') edits.push({ a: k.start, b: k.end, s: applyFmt(s.slice(k.start, k.end), fmt, aPx, 'endParaRPr') });
      else if (k.name === 'r' || k.name === 'fld' || k.name === 'br') {
        const rPr = kid(k, 'rPr');
        if (rPr) edits.push({ a: rPr.start, b: rPr.end, s: applyFmt(s.slice(rPr.start, rPr.end), fmt, aPx) });
        else if (k.name !== 'br') { const at = k.self ? null : k.openEnd; if (at != null) edits.push({ a: at, b: at, s: applyFmt('', fmt, aPx) }); }
      }
    }
    if (!kid(root, 'endParaRPr') && !root.self) edits.push({ a: root.closeStart, b: root.closeStart, s: applyFmt('', fmt, aPx, 'endParaRPr') });
    edits.sort((x, y) => y.a - x.a);
    for (const e of edits) s = s.slice(0, e.a) + e.s + s.slice(e.b);
    return s;
  }).join('');
}

/** txBody 안 문단 구간(첫 <a:p> 시작 ~ 마지막 </a:p> 끝)을 바꿀 자리. 문단이 없으면 txBody 닫는 태그 앞. */
export function parasRange(txBody) {
  const ps = kidsOf(txBody, 'p');
  if (ps.length) return { a: ps[0].start, b: ps[ps.length - 1].end };
  if (txBody.self) throw new EditError('locked', 'empty text body');
  return { a: txBody.closeStart, b: txBody.closeStart };
}
