#!/bin/sh
# pdf.js 저장소의 공개 시험 PDF(test/pdfs, Apache-2.0 저장소의 버그 재현 파일 약 1,100개)를 얕게 받는다.
# 파일은 우리 저장소에 넣지 않는다(용량·출처가 제각각). 같은 결과를 내도록 커밋을 고정한다.
#   사용: sh tools/pdf-corpus/fetch-pdfjs-corpus.sh <받을 폴더>   → <받을 폴더>/test/pdfs/*.pdf
#   시험: (apps/web에서) npm run test:pdf-corpus -- <받을 폴더>/test/pdfs --pages 2
set -e
out=${1:?받을 폴더}
rev=361b4734bd74b343241a034195da6857265b1e13   # mozilla/pdf.js master, 2026-12-10
[ -d "$out/test/pdfs" ] && exit 0
mkdir -p "$out"; cd "$out"
git init -q
git remote add origin https://github.com/mozilla/pdf.js.git
git sparse-checkout set --no-cone /test/pdfs/
git fetch -q --depth 1 --filter=blob:none origin "$rev"
git checkout -q FETCH_HEAD
ls test/pdfs/*.pdf | wc -l
