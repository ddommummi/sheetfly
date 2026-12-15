// ppt-rs 시험: 열기 → (모드) → 저장. 결과를 JSON 한 줄로 낸다.
// 모드: noop(열고 그대로 저장), text(처음으로 글 상자가 있는 도형의 글을 바꿈), para(같은 도형에 문단 하나 덧붙임)
use ppt_rs::oxml::PresentationEditor;
use std::panic;
fn main() {
    let a: Vec<String> = std::env::args().collect();
    let (input, output, mode) = (a[1].clone(), a[2].clone(), a[3].clone());
    let r = panic::catch_unwind(|| -> Result<String, String> {
        let mut ed = PresentationEditor::open(&input).map_err(|e| format!("open: {e}"))?;
        let n = ed.slide_count();
        let mut edited = String::from("none");
        if mode != "noop" {
            'outer: for s in 0..n {
                for i in 0..200 {
                    match ed.shape_has_text_frame(s, i) {
                        Ok(true) => {
                            let r = if mode == "text" { ed.set_shape_text(s, i, "시험 글 PROBE") } else { ed.add_paragraph(s, i, "덧붙인 문단 PROBE") };
                            r.map_err(|e| format!("edit: {e}"))?;
                            edited = format!("{s}/{i}");
                            break 'outer;
                        }
                        Ok(false) => continue,
                        Err(_) => break,
                    }
                }
            }
        }
        ed.save(&output).map_err(|e| format!("save: {e}"))?;
        Ok(format!("{{\"slides\":{n},\"edited\":\"{edited}\"}}"))
    });
    match r {
        Ok(Ok(s)) => println!("{{\"ok\":true,\"r\":{s}}}"),
        Ok(Err(e)) => println!("{{\"ok\":false,\"err\":{:?}}}", e),
        Err(_) => println!("{{\"ok\":false,\"panic\":true}}"),
    }
}
