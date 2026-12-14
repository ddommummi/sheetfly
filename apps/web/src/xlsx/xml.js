// SpreadsheetML 문자열 도구. DOM을 쓰지 않는다(Worker에는 DOMParser가 없고, 건드리지 않은 부분을 한 글자도 바꾸지 않으려면 원문 위에서 일해야 한다).
export { esc, unesc } from '../docx/edit/xml.js';

export const NS_MAIN = ['http://schemas.openxmlformats.org/spreadsheetml/2006/main', 'http://purl.oclc.org/ooxml/spreadsheetml/main'];
export const NS_REL = ['http://schemas.openxmlformats.org/officeDocument/2006/relationships', 'http://purl.oclc.org/ooxml/officeDocument/relationships'];

// 주석·CDATA·처리 명령은 m[2]가 비어 있다. m[1] 닫는 태그, m[2] 이름, m[3] 속성, m[4] 스스로 닫힘.
export const TAG = /<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<\?[\s\S]*?\?>|<(\/?)([A-Za-z_][\w:.-]*)((?:[^>"']|"[^"]*"|'[^']*')*?)(\/?)>/g;

/** 문자열 앞쪽 루트 요소에서 주어진 이름 공간들 중 하나에 묶인 접두사를 찾는다. 기본 이름 공간이면 '', 없으면 null. */
export function nsPrefix(xml, nss = NS_MAIN) {
  const body = xml.replace(/^﻿?\s*(<\?[\s\S]*?\?>\s*)?(<!--[\s\S]*?-->\s*)*/, '');
  const m = /^<[A-Za-z_][\w:.-]*((?:[^>"']|"[^"]*"|'[^']*')*)>/.exec(body);
  if (!m) return null;
  const re = /xmlns(?::([\w.-]+))?\s*=\s*("([^"]*)"|'([^']*)')/g; let x;
  while ((x = re.exec(m[1]))) if (nss.includes(x[3] ?? x[4])) return x[1] ?? '';
  return null;
}
/** 태그 이름에서 접두사를 떼어 낸 지역 이름. 다른 접두사(이름 공간)면 null. */
export function local(name, px) {
  if (px === '') return name.includes(':') ? null : name;
  return name.startsWith(px + ':') ? name.slice(px.length + 1) : null;
}
export const qn = (px, n) => (px ? `${px}:${n}` : n);

const ATTR = /([\w:.-]+)\s*=\s*("([^"]*)"|'([^']*)')/g;
/** 속성 문자열 → 객체(값은 엔티티를 푼다). */
export function attrs(s) {
  const o = {}; let m;
  ATTR.lastIndex = 0;
  while ((m = ATTR.exec(s))) o[m[1]] = unescAttr(m[3] ?? m[4]);
  return o;
}
const unescAttr = (s) => (s.indexOf('&') < 0 ? s : s.replace(/&(amp|lt|gt|quot|apos);|&#(\d+);|&#x([0-9a-f]+);/gi, (m, n, d, h) => (n ? { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }[n] : String.fromCodePoint(Math.min(0x10ffff, d ? +d : parseInt(h, 16))))));
export const escAttr = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** 여는 태그 문자열에서 속성 하나를 바꾸거나(값이 null이면 지운다) 없으면 끝에 더한다. */
export function setAttr(tag, name, value) {
  const re = new RegExp(`(\\s)${name.replace(/[.:]/g, '\\$&')}\\s*=\\s*("[^"]*"|'[^']*')`);
  if (re.test(tag)) return value == null ? tag.replace(new RegExp(`\\s${name.replace(/[.:]/g, '\\$&')}\\s*=\\s*("[^"]*"|'[^']*')`), '') : tag.replace(re, `$1${name}="${escAttr(value)}"`);
  if (value == null) return tag;
  return tag.replace(/\s*(\/?)>$/, ` ${name}="${escAttr(value)}"$1>`);
}

/**
 * 가벼운 트리(작은 부품용: workbook·styles·rels). {name(지역 이름), a(속성), kids, text, start, end, openEnd, closeStart}.
 * 다른 이름 공간의 요소는 name이 null이 되지만 자리(start/end)는 남는다.
 */
export function tree(xml, px) {
  const root = { name: '#root', a: {}, kids: [], text: '', start: 0, end: xml.length };
  const stack = [root];
  TAG.lastIndex = 0;
  let m, last = 0;
  while ((m = TAG.exec(xml))) {
    const cur = stack[stack.length - 1];
    if (m.index > last && stack.length > 1) cur.text += xml.slice(last, m.index);
    last = m.index + m[0].length;
    if (!m[2]) { if (m[0].startsWith('<![CDATA[')) cur.text += m[0].slice(9, -3); continue; }
    if (m[1]) {
      let i = stack.length - 1; while (i > 0 && stack[i].raw !== m[2]) i--;
      if (i === 0) continue;
      stack[i].end = last; stack[i].closeStart = m.index; stack.length = i;
      continue;
    }
    const node = { name: local(m[2], px), raw: m[2], a: attrs(m[3]), kids: [], text: '', start: m.index, openEnd: last, end: last, self: !!m[4] };
    cur.kids.push(node);
    if (!m[4]) stack.push(node);
  }
  return root;
}
export const kid = (n, name) => n?.kids.find((k) => k.name === name);
export const kidsOf = (n, name) => (n ? n.kids.filter((k) => k.name === name) : []);
