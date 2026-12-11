// 4-3-0 스파이크: hayro로 PDF 각 쪽을 PNG로 그리고 시간을 JSON으로 출력한다.
use hayro::hayro_interpret::InterpreterSettings;
use hayro::hayro_syntax::Pdf;
use hayro::vello_cpu::color::palette::css::WHITE;
use hayro::{render, PixmapSettings, RenderCache, RenderSettings};
use std::time::Instant;

fn main() {
    let a: Vec<String> = std::env::args().collect();
    let (path, out, scale, maxp) = (&a[1], &a[2], a[3].parse::<f32>().unwrap(), a[4].parse::<usize>().unwrap());
    std::panic::set_hook(Box::new(|_| {}));
    let t0 = Instant::now();
    let data = std::fs::read(path).unwrap();
    let r = std::panic::catch_unwind(|| Pdf::new(data));
    let pdf = match r { Ok(Ok(p)) => p, Ok(Err(e)) => { println!("{{\"open\":\"err\",\"msg\":\"{:?}\"}}", e); return; } Err(_) => { println!("{{\"open\":\"panic\"}}"); return; } };
    let open_ms = t0.elapsed().as_secs_f64() * 1e3;
    let pages = pdf.pages();
    let n = pages.len();
    let cache = RenderCache::new();
    let is = InterpreterSettings::default();
    let rs = RenderSettings::default();
    let ps = PixmapSettings { x_scale: scale, y_scale: scale, bg_color: WHITE };
    if a.len() > 5 && a[5] == "svg" {
        let sc = hayro_svg::RenderCache::new();
        let st = hayro_svg::SvgRenderSettings { bg_color: [255, 255, 255, 255] };
        let mut v = vec![];
        for (i, pg) in pages.iter().enumerate().take(maxp) {
            let t = Instant::now();
            let s = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| hayro_svg::convert(pg, &sc, &is, &st)));
            match s { Ok(s) => { v.push(format!("[{:.1},{}]", t.elapsed().as_secs_f64() * 1e3, s.len())); if out != "-" { std::fs::write(format!("{}/{}.svg", out, i), s).unwrap(); } } Err(_) => v.push("[-1,0]".into()) }
        }
        println!("{{\"svg\":[{}]}}", v.join(","));
        return;
    }
    let mut times = vec![];
    let mut fails = 0;
    for (i, pg) in pages.iter().enumerate().take(maxp) {
        let t = Instant::now();
        let r = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| render(pg, &cache, &is, &rs, &ps)));
        match r {
            Ok(px) => { times.push(t.elapsed().as_secs_f64() * 1e3); if out != "-" { std::fs::write(format!("{}/{}.png", out, i), px.into_png().unwrap()).unwrap(); } }
            Err(_) => { fails += 1; times.push(-1.0); }
        }
    }
    println!("{{\"open\":\"ok\",\"pages\":{},\"open_ms\":{:.1},\"fails\":{},\"times\":{:?}}}", n, open_ms, fails, times);
}
