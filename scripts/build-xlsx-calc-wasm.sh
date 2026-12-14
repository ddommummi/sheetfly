#!/usr/bin/env bash
# XLSX 편집 수식 계산기 crates/xlsx-calc(GridCraft v0.20.0 고정 커밋, D-067)를 WASM으로 빌드한다.
#   cargo build(릴리스, 자기 Cargo.lock --locked) → wasm-bindgen(web) → wasm-opt -Oz
# 사용: scripts/build-xlsx-calc-wasm.sh [출력 디렉터리]   (기본: apps/web/src/wasm)
# 툴체인: GridCraft가 rust-version 1.95를 요구해 rhwp·fmt-docx(1.93.1)와 따로 XLSX_CALC_TOOLCHAIN(기본 1.95.0)을 쓴다.
# 환경변수: WASM_OPT=0 이면 wasm-opt를 건너뛴다. 기본 1.
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
out="${1:-$root/apps/web/src/wasm}"
crate="$root/crates/xlsx-calc"
tc="${XLSX_CALC_TOOLCHAIN:-1.95.0}"
target_dir="${CARGO_TARGET_DIR:-$root/target/xlsx-calc-wasm}"
use_opt="${WASM_OPT:-1}"
wasm_opt="$root/apps/web/node_modules/.bin/wasm-opt"
[ -x "$wasm_opt" ] || wasm_opt="$(command -v wasm-opt || true)"
if [ "$use_opt" != 0 ] && [ -z "$wasm_opt" ]; then echo "wasm-opt가 없다: apps/web에서 npm install (또는 WASM_OPT=0)" >&2; exit 1; fi
if command -v rustup >/dev/null 2>&1; then
  rustup toolchain list | grep -q "^$tc" || rustup toolchain install "$tc" --profile minimal -t wasm32-unknown-unknown >/dev/null
  rustup target list --toolchain "$tc" --installed | grep -q wasm32-unknown-unknown || rustup target add --toolchain "$tc" wasm32-unknown-unknown >/dev/null
fi

want="$(awk '/^name = "wasm-bindgen"$/{getline; gsub(/"/,"",$3); print $3; exit}' "$crate/Cargo.lock")"
bindgen="$("$root/scripts/ensure-wasm-bindgen.sh" "$want")"
gc="$(awk -F'#' '/^source = "git\+https:\/\/github.com\/storytold\/gridcraft/{sub(/"$/, "", $2); print $2; exit}' "$crate/Cargo.lock")"

echo "[1/3] cargo build (xlsx-calc, 툴체인 $tc, GridCraft $gc)"
( cd "$crate" && RUSTUP_TOOLCHAIN="$tc" CARGO_TARGET_DIR="$target_dir" \
    cargo build --release --locked --target wasm32-unknown-unknown )

tmp="$(mktemp -d)"; trap 'rm -rf "$tmp"' EXIT
echo "[2/3] wasm-bindgen $want"
"$bindgen" --target web --no-typescript --out-dir "$tmp" "$target_dir/wasm32-unknown-unknown/release/xlsx_calc.wasm"

if [ "$use_opt" != 0 ]; then
  echo "[3/3] wasm-opt -Oz"
  "$wasm_opt" -Oz \
    --enable-bulk-memory --enable-sign-ext --enable-mutable-globals \
    --enable-nontrapping-float-to-int --enable-multivalue --enable-reference-types \
    "$tmp/xlsx_calc_bg.wasm" -o "$tmp/xlsx_calc_bg.opt.wasm"
else
  echo "[3/3] wasm-opt 건너뜀 (WASM_OPT=0)"
  cp "$tmp/xlsx_calc_bg.wasm" "$tmp/xlsx_calc_bg.opt.wasm"
fi

mkdir -p "$out"
cp "$tmp/xlsx_calc.js" "$out/xlsx_calc.js"
cp "$tmp/xlsx_calc_bg.opt.wasm" "$out/xlsx_calc_bg.wasm"
sha="$(sha256sum "$out/xlsx_calc_bg.wasm" | awk '{print $1}')"
cat > "$out/BUILD_INFO_XLSX_CALC.json" <<JSON
{
  "gridcraftCommit": "$gc",
  "toolchain": "$tc",
  "wasmBindgen": "$want",
  "wasmOpt": "$([ "$use_opt" != 0 ] && "$wasm_opt" --version | head -n1 || echo skipped)",
  "wasmSha256": "$sha"
}
JSON
echo "완료: $out (xlsx_calc_bg.wasm sha256 $sha)"
