// Arrays and texts that grow: what is added is not built on its own first. Each form has
// the case beside it where the order of the program forbids it.

import { describe, expect, test } from "bun:test";
import { emitted, expectRust, functions, withState } from "./kit.ts";

/** The lines of one function of the output, without the signature. */
function bodyOf(text: string, name: string): string {
  const lines = emitted(text).split("\n");
  const start = lines.findIndex((line) => line.startsWith(`fn ${name}(`));
  const end = lines.indexOf("}", start);
  return lines.slice(start + 1, end).map((line) => line.slice(4)).join("\n");
}

describe("a text that is added to", () => {
  test("the parts of a template go to the target, and the target that stands first among the parts stays", () => {
    expectRust(functions(`
fn @add(_0:n: i32, _1:word: &str) -> str role=function {
  let mut _2:s: str = ""
  let _3: str = rt text.format("<", &_0, ">") : str
  eval rt text.append(&mut _2, &_3) : unit
  _2 = rt text.format(&_2, &_1, &_0, "!") : str
  let _4: str = rt text.format(&_1, "-") : str
  let _5: str = rt text.format("-", &_4, &_0) : str
  return move _5
}
// CHECK:      let mut s: microts::Text = microts::Text::new();
// CHECK-NEXT: microts::text::append(&mut s, (microts::lit("<"), &n, microts::lit(">")));
// CHECK-NEXT: microts::text::append(&mut s, (word, &n, microts::lit("!")));
// CHECK-NEXT: microts::text::format((microts::lit("-"), word, microts::lit("-"), &n))
`));
  });

  test("a target that is another part as well, or that stands behind one, is built anew", () => {
    const body = bodyOf(functions(`
fn @twice(_0:n: i32) -> str role=function {
  let mut _1:s: str = "a"
  _1 = rt text.format(&_1, &_1) : str
  _1 = rt text.format(&_0, &_1) : str
  return move _1
}`), "twice");
    expect(body).toContain("s = microts::text::format((&s, &s));");
    expect(body).toContain("s = microts::text::format((&n, &s));");
  });

  test("a text in state that a later part writes is built before", () => {
    const body = bodyOf(withState(`
fn @bump() -> i32 role=function caps=[%main exclusive] {
  cap(%main).unit(singleton<main>).cell(count) = add copy cap(%main).unit(singleton<main>).cell(count), 1i32
  return copy cap(%main).unit(singleton<main>).cell(count)
}
fn @ordered() -> str role=function caps=[%main exclusive] {
  let _0: str = rt text.format(&cap(%main).unit(singleton<main>).cell(count)) : str
  let _1: i32 = call @bump()
  let _2: str = rt text.format(&_0, ":", &_1) : str
  return move _2
}`), "ordered");
    expect(body).toBe("microts::text::format((&microts::text::format((&main.count,)), microts::lit(\":\"), &bump(main)))");
  });

  test("a list of parts longer than a tuple is grouped again", () => {
    const parts = Array.from({ length: 8 }, (_, i) => `&_${i % 2}`).join(", ");
    const body = bodyOf(functions(`
fn @long(_0:a: i32, _1:b: i32) -> str role=function {
  let _2: str = rt text.format(${parts}) : str
  let _3: str = rt text.format(&_2, ${parts}) : str
  return move _3
}`), "long");
    expect(body.match(/Group/g)?.length).toBe(2);
    expect(body).not.toContain("&microts::text::format");
  });

  test("a choice between known texts is a reference", () => {
    expectRust(functions(`
fn @choice(_0:n: i32, _1:s: &mut str) -> i32 role=function {
  let mut _2: str
  let _3: bool = gt copy _0, 1i32
  if copy _3 {
    _2 = "many"
  } else {
    _2 = ""
  }
  eval rt text.append(&mut _1, " ", &_2) : unit
  let _4: i32 = rt text.length(&_2) : i32
  return copy _4
}
// CHECK:      let t: microts::Str<'_> = if n > 1 { microts::lit("many") } else { microts::lit("") };
// CHECK-NEXT: microts::text::append(s, (microts::lit(" "), t));
// CHECK-NEXT: microts::text::length(t)
`));
  });

  test("a known text that is moved, or written in place, is an owned text", () => {
    const body = bodyOf(functions(`
fn @owned(_0:xs: &mut [str]) -> str role=function {
  let _1:moved: str = "a"
  let mut _2:written: str = "b"
  eval rt text.append(&mut _2, &_1) : unit
  eval rt seq.push(&mut _0, move _1) : unit
  return move _2
}`), "owned");
    expect(body).toContain("let moved: microts::Text = microts::Text::from(\"a\");");
    expect(body).toContain("let mut written: microts::Text = microts::Text::from(\"b\");");
  });

  test("a choice of which one side is built is added where it is made", () => {
    expectRust(functions(`
fn @suffix(_0:n: i32, _1:s: &mut str) -> unit role=function {
  let mut _2: str
  let _3: bool = gt copy _0, 1i32
  if copy _3 {
    _2 = rt text.format(" of ", &_0) : str
  } else {
    _2 = ""
  }
  eval rt text.append(&mut _1, &_2) : unit
}
// CHECK:      if n > 1 {
// CHECK-NEXT:     microts::text::append(s, (microts::lit(" of "), &n));
// CHECK-NEXT: }
// CHECK-NEXT: }
`));
  });

  test("a side that reads the target is built before", () => {
    const body = bodyOf(functions(`
fn @own(_0:n: i32, _1:s: &mut str) -> unit role=function {
  let mut _2: str
  let _3: bool = gt copy _0, 1i32
  if copy _3 {
    _2 = rt text.format(" of ", &_1) : str
  } else {
    _2 = ""
  }
  eval rt text.append(&mut _1, &_2) : unit
}`), "own");
    expect(body).toContain("let t: microts::Text = if n > 1 {");
    expect(body).toContain("microts::text::append(s, (&t,));");
  });
});

