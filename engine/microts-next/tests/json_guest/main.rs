//! `json` and the decimal parser against the guest. Each line of the fixture holds a text or a
//! value and what `JSON.parse` or `JSON.stringify` made of it; `tests/microts/runtime/json.ts`
//! writes the lines and `json-row.ts` describes them.
//!
//! With the environment variable `MICROTS_JSON_FUZZ` the lines of that file follow.

mod tree;

use microts::json::{Error, Scan, Whole, Writer, indent_count, indent_text};
use microts::num;

use tree::{Tree, decode};

fn expect<T: PartialEq + std::fmt::Debug>(what: &str, actual: T, wanted: T) -> Result<(), String> {
    if actual == wanted {
        return Ok(());
    }
    Err(format!("{what}: {actual:?}, and the guest has {wanted:?}"))
}

fn run(line: &str) -> Result<(), String> {
    let fields: Vec<&str> = line.split('\t').collect();
    match fields[..] {
        ["parse", limit, text, outcome] => {
            parse(limit.parse().expect("a limit"), &decode(text), outcome)
        }
        ["number", text, bits] => number(text, double(bits)),
        ["double", bits, text] => {
            let mut out = Writer::new(String::new(), "");
            out.number(double(bits));
            expect("the text of the number", out.finish().as_str(), text)?;
            // JSON prints -0 as 0.
            number(text, double(bits) + 0.0)
        }
        ["stringify", indent, value, text] => stringify(indent, value, &decode(text)),
        _ => panic!("unknown line"),
    }
}

fn double(bits: &str) -> f64 {
    f64::from_bits(u64::from_str_radix(bits, 16).expect("hexadecimal digits"))
}

fn parse(limit: u32, text: &str, outcome: &str) -> Result<(), String> {
    let wanted = match outcome {
        "syntax" => Err(Error::Syntax),
        "depth" => Err(Error::Depth),
        _ => Ok(()),
    };
    let start = Scan::new(text, limit);

    let mut scan = start;
    let tree = Tree::read(&mut scan);
    expect("the tree", scan.finish(), wanted)?;
    if wanted.is_ok() && outcome != "merged" {
        let mut notation = String::new();
        tree.notation(&mut notation);
        expect("the value", notation.as_str(), outcome)?;
    }

    // Whatever a decoder asks for, the text has the same error.
    for (name, ask) in DEMANDS {
        let mut scan = start;
        ask(&mut scan);
        expect(name, scan.finish(), wanted)?;
    }
    if wanted.is_ok() {
        by_key(start, &tree)?;
    }
    Ok(())
}

