// PPTX 편집 시험용 합성 슬라이드: sample.pptx의 둘째 슬라이드를 그룹·표·회전·줄바꿈·필드·잠긴 문단이 있는 슬라이드로 바꾼 덱.
import { readFileSync } from 'node:fs';
import { openZip } from '../src/docx/zip.js';
import { zip } from './docx-fixtures.mjs';

const NS = 'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
const xfrm = (x, y, cx, cy, extra = '') => `<a:xfrm${extra}><a:off x="${x}" y="${y}"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm>`;
const sp = (id, name, xf, body) => `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="${name}"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr><p:spPr>${xf}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr><p:txBody><a:bodyPr wrap="square" lIns="91440"/><a:lstStyle/>${body}</p:txBody></p:sp>`;
const r = (t, rPr = '<a:rPr lang="ko-KR" sz="2000"/>') => `<a:r>${rPr}<a:t>${t}</a:t></a:r>`;

export const EDIT_SLIDE = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld ${NS}><p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>`
  + sp(2, 'Body', xfrm(914400, 914400, 4572000, 1828800),
    `<a:p><a:pPr algn="ctr"/>${r('가')}<a:br><a:rPr lang="ko-KR" sz="2000"/></a:br>${r('나', '<a:rPr lang="ko-KR" sz="2000" b="1"><a:solidFill><a:srgbClr val="FF0000"/></a:solidFill></a:rPr>')}<a:fld id="{11111111-2222-3333-4444-555555555555}" type="slidenum"><a:rPr lang="ko-KR"/><a:t>2</a:t></a:fld><a:endParaRPr lang="ko-KR" sz="2000"/></a:p>`
    + `<a:p>${r('수식')}<x:m xmlns:x="urn:example:math"/></a:p><a:p><a:endParaRPr lang="ko-KR" sz="1800"/></a:p>`)
  + sp(3, 'Rotated', xfrm(6000000, 914400, 1828800, 914400, ' rot="5400000"'), `<a:p>${r('돌림')}</a:p>`)
  + `<p:grpSp><p:nvGrpSpPr><p:cNvPr id="4" name="Group"/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="914400" y="3200400"/><a:ext cx="3657600" cy="914400"/><a:chOff x="0" y="0"/><a:chExt cx="1828800" cy="457200"/></a:xfrm></p:grpSpPr>`
  + sp(5, 'G1', xfrm(0, 0, 914400, 457200), `<a:p>${r('왼쪽')}</a:p>`)
  + sp(6, 'G2', xfrm(914400, 0, 914400, 457200), `<a:p>${r('오른쪽')}</a:p>`)
  + `</p:grpSp>`
  + `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="7" name="Table"/><p:cNvGraphicFramePr><a:graphicFrameLocks noGrp="1"/></p:cNvGraphicFramePr><p:nvPr/></p:nvGraphicFramePr><p:xfrm><a:off x="6000000" y="3200400"/><a:ext cx="3657600" cy="740000"/></p:xfrm><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table"><a:tbl><a:tblPr firstRow="1"/><a:tblGrid><a:gridCol w="1828800"/><a:gridCol w="1828800"/></a:tblGrid>`
  + `<a:tr h="370000"><a:tc><a:txBody><a:bodyPr/><a:lstStyle/><a:p>${r('칸1')}</a:p></a:txBody><a:tcPr/></a:tc><a:tc><a:txBody><a:bodyPr/><a:lstStyle/><a:p>${r('칸2')}</a:p></a:txBody><a:tcPr/></a:tc></a:tr>`
  + `<a:tr h="370000"><a:tc><a:txBody><a:bodyPr/><a:lstStyle/><a:p>${r('칸3')}</a:p></a:txBody><a:tcPr/></a:tc><a:tc><a:txBody><a:bodyPr/><a:lstStyle/><a:p>${r('칸4')}</a:p></a:txBody><a:tcPr/></a:tc></a:tr>`
  + `</a:tbl></a:graphicData></a:graphic></p:graphicFrame>`
  + `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="8" name="Chart"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr><p:xfrm><a:off x="914400" y="4800600"/><a:ext cx="1828800" cy="914400"/></p:xfrm><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" r:id="rId99"/></a:graphicData></a:graphic></p:graphicFrame>`
  + `</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>`;

/** sample.pptx의 slide2.xml을 EDIT_SLIDE로 바꾼 덱(무압축 ZIP) */
export async function editDeck() {
  const z = openZip(new Uint8Array(readFileSync(new URL('./fixtures/sample.pptx', import.meta.url))));
  const files = [];
  for (const n of z.names()) files.push([n, n === 'ppt/slides/slide2.xml' ? EDIT_SLIDE : Buffer.from(await z.read(n))]);
  return new Uint8Array(zip(files));
}