describe("splice", () => {
  test("a statement drops what it removes in place, and one item is no array", () => {
    expectRust(functions(`
fn @edit(_0:xs: &mut [i32], _1:i: i32, _2:n: i32) -> unit role=function {
  eval rt seq.removeRange(&mut _0, copy _1, 1i32) : [i32]
  eval rt seq.removeRange(&mut _0, copy _1, copy _2) : [i32]
  let _3: [i32] = array<i32>[copy _2]
  eval rt seq.splice(&mut _0, copy _1, 0i32, move _3) : [i32]
  let _4: [i32] = array<i32>[copy _2]
  eval rt seq.splice(&mut _0, copy _1, 1i32, move _4) : [i32]
  let _5: [i32] = array<i32>[copy _1, copy _2]
  eval rt seq.splice(&mut _0, copy _1, 0i32, move _5) : [i32]
}
// CHECK:      microts::seq::drop_at(xs, i);
// CHECK-NEXT: microts::seq::drop_range(xs, i, n);
// CHECK-NEXT: microts::seq::put_at(xs, i, n);
// CHECK-NEXT: microts::seq::replace_range(xs, i, 1, [n]);
// CHECK-NEXT: microts::seq::replace_range(xs, i, 0, [i, n]);
`));
  });

  test("a result that is used is an array", () => {
    expectRust(functions(`
fn @cut(_0:xs: &mut [i32]) -> [i32] role=function {
  let _1:a: [i32] = rt seq.removeRange(&mut _0, 0i32, 1i32) : [i32]
  let _2: [i32] = array<i32>[7i32]
  eval rt seq.push(&mut _0, copy _1[0i32]) : unit
  let _3: [i32] = rt seq.splice(&mut _0, 1i32, 1i32, move _2) : [i32]
  return move _3
}
// CHECK: microts::seq::remove_range(xs, 0, 1)
// CHECK: microts::seq::splice(xs, 1, 1, [
`));
  });

  test("items at the end are added: one by one where they are few", () => {
    expectRust(functions(`
fn @end(_0:xs: &mut [i32], _1:more: [i32]) -> unit role=function {
  let _2: i32 = rt seq.length(&_0) : i32
  let _3: [i32] = array<i32>[1i32, 2i32]
  eval rt seq.splice(&mut _0, copy _2, 0i32, move _3) : [i32]
  let _4: i32 = rt seq.length(&_0) : i32
  eval rt seq.splice(&mut _0, copy _4, 0i32, move _1) : [i32]
  let _5: i32 = rt seq.length(&_0) : i32
  let _6: [i32] = array<i32>[1i32, 2i32, 3i32, 4i32, 5i32]
  eval rt seq.splice(&mut _0, copy _5, 0i32, move _6) : [i32]
}
// CHECK:      xs.push(1);
// CHECK-NEXT: xs.push(2);
// CHECK-NEXT: xs.extend(more);
// CHECK-NEXT: xs.extend([1, 2, 3, 4, 5]);
`));
  });

  test("a length that is old when the items are inserted is a position", () => {
    const body = bodyOf(functions(`
fn @old(_0:xs: &mut [i32], _1:more: [i32]) -> unit role=function {
  let _2: i32 = rt seq.length(&_0) : i32
  eval rt seq.push(&mut _0, 9i32) : unit
  eval rt seq.splice(&mut _0, copy _2, 0i32, move _1) : [i32]
}`), "old");
    expect(body).toContain("microts::seq::replace_range(xs, t, 0, more);");
  });

  test("a buffer with a capacity has the functions that know its rule", () => {
    const body = bodyOf(functions(`
fn @cap(_0:xs: &mut cap<[i32], 4>, _1:more: [i32]) -> unit role=function {
  let _2: i32 = rt seq.length(&_0) : i32
  eval rt seq.splice(&mut _0, copy _2, 0i32, move _1) : [i32]
  let _3: i32 = rt seq.length(&_0) : i32
  let _4: [i32] = array<i32>[1i32]
  eval rt seq.splice(&mut _0, copy _3, 0i32, move _4) : [i32]
}`), "cap");
    expect(body).toBe("microts::seq::append(xs, more);\nmicrots::seq::push(xs, 1);");
  });
});

