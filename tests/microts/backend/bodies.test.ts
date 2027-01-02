// Statements and right-hand sides.

import { describe, expect, test } from "bun:test";
import { emitted, expectRust, functions, withState } from "./kit.ts";

describe("operators", () => {
  test("integer arithmetic wraps at the width of its type, and shifts take the count modulo the width", () => {
    expectRust(functions(`
fn @ops(_0:a: u8, _1:b: u8, _2:c: i64, _3:d: i64) -> u8 role=function {
  let _4:sum: u8 = add copy _0, copy _1
  let _5:product: i64 = mul copy _2, 3i64
  let _6:negated: i64 = neg copy _2
  let _7:left: u8 = shl copy _0, copy _1
  let _8:right: i64 = shr copy _2, 65i64
  let _9:logical: i64 = ushr copy _2, copy _3
  let _10:bits: u8 = bitXor copy _0, 255u8
  let _11:least: i32 = sub -2147483648i32, 1i32
  return copy _4
}
// CHECK: let product: i64 = c.wrapping_mul(3);
// CHECK: let negated: i64 = c.wrapping_neg();
// CHECK: let left: u8 = a.wrapping_shl(b as u32);
// CHECK: let right: i64 = c.wrapping_shr(65);
// CHECK: let logical: i64 = (c as u64).wrapping_shr(d as u32) as i64;
// CHECK: let bits: u8 = a ^ 255
// CHECK: let least: i32 = (-2147483648i32).wrapping_sub(1);
// CHECK-NEXT: a.wrapping_add(b)
`));
  });

  test("floats use the operators of Rust", () => {
    expectRust(functions(`
fn @ops(_0:a: f64, _1:b: f64, _2:s: f32) -> bool role=function {
  let _3:x: f64 = rem copy _0, copy _1
  let _4:y: f32 = div copy _2, 3.0f32
  let _5:z: f64 = neg copy _0
  let _6: bool = le copy _3, copy _5
  return copy _6
}
// CHECK: let y: f32 = s / 3.0
// CHECK-NEXT: a % b <= -a
`));
  });

  test("a cast to usize goes through 32 bits", () => {
    expectRust(functions(`
fn @casts(_0:a: i32, _1:b: f64, _2:c: u16, _3:d: usize) -> i64 role=function {
  let _4:p: usize = cast<usize>(copy _0)
  let _5:q: usize = cast<usize>(copy _2)
  let _6:r: u8 = cast<u8>(copy _1)
  let _7: i64 = cast<i64>(copy _3)
  return copy _7
}
// CHECK: let p: usize = a as u32 as usize;
// CHECK: let q: usize = c as usize;
// CHECK: let r: u8 = b as u8;
// CHECK-NEXT: d as i64
`));
  });
});

