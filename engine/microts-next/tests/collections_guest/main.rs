//! `coll` against the guest: random programs over `Map`, `Set` and records. Each line of the
//! fixture holds the operations of one program and what JavaScript observed;
//! `tests/microts/runtime/coll-sequence.ts` writes and describes them.
//!
//! With the environment variable `MICROTS_COLL_FUZZ` the lines of that file follow.

mod forms;

use std::collections::HashMap;
use std::mem::take;

use microts::coll::{Fixed, Map, Pinned, Set, Walked};

use forms::{AsMap, AsRecord, AsSet, Cell, Form, Outcome, Sample, Shape, expect, number, unescape};

/// A loop, with the table it runs over and the position it visited last.
enum Loop<K, L> {
    Table {
        table: usize,
        state: L,
        at: Option<usize>,
    },
    Snapshot {
        table: usize,
        keys: std::vec::IntoIter<K>,
        last: Option<K>,
    },
}

struct Replay<K, M: Form> {
    tables: Vec<Map<K, Cell, M>>,
    /// The same operations on a `Set`.
    sets: Vec<Set<K, M>>,
    loops: HashMap<usize, Loop<K, M::Loop>>,
    /// The table and the position of each name.
    names: HashMap<usize, (usize, usize)>,
}

impl<K: Sample, M: Form> Replay<K, M> {
    fn event<S: Shape<K>>(
        &mut self,
        turn: usize,
        event: &str,
        keys: &[K],
        names: &[String],
    ) -> Outcome {
        let fields: Vec<&str> = event.split(':').collect();
        let int = |index: usize| fields[index].parse::<usize>().expect("an index");
        let value = |index: usize| (fields[index] != "_").then(|| number(fields[index]) as i32);
        let key = |index: usize| keys[int(index)].given(turn);
        let even = turn.is_multiple_of(2);
        match fields[0] {
            "s" => {
                let (key, n) = (key(2), value(3).expect("a value"));
                let table = &mut self.tables[int(1)];
                let at = match turn % 3 {
                    0 => table.set(key.lend(), Cell::new(n)),
                    1 => table.set_owned(key.clone(), Cell::new(n)),
                    _ => table.put(table.keys.seek(key.lend()), key.lend(), Cell::new(n)),
                };
                let set = &mut self.sets[int(1)];
                let in_set = if even {
                    set.add(key.lend())
                } else {
                    set.add_owned(key.clone())
                };
                expect("the position in the set", in_set, at)?;
                expect(
                    "the key at the position `set` gives",
                    table.keys.find(key.lend()),
                    Some(at),
                )?;
                expect("the stored value", table.vals[at].n, n)
            }
            "u" => {
                // One search for the read and the write.
                let table = &mut self.tables[int(1)];
                let seat = table.keys.seek(key(2).lend());
                let n = seat.as_ref().map_or(0, |at| table.vals[*at].n) + 1;
                table.put(seat, key(2).lend(), Cell::new(n));
                self.sets[int(1)].add(key(2).lend());
                expect("the sum", Some(n), value(3))
            }
            "g" => {
                let table = &self.tables[int(1)];
                let found = table.keys.find(key(2).lend()).map(|at| table.vals[at].n);
                expect("the value", found, value(3))
            }
            "h" => expect(
                "has",
                self.tables[int(1)].keys.has(key(2).lend()),
                fields[3] == "1",
            ),
            "q" => expect(
                "has",
                K::has_number(&self.tables[int(1)].keys, number(fields[2])),
                fields[3] == "1",
            ),
            "p" => {
                let table = &self.tables[int(1)];
                let found = S::by_name(table, number(fields[2])).map(|at| table.vals[at].n);
                expect("the property", found, value(3))
            }
            "P" => {
                let n = value(4).expect("a value");
                S::set_by_name(&mut self.tables[int(1)], number(fields[2]), Cell::new(n));
                self.sets[int(1)].add(key(3).lend());
                let table = &self.tables[int(1)];
                expect(
                    "the property",
                    table.keys.find(key(3).lend()).map(|at| table.vals[at].n),
                    Some(n),
                )
            }
            "d" => {
                self.sets[int(1)].delete(key(2).lend());
                let table = &mut self.tables[int(1)];
                let removed = if even {
                    table.delete(key(2).lend())
                } else {
                    let at = table.keys.find(key(2).lend());
                    if let Some(at) = at {
                        let n = table.vals[at].n;
                        let taken = M::remove(table, at);
                        expect("the entry taken", taken.map_or(n, |cell| cell.n), n)?;
                    }
                    at.is_some()
                };
                expect("delete", removed, fields[3] == "1")
            }
            "c" => {
                self.tables[int(1)].clear();
                self.sets[int(1)].clear();
                Ok(())
            }
            "z" => expect(
                "size",
                self.tables[int(1)].keys.size().to_string(),
                fields[2].to_owned(),
            ),
            "l" => {
                let named = self.names.values().any(|(table, _)| *table == int(1));
                let table = &mut self.tables[int(1)];
                check(table, &self.sets[int(1)], named)?;
                let entries = S::entries(table);
                let listed = S::names(table);
                let expected: Vec<&str> = fields[2]
                    .split(',')
                    .filter(|entry| !entry.is_empty())
                    .collect();
                expect("the number of entries", entries.len(), expected.len())?;
                for (index, (entry, (at, n))) in expected.iter().zip(entries).enumerate() {
                    let (place, expected) = entry.split_once('=').expect("an entry is k=v");
                    let place: usize = place.parse().expect("an index");
                    same_key::<K>(&at, &keys[place])?;
                    expect(
                        "the value",
                        n.map_or("_".to_owned(), |n| n.to_string()),
                        expected.to_owned(),
                    )?;
                    if let Some(name) = listed.get(index) {
                        expect("the name", name, &names[place])?;
                    }
                }
                Ok(())
            }
            "C" => {
                let (target, source) = (int(1), int(2));
                self.tables[target] = if even {
                    self.tables[source].clone()
                } else {
                    self.tables[source].copied()
                };
                self.sets[target] = if even {
                    self.sets[source].clone()
                } else {
                    self.sets[source].copied()
                };
                Ok(())
            }
            "A" => {
                let (target, source) = (int(1), int(2));
                let entries: Vec<(K, Option<i32>)> = S::entries(&self.tables[source]);
                for (key, _) in entries {
                    let source = &self.tables[source];
                    let at = source
                        .keys
                        .find(key.lend())
                        .ok_or("an entry is not found")?;
                    let cell = source.vals[at].clone();
                    self.tables[target].set(key.lend(), cell);
                    self.sets[target].add(key.lend());
                }
                Ok(())
            }
            "w" => {
                let table = int(2);
                let state = match S::snapshot(&self.tables[table]) {
                    Some(keys) => Loop::Snapshot {
                        table,
                        keys: keys.into_iter(),
                        last: None,
                    },
                    None => Loop::Table {
                        table,
                        state: M::open(&mut self.tables[table].keys),
                        at: None,
                    },
                };
                self.loops.insert(int(1), state);
                Ok(())
            }
            "v" => {
                let Some((table, at)) = self.step(int(1)) else {
                    return Err("the loop has no further entry, JavaScript visits one".to_owned());
                };
                let table = &self.tables[table];
                if fields[2] != "_" {
                    same_key(&table.keys.items()[at], &key(2))?;
                }
                if S::VALUES && fields[3] != "_" {
                    expect("the value", Some(table.vals[at].n), value(3))?;
                }
                Ok(())
            }
            "e" => match self.step(int(1)) {
                None => Ok(()),
                Some((table, at)) => Err(format!(
                    "the loop visits {:?}, JavaScript is at the end",
                    self.tables[table].keys.items()[at]
                )),
            },
            "x" => {
                if let Some(Loop::Table { table, state, .. }) = self.loops.remove(&int(1)) {
                    M::close(&mut self.tables[table].keys, state);
                }
                Ok(())
            }
            "n" => {
                let table = int(1);
                let at = self.tables[table]
                    .keys
                    .find(key(2).lend())
                    .ok_or("the named entry is absent")?;
                self.pin(table);
                self.names.insert(int(3), (table, at));
                Ok(())
            }
            "N" => {
                let Some(&Loop::Table {
                    table,
                    at: Some(at),
                    ..
                }) = self.loops.get(&int(1))
                else {
                    return Err("the loop visited nothing".to_owned());
                };
                self.pin(table);
                self.names.insert(int(2), (table, at));
                Ok(())
            }
            "+" | "r" => {
                let (table, at) = self.names[&int(1)];
                let cell = &mut self.tables[table].vals[at];
                cell.n += i32::from(fields[0] == "+");
                cell.text.push('.');
                expect("the named value", Some(cell.n), value(2))
            }
            "f" => {
                let (table, _) = self.names.remove(&int(1)).expect("a live name");
                M::unpin(&mut self.tables[table]);
                M::unpin_set(&mut self.sets[table]);
                Ok(())
            }
            "t" => {
                let (table, at) = self.names.remove(&int(1)).expect("a live name");
                let cell = M::unpin_take(&mut self.tables[table], at);
                M::unpin_set(&mut self.sets[table]);
                expect("the value that left", Some(cell.n), value(2))
            }
            other => panic!("the event {other}"),
        }
    }

