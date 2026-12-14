# 4-4 XLSX 편집 결과 (2026-12-14)

> 설계서: `docs/phase4/design-xlsx.md`. 오너 결정(D-067): 수식 재계산은 GridCraft("짜피 이정도면 gridcraft 써서 만들자"), 편집 화면은 격자, 서식은 굵게·기울임·밑줄·글자 색·채우기·가로 맞춤·숫자 서식("둘 다 제안대로").
> 범위: 칸 값 고치기·지우기·붙여 넣기·되돌리기, 서식 7가지, 수식 입력과 다시 계산, 다른 이름으로 저장. 테두리·병합·열 너비·행열 넣기는 뒤로.

## 1. 만든 것
| 파일 | 역할 |
|---|---|
| `apps/web/src/xlsx-editor.js` | 격자 편집 화면(XLSX에서 "편집"을 누를 때만 받는다). 행·열 머리, 보이는 칸만 그리는 격자(스크롤하면 그 범위를 Worker에 더 묻는다), 이름 상자·수식 입력줄, 시트 탭, 도구줄(되돌리기·다시 실행·굵게·기울임·밑줄·글자 색·채우기 색·가로 맞춤·숫자 서식·저장). 키: 화살표·Shift 넓히기·Enter·Tab·F2·Delete·PageUp/Down·Home·Ctrl+Home·Ctrl+Z/Y/B/I/U/S, 편집 중 Alt+Enter 줄바꿈. 한글 조합(compositionstart·input)으로 칸 쓰기를 시작한다. 복사·잘라내기·붙여 넣기는 TSV(값 하나를 범위에 붙이면 채운다). 편집을 끄면 고친 내용으로 쪽 보기를 다시 그린다. |
| `apps/web/src/xlsx-edit.js` | Worker 쪽 입구(지연 로딩): `editInit`·`edit`(set·clear·format·undo·redo·range·cell·save·calcWait)를 세션으로 넘기고 오류를 안내로 바꾼다. |
| `apps/web/src/xlsx/book.js` | 편집용 읽기 모델: ZIP·통합 문서·시트 XML을 직접 읽는다(칸 위치를 XML 바이트 범위로 기억). 읽기 화면은 지금처럼 office_oxide. |
| `apps/web/src/xlsx/session.js` | 편집 세션: 원본 위 덧칠 층, 되돌리기·다시 실행, 잠금(병합 안 칸·보호 시트·배열 수식 등), 계산기 연결(시트 이름으로 짝짓기), 저장 뒤 다시 읽어 확인. |
| `apps/web/src/xlsx/write.js` | 저장(S2): 바뀐 `<c>`·행 여는 태그·dimension만 그 자리에서 갈아 끼우고, 새 글은 sst에, 새 서식은 xfs·fonts·fills·numFmts 끝에 덧붙인다. 수식이 바뀌면 `calcChain`을 빼고 `fullCalcOnLoad="1"`. 다른 부품은 바이트 그대로. |
| `apps/web/src/xlsx/{numfmt,input,styles,ref,xml}.js` | 숫자 서식(조건·구역·날짜·한국어 요일·`[$-412]`), 입력 해석(수·쉼표·₩·%·날짜·참거짓·오류·수식·작은따옴표), 서식 표, 주소, XML 도우미. |
| `crates/xlsx-calc` | GridCraft v0.20.0(커밋 `fc9fd456…`)을 감싼 WASM. 별도 작업 공간·자기 `Cargo.lock`·툴체인 1.95.0. 쓰는 API는 `src/lib.rs` 한 파일에. 빌드 `scripts/build-xlsx-calc-wasm.sh`(CI·Cloudflare 빌드에 연결). |
| `apps/web/src/docx-worker.js`, `main.js`, `styles.css`, `scripts/build.mjs`, `index.html` | XLSX일 때 편집 단추, 편집 메시지·쪽 다시 그리기(`xlsxRelayout`), 격자 CSS, 새 자산 3개(`xlsxedit`·`xlsxeditor`·`xlsxcalc` WASM)의 해시 이름과 meta 연결. |

**계산**: 수식이 있는 문서에서 편집을 켜면 계산기를 뒤에서 받는다(그 사이 고친 칸은 받은 뒤 한꺼번에 계산). 열 때는 저장된 값을 보이되, 계산 값이 없는 수식이 하나라도 있으면(값 없이 저장한 파일) 한 번 전체를 계산한다. 새 함수(XLOOKUP 등)는 파일 철자(`_xlfn.`)로 저장한다. 해석되지 않는 수식과 LET·LAMBDA·표 참조·넘침 범위(`#`)는 아직 저장하지 못해 받지 않고 알린다. 계산기를 받지 못하면 저장된 값을 두고 `fullCalcOnLoad`로 떨어진다.

**안전**: 문서는 브라우저 밖으로 나가지 않는다(외부 요청 0, CSP 그대로). 원본은 고치지 않고 "<이름> (편집).xlsx"로 저장한다.

