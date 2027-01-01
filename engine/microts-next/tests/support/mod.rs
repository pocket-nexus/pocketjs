//! Reader of the differential fixtures. The format is described in
//! `tests/microts/runtime/row.ts`, which writes them.
//!
//! With the environment variable `MICROTS_FUZZ_DIR`, each fixture is followed by the file
//! of the same name in that directory. `tests/microts/runtime/fuzz.ts` writes such files.

use std::fmt::Debug;

#[derive(Clone, Debug)]
pub enum Value {
    Int(i128),
    F64(f64),
    F32(f32),
    Str(String),
    Bool(bool),
    Absent,
    List(Vec<Value>),
}

/// Equality of observations: NaN equals NaN and -0 differs from 0.
impl PartialEq for Value {
    fn eq(&self, other: &Self) -> bool {
        match (self, other) {
            (Value::Int(a), Value::Int(b)) => a == b,
            (Value::F64(a), Value::F64(b)) => {
                a.to_bits() == b.to_bits() || (a.is_nan() && b.is_nan())
            }
            (Value::F32(a), Value::F32(b)) => {
                a.to_bits() == b.to_bits() || (a.is_nan() && b.is_nan())
            }
            (Value::Str(a), Value::Str(b)) => a == b,
            (Value::Bool(a), Value::Bool(b)) => a == b,
            (Value::Absent, Value::Absent) => true,
            (Value::List(a), Value::List(b)) => a == b,
            _ => false,
        }
    }
}

/// Conversion between fixture values and the Rust types of the operations.
pub trait Item: Sized {
    /// `None` when the value has another type.
    fn read(value: &Value) -> Option<Self>;
    fn value(self) -> Value;
}

macro_rules! integer {
    ($($ty:ty)*) => { $(
        impl Item for $ty {
            fn read(value: &Value) -> Option<Self> {
                match value { Value::Int(value) => (*value).try_into().ok(), _ => None }
            }
            fn value(self) -> Value { Value::Int(self as i128) }
        }
    )* };
}
integer!(i8 i16 i32 i64 u8 u16 u32 u64 usize);

macro_rules! scalar {
    ($($ty:ty: $variant:ident;)*) => { $(
        impl Item for $ty {
            fn read(value: &Value) -> Option<Self> {
                match value { Value::$variant(value) => Some(value.clone()), _ => None }
            }
            fn value(self) -> Value { Value::$variant(self) }
        }
    )* };
}
scalar! { f64: F64; f32: F32; bool: Bool; String: Str; }

impl Item for () {
    fn read(value: &Value) -> Option<Self> {
        matches!(value, Value::Absent).then_some(())
    }
    fn value(self) -> Value {
        Value::Absent
    }
}
impl<T: Item> Item for Option<T> {
    fn read(value: &Value) -> Option<Self> {
        match value {
            Value::Absent => Some(None),
            _ => T::read(value).map(Some),
        }
    }
    fn value(self) -> Value {
        self.map_or(Value::Absent, T::value)
    }
}
impl<T: Item> Item for Vec<T> {
    fn read(value: &Value) -> Option<Self> {
        match value {
            Value::List(items) => items.iter().map(T::read).collect(),
            _ => None,
        }
    }
    fn value(self) -> Value {
        Value::List(self.into_iter().map(T::value).collect())
    }
}

pub struct Row {
    pub op: String,
    values: Vec<Value>,
}

impl Row {
    /// Argument `index` as a `T`.
    #[track_caller]
    pub fn arg<T: Item>(&self, index: usize) -> T {
        self.try_arg(index)
            .unwrap_or_else(|| panic!("{}: argument {index} is {:?}", self.op, self.values[index]))
    }
    pub fn try_arg<T: Item>(&self, index: usize) -> Option<T> {
        T::read(&self.values[index])
    }
    pub fn expected(&self) -> &Value {
        self.values.last().expect("a row has a result")
    }
}

/// The name and the rows of a committed fixture.
pub type Fixture = (&'static str, &'static str);

#[macro_export]
macro_rules! fixture {
    ($name:literal) => {
        ($name, include_str!(concat!("fixtures/", $name)))
    };
}

/// Evaluates every row with `run` and reports all rows that differ.
pub fn check(fixture: Fixture, run: impl Fn(&Row) -> Value) {
    check_with(fixture, run, |row, actual| actual == row.expected());
}

pub fn check_with(
    (name, rows): Fixture,
    run: impl Fn(&Row) -> Value,
    same: impl Fn(&Row, &Value) -> bool,
) {
    let random = std::env::var_os("MICROTS_FUZZ_DIR").map(|directory| {
        let path = std::path::Path::new(&directory).join(name);
        std::fs::read_to_string(&path).unwrap_or_else(|error| panic!("{}: {error}", path.display()))
    });
    let mut failures = Vec::new();
    let mut count = 0;
    for line in rows.lines().chain(random.as_deref().unwrap_or("").lines()) {
        let row = parse_row(line);
        let actual = run(&row);
        count += 1;
        if !same(&row, &actual) {
            failures.push(format!("{line}\n    actual {actual:?}"));
        }
    }
    assert!(count > 0, "the fixture is empty");
    let shown = failures
        .iter()
        .take(40)
        .cloned()
        .collect::<Vec<_>>()
        .join("\n");
    assert!(
        failures.is_empty(),
        "{} of {count} rows differ:\n{shown}",
        failures.len()
    );
}

fn parse_row(line: &str) -> Row {
    let mut fields = line.split('\t');
    let op = fields.next().expect("a line has an operation").to_owned();
    Row {
        op,
        values: fields.map(parse_value).collect(),
    }
}

fn parse_value(text: &str) -> Value {
    let (value, rest) = parse_prefix(text);
    assert!(rest.is_empty(), "trailing text in {text}");
    value
}

/// Parses one value and returns the text after it.
fn parse_prefix(text: &str) -> (Value, &str) {
    if let Some(mut rest) = text.strip_prefix('[') {
        let mut items = Vec::new();
        while !rest.starts_with(']') {
            let (item, after) = parse_prefix(rest);
            items.push(item);
            rest = after.strip_prefix('|').unwrap_or(after);
        }
        return (Value::List(items), &rest[1..]);
    }
    let end = text.find(['|', ']']).unwrap_or(text.len());
    let (token, rest) = text.split_at(end);
    let (tag, body) = token.split_at(1);
    let value = match tag {
        "i" => Value::Int(number(body)),
        "d" => Value::F64(number(body)),
        // The text is that of the double equal to the f32.
        "f" => Value::F32(number::<f64>(body) as f32),
        "b" => Value::Bool(number(body)),
        "s" => Value::Str(unescape(body)),
        "u" => Value::Absent,
        _ => panic!("unknown tag in {token}"),
    };
    (value, rest)
}

fn number<T: std::str::FromStr<Err: Debug>>(text: &str) -> T {
    text.parse()
        .unwrap_or_else(|error| panic!("{text}: {error:?}"))
}

fn unescape(text: &str) -> String {
    let mut parts = text.split("\\u{");
    let mut out = parts.next().unwrap_or("").to_owned();
    for part in parts {
        let (code, rest) = part.split_once('}').expect("an escape is closed");
        let code = u32::from_str_radix(code, 16).expect("an escape is hexadecimal");
        out.push(char::from_u32(code).expect("an escape is a scalar value"));
        out.push_str(rest);
    }
    out
}
