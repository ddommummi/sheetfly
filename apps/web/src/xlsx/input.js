// 칸에 친 글 → 값(4-4). 엑셀의 입력 규칙 중 흔한 것만 따른다: 수(쉼표·₩·% 포함), 참/거짓, 오류 값, 날짜(년-월-일), 수식(=), 글('로 시작하면 무조건 글).
// 날짜·백분율을 일반 서식 칸에 치면 엑셀처럼 서식을 붙인다(autoFmt). 모르는 것은 글로 둔다.

const ERRORS = new Set(['#NULL!', '#DIV/0!', '#VALUE!', '#REF!', '#NAME?', '#NUM!', '#N/A']);
// XML 1.0에 넣을 수 없는 제어 문자(탭·줄바꿈 제외)와 짝 없는 서로게이트
const CTRL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f￾￿]|[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g;
export const cleanText = (s) => String(s ?? '').replace(CTRL, '');
export const MAX_TEXT = 32767;   // 엑셀 칸 글자 수 상한

/** 날짜 → 일련번호(1900 체계, 1900-02-29 버그 포함). 잘못된 날이면 null. */
export function dateSerial(y, m, d, date1904 = false) {
  if (!(y >= 1900 && y <= 9999 && m >= 1 && m <= 12 && d >= 1 && d <= 31)) return null;
  const t = Date.UTC(y, m - 1, d);
  const back = new Date(t);
  if (back.getUTCMonth() !== m - 1) return null;
  let v = t / 86400000 + 25569;
  if (!date1904 && v < 61) v -= 1;
  if (date1904) v -= 1462;
  return v >= 0 ? v : null;
}

/**
 * @returns {{kind: 'blank'|'n'|'s'|'b'|'e'|'f', v?: any, f?: string, autoFmt?: {id, code}}}
 */
export function parseInput(text, { date1904 = false } = {}) {
  const raw = cleanText(text);
  if (raw.length > MAX_TEXT) throw Object.assign(new Error('글이 너무 깁니다'), { code: 'too_long' });
  if (raw === '') return { kind: 'blank' };
  if (raw[0] === "'") return { kind: 's', v: raw.slice(1) };
  if (raw[0] === '=' && raw.length > 1) return { kind: 'f', f: raw.slice(1).trim() };
  const t = raw.trim();
  const up = t.toUpperCase();
  if (up === 'TRUE' || up === 'FALSE') return { kind: 'b', v: up === 'TRUE' };
  if (ERRORS.has(up)) return { kind: 'e', v: { error: up } };
  // 날짜: 2025-12-14, 2025/12/14, 2025.12.14(끝 점 허용), 2025년 12월 14일
  let m = /^(\d{4})\s*[-/.]\s*(\d{1,2})\s*[-/.]\s*(\d{1,2})\.?$/.exec(t) ?? /^(\d{4})\s*년\s*(\d{1,2})\s*월\s*(\d{1,2})\s*일$/.exec(t);
  if (m) { const v = dateSerial(+m[1], +m[2], +m[3], date1904); if (v != null) return { kind: 'n', v, autoFmt: { id: 14, code: 'yyyy-mm-dd' } }; }
  // 수: 앞뒤 공백, 부호, ₩/￦, 천 단위 쉼표(세 자리씩만), 소수, 지수, 끝 %, (괄호) 음수
  m = /^(\()?([+-])?\s*([₩￦$])?\s*((?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d*)?|\.\d+)(?:[eE]([+-]?\d+))?\s*(%)?(\))?$/.exec(t);
  if (m && !!m[1] === !!m[7]) {
    let v = Number(m[4].replace(/,/g, '') + (m[5] != null ? `e${m[5]}` : ''));
    if (Number.isFinite(v)) {
      if (m[2] === '-' || m[1]) v = -v;
      if (m[6]) return { kind: 'n', v: v / 100, autoFmt: { id: 9, code: '0%' } };
      if (m[3] === '₩' || m[3] === '￦') return { kind: 'n', v, autoFmt: { id: null, code: '"₩"#,##0' } };
      if (m[4].includes(',')) return { kind: 'n', v, autoFmt: { id: 3, code: '#,##0' } };
      return { kind: 'n', v };
    }
  }
  return { kind: 's', v: raw };
}
