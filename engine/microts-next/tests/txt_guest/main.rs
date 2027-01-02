//! `txt` against the results of a JavaScript engine. `tests/microts/runtime/txt.ts` writes the
//! lines. Every line runs with each text in several stored forms, and the lines of a chain run
//! once with the storage that its operations give and once with every text wide.
//!
//! With the environment variable `MICROTS_TXT_FUZZ` the lines of that file follow.

mod ops;
mod row;

use microts::txt::{Str, Text};

use ops::{Outcome, run, units_of};
use row::Value;

/// A wide text, also for units that are all ASCII. The storage is its own.
fn wide(units: &[u16]) -> Text {
    let mut out = Text::EMPTY;
    out.push(Str::wide(units));
    out
}

/// The same text in every form that a program can give it.
fn forms(units: &[u16]) -> Vec<Text> {
    let mut by_unit = Text::EMPTY;
    for unit in units {
        by_unit.push(Str::wide(&[*unit]).to_text().lend());
    }
    let mut out = vec![Str::wide(units).to_text(), wide(units), by_unit];
    if let Ok(text) = String::from_utf16(units) {
        out.push(Text::from_utf8(text));
    }
    out
}

/// The operation of a line, the register its result goes to, and the values.
struct Line<'a> {
    op: &'a str,
    target: Option<usize>,
    values: Vec<Value>,
}
impl<'a> Line<'a> {
    fn parse(line: &'a str) -> Self {
        let mut fields = line.split('\t');
        let op = fields.next().expect("a line has an operation");
        let (op, target) = match op.split_once('>') {
            Some((op, target)) => (op, Some(target.parse().expect("a register"))),
            None => (op, None),
        };
        Line {
            op,
            target,
            values: fields.map(Value::parse).collect(),
        }
    }
}

/// Runs the lines after a `start` with the registers of this chain.
struct Chain {
    registers: Vec<Text>,
    /// Every text is stored wide.
    wide: bool,
}
impl Chain {
    fn start(values: &[Value], is_wide: bool) -> Self {
        let text = |value: &Value| match value {
            Value::Text(units) if is_wide => wide(units),
            Value::Text(units) => Str::wide(units).to_text(),
            _ => panic!("a register starts with a text"),
        };
        Chain {
            registers: values.iter().map(text).collect(),
            wide: is_wide,
        }
    }

    fn text(&self, value: &Value) -> Option<Text> {
        Some(match value {
            Value::Register(at) => self.registers[*at].clone(),
            Value::Text(units) if self.wide => wide(units),
            Value::Text(units) => Str::wide(units).to_text(),
            _ => return None,
        })
    }

    fn step(&mut self, line: &Line) -> Value {
        let (_, operands) = line.values.split_last().expect("a line has a result");
        let texts: Vec<Text> = operands.iter().map_while(|v| self.text(v)).collect();
        let numbers = &operands[texts.len()..];
        let others: Vec<Str> = texts.iter().skip(1).map(Text::lend).collect();
        let outcome = match (&operands.first(), line.target) {
            // The storage of the register grows in place.
            (Some(Value::Register(from)), Some(to)) if line.op == "append" && *from == to => {
                let outcome = run(line.op, &mut self.registers[to], &others, numbers);
                return outcome.value();
            }
            (Some(Value::Register(from)), _) => {
                let mut first = core::mem::take(&mut self.registers[*from]);
                let outcome = if line.op == "append" {
                    run(line.op, &mut first.clone(), &others, numbers)
                } else {
                    run(line.op, &mut first, &others, numbers)
                };
                self.registers[*from] = first;
                outcome
            }
            _ => run(line.op, &mut Text::default(), &others, numbers),
        };
        let value = outcome.value();
        if let Some(to) = line.target {
            self.registers[to] = match (outcome, &value) {
                (Outcome::Text(text), _) if !self.wide => text,
                (_, Value::Text(units)) if self.wide => wide(units),
                (_, Value::Text(units)) => Str::wide(units).to_text(),
                _ => panic!("{} has no text to store", line.op),
            };
        }
        value
    }
}

/// Runs a line of the grid with every combination of the forms of its texts.
fn run_forms(line: &Line, count: &mut usize) -> Result<(), Value> {
    let (expected, operands) = line.values.split_last().expect("a line has a result");
    let texts: Vec<Vec<Text>> = operands
        .iter()
        .map_while(|value| match value {
            Value::Text(units) => Some(forms(units)),
            _ => None,
        })
        .collect();
    let numbers = &operands[texts.len()..];
    let combinations: usize = texts.iter().map(Vec::len).product();
    for combination in 0..combinations {
        let mut left = combination;
        let mut picked = texts.iter().map(|forms| {
            let form = &forms[left % forms.len()];
            left /= forms.len();
            form
        });
        let mut first = picked.next().cloned().unwrap_or_default();
        // A clone is narrow where it can be, so a wide first text is made again.
        if combination % texts.first().map_or(1, Vec::len) == 1 {
            first = wide(&units_of(first.lend()));
        }
        let others: Vec<Str> = picked.map(Text::lend).collect();
        *count += 1;
        let value = run(line.op, &mut first, &others, numbers).value();
        if value != *expected {
            return Err(value);
        }
    }
    Ok(())
}

fn check(name: &str, text: &str) {
    let (mut failures, mut results, mut runs) = (Vec::new(), 0, 0);
    let mut chains: Option<[Chain; 2]> = None;
    for (index, source) in text.lines().enumerate() {
        let line = Line::parse(source);
        if line.op == "start" {
            chains = Some([false, true].map(|wide| Chain::start(&line.values, wide)));
            continue;
        }
        results += 1;
        let outcome = match &mut chains {
            None => run_forms(&line, &mut runs),
            Some(chains) => {
                runs += 2;
                let values = chains.each_mut().map(|chain| chain.step(&line));
                let expected = line.values.last();
                values
                    .into_iter()
                    .find(|v| Some(v) != expected)
                    .map_or(Ok(()), Err)
            }
        };
        if let Err(value) = outcome {
            failures.push(format!(
                "{name}:{}: {value:?}\n    {source:.400}",
                index + 1
            ));
        }
    }
    println!(
        "{name}: {results} results in {runs} runs, {} different",
        failures.len()
    );
    assert!(results > 0, "{name} has no lines");
    let shown = std::env::var("MICROTS_TXT_SHOW")
        .ok()
        .and_then(|n| n.parse().ok());
    failures
        .iter()
        .take(shown.unwrap_or(20))
        .for_each(|failure| println!("{failure}"));
    assert!(failures.is_empty(), "lines of {name} differ");
}

#[test]
fn the_committed_lines_equal_the_guest() {
    check("txt.tsv", include_str!("../fixtures/txt.tsv"));
}

#[test]
fn the_lines_of_the_environment_equal_the_guest() {
    if let Ok(path) = std::env::var("MICROTS_TXT_FUZZ") {
        let text = std::fs::read_to_string(&path).expect("the file of MICROTS_TXT_FUZZ");
        check(&path, &text);
    }
}
