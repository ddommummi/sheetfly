// 문서 인쇄: 뷰어는 보이는 쪽만 그리므로(가상화), 인쇄할 때는 모든 쪽을 따로 그려 인쇄 전용 영역(#print-root)에 채운 뒤
// 브라우저 인쇄 대화상자(window.print)를 연다. 화면용 UI는 @media print에서 숨긴다(styles.css).
//  - 쪽은 화면과 같은 엔진 SVG를 <img>(blob URL)로 쓴다 → 화면에 보이는 모양 그대로, 글자는 벡터로 인쇄된다.
//    PDF(4-3-1)는 엔진이 PNG를 준다: 인쇄용으로 150dpi(PRINT_SCALE)에서 다시 그린다.
//  - 쪽 크기는 문서의 쪽 크기(96dpi px) 그대로 @page로 지정한다(여백 0 → 브라우저 머리글·바닥글도 사라진다). 쪽 크기가 섞인 문서는 이름 붙은 @page를 쓴다.
//  - CSP(style-src 'self')가 인라인 <style>을 막으므로 @page 규칙은 CSSOM(constructable stylesheet)으로 넣는다.
const clamp2 = (v) => Math.round(v * 100) / 100;
const TRIM = 0.5;
export const PRINT_SCALE = 150 / 96;   // 화소 쪽(PDF)의 인쇄 배율: 쪽 px(96dpi) → 150dpi // 쪽 상자를 @page보다 아주 조금 작게 해, 부동소수 반올림 때문에 빈 쪽이 하나 더 나오는 것을 막는다

/** 쪽 크기(px) 목록 → 같은 크기끼리 묶은 이름 붙은 @page 규칙. */
export function pageRules(sizes) {
  const names = new Map();   // "wxh" -> 이름
  const per = [];            // 쪽마다 이름
  for (const { w, h } of sizes) {
    const key = `${clamp2(w)}x${clamp2(h)}`;
    if (!names.has(key)) names.set(key, `sfp${names.size}`);
    per.push(names.get(key));
  }
  const rules = [];
  const first = sizes[0];
  // 이름 없는 기본 @page: named page를 모르는 브라우저(Safari 등)는 첫 쪽 크기로 전부 찍는다
  if (first) rules.push(`@page { size: ${clamp2(first.w)}px ${clamp2(first.h)}px; margin: 0; }`);
  for (const [key, name] of names) {
    const [w, h] = key.split('x');
    rules.push(`@page ${name} { size: ${w}px ${h}px; margin: 0; }`);
  }
  return { rules, per };
}

function installRules(rules) {
  if (typeof CSSStyleSheet === 'function' && 'adoptedStyleSheets' in document) {
    const sheet = new CSSStyleSheet();
    for (const r of rules) { try { sheet.insertRule(r, sheet.cssRules.length); } catch { /* 모르는 규칙은 건너뛴다 */ } }
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
    return () => { document.adoptedStyleSheets = document.adoptedStyleSheets.filter((s) => s !== sheet); };
  }
  // 대체 경로: 우리 스타일시트(같은 출처 파일)에 직접 넣는다
  const sheet = document.styleSheets[0];
  const at = [];
  for (const r of rules) { try { at.push(sheet.insertRule(r, sheet.cssRules.length)); } catch { /* 건너뜀 */ } }
  return () => { for (const i of at.reverse()) { try { sheet.deleteRule(i); } catch { /* 이미 없음 */ } } };
}

let lastJob = null;   // afterprint를 주지 않는 브라우저를 위해, 정리하지 못한 이전 작업은 다음 준비 때 치운다
/**
 * 인쇄 준비: 모든 쪽을 그려 인쇄 영역을 채운다.
 * @param {{ sizes:{w:number,h:number}[], render:(page:number, scale:number)=>Promise<ArrayBuffer|Blob>, root:HTMLElement,
 *           onProgress?:(done:number,total:number)=>void, signal?:{aborted:boolean}, concurrency?:number }} o
 * @returns {Promise<{ cleanup():void, count:number }>} 취소되면 reject({code:'cancelled'})
 */
