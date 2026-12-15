// PPTX 저장(S2)과 부품 도구(4-5). 바뀐 부품만 새로 압축하고 나머지는 압축된 바이트 그대로 복사한다(src/docx/edit/zip.js).
// 덧칠 층(over: 부품 이름 → 지금 원문/바이트)을 거쳐 ZIP을 읽는 보기를 만들어 읽기 해석기(docx/pptx.js)가 고친 슬라이드를 다시 읽게 한다.
import { openZip } from '../docx/zip.js';
import { rewriteZip } from '../docx/edit/zip.js';
import { escAttr } from './xml.js';
import { EditError } from './deck.js';

const te = new TextEncoder(), td = new TextDecoder();
export const REL_IMAGE = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/image';
export const MIME = { png: 'image/png', jpeg: 'image/jpeg', gif: 'image/gif' };

/** 덧칠 층을 거쳐 읽는 ZIP 보기(openZip과 같은 모양). 원본 ZIP은 읽을 때마다 새로 연다(openZip의 누적 상한이 다시 읽기마다 차지 않게). */
export function overlayZip(bytes, over) {
  const base = openZip(bytes);
  const has = (n) => (over.has(n) ? over.get(n) != null : base.has(n));
  return {
    has,
    names: () => [...new Set([...base.names().filter((n) => !over.has(n) || over.get(n) != null), ...[...over.keys()].filter((n) => over.get(n) != null)])],
    async read(n) { if (over.has(n)) { const v = over.get(n); return v == null ? null : typeof v === 'string' ? te.encode(v) : v; } return base.read(n); },
    async text(n) { if (over.has(n)) { const v = over.get(n); return v == null ? null : typeof v === 'string' ? v : td.decode(v); } return base.text(n); },
  };
}

const dirOf = (p) => p.slice(0, p.lastIndexOf('/') + 1);
export const relsPath = (part) => `${dirOf(part)}_rels/${part.slice(part.lastIndexOf('/') + 1)}.rels`;
/** from 부품에서 to 부품을 가리키는 상대 경로("../media/image3.png") */
export function relTarget(from, to) {
  const a = dirOf(from).split('/').filter(Boolean), b = to.split('/');
  let i = 0; while (i < a.length && i < b.length - 1 && a[i] === b[i]) i++;
  return [...Array(a.length - i).fill('..'), ...b.slice(i)].join('/');
}

/** 관계 하나를 더한 rels 원문과 새 Id. rels가 없으면 새로 만든다. */
export function addRel(rels, type, target) {
  let xml = rels;
  if (!xml) xml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"></Relationships>';
  const used = new Set([...xml.matchAll(/\sId\s*=\s*["']([^"']*)["']/g)].map((m) => m[1]));
  let n = 1; while (used.has(`rId${n}`)) n++;
  const id = `rId${n}`;
  const close = xml.lastIndexOf('</');
  const self = /<([\w:]*Relationships)\b[^>]*\/>\s*$/.exec(xml);
  const rel = `<Relationship Id="${id}" Type="${escAttr(type)}" Target="${escAttr(target)}"/>`;
  if (self) xml = xml.slice(0, self.index) + self[0].replace(/\s*\/>\s*$/, '>') + rel + `</${self[1]}>`;
  else if (close < 0) throw new EditError('corrupt', 'bad rels');
  else xml = xml.slice(0, close) + rel + xml.slice(close);
  return { xml, id };
}

/** [Content_Types].xml에 확장자 기본 형식이 없으면 더한다. */
export function ensureDefault(ct, ext, mime) {
  const re = new RegExp(`<(?:\\w+:)?Default\\b[^>]*\\bExtension\\s*=\\s*["']${ext}["']`, 'i');
  if (re.test(ct)) return ct;
  const m = /<(?:\w+:)?Types\b(?:[^>"']|"[^"]*"|'[^']*')*>/.exec(ct);
  if (!m) throw new EditError('corrupt', 'bad content types');
  const at = m.index + m[0].length;
  return `${ct.slice(0, at)}<Default Extension="${ext}" ContentType="${mime}"/>${ct.slice(at)}`;
}

/** 그림 바이트의 실제 형식(확장자로 믿지 않는다). */
export function sniffImage(u8) {
  if (u8.length > 8 && u8[0] === 0x89 && u8[1] === 0x50 && u8[2] === 0x4e && u8[3] === 0x47) return 'png';
  if (u8.length > 3 && u8[0] === 0xff && u8[1] === 0xd8 && u8[2] === 0xff) return 'jpeg';
  if (u8.length > 6 && u8[0] === 0x47 && u8[1] === 0x49 && u8[2] === 0x46 && u8[3] === 0x38) return 'gif';
  return null;
}

/** 겹치지 않는 새 미디어 부품 이름 */
export function newMediaName(names, ext) {
  let n = 0;
  for (const nm of names) { const m = /^ppt\/media\/[a-z]+(\d+)\.\w+$/i.exec(nm); if (m) n = Math.max(n, Number(m[1])); }
  const set = new Set(names.map((x) => x.toLowerCase()));
  let name;
  do { n++; name = `ppt/media/image${n}.${ext === 'jpeg' ? 'jpeg' : ext}`; } while (set.has(name.toLowerCase()));
  return name;
}

/** 덧칠 층 중 원본과 달라진 부품만 바꿔 쓴 새 바이트. orig(이름) → 원본 원문(없으면 null). */
export async function saveDeck(bytes, over, orig) {
  const changes = new Map();
  for (const [name, v] of over) {
    const o = await orig(name);
    if (v == null) { if (o != null) changes.set(name, null); continue; }
    if (typeof v === 'string') { if (v !== o) changes.set(name, te.encode(v)); }
    else changes.set(name, v);
  }
  return rewriteZip(bytes, changes);
}
