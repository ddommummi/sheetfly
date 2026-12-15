# ppt-rs 엔진 시험 (4-5-0)

결과: `docs/phase4/trial-pptrs.md`.

```sh
cd tools/engine-trial/ppt-rs
cargo build --release --bin probe                 # 네이티브 시험 도구
cargo build --release --lib --target wasm32-unknown-unknown   # WASM 크기
sh run.sh <PPTX 말뭉치 폴더> <결과 폴더> noop > res-noop.jsonl   # 열고 그대로 저장
sh run.sh <PPTX 말뭉치 폴더> <결과 폴더> text > res-text.jsonl   # 첫 글 상자 글 바꾸기
python3 -I summ.py res-noop.jsonl res-text.jsonl
python3 -I mkfx.py reordered.pptx                 # 표시 순서와 파일 이름이 다른 시험 문서
```

말뭉치: Apache POI `test-data/slideshow`, python-pptx `tests/test_files`·`features/steps/test_files`(얕게 받기, 저장소에 넣지 않음). check.py는 python-pptx가 필요하다.