    fn pin(&mut self, table: usize) {
        M::pin(&mut self.tables[table].keys);
        M::pin(&mut self.sets[table].keys);
    }

    /// The table and the position of the next entry of a loop.
    fn step(&mut self, walk: usize) -> Option<(usize, usize)> {
        match self.loops.get_mut(&walk).expect("an open loop") {
            Loop::Table { table, state, at } => {
                *at = M::step(&mut self.tables[*table].keys, state);
                at.map(|at| (*table, at))
            }
            Loop::Snapshot { table, keys, last } => {
                let found = &self.tables[*table].keys;
                let next = keys.find(|key| found.has(key.lend()));
                *last = next;
                last.as_ref()
                    .and_then(|key| found.find(key.lend()))
                    .map(|at| (*table, at))
            }
        }
    }
}

fn same_key<K: Sample>(actual: &K, expected: &K) -> Outcome {
    if actual.same(expected) {
        return Ok(());
    }
    Err(format!(
        "the key is {actual:?}, JavaScript has {expected:?}"
    ))
}

/// The search finds every entry of an iteration at its position, and the set that went through
/// the same operations has the same keys. The columns contain removed entries only while a name
/// is live.
fn check<K: Sample, M: Form>(table: &mut Map<K, Cell, M>, set: &Set<K, M>, named: bool) -> Outcome {
    let mut from = 0;
    let mut count = 0;
    while let Some(at) = table.keys.next(from) {
        from = at + 1;
        count += 1;
        expect(
            "the position of a key",
            table.keys.find(table.keys.items()[at].lend()),
            Some(at),
        )?;
    }
    expect("the number of entries", table.keys.size(), count)?;
    expect("the size of the set", set.keys.size(), count)?;
    for (a, b) in table.keys.iter().zip(set.keys.iter()) {
        same_key(b, a)?;
    }
    let room = table.keys.items().len();
    expect("the length of the values", table.vals.len(), room)?;
    expect("the length of the set", set.keys.items().len(), room)?;
    if !named {
        expect("the length of the keys", room, count as usize)?;
    }
    let lent: Vec<(K, i32)> = table.iter().map(|(k, v)| (k.clone(), v.n)).collect();
    let written = table.iter_mut().map(|(k, v)| (k.clone(), v.n));
    let written: Vec<(K, i32)> = written.collect();
    expect("the turns of a loop that writes", written.len(), lent.len())?;
    for ((a, m), (b, n)) in written.iter().zip(&lent) {
        same_key(a, b)?;
        expect("the value in a loop that writes", m, n)?;
    }
    Ok(())
}

