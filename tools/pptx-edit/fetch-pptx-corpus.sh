#!/bin/sh
# 공개 PPTX 시험 파일을 얕게(필요한 폴더만) 받는다. 파일은 저장소에 넣지 않는다(용량·라이선스). 사용: sh fetch-pptx-corpus.sh <받을 폴더>
#   Apache POI(Apache-2.0)의 slideshow 시험 파일과 python-pptx(MIT)의 시험 파일. 측정: node apps/web/tests/pptx-edit-corpus.mjs <받은 폴더>
set -e
out=${1:?받을 폴더}; mkdir -p "$out"; cd "$out"
get() { n=$1; u=$2; shift 2; [ -d "$n" ] && return 0; git clone -q --depth 1 --filter=blob:none --sparse "$u" "$n" && (cd "$n" && git sparse-checkout set "$@" && git checkout -q); }
get poi https://github.com/apache/poi.git test-data/slideshow
get pyp https://github.com/scanny/python-pptx.git features/steps/test_files tests/test_files
