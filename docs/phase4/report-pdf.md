# 4-3-1 PDF 뷰어 결과 (2026-12-11)

> 설계서: `docs/phase4/design-pdf.md` 8절(오너 결정 D-059, 엔진 시험 D-060). 오너 결정: "그럼 pdf.js로 진행해줘"(2026-12-11, pdf.js를 프로젝트 의존성으로 넣고 설치).
> 범위: 열기·쪽 보기·확대·찾기·글 선택/복사·인쇄·열기 암호 입력. 쪽 축소판·책갈피 목차는 4-3-1 뒤.

## 1. 만든 것
| 파일 | 역할 |
|---|---|
| `apps/web/src/pdf-worker.js` | PDF 엔진 Worker(지연 로딩, PDF를 열 때만 받는다). pdf.js 레거시 빌드를 **같은 Worker 안에서** 돌린다(pdf.js 자체 Worker를 또 띄우지 않는다). 계약은 HWP·DOCX Worker와 같다(`init`·`open`·`render`·`text`·`search`·`cancelSearch`·`close`). 쪽은 `OffscreenCanvas`에 그려 **PNG Blob**으로 돌려준다(픽셀 상한 16M, 쪽마다 20초 제한·취소, 흰 바탕). |
| `apps/web/src/pdf/text.js` | `getTextContent()` 결과 → 쪽 좌표(96dpi px) 글 조각, 찾기(조각을 이어 붙이고 줄 바뀜에 빈칸 하나, 대소문자), 강조 사각형(돌린 글 포함). 엔진을 부르지 않는 순수 함수. |
| `apps/web/src/viewer.js` | 그림 쪽(`raster`): 배율이 15% 넘게 바뀌면 그 배율(× 화면 배율)로 다시 그린다. 글 층: 글 조각마다 투명한 `<span>`(pdf.js `TextLayer`와 같은 방식)을 쪽 px 좌표에 두고 CSS 변수 `--zoom`으로 늘려, 확대해도 다시 만들지 않는다. |
| `apps/web/src/format.js` | 앞 1KB 안에 `%PDF-`가 있으면 PDF(확장자가 없거나 달라도). `.pdf`를 "아직 지원하지 않음"에서 뺐다. |
| `apps/web/src/print.js` | 인쇄는 쪽마다 150dpi(`PRINT_SCALE = 150/96`)로 그린다. HWP·DOCX(SVG)는 배율을 무시한다. |
| `apps/web/scripts/pdf-data.mjs`, `build.mjs` | pdf.js 자료(CMap·Foxit 표준 글꼴·OpenJPEG/JBIG2 WASM·ICC)를 `dist/assets/pdfdata-<해시>/`에 복사. **LiberationSans(GPL-2.0 + 글꼴 예외)·QuickJS·WASM 없는 대체 JS는 넣지 않는다.** |
| 열기 암호 | 기존 암호 창을 그대로 쓴다(`password_required`·`wrong_password`). 암호는 Worker 메모리에만 있고 저장하지 않는다. |

**안전**: pdf.js 6은 `eval`을 쓰지 않는다(옵션 자체가 없어졌다). XFA 양식은 그리지 않고(`enableXfa: false`) PDF 안 자바스크립트는 돌리지 않는다(QuickJS를 넣지 않는다). 자료는 `useWorkerFetch`로 우리 사이트에서만 받는다(CSP `connect-src 'self'` 그대로, 외부 요청 0).

## 2. 시험
| 시험 | 내용 | 결과 |
|---|---|---|
| 단위 `tests/pdf-unit.mjs` | 글 위치·찾기·사각형 순수 함수, Worker를 Node 대역(`tests/pdf-node-env.mjs`: `@napi-rs/canvas`로 `OffscreenCanvas` 흉내)으로: 열기·쪽 크기(세로·가로·돌린 쪽)·그리기·한국어 글(부분 글꼴·CID+CMap)·찾기·암호·손상 | 13/13 통과(로컬) |
| E2E `tests/e2e-pdf.mjs` | 실제 Chromium(CSP 포함): 열기·쪽 이동, 확대하면 큰 그림으로 다시 그림·글 층이 쪽과 같은 크기, 찾기(한국어·영문·대소문자), 글 선택·복사(클립보드), 인쇄(150dpi, 세로·가로 `@page`), 열기 암호, 머리만 PDF, CMap을 우리 사이트에서 받음, 확장자 없는 PDF. 외부 요청·CSP 위반·페이지 오류 0 | CI 결과는 4절 |
| 크래시 `tests/pdf-corpus.mjs` | pdf.js 공개 시험 PDF(커밋 고정, `tools/pdf-corpus/fetch-pdfjs-corpus.sh`)를 열고 첫 2쪽을 그리고 글을 읽는다. Worker가 죽거나 시간을 넘기거나 약속한 오류 코드 밖의 오류 = 실패 | CI 결과는 4절 |
| 시험 문서 | `tests/fixtures/sample.pdf`(3쪽: 한국어 나눔고딕 부분 글꼴, 영문 표준 글꼴 가로 쪽, `/Rotate 90`), `sample-cid.pdf`(글꼴을 넣지 않은 한국어), `encrypted.pdf`(암호 `sheetfly`). 만드는 법 `tests/fixtures/make-pdf-fixtures.py` | |

## 3. 크기 (`npm run budget`, brotli q11, 지연 로딩)
| 자산 | 크기 |
|---|---|
| `pdfworker` (pdf.js 레거시 빌드 + 우리 Worker) | 438,266 B |
| `openjpeg.wasm` (JPEG 2000 그림이 든 PDF에서만) | 58,938 B |
| `jbig2.wasm` (JBIG2 그림이 든 PDF에서만) | 32,806 B |
| CMap·표준 글꼴 | 글꼴을 넣지 않은 PDF에서 필요한 파일만 받는다 |

첫 화면(HWP 뷰어) 전송량은 바뀌지 않는다. 엔진 시험의 약 424KB(기본 빌드)보다 14KB 큰 것은 레거시 빌드의 core-js 보충 코드 때문이다(D-062).

## 4. CI 결과
(CI 실행 뒤 채운다)

## 5. 한계와 다음
- **표준 14종 글꼴 중 Helvetica 계열**은 pdf.js가 LiberationSans로 그리는데, 이것을 넣지 않으므로 기기 글꼴(sans-serif)로 그린다. 글자 폭은 PDF의 폭 정보를 따르므로 줄 배치는 같고 글자 모양만 다르다. Times·Courier·Symbol·ZapfDingbats는 Foxit 글꼴(BSD)로 그린다.
- SVG 필터가 필요한 그리기(전달 함수 `/TR`, 일부 혼합)는 Worker에 DOM이 없어 건너뛴다(색이 조금 다를 수 있다).
- 색 관리(qcms)용 WASM은 pdfjs-dist 6.5.438에 들어 있지 않아 ICC 색 변환은 pdf.js 기본 근사로 한다.
- 글 선택은 글자 폭이 조각 안에서 고르다고 본다(찾기 강조도 같은 근사). 세로쓰기 PDF는 확인하지 못했다.
- 오너 업무 PDF 확인은 파일을 받은 뒤 로컬에서 한다(저장소에 넣지 않는다, 결정 4).
- 다음: 쪽 축소판·책갈피 목차(4-3-1 뒤), 4-3-2 주석·폼.
