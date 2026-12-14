#!/usr/bin/env bash
# THIRD_PARTY_LICENSES 10·11절: XLSX 편집(4-4)의 수식 계산기(GridCraft, D-067)와 그 의존 crate.
# 10절 원문: licenses/gridcraft-*.txt, licenses/craft-libs-*.txt는 고정한 커밋의 LICENSE-MIT·NOTICE를 그대로 복사했다.
# 11절: crates/xlsx-calc의 wasm32 빌드 그래프(일반 의존)에 든 crate마다 이름·버전·라이선스 표현식과 그 crate가 낸 라이선스 파일(MIT를 고를 수 있으면 MIT)을 그대로 싣는다.
#       cargo-about을 쓰지 않는다(이 crate는 Rust 1.95 별도 작업 공간이라 본 그래프와 따로 돈다). 필요: cargo(XLSX_CALC_TOOLCHAIN, 기본 1.95.0), python3, 의존 소스(cargo fetch --locked).
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
bar='================================================================================'
tc="${XLSX_CALC_TOOLCHAIN:-1.95.0}"
cat <<HDR

$bar
10. GridCraft and craft-libs — XLSX editing formula calculator (crates/xlsx-calc)
$bar
https://github.com/storytold/gridcraft (pinned commit fc9fd456b70041e7beced6d295085b83349c3ea3, tag v0.20.0)
https://github.com/storytold/craft-libs (pinned commit 8fa4db64a9bb943520259ea95331a303ba788f21, from GridCraft's Cargo.lock)
Licensed MIT OR Apache-2.0 at the user's option; Sheetfly uses them under the MIT License, unmodified, compiled into
assets/xlsx-calc-*.wasm and loaded only when editing a spreadsheet with formulas. Only the crates gridcraft-core, -formula,
-model, -calc, -xlsx (and what they depend on, listed in section 11) are built; the GridCraft UI, its fonts and the
ArtCraft brand assets named in the NOTICE below are not included. "ArtCraft" and "GridCraft" belong to the ArtCraft Team;
Sheetfly is not affiliated with or endorsed by them.

--- GridCraft LICENSE-MIT ---
HDR
cat "$root/licenses/gridcraft-LICENSE-MIT.txt"
printf '\n--- GridCraft NOTICE ---\n'
cat "$root/licenses/gridcraft-NOTICE.txt"
printf '\n--- craft-libs LICENSE-MIT ---\n'
cat "$root/licenses/craft-libs-LICENSE-MIT.txt"
printf '\n--- craft-libs NOTICE ---\n'
cat "$root/licenses/craft-libs-NOTICE.txt"
cat <<HDR

$bar
11. Rust crates of the XLSX formula calculator (wasm32 build of crates/xlsx-calc)
$bar
HDR
cd "$root/crates/xlsx-calc"
ids=$(RUSTUP_TOOLCHAIN="$tc" cargo tree --locked -e normal --target wasm32-unknown-unknown --prefix none -f '{p}' | sed 's/ (\*)//; s/ (proc-macro)//' | sort -u)
RUSTUP_TOOLCHAIN="$tc" cargo metadata --locked --format-version 1 --filter-platform wasm32-unknown-unknown | python3 "$root/licensing/crate-licenses.py" "$ids"
