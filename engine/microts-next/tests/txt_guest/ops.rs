//! The operations of the lines on the types of the crate.

use microts::txt::{self, Position, Str, Text};

use crate::row::Value;

/// The units of a text in an order that no operation under test produces.
pub fn units_of(text: Str) -> Vec<u16> {
    (0..text.len()).filter_map(|at| text.get(at)).collect()
}

fn lent(text: Str) -> Value {
    Value::Text(units_of(text))
}
fn optional<T>(value: Option<T>, wrap: impl Fn(T) -> Value) -> Value {
    value.map_or(Value::Absent, wrap)
}
fn list<'a>(items: impl IntoIterator<Item = Str<'a>>) -> Value {
    Value::List(items.into_iter().map(lent).collect())
}

/// The result of an operation that makes a text: the text in the storage that the operation
/// gives it.
pub enum Outcome {
    Text(Text),
    Value(Value),
}
impl Outcome {
    pub fn value(&self) -> Value {
        match self {
            Outcome::Text(text) => lent(text.lend()),
            Outcome::Value(value) => value.clone(),
        }
    }
}

/// An operation with an index that is a `number` or an `i32`.
fn at_index<P: Position>(op: &str, text: Str, index: P) -> Value {
    match op {
        "at" => optional(txt::at(text, index), lent),
        "charAt" => lent(txt::char_at(text, index)),
        "charCodeAt" => optional(txt::char_code_at(text, index), Value::Int),
        "codePointAt" => optional(txt::code_point_at(text, index), Value::Int),
        "index" => optional(txt::index(text, index), lent),
        _ => panic!("unknown operation {op}"),
    }
}

/// The result of an operation that converts a `number` by its own rule. A whole number in range
/// gives the same as an `i32` and as a double.
macro_rules! by_number {
    ($value:expr, |$n:ident| $call:expr) => {
        match $value {
            Value::Int(value) => {
                let result = {
                    let $n = *value;
                    $call
                };
                let $n = f64::from(*value);
                assert_eq!(result, $call, "the same number as a double");
                result
            }
            value => {
                let $n = value.number();
                $call
            }
        }
    };
}

