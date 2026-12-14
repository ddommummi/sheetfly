//! XLSX 편집용 수식 계산기(4-4, D-067). GridCraft(고정 커밋)를 감싼다.
//!
//! 흐름: 편집을 켤 때 원본 바이트로 `Book::new` → 계산 그래프만 만들고 **다시 계산하지 않는다**(열 때 계산 금지, D-048).
//! 칸을 고치면 `put`을 칸마다 부르고 `commit`이 그 칸에 걸린 수식만 다시 계산해 값이 바뀐 칸을 돌려준다.
//! 돌려주는 형식(JSON 배열): `[[시트, 행, 열, 종류, 값], ...]`, 행·열은 0부터, 종류 n(수)·s(글)·b(참/거짓)·e(오류)·z(빈 칸).
//! 저장은 웹 쪽이 원본 XML에 값을 옮겨 쓴다. 여기 있는 GridCraft의 쓰기 코드는 쓰지 않는다(피벗·그림 일부를 잃어서).

mod future;

use std::collections::HashMap;
use std::fmt::Write as _;
use std::sync::Arc;

use gridcraft_calc::{Calc, Key};
use gridcraft_core::{CellError, CellRef, Value};
use gridcraft_formula::Expr;
use gridcraft_model::{Cell, Formula, Workbook};
use wasm_bindgen::prelude::*;

/// 계산기 하나 = 통합 문서 하나.
#[wasm_bindgen]
pub struct Book {
    wb: Workbook,
    calc: Calc,
    /// 수식 칸(과 넘친 배열 칸)의 마지막으로 알려 준 값. 고친 뒤 이것과 비교해 바뀐 칸만 낸다.
    seen: HashMap<Key, Value>,
    pending: Vec<Key>,
}

#[wasm_bindgen]
impl Book {
    /// 원본 XLSX 바이트로 연다. 암호·손상 등으로 읽지 못하면 오류 글.
    #[wasm_bindgen(constructor)]
    pub fn new(bytes: &[u8]) -> Result<Book, JsError> {
        let (wb, _report) = gridcraft_xlsx::read_xlsx(bytes).map_err(|e| JsError::new(&e.to_string()))?;
        let mut calc = Calc::new();
        calc.rebuild(&wb);
        let mut b = Book { wb, calc, seen: HashMap::new(), pending: Vec::new() };
        b.snapshot();
        Ok(b)
    }

    /// 시트 이름들(줄바꿈으로 이음). 웹 모델의 시트 순서와 맞는지 확인하는 데 쓴다.
    pub fn sheet_names(&self) -> String {
        self.wb.sheets.iter().map(|s| s.name.as_str()).collect::<Vec<_>>().join("\n")
    }

    /// 칸 하나의 내용을 바꾼다(계산은 `commit`에서). kind: 0 빈 칸, 1 수(text를 수로), 2 글, 3 참/거짓("1"/"0"), 4 수식(= 없이도 됨), 5 오류(#N/A 등).
    /// 서식은 건드리지 않는다(계산에 쓰지 않는다).
    pub fn put(&mut self, sheet: u32, row: u32, col: u32, kind: u8, text: &str) -> Result<(), JsError> {
        let si = sheet as usize;
        let at = CellRef { row, col };
        let value = match kind {
            0 => None,
            1 => Some(Value::number(text.trim().parse::<f64>().map_err(|_| JsError::new("number"))?)),
            2 => Some(Value::text(text)),
            3 => Some(Value::Bool(text == "1" || text.eq_ignore_ascii_case("true"))),
            4 => None,
            5 => Some(Value::Error(CellError::parse(text).unwrap_or(CellError::NA))),
            _ => return Err(JsError::new("kind")),
        };
        let sh = self.wb.sheet_mut(si).ok_or_else(|| JsError::new("sheet"))?;
        let style = sh.style_id(at);
        match (kind, value) {
            (4, _) => sh.set_cell(at, Cell { value: Value::Empty, formula: Some(Arc::new(Formula::new(text))), style, py: None }),
            (_, Some(v)) => sh.set_cell(at, Cell { value: v, formula: None, style, py: None }),
            _ => {
                if let Some(c) = sh.cells.get(at) {
                    let mut c = c.clone();
                    c.clear_content();
                    if c.is_blank() { sh.remove_cell(at); } else { sh.set_cell(at, c); }
                }
            }
        }
        self.pending.push((si, at));
        Ok(())
    }

