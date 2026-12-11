#!/usr/bin/env bash
# THIRD_PARTY_LICENSES 7절: PDF 엔진(pdf.js, 4-3-1)과 그 안에 든 것. licensing/build-third-party.sh가 부른다.
# 원문은 licenses/pdfjs-*.txt·core-js-LICENSE-MIT.txt(pdfjs-dist 6.5.438 패키지 파일을 그대로 복사; core-js만 번들 안 저작권 줄 + MIT 원문).
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
bar='================================================================================'
sec() { printf '\n--- %s ---\n' "$1"; cat "$root/licenses/$2"; }
cat <<HDR

$bar
7. pdf.js (npm pdfjs-dist 6.5.438, legacy build) — PDF reading engine
$bar
https://github.com/mozilla/pdf.js
Copyright 2024 Mozilla Foundation. Apache License 2.0. Used unmodified, bundled into the PDF worker
(assets/pdfworker-*.js) together with the components below. The data folder (assets/pdfdata-*/) holds
pdf.js's CMaps, standard fonts (Foxit), image decoder WebAssembly (OpenJPEG, JBIG2) and an ICC profile.
Not redistributed: the Liberation Sans fonts shipped in pdfjs-dist (GPL-2.0 with font exception) and QuickJS.
HDR
sec 'pdf.js — Apache License 2.0' pdfjs-LICENSE-APACHE.txt
sec 'core-js 3.51 (polyfills inside the pdf.js legacy build) — MIT' core-js-LICENSE-MIT.txt
sec 'Adobe CMaps (cmaps/) — BSD-3-Clause' pdfjs-adobe-cmaps-LICENSE.txt
sec 'Foxit standard fonts (standard_fonts/Foxit*.pfb) — BSD-3-Clause (PDFium)' pdfjs-foxit-fonts-LICENSE.txt
sec 'OpenJPEG (wasm/openjpeg.wasm) — BSD-2-Clause' pdfjs-openjpeg-LICENSE.txt
sec 'pdf.js OpenJPEG wrapper — BSD-2-Clause' pdfjs-openjpeg-wrapper-LICENSE.txt
sec 'JBIG2 decoder from PDFium (wasm/jbig2.wasm) — BSD-3-Clause' pdfjs-jbig2-pdfium-LICENSE.txt
sec 'qcms (colour management, inside the pdf.js worker) — MIT' pdfjs-qcms-LICENSE.txt
sec 'pdf.js qcms wrapper — MIT' pdfjs-qcms-wrapper-LICENSE.txt
sec 'ICC profile (iccs/CGATS001Compat-v2-micro.icc) — CC0 1.0' pdfjs-icc-CC0.txt