describe("values", () => {
  test("take, replace, clone and references are what the program says", () => {
    expectRust(functions(`
fn @values(_0:xs: &mut [str], _1:text: &str) -> [str] role=function {
  let _2:taken: str = take _0[0i32]
  let _3:old: str = replace _0[1i32] with move _2
  let _4:copied: str = clone[borrowed-source](&_1)
  let _5:all: [str] = clone[borrowed-source](&_0)
  let _6:first: &str = ref _0[0i32]
  eval rt seq.push(&mut _0, move _3) : unit
  return move _5
}
// CHECK:      let taken: microts::Text = microts::val::take(&mut xs[0]);
// CHECK-NEXT: let old: microts::Text = core::mem::replace(&mut xs[1], taken);
// CHECK-NEXT: let copied: microts::Text = microts::Text::from(text);
// CHECK-NEXT: let all: Vec<microts::Text> = xs.to_vec();
// CHECK-NEXT: let first: microts::Str<'_> = microts::lend(&xs[0]);
// CHECK-NEXT: xs.push(old);
// CHECK-NEXT: all
`));
  });

  test("a reference that each path binds has the value of the branches", () => {
    expectRust(functions(`
fn @chosen(_0:flag: bool, _1:xs: &[str], _2:ys: &mut [str]) -> i32 role=function {
  let mut _3:made: str
  let _4:text: &str
  if copy _0 {
    _4 = ref _1[0i32]
  } else {
    _3 = rt seq.join(&_2, ", ") : str
    _4 = ref _3
  }
  let _5: i32 = rt text.length(&_4) : i32
  return copy _5
}
// CHECK:      let made: microts::Text;
// CHECK-NEXT: let text: microts::Str<'_> = if flag {
// CHECK-NEXT: microts::lend(&xs[0])
// CHECK-NEXT: } else {
// CHECK-NEXT: made = microts::
// CHECK-NEXT: microts::lend(&made)
// CHECK-NEXT: };
// CHECK-NEXT: microts::text::
`));
  });

  test("a string constant is owned or lent, as its use asks", () => {
    expectRust(functions(`
fn @length(_0:text: &str, _1:own: str) -> i32 role=function {
  let _2: i32 = rt text.length(&_0) : i32
  return copy _2
}
fn @call() -> i32 role=function {
  let _0:parts: [str] = array<str>["a", ""]
  let _1: i32 = call @length("lent", "owned")
  return copy _1
}
// CHECK:      let parts: Vec<microts::Text> = vec![microts::Text::from("a"), microts::Text::new()];
// CHECK-NEXT: length(microts::lit("lent"), microts::Text::from("owned"))
`));
  });

  test("text: adjacent constants are one part, and a single string is not formatted", () => {
    expectRust(withState(`
fn @text(_0:a: &str, _1:n: i32) -> str role=function caps=[%host exclusive] {
  eval rt host.log("plain") : unit
  eval rt host.log(&_0) : unit
  let _2:copy: str = rt text.format(&_0) : str
  let mut _3:out: str = rt text.format("n", "=", 1i32, ":", &_1) : str
  eval rt text.append(&mut _3, &_0) : unit
  return move _3
}
// CHECK:      host.log("plain");
// CHECK-NEXT: host.log(microts::utf8(a));
// CHECK-NEXT: let copy: microts::Text = microts::Text::from(a);
// CHECK-NEXT: let mut out: microts::Text = microts::text::format((microts::lit("n=1:"), &n));
// CHECK-NEXT: microts::text::append(&mut out, (a,));
`));
  });

  test("an operand inside the place a method writes stands in the call, which reads it before the write", () => {
    expectRust(functions(`
fn @grow(_0:xs: &mut [i32]) -> unit role=function {
  eval rt seq.push(&mut _0, copy _0[0i32]) : unit
}
// CHECK: xs.push(xs[0]);
`));
  });

  test("a copy within one array names it once", () => {
    expectRust(functions(`
fn @shift(_0:xs: &mut [i32]) -> unit role=function {
  eval rt seq.copyRange(&mut _0, 0i32, &_0, 1i32, 3i32, none:i32?) : unit
}
// CHECK: microts::seq::copy_range_within(xs, 0, 1, 3, None);
`));
  });

  test("an index of each type", () => {
    expectRust(functions(`
fn @at(_0:xs: &[i32], _1:a: i32, _2:b: usize, _3:c: i64) -> i32 role=function {
  let _4:x: i32 = copy _0[copy _1]
  let _5:y: i32 = copy _0[copy _2]
  let _6:z: i32 = copy _0[copy _3]
  return copy _0[2i32]
}
// CHECK: let x: i32 = xs[a as usize];
// CHECK: let y: i32 = xs[b];
// CHECK: let z: i32 = xs[microts::seq::position(c)];
// CHECK: xs[2]
`));
  });
});

