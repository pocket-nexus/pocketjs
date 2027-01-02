//! Values as trees: built from a JSON text and from the notation of the fixture, and printed.

use std::iter::Peekable;
use std::str::SplitWhitespace;

use microts::coll::Map;
use microts::json::{Kind, Scan, Writer, quote};

/// A value with the storage a program gives it. A text yields numbers as `F64` only.
#[derive(Clone, Debug)]
pub enum Tree {
    Null,
    Undefined,
    Boolean(bool),
    F64(f64),
    F32(f32),
    Int(i64),
    Text(String),
    Array(Vec<Tree>),
    Object(Map<String, Tree>),
}

impl Tree {
    /// The next value, as the builder of a tree reads it. After an error the tree has any shape.
    pub fn read(scan: &mut Scan) -> Tree {
        match scan.kind() {
            Some(Kind::Null) if scan.null() => Tree::Null,
            Some(Kind::Boolean) => scan.boolean().map_or(Tree::Null, Tree::Boolean),
            Some(Kind::Number) => scan.number().map_or(Tree::Null, Tree::F64),
            Some(Kind::Text) => scan.string().map_or(Tree::Null, Tree::Text),
            Some(Kind::Array) => {
                let mut items = Vec::new();
                if scan.array() {
                    while scan.item() {
                        items.push(Tree::read(scan));
                    }
                }
                Tree::Array(items)
            }
            Some(Kind::Object) => {
                let mut members = Map::new();
                if scan.object() {
                    while let Some(name) = scan.name() {
                        let value = Tree::read(scan);
                        members.set(name.lent().as_ref(), value);
                    }
                }
                Tree::Object(members)
            }
            _ => {
                scan.skip();
                Tree::Null
            }
        }
    }

    /// The value in the notation of the fixture.
    pub fn notation(&self, out: &mut String) {
        match self {
            Tree::Null => out.push('z'),
            Tree::Undefined => out.push('u'),
            Tree::Boolean(value) => out.push(if *value { 't' } else { 'f' }),
            Tree::F64(value) => *out += &format!("d{:016x}", value.to_bits()),
            Tree::F32(value) => *out += &format!("g{:08x}", value.to_bits()),
            Tree::Int(value) => *out += &format!("i{value}"),
            Tree::Text(value) => encode(value, out),
            Tree::Array(items) => {
                *out += "[ ";
                for item in items {
                    item.notation(out);
                    out.push(' ');
                }
                out.push(']');
            }
            Tree::Object(members) => {
                *out += "{ ";
                for at in members.keys.property_order() {
                    encode(&members.keys.items()[at], out);
                    out.push(' ');
                    members.vals[at].notation(out);
                    out.push(' ');
                }
                out.push('}');
            }
        }
    }

    /// Reads the notation of the fixture.
    pub fn parse(notation: &str) -> Tree {
        Self::part(&mut notation.split_whitespace().peekable())
    }

    fn part(parts: &mut Peekable<SplitWhitespace>) -> Tree {
        let part = parts.next().expect("a part");
        let (tag, body) = part.split_at(1);
        let bits = || u64::from_str_radix(body, 16).expect("hexadecimal digits");
        match tag {
            "z" => Tree::Null,
            "u" => Tree::Undefined,
            "t" => Tree::Boolean(true),
            "f" => Tree::Boolean(false),
            "d" => Tree::F64(f64::from_bits(bits())),
            "g" => Tree::F32(f32::from_bits(bits() as u32)),
            "i" => Tree::Int(body.parse().expect("an integer")),
            "s" => Tree::Text(decode(body)),
            "[" => {
                let mut items = Vec::new();
                while parts.next_if_eq(&"]").is_none() {
                    items.push(Self::part(parts));
                }
                Tree::Array(items)
            }
            "{" => {
                let mut members = Map::new();
                while let Some(name) = parts.next_if(|part| *part != "}") {
                    let value = Self::part(parts);
                    members.set(decode(&name[1..]).as_str(), value);
                }
                parts.next();
                Tree::Object(members)
            }
            _ => panic!("unknown part {part}"),
        }
    }

    /// Writes the value as a generated encoder does.
    pub fn write(&self, out: &mut Writer) {
        match self {
            Tree::Null | Tree::Undefined => out.null(),
            Tree::Boolean(value) => out.boolean(*value),
            Tree::F64(value) => out.number(*value),
            Tree::F32(value) => out.number(*value),
            Tree::Int(value) => match i32::try_from(*value) {
                Ok(value) => out.whole(value),
                Err(_) => out.whole(*value),
            },
            Tree::Text(value) => out.text(value),
            Tree::Array(items) => {
                out.array();
                for item in items {
                    out.item();
                    item.write(out);
                }
                out.end_array();
            }
            Tree::Object(members) => {
                out.object();
                for at in members.keys.property_order() {
                    let (name, value) = (&members.keys.items()[at], &members.vals[at]);
                    if matches!(value, Tree::Undefined) {
                        continue;
                    }
                    // A name of the program's text and a name from data are two calls.
                    if at % 2 == 0 {
                        out.member(&format!("{}:", quote(name)));
                    } else {
                        out.name(name);
                    }
                    value.write(out);
                }
                out.end_object();
            }
        }
    }
}

fn encode(text: &str, out: &mut String) {
    out.push('s');
    for character in text.chars() {
        match character {
            '%' => *out += "%25;",
            '!'..='~' => out.push(character),
            _ => *out += &format!("%{:x};", u32::from(character)),
        }
    }
}

/// A text of the fixture.
pub fn decode(text: &str) -> String {
    let mut parts = text.split('%');
    let mut out = parts.next().unwrap_or("").to_owned();
    for part in parts {
        let (code, rest) = part.split_once(';').expect("an escape ends");
        let code = u32::from_str_radix(code, 16).expect("an escape is hexadecimal");
        out.push(char::from_u32(code).expect("an escape is a scalar value"));
        out += rest;
    }
    out
}
