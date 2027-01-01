// Statements and right-hand sides.

import { describe, test } from "bun:test";
import { expectRust, functions, withState } from "./kit.ts";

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
// CHECK: let sum: u8 = a.wrapping_add(b);
// CHECK: let product: i64 = c.wrapping_mul(3);
// CHECK: let negated: i64 = c.wrapping_neg();
// CHECK: let left: u8 = a.wrapping_shl(b as u32);
// CHECK: let right: i64 = c.wrapping_shr(65);
// CHECK: let logical: i64 = (c as u64).wrapping_shr(d as u32) as i64;
// CHECK: let bits: u8 = a ^ 255
// CHECK: let least: i32 = (-2147483648i32).wrapping_sub(1);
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
// CHECK: let x: f64 = a % b;
// CHECK: let y: f32 = s / 3.0
// CHECK: let z: f64 = -a;
// CHECK-NEXT: x <= z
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
// CHECK:      let taken: String = microts::val::take(&mut xs[0]);
// CHECK-NEXT: let old: String = core::mem::replace(&mut xs[1], taken);
// CHECK-NEXT: let copied: String = String::from(text);
// CHECK-NEXT: let all: Vec<String> = xs.to_vec();
// CHECK-NEXT: let first: &str = &xs[0];
// CHECK-NEXT: microts::seq::push(xs, old);
// CHECK-NEXT: all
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
// CHECK:      let parts: Vec<String> = vec![String::from("a"), String::new()];
// CHECK-NEXT: length("lent", String::from("owned"))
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
// CHECK-NEXT: host.log(a);
// CHECK-NEXT: let copy: String = String::from(a);
// CHECK-NEXT: let mut out: String = microts::text::format(("n=1:", &n));
// CHECK-NEXT: microts::text::append(&mut out, (a,));
`));
  });

  test("an operand inside the place a call writes is read before the reference is made", () => {
    expectRust(functions(`
fn @grow(_0:xs: &mut [i32]) -> unit role=function {
  eval rt seq.push(&mut _0, copy _0[0i32]) : unit
}
// CHECK:      let value: i32 = xs[0];
// CHECK-NEXT: microts::seq::push(xs, value);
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
// CHECK-NEXT:     let zero: bool = n == 0;
// CHECK-NEXT:     if zero {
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
// CHECK:      for (i, name) in names.iter().enumerate() {
// CHECK-NEXT:     let i = i as i32;
// CHECK:      for n in ns.iter().copied() {}
// CHECK:      for (at, slot) in ns.iter_mut().enumerate() {
// CHECK-NEXT:     *slot = 0;
// CHECK:      for own in names {}
// CHECK:      for back in (1..4).rev() {}
`));
  });

  test("a sort gives the comparison to the runtime", () => {
    expectRust(functions(`
fn @sort(_0:xs: &mut [i32]) -> unit role=function {
  sortBy _0 (_1:a: &i32, _2:b: &i32) -> _3:order: i32 {
    _3 = sub copy _1, copy _2
  }
}
// CHECK: microts::seq::sort_by(xs, |a, b| (*a).wrapping_sub(*b));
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
// CHECK: microts::trap::stop(microts::trap::Reason::Throw, "zero");
// CHECK: microts::trap::stop(microts::trap::Reason::Throw, &text);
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
// CHECK-NEXT:         Step::Add { by, ref label } => by,
// CHECK-NEXT:         Step::Twice => 2,
// CHECK-NEXT:         Step::Stop => 0,
// CHECK:      fn write(step: &mut Step) {
// CHECK-NEXT:     if let Step::Add { label, .. } = &mut *step {
// CHECK-NEXT:         *label = String::new();
// CHECK-NEXT:     }
// CHECK-NEXT: }
// CHECK:      fn own(step: Step) -> String {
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
// CHECK-NEXT:     "a" => {
// CHECK:      match &t[..] {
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
// CHECK:      let Some(lent) = text else {
// CHECK-NEXT:     microts::trap::stop(microts::trap::Reason::AssertPresent, "")
// CHECK-NEXT: };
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
