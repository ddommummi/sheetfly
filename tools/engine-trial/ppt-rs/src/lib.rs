// WASM 크기 재기용: 바이트로 열고, 글 하나 고치고, 바이트로 저장하는 경로만 묶는다.
use ppt_rs::oxml::PresentationEditor;
#[no_mangle]
pub extern "C" fn probe_edit(ptr: *const u8, len: usize, out_len: *mut usize) -> *mut u8 {
    let bytes = unsafe { std::slice::from_raw_parts(ptr, len) };
    let pkg = match ppt_rs::opc::Package::open_reader(std::io::Cursor::new(bytes.to_vec())) { Ok(p) => p, Err(_) => return std::ptr::null_mut() };
    let mut ed = PresentationEditor::new();
    *ed.package_mut() = pkg;
    let _ = ed.set_shape_text(0, 0, "x");
    let mut out = std::io::Cursor::new(Vec::new());
    if ed.package().save_writer(&mut out).is_err() { return std::ptr::null_mut(); }
    let mut v = out.into_inner(); unsafe { *out_len = v.len(); } let p = v.as_mut_ptr(); std::mem::forget(v); p
}
