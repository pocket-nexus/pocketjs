//! Reader of the lines that `tests/microts/runtime/txt-row.ts` describes.

/// An operand, or a result of the guest.
#[derive(Clone, Debug)]
pub enum Value {
    Text(Vec<u16>),
    /// The length and the hash of a long text.
    Long(usize, u32),
    Register(usize),
    Int(i32),
    Float(f64),
    Bool(bool),
    Absent,
    List(Vec<Value>),
}

/// Equality of observations: a number has no type, NaN equals NaN, and -0 differs from 0.
impl PartialEq for Value {
    fn eq(&self, other: &Self) -> bool {
        match (self, other) {
            (Value::Text(a), Value::Text(b)) => a == b,
            (Value::Text(text), Value::Long(len, hash))
            | (Value::Long(len, hash), Value::Text(text)) => {
                text.len() == *len && hash_of(text) == *hash
            }
            (Value::Int(_) | Value::Float(_), Value::Int(_) | Value::Float(_)) => {
                let (a, b) = (self.number(), other.number());
                a.to_bits() == b.to_bits() || (a.is_nan() && b.is_nan())
            }
            (Value::Bool(a), Value::Bool(b)) => a == b,
            (Value::Absent, Value::Absent) => true,
            (Value::List(a), Value::List(b)) => a == b,
            _ => false,
        }
    }
}

impl Value {
    pub fn number(&self) -> f64 {
        match self {
            Value::Int(value) => f64::from(*value),
            Value::Float(value) => *value,
            _ => panic!("not a number: {self:?}"),
        }
    }

    pub fn parse(text: &str) -> Value {
        let (value, rest) = prefix(text);
        assert!(rest.is_empty(), "text after the value in {text}");
        value
    }
}

/// FNV-1a over the bytes of the units.
fn hash_of(units: &[u16]) -> u32 {
    let bytes = units.iter().flat_map(|unit| unit.to_le_bytes());
    bytes.fold(0x811c_9dc5, |state, byte| {
        (state ^ u32::from(byte)).wrapping_mul(0x0100_0193)
    })
}

/// One value and the text after it.
fn prefix(text: &str) -> (Value, &str) {
    if let Some(mut rest) = text.strip_prefix('[') {
        let mut items = Vec::new();
        while !rest.starts_with(']') {
            let (item, after) = prefix(rest);
            items.push(item);
            rest = after.strip_prefix('|').unwrap_or(after);
        }
        return (Value::List(items), &rest[1..]);
    }
    let end = text.find(['|', ']']).unwrap_or(text.len());
    let (token, rest) = text.split_at(end);
    let (tag, body) = token.split_at(1);
    let value = match tag {
        "s" => Value::Text(units(body)),
        "#" => {
            let (len, hash) = body.split_once(':').expect("a length and a hash");
            Value::Long(
                len.parse().expect("a length"),
                hash.parse().expect("a hash"),
            )
        }
        "@" => Value::Register(body.parse().expect("a register")),
        "i" => Value::Int(body.parse().expect("an integer")),
        "d" => Value::Float(body.parse().expect("a double")),
        "b" => Value::Bool(body.parse().expect("a boolean")),
        "u" => Value::Absent,
        _ => panic!("unknown tag in {token}"),
    };
    (value, rest)
}

fn units(text: &str) -> Vec<u16> {
    let mut parts = text.split('%');
    let mut out: Vec<u16> = parts.next().unwrap_or("").encode_utf16().collect();
    for part in parts {
        let (code, plain) = part.split_at(4);
        out.push(u16::from_str_radix(code, 16).expect("four digits"));
        out.extend(plain.encode_utf16());
    }
    out
}
