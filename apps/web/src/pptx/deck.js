// PPTX 편집 모델: 슬라이드 XML 안에서 도형을 출처 path로 찾고, 위치(xfrm)·그림(blip)을 원문 위에서 고친다(4-5, docs/phase4/design-pptx.md 4절).
// path는 읽기 해석기(docx/pptx.js)가 매긴 것과 같다: spTree의 도형 자식(sp·pic·grpSp·cxnSp·graphicFrame) 순서, 그룹 안은 "3/1".
import { xtree, kid, kidsOf, pathOf, prefixFor, qn, setAttr, splice, openTag, NS_A } from './xml.js';

export class EditError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}
const SHAPES = new Set(['sp', 'pic', 'grpSp', 'cxnSp', 'graphicFrame']);

/** 슬라이드 XML → { tree, spTree } */
export function slideTree(xml) {
  const tree = xtree(xml);
  const spTree = pathOf(tree.kids.find((k) => k.name === 'sld'), 'cSld', 'spTree');
  if (!spTree) throw new EditError('corrupt', 'no spTree');
  return { tree, spTree };
}

/** path("3/1") → 도형 노드 */
export function findShape(spTree, path) {
  let cur = spTree, node = null;
  for (const seg of String(path).split('/')) {
    const i = Number(seg);
    if (!Number.isInteger(i) || i < 0) throw new EditError('bad_request', 'bad path');
    node = cur.kids.filter((k) => SHAPES.has(k.name))[i];
    if (!node) throw new EditError('stale', `no shape ${path}`);
    cur = node;
  }
  return node;
}

/** 도형(또는 표 칸)의 txBody 노드. cell = { r, c }(표 칸). 없으면 null. */
export function txBodyOf(shape, cell) {
  if (cell) {
    const tbl = pathOf(shape, 'graphic', 'graphicData', 'tbl');
    const tc = kidsOf(kidsOf(tbl, 'tr')[cell.r], 'tc')[cell.c];
    return kid(tc, 'txBody') ?? null;
  }
  return kid(shape, 'txBody') ?? null;
}

const int = (v) => Math.round(v);

/**
 * 도형의 위치·크기를 바꾼 슬라이드 XML. b = { x, y, cx, cy }(부모 좌표계 EMU, 정수로 반올림).
 * 자기 xfrm이 없는 도형(자리 표시자가 레이아웃 위치를 물려받는 경우)은 spPr 첫 자식으로 xfrm을 넣는다(PowerPoint와 같다).
 */
export function setXfrm(xml, shape, b) {
  const x = int(b.x), y = int(b.y), cx = Math.max(0, int(b.cx)), cy = Math.max(0, int(b.cy));
  let xfrm, holder = null;
  if (shape.name === 'graphicFrame') xfrm = kid(shape, 'xfrm');
  else { holder = kid(shape, shape.name === 'grpSp' ? 'grpSpPr' : 'spPr'); xfrm = kid(holder, 'xfrm'); }
  const aPx = prefixFor(xml, NS_A);
  const off = xfrm && kid(xfrm, 'off'), ext = xfrm && kid(xfrm, 'ext');
  if (xfrm && off && ext) {
    return splice(xml, [
      { a: off.start, b: off.openEnd, s: setAttr(setAttr(openTag(xml, off), 'x', String(x)), 'y', String(y)) },
      { a: ext.start, b: ext.openEnd, s: setAttr(setAttr(openTag(xml, ext), 'cx', String(cx)), 'cy', String(cy)) },
    ]);
  }
  if (aPx == null) throw new EditError('locked', 'no drawingml prefix');
  const pair = `<${qn(aPx, 'off')} x="${x}" y="${y}"/><${qn(aPx, 'ext')} cx="${cx}" cy="${cy}"/>`;
  if (xfrm) {
    // 속이 비었거나 off/ext 중 하나만 있는 xfrm: 그 안을 off·ext(·나머지 그대로)로 다시 쓴다
    if (shape.name === 'grpSp') throw new EditError('locked', 'group without offset');
    const rest = xfrm.kids.filter((k) => k.name !== 'off' && k.name !== 'ext').map((k) => xml.slice(k.start, k.end)).join('');
    const open = openTag(xml, xfrm).replace(/\s*\/>$/, '>');
    return splice(xml, [{ a: xfrm.start, b: xfrm.end, s: `${open}${pair}${rest}</${xfrm.raw}>` }]);
  }
  if (!holder || shape.name === 'grpSp') throw new EditError('locked', 'no shape properties');
  const nx = `<${qn(aPx, 'xfrm')}>${pair}</${qn(aPx, 'xfrm')}>`;
  if (holder.self) {
    const open = openTag(xml, holder).replace(/\s*\/>$/, '>');
    return splice(xml, [{ a: holder.start, b: holder.end, s: `${open}${nx}</${holder.raw}>` }]);
  }
  return splice(xml, [{ a: holder.openEnd, b: holder.openEnd, s: nx }]);
}

/** 그림 도형의 blip을 새 관계(rId)로 바꾸고 자르기(srcRect)를 지운 XML. */
export function setBlip(xml, pic, rid) {
  const blipFill = kid(pic, 'blipFill');
  const blip = kid(blipFill, 'blip');
  if (!blip) throw new EditError('locked', 'no blip');
  const attr = Object.keys(blip.a).find((k) => /(^|:)embed$/.test(k));
  if (!attr) throw new EditError('locked', 'linked picture');
  const edits = [{ a: blip.start, b: blip.openEnd, s: setAttr(openTag(xml, blip), attr, rid) }];
  const src = kid(blipFill, 'srcRect');
  if (src) edits.push({ a: src.start, b: src.end, s: '' });
  // 확장 안의 다른 그림 참조(SVG 원본 svgBlip, 예술 효과 imgLayer)는 PowerPoint가 원래 그림 대신 그리므로 그 확장만 뺀다
  const has = (n, name) => n.name === name || n.kids.some((k) => has(k, name));
  for (const ext of kidsOf(kid(blip, 'extLst'), 'ext')) if (has(ext, 'svgBlip') || has(ext, 'imgProps')) edits.push({ a: ext.start, b: ext.end, s: '' });
  return splice(xml, edits);
}
