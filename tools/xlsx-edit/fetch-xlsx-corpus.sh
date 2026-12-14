#!/bin/sh
# 공개 XLSX 시험 파일을 얕게(필요한 폴더만) 받는다. 파일은 저장소에 넣지 않는다(용량·라이선스). 사용: sh fetch-xlsx-corpus.sh <받을 폴더>
#   Apache POI(Apache-2.0)의 spreadsheet 시험 파일. 측정: node apps/web/tests/xlsx-edit-corpus.mjs <받은 폴더> --calc
set -e
out=${1:?받을 폴더}; mkdir -p "$out"; cd "$out"
get() { n=$1; u=$2; shift 2; [ -d "$n" ] && return 0; git clone -q --depth 1 --filter=blob:none --sparse "$u" "$n" && (cd "$n" && git sparse-checkout set "$@" && git checkout -q); }
get poi https://github.com/apache/poi.git test-data/spreadsheet
