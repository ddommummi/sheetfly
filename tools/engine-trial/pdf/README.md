# PDF 엔진 시험 (4-3-0, 2026-12-11)

결과와 해석: `docs/phase4/trial-pdf-engines.md`. 이 폴더는 시험 도구만 담는다(엔진 코드·시험 PDF는 넣지 않는다).
시험은 저장소 밖 `/tmp/pdfspike`에서 했고, 스크립트의 경로도 그 자리를 가리킨다.

```
mkdir -p /tmp/pdfspike/{js,bin,py,ko} && cp *.mjs *.sh *.py /tmp/pdfspike/bin/
cd /tmp/pdfspike/js && npm init -y && npm i pdfjs-dist@6.5.438 @napi-rs/canvas @embedpdf/pdfium@2.15.1 pngjs binaryen
cp -r <이 폴더>/hayro /tmp/pdfspike/hayro && (cd /tmp/pdfspike/hayro && cargo build --release)          # 네이티브 렌더러(hr)
cp -r <이 폴더>/hayro-wasm /tmp/pdfspike/hayrowasm && (cd /tmp/pdfspike/hayrowasm && cargo build --release --target wasm32-unknown-unknown)

# 시험 PDF: pdf.js 저장소 test/pdfs(올려 둔 파일 1,127개)
cd /tmp/pdfspike && git clone --depth 1 --filter=blob:none --sparse https://github.com/mozilla/pdf.js.git pdfjs-repo \
  && (cd pdfjs-repo && git sparse-checkout set test/pdfs) && ls pdfjs-repo/test/pdfs/*.pdf > list.txt
# 한국어 합성 PDF 3개: 나눔 글꼴(third_party/rhwp/assets/fonts, OFL)을 woff2 → ttf로 풀어 넣은 것 2개, 글꼴을 넣지 않은 CID(Adobe-Korea1) 1개
cd /tmp/pdfspike/py && python3 -m venv v && v/bin/pip install fonttools brotli reportlab numpy pillow  # woff2 → ttf 변환은 gen-korean.py 앞부분 주석 참고
v/bin/python gen-korean.py

cd /tmp/pdfspike && xargs -P4 -n1 bin/one.sh < list.txt && for f in ko/*.pdf; do bin/one.sh $f; done   # 엔진마다 첫 3쪽, 배율 1
py/v/bin/python bin/analyze.py && python3 bin/summary.py      # 상태·쪽 시간·그림 차이(다수결)·글 추출 일치
node bin/hayrowasm.mjs sample.txt                             # hayro WASM 첫 쪽 시간(표본 200개)
python3 bin/side.py t/x.png <이름>:<쪽> ...                   # 세 엔진 그림을 나란히
```

- `pdfjs.mjs`: pdf.js legacy 빌드(Node 22에 `Promise.try`가 없어 기본 빌드는 돌지 않는다) + `@napi-rs/canvas`.
- `pdfium.mjs`: PDFium WASM 원시 API(`FPDF_LoadMemDocument`·`FPDF_RenderPageBitmap`·`FPDFText_*`). 폼 그리기(`FPDF_FFLDraw`)는 하지 않았다.
- `hayro/`: hayro 0.10 네이티브 PNG(`render`)와 SVG(`hayro_svg::convert`, 다섯째 인자 `svg`).