## 2. 시험
| 시험 | 내용 | 결과 |
|---|---|---|
| 단위 `tests/xlsx-edit-unit.mjs` | 숫자 서식 51가지, 입력 해석, TSV·열 이름, 세션(계산기 없이: 고치기·자동 서식·서식·되돌리기·잠금·저장 뒤 다시 읽기), 세션(계산기: 받기 전 고친 칸 다시 계산, 시트 사이 참조·TEXT, AVERAGE·연쇄 갱신·되돌리기, 잘못된 수식·LET 거절, XLOOKUP 파일 철자, calcChain 없음) | 5/5 통과(로컬) |
| E2E `tests/e2e-xlsx-edit.mjs` | 실제 Chromium(CSP 포함): 편집 단추·격자, 이동·숫자·F2·한국어 입력·Tab, 날짜·천 단위 서식, 굵게·가운데·색·채우기·되돌리기·다시 실행, TSV 붙여 넣기·지우기, 다운로드 저장본을 다시 읽어 확인, 편집 끄면 쪽 보기 반영, 수식(계산기 지연 로딩 1번·다시 계산·수식 입력줄·잘못된 수식 안내·시트 탭), 편집 중 다른 문서 열기 확인, 넓은 시트 스크롤(보이는 칸만). 외부 요청·CSP 위반·페이지 오류 0 | 3절 |
| 크래시 `tests/xlsx-edit-corpus.mjs` | Apache POI 공개 시험 파일(`tools/xlsx-edit/fetch-xlsx-corpus.sh`) 353개: 열고, 칸 세 개(글·수·참거짓)와 수식 하나를 넣고 A1을 굵게 바꿔 저장한 뒤 다시 읽어 고친 칸과 고치지 않은 칸을 비교 | 로컬: 열림 332, 열지 않음 21(깨진 ZIP 17·시트 없음 등), 저장 실패 0, 불일치 0. `--calc`도 같고 계산 실패 1(1GB 넘는 일부러 깨진 파일) |
| LibreOffice | 크래시 시험 저장본 55개를 LibreOffice로 열기 | 55/55 열림(로컬) |
| 시험 문서 | `tests/fixtures/formulas.xlsx`(계산 값 없이 저장한 수식, 시트 사이 참조), `sample.xlsx`(병합·넓은 시트). 만드는 법 `tests/fixtures/make-office-fixtures.py` | |

## 3. CI
이 환경에는 Chromium이 없어 E2E는 CI에서 돈다(PDF와 같음). CI 결과는 PR에 적는다.

- **최종 실행 [49321532948](https://github.com/ddommummi/sheetfly/actions/runs/49321532948)** (커밋 `e9f3b2c`, 2026-12-14 15:26~15:57 UTC): 모든 단계 통과. cargo-deny(수식 계산기 포함), 세 WASM 빌드, XLSX 단위 시험 5/5, XLSX E2E 3/3, XLSX 코퍼스 `--calc`(openFail 0, saveFail 0, mismatch 0, calcFail 1), 기존 HWP·DOCX·PDF 시험 전부.
- 앞선 실패와 원인: CSP가 HTML `style` 속성을 막음(→ style 객체로 위치 지정), 쪽 글이 `<img>`라 DOM에서 못 읽음(→ 검색으로 확인), 지역 변수와 이름이 겹친 TDZ 오류(→ `posEl`), 검색 막대를 열지 않음(→ Ctrl+F), 기존 HWP·DOCX E2E가 XLSX를 읽기 전용으로 기대(→ 목록에서 뺌). 한 번은 이 PR과 무관한 rhwp `wasm-opt`가 러너에서 "Illegal instruction"으로 죽어 한 번 다시 돌렸다.

## 4. 크기 (brotli q11, 모두 지연 로딩)
| 자산 | 원래 | brotli |
|---|---|---|
| `xlsxedit` (Worker 쪽 편집) | 64,276 B | 21,969 B |
| `xlsxeditor` (격자 화면) | 27,285 B | 8,409 B |
| `xlsxcalc` WASM (GridCraft, 수식이 있을 때만) | 3,673,692 B | 1,051,544 B |

첫 화면(HWP 뷰어) 전송량은 바뀌지 않는다(D-032). D-048 시험 때(614KB)보다 큰 것은 엔진 시험이 뺀 함수·파서 부품까지 넣었기 때문이다.

## 5. 한계와 다음
- 틀 고정은 그리지 않는다(스크롤하면 머리 행도 같이 움직인다). 칸을 넘치는 글은 잘라 보인다.
- 테두리·병합·열 너비·행열 넣기·지우기는 결정 3에 따라 뒤로.
- 서식이 섞인 글(rich text)이 있던 칸을 고치면 칸 서식 하나로 바뀐다(처음 한 번 알린다).
- LET·LAMBDA·표 참조·넘침 범위 수식은 받지 않는다. GridCraft를 올릴 때 다시 본다.
- 계산기 WASM이 약 1.05MB라 느린 회선에서는 수식 결과가 잠시 "…"로 보인다.
- Excel·한컴에서 저장본 열기는 확인하지 못했다(LibreOffice만).
