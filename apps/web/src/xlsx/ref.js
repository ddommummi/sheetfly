// 칸 주소(A1) ↔ (행, 열). 행·열은 0부터 센다. 엑셀 한계: 1,048,576행 × 16,384열(XFD).
export const MAX_ROW = 1048576, MAX_COL = 16384;

export function colName(c) {
  let s = '';
  for (let n = c + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
}
export function colIndex(letters) {
  let n = 0;
  for (let i = 0; i < letters.length; i++) n = n * 26 + (letters.charCodeAt(i) & 0x1f);   // 대소문자 모두
  return n - 1;
}
export const addr = (r, c) => colName(c) + (r + 1);

const A1 = /^\$?([A-Za-z]{1,3})\$?(\d{1,7})$/;
/** "B3" → {r: 2, c: 1}. 형식이 틀리거나 범위 밖이면 null. */
export function parseAddr(s) {
  const m = A1.exec(String(s).trim());
  if (!m) return null;
  const c = colIndex(m[1]), r = +m[2] - 1;
  return r >= 0 && r < MAX_ROW && c >= 0 && c < MAX_COL ? { r, c } : null;
}
/** "A1:C3"(또는 "A1") → {r0, c0, r1, c1}(정렬됨). */
export function parseRange(s) {
  const [a, b] = String(s).split(':');
  const p = parseAddr(a), q = b === undefined ? p : parseAddr(b);
  if (!p || !q) return null;
  return { r0: Math.min(p.r, q.r), c0: Math.min(p.c, q.c), r1: Math.max(p.r, q.r), c1: Math.max(p.c, q.c) };
}
export const rangeName = (g) => (g.r0 === g.r1 && g.c0 === g.c1 ? addr(g.r0, g.c0) : `${addr(g.r0, g.c0)}:${addr(g.r1, g.c1)}`);
export const inRange = (g, r, c) => r >= g.r0 && r <= g.r1 && c >= g.c0 && c <= g.c1;
/** 칸 열쇠(Map 키): r * 16384 + c. Number 안에 정확히 든다. */
export const key = (r, c) => r * MAX_COL + c;
export const keyRow = (k) => Math.floor(k / MAX_COL);
export const keyCol = (k) => k % MAX_COL;
