# 글꼴 (PDF 내용 편집용, 4-3-4)

| 파일 | 출처 | 라이선스 | SHA-256 |
|---|---|---|---|
| `NanumGothic-Regular.ttf` | google/fonts `ofl/nanumgothic/NanumGothic-Regular.ttf` (수정 없음) | SIL OFL 1.1, Copyright (c) 2010 NHN Corporation, 예약 글꼴 이름 Nanum·NanumGothic 등 | `76f45ef4a6bcff344c837c95a7dcc26e017e38b5846d5ae0cdcb5b86be2e2d31` |

- 웹 빌드는 이 파일을 수정 없이 `/assets/pdffont-<해시>.ttf`로 내보낸다(업스트림 이름을 파일명에 쓰지 않는다, PRD 8.8). PDF 편집에서 원래 글꼴에 없는 글자를 쓸 때만 받는다.
- PDF에 넣는 것은 쓴 글자만 남긴 서브셋이며, OFL의 예약 글꼴 이름 규정에 따라 글꼴 이름을 `SheetflyKR`로 바꾸고 저작권·OFL 고지를 name 표에 남긴다(`src/pdf/subset.js`).
- OFL 전문: 저장소 `licenses/NanumGothic-OFL.txt`. 결정: `docs/decisions.md` D-066.
