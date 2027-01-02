//! The writer.

use alloc::{borrow::Cow, string::String};

use super::Error;
use crate::num::{Float, Int};
use crate::text::{self, JsDisplay};

/// Lays out a value as `JSON.stringify` prints it.
///
/// The caller opens and closes arrays and objects, calls [`item`](Writer::item) before each
/// element and [`member`](Writer::member) or [`name`](Writer::name) before each value of an
/// object, and writes each value. The commas, the line breaks of an indented text and the form
/// of an empty array or object follow from these calls. Members that `JSON.stringify` omits
/// are not written at all.
///
/// ```
/// use microts::json::Writer;
/// let mut out = Writer::new(String::new(), "  ");
/// out.object();
/// out.member(r#""xs":"#);
/// out.array();
/// out.item();
/// out.number(1.5);
/// out.end_array();
/// out.end_object();
/// assert_eq!(out.finish(), "{\n  \"xs\": [\n    1.5\n  ]\n}");
/// ```
#[derive(Debug)]
pub struct Writer<'a> {
    out: String,
    /// The text of one level of indentation; empty for a text on one line.
    indent: &'a str,
    /// The arrays and objects that are open.
    depth: u32,
    /// The one opened last has no item yet.
    first: bool,
}

impl<'a> Writer<'a> {
    /// A writer that appends to `out`. `indent` is the text of one level: empty for none, or the
    /// result of [`indent_count`] or [`indent_text`].
    pub fn new(out: String, indent: &'a str) -> Self {
        Writer {
            out,
            indent,
            depth: 0,
            first: true,
        }
    }

    /// The text written.
    pub fn finish(self) -> String {
        self.out
    }

    /// An error when `limit` arrays and objects are open. An encoder whose depth comes from data
    /// calls this before it opens one more.
    pub fn nested(&self, limit: u32) -> Result<(), Error> {
        if self.depth < limit {
            Ok(())
        } else {
            Err(Error::Depth)
        }
    }

    /// Opens an array.
    pub fn array(&mut self) {
        self.open('[');
    }

    /// Closes an array.
    pub fn end_array(&mut self) {
        self.close(']');
    }

    /// Opens an object.
    pub fn object(&mut self) {
        self.open('{');
    }

    /// Closes an object.
    pub fn end_object(&mut self) {
        self.close('}');
    }

    /// Before each element of an array.
    #[inline(never)]
    pub fn item(&mut self) {
        if !self.first {
            self.out.push(',');
        }
        self.first = false;
        self.line();
    }

    /// Before each value of an object whose name the compiler knows: `name` is the text that
    /// [`quote`] gives, and a colon.
    #[inline(never)]
    pub fn member(&mut self, name: &str) {
        self.item();
        put(&mut self.out, name);
        if !self.indent.is_empty() {
            self.out.push(' ');
        }
    }

    /// Before each value of an object whose name is a value of the program.
    pub fn name(&mut self, name: &str) {
        self.item();
        quote_into(&mut self.out, name);
        self.out
            .push_str(if self.indent.is_empty() { ":" } else { ": " });
    }

    /// Writes `null`: also the form of an absent element and of a function in an array.
    pub fn null(&mut self) {
        self.raw("null");
    }

    /// Writes a boolean.
    pub fn boolean(&mut self, value: bool) {
        self.raw(if value { "true" } else { "false" });
    }

    /// Writes a number as the text of its double: an `f32` has the digits of the double, -0 is
    /// `0`, and NaN and the infinities are `null`.
    pub fn number<T: Float>(&mut self, value: T) {
        self.double(value.to_f64());
    }

    /// Writes an integer.
    pub fn whole<T: Int + JsDisplay>(&mut self, value: T) {
        value.fmt_js(&mut self.out);
    }

    /// Writes a string.
    pub fn text(&mut self, value: &str) {
        quote_into(&mut self.out, value);
    }

    /// Writes a text that is JSON, such as the name of a variant that the compiler has quoted.
    pub fn raw(&mut self, json: &str) {
        put(&mut self.out, json);
    }

    #[inline(never)]
    fn double(&mut self, value: f64) {
        // A conversion saturates and gives 0 for NaN, so the test holds for the whole numbers of
        // the range and for -0. Their digits need a tenth of the work of the shortest digits.
        let whole = value as i32;
        if f64::from(whole) == value {
            self.whole(whole);
        } else if value.is_finite() {
            value.fmt_js(&mut self.out);
        } else {
            self.null();
        }
    }

    #[inline(never)]
    fn open(&mut self, bracket: char) {
        self.out.push(bracket);
        self.depth += 1;
        self.first = true;
    }

    #[inline(never)]
    fn close(&mut self, bracket: char) {
        self.depth = self.depth.saturating_sub(1);
        // An array or object without an item has no line break inside.
        if !self.first {
            self.line();
        }
        self.first = false;
        self.out.push(bracket);
    }

    /// Starts a line of an indented text.
    fn line(&mut self) {
        if !self.indent.is_empty() {
            self.out.push('\n');
            for _ in 0..self.depth {
                put(&mut self.out, self.indent);
            }
        }
    }
}

/// The indentation for a number argument: that many spaces, 0 to 10. A caller with a double
/// truncates it with [`trunc_to_int`](crate::num::trunc_to_int).
pub fn indent_count(count: i32) -> &'static str {
    const SPACES: &str = "          ";
    SPACES.get(..count.clamp(0, 10) as usize).unwrap_or("")
}

/// The indentation for a text argument: its first ten code units. Half of a surrogate pair at
/// the cut is U+FFFD.
pub fn indent_text(text: &str) -> Cow<'_, str> {
    if text::length(text) <= 10 {
        Cow::Borrowed(text)
    } else {
        Cow::Owned(text::slice(text, 0, 10))
    }
}

/// `JSON.stringify(text)` of a string.
pub fn quote(text: &str) -> String {
    let mut out = String::with_capacity(text.len() + 2);
    quote_into(&mut out, text);
    out
}

/// Appends `JSON.stringify(text)` of a string: in quotes, with an escape for a quote, a
/// backslash and each character below U+0020.
#[inline(never)]
pub fn quote_into(out: &mut String, text: &str) {
    put(out, "\"");
    let mut rest = text;
    while let Some(at) = rest
        .bytes()
        .position(|b| matches!(b, b'"' | b'\\' | 0..=0x1f))
    {
        put(out, rest.get(..at).unwrap_or(""));
        let byte = rest.as_bytes().get(at).copied().unwrap_or(0);
        let escape = match byte {
            b'"' => "\\\"",
            b'\\' => "\\\\",
            0x08 => "\\b",
            b'\t' => "\\t",
            b'\n' => "\\n",
            0x0c => "\\f",
            b'\r' => "\\r",
            _ => {
                put(out, if byte < 0x10 { "\\u000" } else { "\\u001" });
                let digit = usize::from(byte & 15);
                "0123456789abcdef".get(digit..digit + 1).unwrap_or("")
            }
        };
        put(out, escape);
        rest = rest.get(at + 1..).unwrap_or("");
    }
    put(out, rest);
    put(out, "\"");
}

/// The one copy of the growth of the text that the writer calls.
#[inline(never)]
fn put(out: &mut String, text: &str) {
    out.push_str(text);
}