describe("arrays that are added to an array", () => {
  test("a loop that adds each element adds all, by the way the element is given", () => {
    expectRust(functions(`
fn @all(_0:out: &mut [i32], _1:texts: &mut [str], _2:ns: &[i32], _3:names: &[str], _4:own: [str]) -> unit role=function labels=4 {
  for 'l0 _5:n: i32 in each &_2 {
    eval rt seq.push(&mut _0, copy _5) : unit
  }
  for 'l1 _6:name: &str in each &_3 {
    let _7: str = clone[collect-from-borrow](&_6)
    eval rt seq.push(&mut _1, move _7) : unit
  }
  for 'l2 _8:each: str in each move _4 {
    eval rt seq.push(&mut _1, move _8) : unit
  }
  for 'l3 _9:i: i32 in range(0i32, copy _2[0i32]) {
    eval rt seq.push(&mut _0, copy _9) : unit
  }
}
// CHECK:      out.extend_from_slice(ns);
// CHECK-NEXT: texts.extend(names.iter().cloned());
// CHECK-NEXT: texts.extend(own);
// CHECK-NEXT: out.extend(0..ns[0]);
`));
  });

  test("an element that is the target is looked up only when there is something to add", () => {
    const body = bodyOf(functions(`
fn @row(_0:rows: &mut [[i32]], _1:ns: &[i32]) -> unit role=function labels=1 {
  for 'l0 _2:n: i32 in each &_1 {
    eval rt seq.push(&mut _0[3i32], copy _2) : unit
  }
}`), "row");
    expect(body).toContain("for n in ns.iter().copied() {");
    expect(body).toContain("rows[3].push(n);");
  });

  test("an array of known parts has room for them", () => {
    expectRust(functions(`
fn @spread(_0:a: &[i32], _1:b: &[i32]) -> [i32] role=function labels=1 {
  let mut _2: [i32]
  _2 = clone[borrowed-source](&_0)
  eval rt seq.push(&mut _2, 1i32) : unit
  for 'l0 _3:n: i32 in each &_1 {
    eval rt seq.push(&mut _2, copy _3) : unit
  }
  return move _2
}
// CHECK:      let mut t: Vec<i32> = Vec::with_capacity(a.len() + b.len() + 1);
// CHECK-NEXT: t.extend_from_slice(a);
// CHECK-NEXT: t.push(1);
// CHECK-NEXT: t.extend_from_slice(b);
// CHECK-NEXT: t
`));
  });

  test("a length that changes before its array is added is not counted", () => {
    const body = bodyOf(withState(`
fn @grow() -> str role=function caps=[%main exclusive] {
  eval rt seq.push(&mut cap(%main).unit(singleton<main>).cell(items), "x") : unit
  return "y"
}
fn @spread() -> [str] role=function caps=[%main exclusive] labels=1 {
  let _0: str = call @grow()
  let mut _1: [str] = array<str>[move _0]
  let _2: str = call @grow()
  eval rt seq.push(&mut _1, move _2) : unit
  for 'l0 _3:item: &str in each &cap(%main).unit(singleton<main>).cell(items) {
    let _4: str = clone[collect-from-borrow](&_3)
    eval rt seq.push(&mut _1, move _4) : unit
  }
  return move _1
}`), "spread");
    expect(body).not.toContain("with_capacity");
    expect(body).toContain("t_2.extend(main.items.iter().cloned());");
  });

  test("a choice between array literals is no array", () => {
    expectRust(functions(`
fn @chosen(_0:out: &mut [i32], _1:n: i32) -> unit role=function {
  let mut _2: [i32]
  let _3: bool = eq copy _1, 0i32
  if copy _3 {
    _2 = array<i32>[]
  } else {
    _2 = array<i32>[copy _1, 2i32]
  }
  let _4: i32 = rt seq.length(&_0) : i32
  eval rt seq.splice(&mut _0, copy _4, 0i32, move _2) : [i32]
}
// CHECK:      if n != 0 {
// CHECK-NEXT:     out.push(n);
// CHECK-NEXT:     out.push(2);
// CHECK-NEXT: }
// CHECK-NEXT: }
`));
  });
});
