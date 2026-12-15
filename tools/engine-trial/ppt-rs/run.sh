#!/bin/sh
# 사용: run.sh <말뭉치 폴더> <결과 폴더> <모드>
corpus=$1; outd=$2; mode=$3; mkdir -p "$outd"
find "$corpus" -name '*.pptx' | sort | while read f; do
  b=$(echo "$f" | md5sum | cut -c1-8)
  o="$outd/$b.pptx"
  pr=$(timeout 60 $(dirname "$0")/target/release/probe "$f" "$o" "$mode" 2>/dev/null || echo '{"ok":false,"crash":true}')
  ck='null'
  if [ -f "$o" ]; then ck=$(timeout 60 python3 -I $(dirname "$0")/check.py "$f" "$o" "$mode" 2>/dev/null || echo null); fi
  echo "{\"f\":\"$f\",\"p\":$pr,\"c\":$ck}"
done