describe("control flow", () => {
  test("an unnamed condition stands in its if, and the last statement is the value", () => {
    expectRust(functions(`
fn @sign(_0:n: i32) -> i32 role=function {
  let _1: bool = lt copy _0, 0i32
  if copy _1 {
    return -1i32
  } else {
    let _2:zero: bool = eq copy _0, 0i32
    if copy _2 {
      return 0i32
    }
    return 1i32
  }
}
// CHECK:      if n < 0 {
// CHECK-NEXT:     -1
// CHECK-NEXT: } else {
// CHECK-NEXT:     if n == 0 {
// CHECK-NEXT:         return 0;
// CHECK-NEXT:     }
// CHECK-NEXT:     1
// CHECK-NEXT: }
`));
  });

  test("a label is written where a jump leaves more than the innermost loop", () => {
    expectRust(functions(`
fn @loops(_0:n: i32) -> unit role=function labels=4 {
  loop 'l0 {
    for 'l1 _1:i: i32 in range(0i32, copy _0) {
      continue 'l0
    }
    break 'l0
  }
  loop 'l2 {
    break 'l2
  }
  block 'l3 {
    break 'l3
  }
}
// CHECK:      'l0: loop {
// CHECK-NEXT:     for i in 0..n {
// CHECK-NEXT:         continue 'l0;
// CHECK-NEXT:     }
// CHECK-NEXT:     break;
// CHECK-NEXT: }
// CHECK-NEXT: loop {
// CHECK-NEXT:     break;
// CHECK-NEXT: }
// CHECK-NEXT: 'l3: {
// CHECK-NEXT:     break 'l3;
// CHECK-NEXT: }
`));
  });

  test("a loop lends its elements, copies them or takes them by the binding of the item", () => {
    expectRust(functions(`
fn @each(_0:names: [str], _1:ns: &mut [i32]) -> unit role=function labels=5 {
  for 'l0 _2:name: &str, _3:i: i32 in each &_0 {
  }
  for 'l1 _4:n: i32 in each &_1 {
  }
  for 'l2 _5:slot: &mut i32, _6:at: usize in each &mut _1 {
    _5 = 0i32
  }
  for 'l3 _7:own: str in each move _0 {
  }
  for 'l4 _8:back: i32 in reverse range(1i32, 4i32) {
  }
}
// CHECK:      for (i, _) in names.iter().enumerate() {
// CHECK-NEXT:     let i = i as i32;
// CHECK:      for n in ns.iter().copied() {}
// CHECK:      for slot in ns.iter_mut() {
// CHECK-NEXT:     *slot = 0;
// CHECK:      for own in names {}
// CHECK:      for back in (1i32..4).rev() {}
`));
  });

  test("a string a loop lends is matched through its text", () => {
    expectRust(functions(`
fn @commands(_0:list: &[str], _1:first: &str) -> unit role=function labels=1 {
  for 'l0 _2:command: &str in each &_0 {
    match _2 {
      const "stop" => {
        break 'l0
      }
    }
  }
  match _1 {
    const "stop" => {
      return
    }
  }
}
// CHECK: match microts::lend(command) {
// CHECK: match first {
`));
  });

  test("a sort gives the comparison to the runtime", () => {
    expectRust(functions(`
fn @sort(_0:xs: &mut [i32]) -> unit role=function {
  sortBy _0 (_1:a: &i32, _2:b: &i32) -> _3:order: i32 {
    _3 = sub copy _1, copy _2
  }
}
// CHECK: microts::seq::sort_by(xs, |a, b| a.wrapping_sub(*b));
`));
  });

  test("code behind a return is left out", () => {
    expectRust(functions(`
fn @early() -> i32 role=function {
  return 1i32
}
// CHECK:      fn early() -> i32 {
// CHECK-NEXT:     1
// CHECK-NEXT: }
`));
  });

  test("an array literal a loop goes through is no Vec, and an option with another value for none is unwrap_or", () => {
    expectRust(functions(`
fn @total(_0:more: i32?) -> i32 role=function labels=1 {
  let mut _1:sum: i32 = 0i32
  let _2: [i32] = array<i32>[1i32, 2i32]
  for 'l0 _3:n: i32 in each &_2 {
    _1 = add copy _1, copy _3
  }
  let mut _4: i32
  match _0 exhaustive {
    some (_5: i32) => {
      _4 = copy _5
    }
    none => {
      _4 = 7i32
    }
  }
  let _6: i32 = add copy _1, copy _4
  return copy _6
}
// CHECK:      for n in [1i32, 2] {
// CHECK:      sum.wrapping_add(more.unwrap_or(7))
`));
  });

  test("a trap names its reason and message", () => {
    expectRust(functions(`
fn @fail(_0:n: i32) -> i32 role=function {
  let _1:zero: bool = eq copy _0, 0i32
  if copy _1 {
    trap throw "zero"
  }
  let _2:text: str = rt text.format("bad ", &_0) : str
  trap throw &_2
}
// CHECK: microts::trap::throw("zero");
// CHECK:      microts::trap::throw(
// CHECK-NEXT:     microts::utf8(microts::lend(&microts::text::format((microts::lit("bad "), &n)))),
// CHECK-NEXT: );
`));
  });
});

