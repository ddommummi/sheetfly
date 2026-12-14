// PDF 쪽 정리(4-3-3)의 Worker 쪽: 넣을 다른 PDF(원본) 관리, 축소판, PDFium 적용 전후의 확인, 되돌리기용 사본.
// PDF Worker(src/pdf-worker.js) 안에서 돈다. 쪽을 실제로 다시 짜는 일은 src/pdf/pages.js(PDFium, 지연 로딩)가 한다.
//
// 확인: 결과를 pdf.js로 다시 열어 쪽 수, 그리고 쪽마다 글(해시)·쪽 크기·돌림·주석 종류별 개수가 계획한 원본 쪽과 같은지 본다.
// 암호 문서는 결과도 같은 암호로만 열려야 한다. 하나라도 다르면 결과를 쓰지 않는다(문서는 그대로).
import { getDocument, PermissionFlag } from 'pdfjs-dist/legacy/build/pdf.mjs';

const bad = (message) => ({ code: 'pages_failed', message });

/** 글 해시(FNV-1a 32비트). 긴 글을 쪽마다 들고 있지 않으려고 쓴다. */
function hash(s) {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return `${s.length}:${h.toString(16)}`;
}

/** 쪽 하나의 지문: 글·크기(돌리기 전)·돌림·주석 종류별 개수. */
export async function fingerprint(doc, index) {
  const p = await doc.getPage(index + 1);
  let text = '';
  try { text = (await p.getTextContent()).items.map((it) => it.str ?? '').join('\u0001'); } catch { text = '?'; }
  let annots = '';
  try {
    const c = {};
    for (const a of await p.getAnnotations()) c[a.subtype] = (c[a.subtype] || 0) + 1;
    annots = Object.keys(c).sort().map((k) => `${k}${c[k]}`).join(',');
  } catch { annots = '?'; }
  const [x1, y1, x2, y2] = p.view;
  const fp = { text: hash(text), w: Math.round((x2 - x1) * 100), h: Math.round((y2 - y1) * 100), rotate: p.rotate, annots };
  p.cleanup();
  return fp;
}

/** 쪽을 넣거나 빼거나 돌리는 것을 문서 작성자가 막았는가(PDF 권한: 내용 고치기도 쪽 묶기도 허용하지 않음). */
export async function assemblyLocked(doc) {
  let perms = null;
  try { perms = await doc.getPermissions(); } catch { return false; }
  if (!perms) return false;
  // pdf.js 6은 Set, 예전 판은 배열을 준다
  const has = (f) => (typeof perms.has === 'function' ? perms.has(f) : Array.isArray(perms) && perms.includes(f));
  return !has(PermissionFlag.ASSEMBLE) && !has(PermissionFlag.MODIFY_CONTENTS);
}

/** 전자 서명 칸이 있는가(쪽을 다시 짜면 서명이 더는 맞지 않는다 — 화면이 먼저 묻는다). */
export async function hasSignature(doc) {
  try {
    const f = await doc.getFieldObjects();
    if (!f) return false;
    return Object.values(f).some((list) => list.some((o) => o.type === 'signature'));
  } catch { return false; }
}

/**
 * 결과 바이트를 다시 열어 확인한다.
 * expect[i] = 계획 i번째 쪽의 원본 지문과 더 돌린 횟수({ fp, rot }). password: 바탕 문서의 열기 암호('' = 없음).
 * onPage: 확인한 쪽 수를 알린다(긴 문서에서 Worker 멈춤 감시가 놓치지 않게).
 */
export async function verify(bytes, password, expect, onPage, opts_ = {}) {
  const opts = { verbosity: 0, enableXfa: false, stopAtErrors: false, ...opts_ };
  const out = { ok: false, pages: 0 };
  if (password) {
    // 암호 문서는 결과도 암호가 있어야 한다
    const t = getDocument({ ...opts, data: bytes.slice(), password: undefined, isEvalSupported: false });
    try { await t.promise; return { ...out, problem: 'password lost' }; } catch (e) {
      if (e?.name !== 'PasswordException') return { ...out, problem: `reopen: ${String(e?.message || e)}` };
    } finally { try { await t.destroy(); } catch { /* 이미 닫힘 */ } }
  }
  const t = getDocument({ ...opts, data: bytes.slice(), password: password || undefined, isEvalSupported: false });
  try {
    const d = await t.promise;
    out.pages = d.numPages;
    if (d.numPages !== expect.length) return { ...out, problem: `page count ${d.numPages} != ${expect.length}` };
    for (let i = 0; i < expect.length; i++) {
      const got = await fingerprint(d, i);
      const { fp, rot } = expect[i];
      const want = { ...fp, rotate: (fp.rotate + rot * 90) % 360 };
      for (const k of ['text', 'w', 'h', 'rotate', 'annots']) {
        // 쪽 크기는 0.02pt까지 같다고 본다(PDFium이 상자 숫자를 다시 쓸 때 소수 끝자리가 달라질 수 있다)
        const same = k === 'w' || k === 'h' ? Math.abs(got[k] - want[k]) <= 2 : got[k] === want[k];
        if (!same) return { ...out, problem: `page ${i + 1} ${k}: ${got[k]} != ${want[k]}` };
      }
      onPage?.(i + 1);
    }
    out.ok = true;
    return out;
  } catch (e) {
    return { ...out, problem: `reopen: ${String(e?.message || e)}` };
  } finally {
    try { await t.destroy(); } catch { /* 이미 닫힘 */ }
  }
}

/** 넣을 다른 PDF를 pdf.js로 연다(축소판·지문용). 암호가 필요하면 password_required/wrong_password. */
export async function openSource(bytes, password, opts) {
  const t = getDocument({ ...opts, data: bytes.slice(), password: password || undefined, isEvalSupported: false });
  try {
    const d = await t.promise;
    if (!d.numPages) throw bad('no pages');
    return { task: t, doc: d };
  } catch (e) {
    try { await t.destroy(); } catch { /* ignore */ }
    throw e;
  }
}

export { bad };