type Demand = (&'static str, fn(&mut Scan));

const DEMANDS: [Demand; 9] = [
    ("passing over", |scan| scan.skip()),
    ("`null`, else passing over", |scan| {
        if !scan.null() {
            scan.skip();
        }
    }),
    ("a boolean", |scan| {
        scan.boolean();
    }),
    ("a number", |scan| {
        scan.number();
    }),
    ("a whole number", |scan| {
        scan.whole::<i32>();
    }),
    ("a string", |scan| {
        scan.string();
    }),
    ("one of some texts", |scan| {
        scan.one_of(&["a", "b"]);
    }),
    ("an array of numbers", |scan| {
        if scan.array() {
            while scan.item() {
                scan.number();
            }
        }
    }),
    ("an object with known members", |scan| {
        if scan.object() {
            while let Some(at) = scan.key(&["id", "a", "0"]) {
                match at {
                    0 => drop(scan.string()),
                    1 => scan.skip(),
                    _ => {
                        if scan.array() {
                            while scan.item() {
                                scan.boolean();
                            }
                        }
                    }
                }
            }
        }
    }),
];

/// The members that [`Scan::key`] finds are those of the tree, in the order of the text.
fn by_key(mut scan: Scan, tree: &Tree) -> Result<(), String> {
    let (Tree::Object(members), true) = (tree, scan.object()) else {
        return Ok(());
    };
    let names: Vec<&str> = members
        .keys
        .items()
        .iter()
        .step_by(2)
        .map(String::as_str)
        .collect();
    let mut found = vec![None; names.len()];
    while let Some(at) = scan.key(&names) {
        found[at] = Some(Tree::read(&mut scan));
    }
    expect("after the members", scan.finish(), Ok(()))?;
    for (at, value) in found.iter().enumerate() {
        let (mut a, mut b) = (String::new(), String::new());
        value
            .as_ref()
            .ok_or("a member is missing")?
            .notation(&mut a);
        members.vals[at * 2].notation(&mut b);
        expect("a member", a, b)?;
    }
    Ok(())
}

fn number(text: &str, wanted: f64) -> Result<(), String> {
    let mut scan = Scan::new(text, 0);
    let value = scan.number();
    expect("the end", scan.finish(), Ok(()))?;
    expect(
        "the double",
        value.map(f64::to_bits),
        Some(wanted.to_bits()),
    )?;
    expect(
        "`parseFloat`",
        num::parse_float(text).to_bits(),
        wanted.to_bits(),
    )?;
    expect(
        "`Number`",
        num::from_string(text).to_bits(),
        wanted.to_bits(),
    )?;
    let other: f64 = text.parse().expect("a literal of Rust");
    expect("the parser of `core`", other.to_bits(), wanted.to_bits())?;
    whole::<i8>(text, wanted, -128.0, 127.0)?;
    whole::<i16>(text, wanted, -32768.0, 32767.0)?;
    whole::<i32>(text, wanted, -2147483648.0, 2147483647.0)?;
    whole::<i64>(text, wanted, -9007199254740992.0, 9007199254740992.0)?;
    whole::<u8>(text, wanted, 0.0, 255.0)?;
    whole::<u16>(text, wanted, 0.0, 65535.0)?;
    whole::<u32>(text, wanted, 0.0, 4294967295.0)?;
    whole::<u64>(text, wanted, 0.0, 9007199254740992.0)?;
    whole::<usize>(text, wanted, 0.0, 4294967295.0)
}

/// A declared integer takes the values that the double of the guest has when it is whole and in
/// the range.
fn whole<T: Whole + TryInto<i64>>(
    text: &str,
    double: f64,
    low: f64,
    high: f64,
) -> Result<(), String> {
    let mut scan = Scan::new(text, 0);
    let value = scan.whole::<T>().and_then(|value| value.try_into().ok());
    expect("the end of a whole number", scan.finish(), Ok(()))?;
    let fits = double.trunc() == double && low <= double && double <= high;
    let what = format!("the {}", std::any::type_name::<T>());
    expect(&what, value, fits.then_some(double as i64))
}

fn stringify(indent: &str, value: &str, text: &str) -> Result<(), String> {
    let (tag, argument) = indent.split_at(1);
    let argument = decode(argument);
    let indent = if tag == "n" {
        let count: f64 = argument.parse().expect("a number");
        indent_count(num::trunc_to_int(count)).into()
    } else {
        indent_text(&argument)
    };
    let mut out = Writer::new(String::new(), &indent);
    Tree::parse(value).write(&mut out);
    expect("the text", out.finish().as_str(), text)
}

fn check(name: &str, lines: &str) {
    let mut failures = 0;
    for (index, line) in lines.lines().enumerate() {
        if let Err(message) = run(line) {
            failures += 1;
            if failures <= 10 {
                println!("{name}:{}: {message}\n  {line:.600}", index + 1);
            }
        }
    }
    assert_eq!(failures, 0, "lines of {name} that differ");
}

#[test]
fn the_committed_lines_equal_the_guest() {
    check("json.tsv", include_str!("../fixtures/json.tsv"));
}

#[test]
fn the_lines_of_the_environment_equal_the_guest() {
    if let Ok(path) = std::env::var("MICROTS_JSON_FUZZ") {
        check(
            &path,
            &std::fs::read_to_string(&path).expect("the file of MICROTS_JSON_FUZZ"),
        );
    }
}
