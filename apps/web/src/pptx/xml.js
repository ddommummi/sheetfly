// PresentationML·DrawingML 원문 도구(편집, 4-5). DOM을 쓰지 않는다: 건드리지 않은 부분을 한 글자도 바꾸지 않으려면 원문 위에서 일해야 한다.
// 읽기 해석기(docx/xml.js)처럼 요소 이름은 접두사를 뗀 지역 이름으로 맞춘다(같은 순서로 도형을 세야 출처 path가 맞는다).
export { esc, unesc } from '../docx/edit/xml.js';
export { setAttr, escAttr, attrs, TAG } from '../xlsx/xml.js';
import { TAG, attrs } from '../xlsx/xml.js';

export const NS_A = 'http://schemas.openxmlformats.org/drawingml/2006/main';
export const NS_R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
export const NS_P = 'http://schemas.openxmlformats.org/presentationml/2006/main';

const MAX_NODES = 2_000_000;

/**
 * 원문 위치를 기억하는 가벼운 트리. 노드: { raw(태그 이름 그대로), name(지역 이름), px(접두사), a(속성), kids, start, openEnd, closeStart, end, self }.
 * closeStart는 닫는 태그의 시작(스스로 닫힌 요소는 없음). 깨진 XML이면 예외를 던진다.
 */
export function xtree(xml) {
  const root = { name: '#root', raw: '', a: {}, kids: [], start: 0, end: xml.length };
  const stack = [root];
  TAG.lastIndex = 0;
  let m, n = 0;
  while ((m = TAG.exec(xml))) {
    if (!m[2]) continue;
    if (m[1]) {
      const top = stack[stack.length - 1];
      if (stack.length === 1 || top.raw !== m[2]) throw new Error('xml: mismatched close tag');
      top.closeStart = m.index; top.end = m.index + m[0].length; stack.pop();
      continue;
    }
    if (++n > MAX_NODES) throw new Error('xml: too many nodes');
    const c = m[2].indexOf(':');
    const node = { raw: m[2], name: c < 0 ? m[2] : m[2].slice(c + 1), px: c < 0 ? '' : m[2].slice(0, c), a: attrs(m[3]), kids: [], start: m.index, openEnd: m.index + m[0].length, end: m.index + m[0].length, self: !!m[4] };
    stack[stack.length - 1].kids.push(node);
    if (!m[4]) stack.push(node);
  }
  if (stack.length !== 1) throw new Error('xml: unclosed element');
  return root;
}
export const kid = (n, name) => n?.kids.find((k) => k.name === name);
export const kidsOf = (n, name) => (n ? n.kids.filter((k) => k.name === name) : []);
export const pathOf = (n, ...names) => { let cur = n; for (const nm of names) { cur = kid(cur, nm); if (!cur) return undefined; } return cur; };
/** 요소의 안쪽 원문(여는 태그와 닫는 태그 사이). 스스로 닫힌 요소는 ''. */
export const inner = (xml, n) => (n.self ? '' : xml.slice(n.openEnd, n.closeStart));
/** 요소의 여는 태그 원문 */
export const openTag = (xml, n) => xml.slice(n.start, n.openEnd);

/** 루트 요소에 선언된 이름 공간 접두사(기본 이름 공간이면 '', 없으면 null). */
export function prefixFor(xml, ns) {
  const body = xml.replace(/^﻿?\s*(<\?[\s\S]*?\?>\s*)?(<!--[\s\S]*?-->\s*)*/, '');
  const m = /^<[A-Za-z_][\w:.-]*((?:[^>"']|"[^"]*"|'[^']*')*)>/.exec(body);
  if (!m) return null;
  const re = /xmlns(?::([\w.-]+))?\s*=\s*("([^"]*)"|'([^']*)')/g; let x;
  while ((x = re.exec(m[1]))) if ((x[3] ?? x[4]) === ns) return x[1] ?? '';
  return null;
}
export const qn = (px, n) => (px ? `${px}:${n}` : n);

/** 문자열에서 [a, b) 구간들을 바꾼 결과. edits: [{ a, b, s }] (겹치지 않아야 한다) */
export function splice(xml, edits) {
  const es = [...edits].sort((x, y) => y.a - x.a);
  let out = xml;
  for (const e of es) out = out.slice(0, e.a) + e.s + out.slice(e.b);
  return out;
}

/** XML 1.0에 쓸 수 없는 글자(제어 문자·짝 없는 대리쌍)를 뺀다. 탭·줄바꿈은 둔다. */
export const xmlSafe = (s) => s.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '');
