#!/usr/bin/env bash
# THIRD_PARTY_LICENSES 9절: PDF 내용 편집(4-3-4)에서 원래 글꼴에 없는 글자를 쓸 때 받는 한국어 글꼴(나눔고딕, OFL 1.1, D-066).
# 원문: licenses/NanumGothic-OFL.txt는 google/fonts ofl/nanumgothic/OFL.txt를 그대로 복사했다. licensing/build-third-party.sh가 부른다.
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
bar='================================================================================'
cat <<HDR

$bar
9. Nanum Gothic Regular font — PDF content editing (Korean text the original font lacks)
$bar
https://github.com/google/fonts/tree/main/ofl/nanumgothic
Redistributed unmodified (apps/web/fonts/NanumGothic-Regular.ttf, served as assets/pdffont-*.ttf) and loaded only
when PDF content editing needs characters the original font lacks. Subsets embedded in edited PDFs are renamed
"SheetflyKR" (no Reserved Font Name) and keep the copyright line and the OFL notice in their name table.

HDR
cat "$root/licenses/NanumGothic-OFL.txt"