export async function preparePrint({ sizes, render, root, onProgress, signal = { aborted: false }, concurrency = 2 }) {
  const n = sizes.length;
  if (!n) throw Object.assign(new Error('no pages'), { code: 'no_pages' });
  lastJob?.cleanup();
  const urls = new Array(n);
  const revoke = () => { for (const u of urls) if (u) URL.revokeObjectURL(u); };
  try {
    let next = 0, done = 0;
    onProgress?.(0, n);
    await Promise.all(Array.from({ length: Math.min(concurrency, n) }, async () => {
      while (!signal.aborted) {
        const i = next++;
        if (i >= n) return;
        const buf = await render(i, PRINT_SCALE);   // SVG 엔진은 배율을 쓰지 않는다
        if (signal.aborted) return;
        urls[i] = URL.createObjectURL(buf instanceof Blob ? buf : new Blob([buf], { type: 'image/svg+xml' }));
        onProgress?.(++done, n);
      }
    }));
    if (signal.aborted) throw Object.assign(new Error('cancelled'), { code: 'cancelled' });

    const { rules, per } = pageRules(sizes);
    const frag = document.createDocumentFragment();
    const imgs = [];
    for (let i = 0; i < n; i++) {
      const el = document.createElement('div');
      el.className = 'print-page';
      el.style.width = `${clamp2(sizes[i].w - TRIM)}px`;
      el.style.height = `${clamp2(sizes[i].h - TRIM)}px`;
      el.style.setProperty('page', per[i]);
      const img = document.createElement('img');
      img.alt = '';
      img.src = urls[i];
      imgs.push(img);
      el.append(img);
      frag.append(el);
    }
    root.replaceChildren(frag);
    // 모든 그림이 해독될 때까지 기다린다(덜 그려진 채로 인쇄 미리보기가 뜨는 것을 막는다)
    await Promise.all(imgs.map((img) => img.decode().catch(() => {})));
    if (signal.aborted) throw Object.assign(new Error('cancelled'), { code: 'cancelled' });

    const uninstall = installRules(rules);
    document.body.dataset.printing = '1';
    let cleaned = false;
    lastJob = {
      count: n,
      cleanup() {
        if (cleaned) return;
        cleaned = true;
        if (lastJob === this) lastJob = null;
        delete document.body.dataset.printing;
        uninstall();
        root.replaceChildren();
        revoke();
      },
    };
    return lastJob;
  } catch (e) {
    root.replaceChildren();
    revoke();
    throw e;
  }
}

/** 남아 있는 인쇄 영역을 치운다(문서를 바꿀 때). */
export function discardPrint() { lastJob?.cleanup(); }

const GRACE_MS = 500;   // 인쇄를 연 직후의 입력(인쇄 단추를 누른 손가락·키)은 "대화상자가 닫혔다"는 신호로 보지 않는다

/**
 * 인쇄 대화상자를 열고, 끝났다고 볼 수 있을 때 정리한다.
 * 브라우저마다 window.print()와 afterprint의 시점이 다르다:
 *  - 데스크톱 Chrome: 대화상자가 닫힐 때까지 print()가 막히고, 닫히면 afterprint.
 *  - 안드로이드 Chrome: print()가 곧바로 돌아오고 afterprint도 곧바로 오지만, 시스템 인쇄 미리보기는 그 **뒤에** 현재 화면(DOM)을 읽어
 *    쪽을 만든다. 이때 afterprint에서 인쇄 영역을 지우면 평소 화면이 그대로 인쇄된다(사이트 전체가 찍히는 증상).
 * 그래서 afterprint만으로는 정리하지 않고, afterprint 뒤에 사용자가 화면을 다시 만졌을 때(포인터·키 입력) 정리한다.
 * 만지지 않아도 다음 인쇄나 문서 전환 때(preparePrint·cleanup 호출) 정리되므로 계속 쌓이지는 않는다.
 */
export function openPrintDialog(job) {
  return new Promise((resolve) => {
    const t0 = performance.now();
    let after = false, touched = false, done = false;
    const finish = () => {
      if (done) return;
      done = true;
      window.removeEventListener('afterprint', onAfter);
      for (const t of ['pointerdown', 'keydown']) window.removeEventListener(t, onInput, true);
      job.cleanup();
      resolve();
    };
    const check = () => { if (after && touched) finish(); };
    const onAfter = () => { after = true; check(); };
    const onInput = () => { if (performance.now() - t0 >= GRACE_MS) { touched = true; check(); } };
    window.addEventListener('afterprint', onAfter);
    for (const t of ['pointerdown', 'keydown']) window.addEventListener(t, onInput, true);
    try { window.print(); } catch { finish(); }
  });
}