    /// `put`으로 바꾼 칸에 걸린 수식을 다시 계산하고, 값이 바뀐 칸을 JSON으로 돌려준다(고친 수식 칸 자신 포함).
    pub fn commit(&mut self) -> String {
        let changed = std::mem::take(&mut self.pending);
        if !changed.is_empty() {
            self.calc.cells_changed(&mut self.wb, &changed);
        }
        self.diff(&changed)
    }

    /// 통합 문서 전체를 다시 계산한다(사용자가 "모두 다시 계산"을 누를 때만). 바뀐 칸을 돌려준다.
    pub fn recalc_all(&mut self) -> String {
        self.calc.recalc_all(&mut self.wb);
        self.diff(&[])
    }

    /// 지금 계산이 정한 칸 값(웹 쪽 확인용). 형식은 commit의 한 항목과 같다.
    pub fn value(&self, sheet: u32, row: u32, col: u32) -> String {
        let at = CellRef { row, col };
        let v = self.wb.sheet(sheet as usize).map(|s| s.value(at)).unwrap_or(Value::Empty);
        let mut out = String::new();
        push_entry(&mut out, sheet as usize, at, &v);
        out
    }

    /// 칸의 수식(앞에 `=` 없음, 모델 철자). 공유 수식의 자식 칸도 풀어 둔 글을 준다. 수식이 아니면 빈 글.
    pub fn formula(&self, sheet: u32, row: u32, col: u32) -> String {
        self.wb.sheet(sheet as usize).and_then(|s| s.cell(CellRef { row, col })).and_then(|c| c.formula.as_ref()).map(|f| f.text.clone()).unwrap_or_default()
    }

    /// 칸의 수식을 파일 철자로(공유 수식을 풀어 쓸 때). 수식이 아니면 빈 글.
    pub fn file_formula_at(&self, sheet: u32, row: u32, col: u32) -> String {
        let t = self.formula(sheet, row, col);
        if t.is_empty() { t } else { file_formula(&t) }
    }

    /// 사용자가 친 수식을 파일에 쓰는 철자로 바꾼다(`XLOOKUP` → `_xlfn.XLOOKUP`, 앞의 `=` 없음). 해석하지 못하면 그대로.
    pub fn file_formula(text: &str) -> String {
        file_formula(text)
    }

    /// 수식이 해석되는지(해석되지 않는 수식은 엑셀이 받지 않으므로 저장하지 않게 막는다).
    pub fn parses(text: &str) -> bool {
        gridcraft_formula::parse(text.strip_prefix('=').unwrap_or(text)).is_ok()
    }
}

impl Book {
    fn formula_keys(&self) -> Vec<(Key, Value)> {
        let mut out = Vec::new();
        for (si, sh) in self.wb.sheets.iter().enumerate() {
            for (c, cell) in sh.cells.iter() {
                if cell.formula.is_some() {
                    out.push(((si, c), cell.value.clone()));
                }
            }
            for (c, v) in sh.spill.iter() {
                out.push(((si, *c), v.clone()));
            }
        }
        out
    }

    fn snapshot(&mut self) {
        self.seen = self.formula_keys().into_iter().collect();
    }

    fn diff(&mut self, edited: &[Key]) -> String {
        let now: HashMap<Key, Value> = self.formula_keys().into_iter().collect();
        let mut keys: Vec<Key> = Vec::new();
        for (k, v) in &now {
            if self.seen.get(k) != Some(v) {
                keys.push(*k);
            }
        }
        // 수식이던 칸이 값으로 바뀌었거나, 넘친 배열이 걷힌 칸
        for k in self.seen.keys() {
            if !now.contains_key(k) {
                keys.push(*k);
            }
        }
        for k in edited {
            if now.contains_key(k) {
                keys.push(*k);
            }
        }
        keys.sort_by_key(|(s, c)| (*s, c.row, c.col));
        keys.dedup();
        let mut out = String::from("[");
        for (i, (s, c)) in keys.iter().enumerate() {
            if i > 0 {
                out.push(',');
            }
            let v = self.wb.sheet(*s).map(|sh| sh.value(*c)).unwrap_or(Value::Empty);
            push_entry(&mut out, *s, *c, &v);
        }
        out.push(']');
        self.seen = now;
        out
    }
}