describe("match and unwrap", () => {
  const SUM = "sum Step closure-set { add { by: i32, label: str }, twice, stop }\n";

  test("arms bind the payload by value, by reference and for writing", () => {
    expectRust(functions(`
fn @read(_0:step: &Step) -> i32 role=dispatch {
  match _0 exhaustive {
    variant add (by = _1:by: i32, label = _2:label: &str) => {
      return copy _1
    }
    variant twice => {
      return 2i32
    }
    variant stop => {
      return 0i32
    }
  }
}
fn @write(_0:step: &mut Step) -> unit role=dispatch {
  match _0 {
    variant add (label = _1:label: &mut str) => {
      _1 = ""
    }
    default => {
    }
  }
}
fn @own(_0:step: Step) -> str role=dispatch {
  match _0 {
    variant add (label = _1:label: str) => {
      return move _1
    }
    default => {
    }
  }
  return "none"
}
// CHECK:      fn read(step: &Step) -> i32 {
// CHECK-NEXT:     match *step {
// CHECK-NEXT:         Step::Add { by, .. } => by,
// CHECK-NEXT:         Step::Twice => 2,
// CHECK-NEXT:         Step::Stop => 0,
// CHECK:      fn write(step: &mut Step) {
// CHECK-NEXT:     if let Step::Add { label, .. } = &mut *step {
// CHECK-NEXT:         *label = microts::Text::new();
// CHECK-NEXT:     }
// CHECK-NEXT: }
// CHECK:      fn own(step: Step) -> microts::Text {
// CHECK-NEXT:     if let Step::Add { label, .. } = step {
// CHECK-NEXT:         return label;
`).replace("entry init", `${SUM}entry init`));
  });

  test("constants are patterns, and a default that no value reaches is left out", () => {
    expectRust(functions(`
fn @classify(_0:n: i32, _1:s: &str, _2:b: bool, _3:t: str) -> i32 role=function {
  match _0 {
    const -1, 7 => {
      return 1i32
    }
    default => {
    }
  }
  match _1 {
    const "a" => {
      return 2i32
    }
    default => {
    }
  }
  match _3 {
    const "b" => {
    }
    default => {
    }
  }
  match _2 exhaustive {
    const true => {
      return 3i32
    }
    const false => {
      return 4i32
    }
    default => {
      return 5i32
    }
  }
}
// CHECK:      match n {
// CHECK-NEXT:     -1 | 7 => {
// CHECK:          _ => {}
// CHECK:      match s {
// CHECK-NEXT:     tested if tested == microts::lit("a") => {
// CHECK:      match microts::lend(&t) {
// CHECK:      match b {
// CHECK-NEXT:     true => 3,
// CHECK-NEXT:     false => 4,
// CHECK-NEXT: }
`));
  });

  test("unwrap is a let with an else, without one where the pattern always matches", () => {
    expectRust(functions(`
fn @present(_0:text: &str?, _1:own: str?) -> str role=function {
  unwrap some (_2:lent: &str) = _0 else trap assert-present
  unwrap some (_3:owned: str) = _1 else trap assert-present
  return move _3
}
// CHECK:      if text.is_none() {
// CHECK-NEXT:     microts::trap::stop(microts::trap::Reason::AssertPresent)
// CHECK-NEXT: }
// CHECK-NEXT: let Some(owned) = own else {
`));
    expectRust(functions(`
fn @certain(_0:only: Only) -> i32 role=function {
  unwrap variant one (n = _1:n: i32) = _0 else trap unreachable
  return copy _1
}
// CHECK:      let Only::One { n } = only;
// CHECK-NEXT: n
`).replace("entry init", "sum Only closure-set { one { n: i32 } }\nentry init"));
  });
});

