#!/bin/bash
# one.sh <pdf path>: 세 엔진으로 첫 3쪽을 그리고 결과 JSON을 res/<엔진>/<이름>.json에 남긴다.
f="$1"; n=$(basename "$f" .pdf); R=/tmp/pdfspike/res; O=/tmp/pdfspike/out
for e in pdfjs pdfium hayro; do
  mkdir -p $R/$e $O/$e/$n
  s=$(date +%s%N)
  if [ $e = hayro ]; then timeout 60 /tmp/pdfspike/hayro/target/release/hr "$f" $O/$e/$n 1 3 > $R/$e/$n.json 2>/dev/null
  else timeout 60 node /tmp/pdfspike/bin/$e.mjs "$f" $O/$e/$n 1 3 > $R/$e/$n.json 2>/dev/null; fi
  rc=$?; el=$(( ($(date +%s%N)-s)/1000000 ))
  echo "{\"rc\":$rc,\"wall\":$el}" > $R/$e/$n.rc
done
