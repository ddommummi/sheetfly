// 크기 측정용: PDF 한 쪽을 RGBA로 그려 돌려준다(글꼴·CMap 내장 없음 = default-features off).
use hayro::hayro_interpret::InterpreterSettings;
use hayro::hayro_syntax::Pdf;
use hayro::vello_cpu::color::palette::css::WHITE;
use hayro::{render, PixmapSettings, RenderCache, RenderSettings};
#[no_mangle] pub extern "C" fn alloc(n: usize) -> *mut u8 { let mut v = Vec::<u8>::with_capacity(n); let p = v.as_mut_ptr(); std::mem::forget(v); p }
#[no_mangle] pub extern "C" fn render_page(p: *mut u8, n: usize, idx: usize, scale: f32, out_len: *mut usize) -> *mut u8 {
    let data = unsafe { Vec::from_raw_parts(p, n, n) };
    let pdf = match Pdf::new(data) { Ok(p) => p, Err(_) => return std::ptr::null_mut() };
    let pages = pdf.pages();
    let Some(pg) = pages.get(idx) else { return std::ptr::null_mut() };
    let px = render(pg, &RenderCache::new(), &InterpreterSettings::default(), &RenderSettings::default(), &PixmapSettings { x_scale: scale, y_scale: scale, bg_color: WHITE });
    let mut v = px.data_as_u8_slice().to_vec(); unsafe { *out_len = v.len() }; let r = v.as_mut_ptr(); std::mem::forget(v); r
}
