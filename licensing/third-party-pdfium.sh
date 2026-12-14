#!/usr/bin/env bash
# THIRD_PARTY_LICENSES 8절: PDF 쪽 정리 엔진(PDFium WebAssembly, 4-3-3)과 그 안에 든 것. licensing/build-third-party.sh가 부른다.
# 원문: licenses/pdfium-embedpdf-LICENSE-MIT.txt·pdfium-LICENSE.txt는 npm @embedpdf/pdfium 2.15.1 패키지 파일을 그대로 복사했다.
# PDFium이 함께 빌드하는 서드파티(FreeType·AGG·Little CMS·OpenJPEG·libjpeg-turbo·zlib·libpng)는 각 프로젝트의 원문 라이선스 파일이다.
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
bar='================================================================================'
sec() { printf '\n--- %s ---\n' "$1"; cat "$root/licenses/$2"; }
cat <<HDR

$bar
8. PDFium WebAssembly (npm @embedpdf/pdfium 2.15.1) — PDF page organizer engine
$bar
https://pdfium.googlesource.com/pdfium  ·  https://github.com/embedpdf/embed-pdf-viewer (packages/pdfium)
PDFium: Copyright 2014 PDFium Authors, BSD-3-Clause (some files Apache License 2.0). The WebAssembly build and
its JavaScript glue: Copyright (c) 2024 CloudPDF, Ji Chang, MIT. Used unmodified. Loaded only when the page
organizer applies changes, saves selected pages or PDF content editing runs: assets/pdfpages-*.js (glue) and
assets/pdfedit-*.wasm.
The PDFium build includes the third-party libraries listed below (license texts from the upstream projects).
HDR
sec '@embedpdf/pdfium (WebAssembly build and JavaScript glue) — MIT' pdfium-embedpdf-LICENSE-MIT.txt
sec 'PDFium — BSD-3-Clause and Apache License 2.0' pdfium-LICENSE.txt
sec 'FreeType (font rendering inside PDFium) — FreeType License (FTL)' pdfium-freetype-FTL.txt
sec 'Anti-Grain Geometry 2.3 (rasterizer inside PDFium)' pdfium-agg23-LICENSE.txt
sec 'Little CMS (colour management inside PDFium) — MIT' pdfium-lcms-LICENSE-MIT.txt
sec 'OpenJPEG (JPEG 2000 inside PDFium) — BSD-2-Clause' pdfium-openjpeg-LICENSE.txt
sec 'libjpeg-turbo (JPEG inside PDFium) — IJG License and BSD-3-Clause' pdfium-libjpeg-turbo-LICENSE.txt
sec 'zlib (Flate inside PDFium) — zlib License' pdfium-zlib-LICENSE.txt
sec 'libpng (PNG inside PDFium) — PNG Reference Library License v2' pdfium-libpng-LICENSE.txt