describe("the form of a body", () => {
  test("a value that is read before a write keeps its variable, and one that is not has none", () => {
    expectRust(functions(`
fn @exchange(_0:xs: &mut [i32]) -> i32 role=function {
  let _1: i32 = copy _0[0i32]
  let _2: i32 = copy _0[1i32]
  _0[0i32] = copy _2
  return copy _1
}
// CHECK:      let t: i32 = xs[0];
// CHECK-NEXT: xs[0] = xs[1];
// CHECK-NEXT: t
`));
  });

  test("the order of two texts is asked for, not compared with a number", () => {
    expectRust(functions(`
fn @below(_0:a: &str, _1:b: &str) -> bool role=function {
  let _2: i32 = rt text.compare(&_0, &_1) : i32
  let _3: bool = lt copy _2, 0i32
  return copy _3
}
fn @sign(_0:a: &str, _1:b: &str) -> i32 role=function {
  let _2: i32 = rt text.compare(&_0, &_1) : i32
  return copy _2
}
// CHECK: microts::text::compare(a, b).is_lt()
// CHECK: microts::text::compare(a, b) as i32
`));
  });

  test("an if that holds only another one asks both conditions, unless one has an else", () => {
    expectRust(functions(`
fn @both(_0:xs: &mut [i32], _1:a: bool, _2:b: bool) -> unit role=function {
  if copy _1 {
    if copy _2 {
      eval rt seq.push(&mut _0, 1i32) : unit
    }
  }
  if copy _1 {
    if copy _2 {
      eval rt seq.push(&mut _0, 2i32) : unit
    } else {
      eval rt seq.push(&mut _0, 3i32) : unit
    }
  }
}
// CHECK: if a && b {
// CHECK-NEXT: xs.push(1);
// CHECK-NEXT: }
// CHECK-NEXT: if a {
// CHECK-NEXT: if b {
// CHECK-NEXT: xs.push(2);
// CHECK-NEXT: } else {
`));
  });

  test("a write in place reads the place last, so the value of a compound assignment does not write it", () => {
    expectRust(functions(`
fn @next(_0:xs: &mut [f64]) -> f64 role=function {
  _0[0i32] = 2.0f64
  return 1.0f64
}
fn @sums(_0:xs: &mut [f64], _1:by: f64) -> unit role=function {
  _0[0i32] = add copy _0[0i32], copy _1
  let _2: f64 = copy _0[0i32]
  let _3: f64 = call @next(&mut _0)
  _0[0i32] = add copy _2, copy _3
}
// CHECK: fn sums
// CHECK-NEXT: xs[0] += by;
// CHECK-NEXT: xs[0] = xs[0] + next(xs);
`));
  });

  test("a condition that is compared with a boolean is the condition, and lent where nothing writes it", () => {
    expectRust(functions(`
fn @switch(_0:xs: &mut [bool]) -> str role=function {
  _0[0i32] = false
  return "s"
}
fn @shown(_0:xs: &mut [bool], _1:on: bool) -> str role=function {
  let _2: bool = eq copy _1, true
  let _3: bool = ne true, copy _1
  let _4: bool = ne copy _0[0i32], false
  let _5: str = call @switch(&mut _0)
  let _6: str = rt text.format(&_2, &_3, &_4, &_5) : str
  return move _6
}
// CHECK: fn shown
// CHECK-NEXT: let t_3: bool = xs[0];
// CHECK-NEXT: microts::text::format((&on, &!on, &t_3, &switch(xs)))
`));
  });

  test("two parts of an exclusive reference are lent together, and not beside the object it names", () => {
    expectRust(functions(`
fn @both(_0:outer: &mut Outer) -> str role=function {
  let _1:r: &mut Rec = ref mut _0.rec
  _1.x = 1i32
  let _2: i32 = copy _1.x
  let _3: i32 = copy _1.y
  let _4: str = rt text.format(&_2, " ", &_3) : str
  return move _4
}
fn @beside(_0:outer: &mut Outer) -> str role=function {
  let _1:r: &mut Rec = ref mut _0.rec
  _1.x = 1i32
  let _2: i32 = copy _1.x
  let _3: str = rt text.format(&_2, " ", &_0.rec.y) : str
  return move _3
}
// CHECK: fn both
// CHECK: microts::text::format((&r.x, microts::lit(" "), &r.y))
// CHECK: fn beside
// CHECK: let t: i32 = r.x;
// CHECK-NEXT: microts::text::format((&t, microts::lit(" "), &outer.rec.y))
`).replace("entry init", "struct Rec { x: i32, y: i32 }\nstruct Outer { rec: Rec }\nentry init"));
  });

  test("an element is not looked up behind a write that stays, or a report", () => {
    expectRust(withState(`
fn @store(_0:xs: &[i32], _1:i: i32) -> i32 role=function caps=[%main exclusive] {
  let _2: i32 = copy _0[copy _1]
  cap(%main).unit(singleton<main>).cell(count) = 2i32
  return copy _2
}
fn @own(_0:xs: &[i32], _1:i: i32) -> i32 role=function {
  let mut _2:n: i32 = 1i32
  let _3: i32 = copy _0[copy _1]
  _2 = add copy _2, copy _1
  let _4: i32 = add copy _2, copy _2
  let _5: i32 = add copy _4, copy _3
  return copy _5
}
// CHECK: fn store
// CHECK-NEXT: let t: i32 = xs[i as usize];
// CHECK-NEXT: main.count = 2;
// CHECK-NEXT: t
// CHECK: fn own
// CHECK: n = n.wrapping_add(i);
// CHECK-NEXT: n.wrapping_add(n).wrapping_add(xs[i as usize])
`));
  });

  test("a value that only needs memory moves over calls and writes, and a call of the program does not", () => {
    expectRust(withState(`
fn @noted(_0:text: &str) -> i32 role=function caps=[%host exclusive] {
  eval rt host.log(&_0) : unit
  return 1i32
}
fn @entry(_4:n: i32) -> Entry role=function caps=[%main exclusive, %host exclusive] {
  let _0: str = rt text.format("a", &_4) : str
  let _1: str? = make some str? { move _0 }
  let _2: i32 = call @noted("b")
  cap(%main).unit(singleton<main>).cell(count) = 2i32
  let _3: Entry = make struct Entry { note = move _1, size = copy _2, tags = none:[str]? }
  return move _3
}
fn @tags(_0:given: [str]?) -> [str] role=function {
  let mut _1: [str]
  match _0 exhaustive {
    some (_2:payload: [str]) => {
      _1 = move _2
    }
    none => {
      _1 = array<str>[]
    }
  }
  return move _1
}
// CHECK: fn entry
// CHECK-NEXT: let t_3: i32 = noted(host, microts::lit("b"));
// CHECK-NEXT: main.count = 2;
// CHECK-NEXT: Entry { note: Some(microts::text::format((microts::lit("a"), &n))), size: t_3, tags: None }
// CHECK: fn tags
// CHECK-NEXT: given.unwrap_or_default()
`, "struct Entry { note: str?, size: i32, tags: [str]? }"));
  });

  test("a length is asked for elements only in a type that holds it", () => {
    expectRust(functions(`
fn @empty(_0:xs: &[i32]) -> [bool] role=function {
  let _1: i32 = rt seq.length(&_0) : i32
  let _2: bool = eq copy _1, 0i32
  let _3: i32 = rt seq.length(&_0) : i32
  let _4: u8 = cast<u8>(copy _3)
  let _5: bool = eq copy _4, 0u8
  let _6: i32 = rt seq.length(&_0) : i32
  let _7: i64 = cast<i64>(copy _6)
  let _8: bool = gt copy _7, 0i64
  let _9: [bool] = array<bool>[copy _2, copy _5, copy _8]
  return move _9
}
// CHECK: vec![xs.is_empty(), xs.len() as i32 as u8 == 0, !xs.is_empty()]
`));
  });

  test("a variable with the name of a macro imports nothing", () => {
    const output = emitted(functions(`
fn @doubled(_0:vec: i32) -> i32 role=function {
  let _1: i32 = add copy _0, copy _0
  return copy _1
}
`));
    expect(output).toContain("vec.wrapping_add(vec)");
    expect(output).not.toContain("use microts");
  });

  // With a walk over the statement for each temporary this takes minutes.
  test("many temporaries move into one statement", () => {
    const count = 10_000;
    const each = (write: (i: number) => string, separator = "\n") => Array.from({ length: count }, (_, i) => write(i)).join(separator);
    const text = emitted(functions(`
fn @next(_0:n: i32) -> i32 role=function {
  return copy _0
}
fn @table() -> [i32] role=function {
${each((i) => `  let _${i}: i32 = call @next(${i}i32)`)}
  let _${count}: [i32] = array<i32>[${each((i) => `copy _${i}`, ", ")}]
  return move _${count}
}
fn @joined() -> str role=function {
${each((i) => `  let _${i}: i32 = call @next(${i}i32)`)}
  let _${count}: str = rt text.format(${each((i) => `&_${i}`, ", ")}) : str
  return move _${count}
}`));
    expect(text.split("\n").filter((line) => line.startsWith("    let ")).slice(0, 3)).toEqual([]);
    expect(text.match(/next\(\d+\)/g)?.length).toBe(2 * count);
  });

  test("calls keep their order", () => {
    expectRust(functions(`
fn @one(_0:n: i32) -> i32 role=function {
  return copy _0
}
fn @both() -> i32 role=function {
  let _0: i32 = call @one(1i32)
  let _1: i32 = call @one(2i32)
  let _2: i32 = sub copy _1, copy _0
  return copy _2
}
// CHECK:      let t: i32 = one(1);
// CHECK-NEXT: one(2).wrapping_sub(t)
`));
  });

  test("a loop that begins with its exit is a while, and a comparison of floats is negated as a whole", () => {
    expectRust(functions(`
fn @run(mut _0:n: i32, _1:a: f64, _2:b: f64) -> i32 role=function labels=2 {
  loop 'l0 {
    let _3: bool = lt copy _0, 10i32
    let _4: bool = not copy _3
    if copy _4 {
      break 'l0
    }
    _0 = add copy _0, 1i32
  }
  loop 'l1 {
    let _5: bool = lt copy _1, copy _2
    let _6: bool = not copy _5
    if copy _6 {
      _0 = 3i32
    }
    break 'l1
  }
  return copy _0
}
// CHECK:      while n < 10 {
// CHECK-NEXT:     n = n.wrapping_add(1);
// CHECK-NEXT: }
// CHECK:      if !(a < b) {
`));
  });

  test("the branches of an if give a variable its value, and conditions become one", () => {
    expectRust(functions(`
fn @pick(_0:a: bool, _1:n: i32) -> i32 role=function {
  let mut _2: bool
  if copy _0 {
    let _3: bool = gt copy _1, 3i32
    _2 = copy _3
  } else {
    _2 = false
  }
  let mut _4:size: i32
  if copy _2 {
    _4 = 1i32
  } else {
    _4 = 2i32
  }
  let _5: i32 = add copy _4, copy _4
  return copy _5
}
// CHECK:      let size: i32 = if a && n > 3 { 1 } else { 2 };
// CHECK-NEXT: size.wrapping_add(size)
`));
  });

  test("a variable whose elements are only read through an exclusive reference is not mut", () => {
    expectRust(functions(`
fn @second(mut _0:xs: [i32]) -> i32 role=function {
  let mut _1:ys: [i32] = array<i32>[1i32, 2i32]
  let _2: &mut i32 = ref mut _1[1i32]
  let _3: &mut i32 = ref mut _0[1i32]
  let _4: i32 = add copy _2, copy _3
  return copy _4
}
// CHECK:      fn second(xs: Vec<i32>) -> i32 {
// CHECK-NEXT: let ys: Vec<i32> = vec![1, 2];
// CHECK-NEXT: ys[1].wrapping_add(xs[1])
`));
  });

  test("a second name is kept as long as the two values can differ", () => {
    expectRust(functions(`
fn @count(mut _0:n: i32) -> i32 role=function {
  let _1: i32 = copy _0
  let _2: i32 = mul copy _1, copy _1
  let _3:before: i32 = copy _0
  _0 = add copy _0, copy _2
  let _4: i32 = mul copy _3, copy _3
  let _5: i32 = sub copy _0, copy _4
  return copy _5
}
// CHECK:      let before: i32 = n;
// CHECK-NEXT: n = n.wrapping_add(n.wrapping_mul(n));
// CHECK-NEXT: n.wrapping_sub(before.wrapping_mul(before))
`));
  });
});