fn run<K: Sample, S: Shape<K>, M: Form>(line: &Line) -> Outcome {
    let keys: Vec<K> = line.keys.split('|').map(K::parse).collect();
    let names: Vec<String> = line.names.split('|').map(unescape).collect();
    let mut replay = Replay::<K, M> {
        tables: (0..3).map(|_| Map::new()).collect(),
        sets: (0..3).map(|_| Set::new()).collect(),
        loops: HashMap::new(),
        names: HashMap::new(),
    };
    for (turn, event) in line.events.split(' ').enumerate() {
        replay
            .event::<S>(turn, event, &keys, &names)
            .map_err(|error| {
                format!(
                    "{}: event {turn} `{event}`: {error}",
                    std::any::type_name::<M>()
                )
            })?;
    }
    assert!(take(&mut replay.names).is_empty() && replay.loops.is_empty());
    Ok(())
}

/// Every mode that has what the program does.
fn modes<K: Sample, S: Shape<K>>(line: &Line) -> Outcome {
    if line.mode == "fixed" {
        run::<K, S, Fixed>(line)?;
    }
    if line.mode != "pinned" {
        run::<K, S, Walked>(line)?;
    }
    run::<K, S, Pinned>(line)
}

struct Line<'a> {
    seed: &'a str,
    shape: &'a str,
    kind: &'a str,
    mode: &'a str,
    keys: &'a str,
    names: &'a str,
    events: &'a str,
}