/// Runs an operation. `append` writes its first operand.
pub fn run(op: &str, target: &mut Text, others: &[Str], numbers: &[Value]) -> Outcome {
    let int = |at: usize| match &numbers[at] {
        Value::Int(value) => *value,
        other => other.number() as i32,
    };
    let other = |at: usize| others[at];
    if op == "append" {
        match &numbers[0] {
            Value::Int(value) => txt::append(target, (&other(0), value)),
            value => txt::append(target, (&other(0), &value.number())),
        }
        return Outcome::Text(target.clone());
    }
    let a = target.lend();
    Outcome::Value(match op {
        "length" => Value::Int(txt::length(a)),
        "at" | "charAt" | "charCodeAt" | "codePointAt" | "index" => match &numbers[0] {
            Value::Int(index) => {
                let value = at_index(op, a, *index);
                assert_eq!(
                    value,
                    at_index(op, a, f64::from(*index)),
                    "{op} of a double"
                );
                if op == "charCodeAt" {
                    let unit = txt::unit(a, *index);
                    assert_eq!(optional((unit != -1).then_some(unit), Value::Int), value);
                }
                value
            }
            index => at_index(op, a, index.number()),
        },
        "slice" => lent(txt::slice(a, int(0), int(1))),
        "substring" => lent(txt::substring(a, int(0), int(1))),
        "trim" => lent(txt::trim(a)),
        "trimStart" => lent(txt::trim_start(a)),
        "trimEnd" => lent(txt::trim_end(a)),
        "chars" => {
            let kept = txt::chars_kept(a);
            assert!(kept.iter().map(Text::lend).eq(txt::chars(a)));
            list(txt::chars(a))
        }
        "codePoints" => {
            let points = txt::code_points(a);
            Value::List(points.into_iter().map(Value::Int).collect())
        }
        "codePointCount" => Value::Int(txt::code_point_count(a)),
        "utf8" => {
            let mut scratch = String::from("before");
            Value::Text(txt::utf8(a, &mut scratch).encode_utf16().collect())
        }
        // An empty part does not keep apart the halves on its two sides.
        "line" => {
            let (b, mut scratch) = (other(0), String::from("before"));
            let line = match &numbers[0] {
                Value::Int(value) => txt::line(&mut scratch, (&a, "", &b, value, &b)),
                value => txt::line(&mut scratch, (&a, "", &b, &value.number(), &b)),
            };
            Value::Text(line.encode_utf16().collect())
        }
        "parseInt" => Value::Float(txt::parse_int(a, int(0))),
        "parseFloat" => Value::Float(txt::parse_float(a)),
        "number" => Value::Float(txt::number_from_text(a)),
        "indexOf" => Value::Int(txt::index_of(a, other(0), int(0))),
        "lastIndexOf" => Value::Int(by_number!(&numbers[0], |at| {
            txt::last_index_of(a, other(0), at)
        })),
        "includes" => Value::Bool(txt::includes(a, other(0), int(0))),
        "startsWith" => Value::Bool(txt::starts_with(a, other(0), int(0))),
        "endsWith" => Value::Bool(txt::ends_with(a, other(0), int(0))),
        "order" => {
            let order = txt::compare(a, other(0));
            assert_eq!(txt::eq(a, other(0)), order.is_eq());
            Value::Int(order as i32)
        }
        "split" => {
            let lent = txt::split_lent(a, other(0));
            assert!(txt::split(a, other(0)).eq(lent.iter().copied()));
            let kept = txt::split_kept(a, other(0));
            assert!(kept.iter().map(Text::lend).eq(lent.iter().copied()));
            list(lent)
        }
        _ => return Outcome::Text(text(op, a, others, numbers, &int)),
    })
}

/// The operations that make a text.
fn text(op: &str, a: Str, others: &[Str], numbers: &[Value], int: &dyn Fn(usize) -> i32) -> Text {
    let other = |at: usize| others[at];
    match op {
        "toUpperCase" => txt::to_upper_case(a),
        "toLowerCase" => txt::to_lower_case(a),
        "repeat" => by_number!(&numbers[0], |count| txt::repeat(a, count)),
        "grow" => {
            let mut out = Text::EMPTY;
            for turn in 0..int(0) {
                txt::append(&mut out, (&turn, &a));
            }
            out
        }
        "padStart" => by_number!(&numbers[0], |to| txt::pad_start(a, to, other(0))),
        "padEnd" => by_number!(&numbers[0], |to| txt::pad_end(a, to, other(0))),
        "format" => match &numbers[0] {
            Value::Int(value) => txt::format((&a, value, &other(0))),
            value => txt::format((&a, &value.number(), &other(0))),
        },
        "concat" => {
            let mut pushed = a.to_text();
            pushed.push(other(0));
            let out = txt::format((&a, &other(0)));
            assert_eq!(pushed, out);
            out
        }
        "replace" => txt::replace(a, other(0), other(1)),
        "replaceAll" => txt::replace_all(a, other(0), other(1)),
        "join" => txt::join(&[Some(a), None, Some(other(0)), Some(a)], other(1)),
        "fromCharCode" => txt::from_char_code(int(0)),
        "fromCodePoint" => txt::from_code_point(int(0)),
        "toFixed" => txt::to_fixed(numbers[0].number(), int(1)),
        "toRadix" => txt::from_int_radix(int(0), int(1)),
        "digits" => match &numbers[0] {
            Value::Int(value) => {
                let text = txt::format((value,));
                assert_eq!(text, txt::format((&f64::from(*value),)));
                assert_eq!(text, txt::format((&i64::from(*value),)));
                text
            }
            value => txt::format((&value.number(),)),
        },
        _ => panic!("unknown operation {op}"),
    }
}