describe("a reference that is bound again", () => {
  test("a local and a parameter are variables of the function", () => {
    expectRust(functions(`struct Sale { price: i32 }
fn @best(_0:first: &Sale, _1:second: &Sale) -> i32 role=function {
  let _2:best: &Sale
  _2 = ref _0
  let _3: bool = gt copy _1.price, copy _2.price
  if copy _3 {
    _2 = ref _1
  }
  let _4: bool = lt copy _0.price, 0i32
  if copy _4 {
    _0 = ref _1
  }
  let _5: i32 = add copy _0.price, copy _2.price
  return copy _5
}
// CHECK:      fn best(first: &Sale, second: &Sale) -> i32 {
// CHECK-NEXT:     let mut first = first;
// CHECK-NEXT:     let mut best: &Sale = first;
// CHECK:          best = second;
// CHECK:          first = second;
`));
  });
});

describe("a value nobody takes", () => {
  test("has its type where the operands do not name the capacity or the element", () => {
    expectRust(functions(`
fn @unused(_0:text: &str, _1:bytes: [u8], _2:out: &mut [i32], _3:n: i32) -> unit role=function {
  eval rt text.toCap(&_0) : cap<str, 16>
  eval rt seq.toCap(move _1) : cap<[u8], 4>
  eval rt seq.filled(copy _3, none:i32?) : [i32?]
  eval rt seq.push(&mut _2, 1i32) : unit
}
// CHECK: let _: microts::Cap<16> = microts::text::cap_from(text);
// CHECK-NEXT: let _: microts::heapless::Vec<u8, 4> = microts::seq::cap_from(bytes);
// CHECK-NEXT: let _: Vec<Option<i32>> = microts::seq::filled(n, &None);
// CHECK-NEXT: out.push(1);
`));
  });
});

describe("the limit of the stack", () => {
  test("is checked first in each function that can recurse, and in no other", () => {
    expectRust(functions(`fn @down(_0:n: i32) -> i32 role=function {
  let _1: bool = lt copy _0, 1i32
  if copy _1 {
    return 0i32
  }
  let _2: i32 = sub copy _0, 1i32
  let _3: i32 = call @down(copy _2)
  return copy _3
}
fn @start(_0:n: i32) -> i32 role=function {
  let _1: i32 = call @down(copy _0)
  return copy _1
}
// CHECK:      fn down(n: i32) -> i32 {
// CHECK-NEXT:     microts::stack::check();
// CHECK-NEXT:     if n < 1 {
// CHECK:      fn start(n: i32) -> i32 {
// CHECK-NEXT:     down(n)
`));
  });
});