fn replay(text: &str) -> Outcome {
    let fields: Vec<&str> = text.split('\t').collect();
    let &[seed, shape, kind, mode, keys, names, events] = fields.as_slice() else {
        panic!("a line has seven fields: {text}");
    };
    let line = Line {
        seed,
        shape,
        kind,
        mode,
        keys,
        names,
        events,
    };
    let outcome = match (shape, kind) {
        ("map", "str") => modes::<String, AsMap>(&line),
        ("map", "f64") => modes::<f64, AsMap>(&line),
        ("map", "str?") => modes::<Option<String>, AsMap>(&line),
        ("map", "f64?") => modes::<Option<f64>, AsMap>(&line),
        ("map", "i64") => modes::<i64, AsMap>(&line),
        ("map", "u64") => modes::<u64, AsMap>(&line),
        ("map", "f32") => modes::<f32, AsMap>(&line),
        ("map", "i32") => modes::<i32, AsMap>(&line),
        ("map", "u8") => modes::<u8, AsMap>(&line),
        ("map", "bool") => modes::<bool, AsMap>(&line),
        ("map", "id") => modes::<u32, AsMap>(&line),
        ("set", "str") => modes::<String, AsSet>(&line),
        ("set", "f64") => modes::<f64, AsSet>(&line),
        ("set", "str?") => modes::<Option<String>, AsSet>(&line),
        ("set", "f64?") => modes::<Option<f64>, AsSet>(&line),
        ("set", "i64") => modes::<i64, AsSet>(&line),
        ("set", "u64") => modes::<u64, AsSet>(&line),
        ("set", "f32") => modes::<f32, AsSet>(&line),
        ("set", "i32") => modes::<i32, AsSet>(&line),
        ("set", "u8") => modes::<u8, AsSet>(&line),
        ("set", "bool") => modes::<bool, AsSet>(&line),
        ("set", "id") => modes::<u32, AsSet>(&line),
        ("record", "str") => modes::<String, AsRecord>(&line),
        ("record", "f64") => modes::<f64, AsRecord>(&line),
        ("record", "single") => modes::<f32, AsRecord>(&line),
        ("record", "i8") => modes::<i8, AsRecord>(&line),
        ("record", "i16") => modes::<i16, AsRecord>(&line),
        ("record", "i32") => modes::<i32, AsRecord>(&line),
        ("record", "i64") => modes::<i64, AsRecord>(&line),
        ("record", "u8") => modes::<u8, AsRecord>(&line),
        ("record", "u16") => modes::<u16, AsRecord>(&line),
        ("record", "u32") => modes::<u32, AsRecord>(&line),
        ("record", "u64") => modes::<u64, AsRecord>(&line),
        other => panic!("the collection {other:?}"),
    };
    outcome.map_err(|error| {
        format!(
            "seed {} ({} of {}): {error}",
            line.seed, line.shape, line.kind
        )
    })
}

fn replay_all(name: &str, text: &str) {
    let failures: Vec<String> = text
        .lines()
        .filter_map(|line| {
            // A panic of the table is a difference like any other, and the lines after it run.
            std::panic::catch_unwind(|| replay(line))
                .unwrap_or_else(|_| {
                    Err(format!(
                        "seed {}: panic",
                        line.split('\t').next().unwrap_or("")
                    ))
                })
                .err()
        })
        .collect();
    let count = text.lines().count();
    assert!(count > 0, "{name} is empty");
    let shown = failures
        .iter()
        .take(20)
        .cloned()
        .collect::<Vec<_>>()
        .join("\n");
    assert!(
        failures.is_empty(),
        "{name}: {} of {count} sequences differ:\n{shown}",
        failures.len()
    );
}

#[test]
fn the_committed_sequences_equal_the_guest() {
    replay_all("coll.tsv", include_str!("../fixtures/coll.tsv"));
}

#[test]
fn the_sequences_of_the_environment_equal_the_guest() {
    let Some(path) = std::env::var_os("MICROTS_COLL_FUZZ") else {
        return;
    };
    let text = std::fs::read_to_string(&path).expect("the file of MICROTS_COLL_FUZZ");
    replay_all("MICROTS_COLL_FUZZ", &text);
}