fn push_entry(out: &mut String, s: usize, c: CellRef, v: &Value) {
    let _ = write!(out, "[{},{},{},", s, c.row, c.col);
    match v {
        Value::Number(n) if n.is_finite() => {
            let _ = write!(out, "\"n\",{}", n);
        }
        Value::Number(_) => out.push_str("\"e\",\"#NUM!\""),
        Value::Text(t) => {
            out.push_str("\"s\",");
            json_str(out, t);
        }
        Value::Bool(b) => {
            let _ = write!(out, "\"b\",{}", b);
        }
        Value::Error(e) => {
            out.push_str("\"e\",");
            json_str(out, e.as_str());
        }
        // 넘치지 못한 배열(정상이라면 spill 칸으로 나뉘어 있다)은 왼쪽 위 값만.
        Value::Array(a) => match a.data.first() {
            Some(first) if !matches!(first, Value::Array(_)) => {
                out.truncate(out.rfind('[').unwrap_or(0));
                push_entry(out, s, c, first);
                return;
            }
            _ => out.push_str("\"e\",\"#VALUE!\""),
        },
        Value::Empty => out.push_str("\"z\",null"),
    }
    out.push(']');
}

fn json_str(out: &mut String, s: &str) {
    out.push('"');
    for ch in s.chars() {
        match ch {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c if (c as u32) < 0x20 => {
                let _ = write!(out, "\\u{:04x}", c as u32);
            }
            c => out.push(c),
        }
    }
    out.push('"');
}

/// 파일 철자: 새 함수에 `_xlfn.`(`FILTER`·`SORT`는 `_xlfn._xlws.`)를 붙인다. LET·LAMBDA 매개변수(`_xlpm.`)와 표 참조의 파일 철자는
/// 아직 다루지 않으므로, 그런 수식은 웹 쪽이 저장 전에 막는다(`needs_unsupported_spelling`).
pub fn file_formula(text: &str) -> String {
    let body = text.strip_prefix('=').unwrap_or(text);
    let Ok(e) = gridcraft_formula::parse(body) else { return body.to_string() };
    let e = e.map(&mut |x| match x {
        Expr::Call(name, args) => match file_function_name(&name) {
            Some(n) => Expr::Call(n, args),
            None => Expr::Call(name, args),
        },
        other => other,
    });
    gridcraft_formula::print(&e)
}

/// LET·LAMBDA·표 참조·`#` 넘침·`@` 연산자가 있는 수식인지. 이것들은 파일 철자가 달라 저장하지 않는다(4-4 범위 밖).
#[wasm_bindgen]
pub fn needs_unsupported_spelling(text: &str) -> bool {
    let body = text.strip_prefix('=').unwrap_or(text);
    let Ok(e) = gridcraft_formula::parse(body) else { return false };
    let mut found = false;
    e.walk(&mut |x| {
        found |= match x {
            Expr::Call(name, _) => name == "LET" || name == "LAMBDA",
            Expr::Struct(_) | Expr::Invoke(..) => true,
            Expr::Unary(op, _) => !matches!(op, gridcraft_formula::UnOp::Neg | gridcraft_formula::UnOp::Plus | gridcraft_formula::UnOp::Percent),
            _ => false,
        }
    });
    found
}

fn file_function_name(name: &str) -> Option<String> {
    let u = name.to_ascii_uppercase();
    for f in future::FUTURE_FUNCTIONS {
        if let Some(ws) = f.strip_prefix("_xlws.") {
            if ws == u {
                return Some(format!("_xlfn._xlws.{u}"));
            }
        } else if *f == u {
            return Some(format!("_xlfn.{u}"));
        }
    }
    None
}
