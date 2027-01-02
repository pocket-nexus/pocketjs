// Objects that can be absent and that a callee writes, for an output that has references that
// can be absent: the flags and places that become one reference, and the ones that stay two.

import { optionalReadCases } from "./cases-optional-reads.ts";
import type { OwnershipCase } from "./cases.ts";
import { MAIN as M, stateProgram } from "./state.ts";

/** Counts the item, when there is one, and adds a tag. */
const MARK = `fn @mark(_0:text: str, _1:toPresent: bool, _2:to: &mut Item) -> i32 role=function {
  let _3: bool = not read _1
  if read _3 {
    return -1i32
  }
  eval rt seq.push(read _2.tags, read _0) : unit
  _2.n = add read _2.n, 1i32
  return read _2.n
}`;
export const optionalCases: readonly OwnershipCase[] = [
  ...optionalReadCases,
  {
    name: "a written object that one call leaves out",
    source: stateProgram(
      `${MARK}
fn @f() -> i32 role=function {
  let mut _0:absent: Item = rt val.default() : Item
  let _1: i32 = call @mark("a", false, read _0)
  let mut _2: Item = call @item("x", 1i32)
  let _3: i32 = call @mark("b", true, read _2)
  let _4: i32 = add read _1, read _3
  return read _4
}`,
      ["f"],
    ),
    after: `fn @mark(_0:text: str, _1:to: &mut ?Item?) -> i32 role=function {
  match _1 exhaustive {
    some => {
    }
    none => {
      return -1i32
    }
  }
  unwrap some (_2:to: &mut Item) = _1 else trap assert-present
  eval rt seq.push(&mut _2.tags, move _0) : unit
  _2.n = add copy _2.n, 1i32
  return copy _2.n
}
fn @f() -> i32 role=function {
  let _0: i32 = call @mark("a", none:Item?)
  let mut _1: Item = call @item("x", 1i32)
  let _2: i32 = call @mark("b", &mut _1)
  let _3: i32 = add copy _0, copy _2
  return copy _3
}`,
    clones: [],
  },
  {
    name: "a written object that is handed on twice, and is there when a stored option has a value",
    source: stateProgram(
      `fn @bump(_0:toPresent: bool, _1:to: &mut Item) -> unit role=function {
  if read _0 {
    _1.n = add read _1.n, 1i32
  }
}
fn @again(_0:toPresent: bool, _1:to: &mut Item, _2:left: i32) -> bool role=function {
  eval call @bump(read _0, read _1)
  let _3: bool = gt read _2, 0i32
  if read _3 {
    let _4: i32 = sub read _2, 1i32
    eval call @again(read _0, read _1, read _4)
  }
  return read _0
}
fn @f() -> bool role=function {
  let mut _0: bool
  match ${M}.cell(pick) exhaustive {
    some => {
      _0 = true
    }
    none => {
      _0 = false
    }
  }
  let mut _1: bool
  if read _0 {
    _1 = call @again(true, read ${M}.cell(pick)?, 3i32)
  } else {
    let mut _2:absent: Item = rt val.default() : Item
    _1 = call @again(false, read _2, 3i32)
  }
  ${M}.cell(pick) = none:Item?
  return read _1
}`,
      ["f"],
    ),
    after: `fn @bump(_0:to: &mut ?Item?) -> unit role=function {
  match _0 exhaustive {
    some (_1:to: &mut Item) => {
      _1.n = add copy _1.n, 1i32
    }
    none => {
    }
  }
}
fn @again(_1:to: &mut ?Item?, _2:left: i32) -> bool role=function {
  let mut _0:toPresent: bool
  match _1 exhaustive {
    some => {
      _0 = true
    }
    none => {
      _0 = false
    }
  }
  eval call @bump(&mut _1)
  let _3: bool = gt copy _2, 0i32
  if copy _3 {
    let _4: i32 = sub copy _2, 1i32
    eval call @again(&mut _1, copy _4)
  }
  return copy _0
}
fn @f() -> bool role=function caps=[%main exclusive] {
  let mut _0: bool
  match ${M}.cell(pick) exhaustive {
    some => {
      _0 = true
    }
    none => {
      _0 = false
    }
  }
  let mut _1: bool
  if copy _0 {
    unwrap some (_2:payload: &mut Item) = ${M}.cell(pick) else trap assert-present
    _1 = call @again(&mut _2, 3i32)
  } else {
    _1 = call @again(none:Item?, 3i32)
  }
  ${M}.cell(pick) = none:Item?
  return copy _1
}`,
    clones: [],
  },
  {
    name: "a callee that fills the object where there is none",
    source: stateProgram(
      `fn @fill(_0:toPresent: bool, _1:to: &mut Item) -> i32 role=function {
  let _2: bool = not read _0
  if read _2 {
    _1 = call @item("made", 1i32)
  }
  _1.n = add read _1.n, 1i32
  return read _1.n
}
fn @f() -> i32 role=function {
  let mut _0:absent: Item = rt val.default() : Item
  let _1: i32 = call @fill(false, read _0)
  return read _1
}`,
      ["f"],
    ),
    after: `fn @fill(_0:toPresent: bool, _1:to: &mut Item) -> i32 role=function {
  let _2: bool = not copy _0
  if copy _2 {
    _1 = call @item("made", 1i32)
  }
  _1.n = add copy _1.n, 1i32
  return copy _1.n
}
fn @f() -> i32 role=function {
  let mut _0:absent: Item = rt val.default() : Item
  let _1: i32 = call @fill(false, &mut _0)
  return copy _1
}`,
    clones: [],
  },
  {
    name: "a flag that the callee changes",
    source: stateProgram(
      `fn @first(mut _0:toPresent: bool, _1:to: &mut Item) -> i32 role=function labels=1 {
  let mut _2: i32 = 0i32
  loop 'l0 {
    if read _0 {
      _1.n = add read _1.n, 1i32
      _0 = false
    } else {
      break 'l0
    }
    _2 = add read _2, 1i32
  }
  return read _2
}
fn @f() -> i32 role=function {
  let mut _0:absent: Item = rt val.default() : Item
  let _1: i32 = call @first(false, read _0)
  let _2: i32 = call @first(true, read ${M}.cell(current))
  let _3: i32 = add read _1, read _2
  return read _3
}`,
      ["f"],
    ),
    after: `fn @first(mut _0:toPresent: bool, _1:to: &mut Item) -> i32 role=function labels=1 {
  let mut _2: i32 = 0i32
  loop 'l0 {
    if copy _0 {
      _1.n = add copy _1.n, 1i32
      _0 = false
    } else {
      break 'l0
    }
    _2 = add copy _2, 1i32
  }
  return copy _2
}
fn @f() -> i32 role=function caps=[%main exclusive] {
  let mut _0:absent: Item = rt val.default() : Item
  let _1: i32 = call @first(false, &mut _0)
  let _2: i32 = call @first(true, &mut ${M}.cell(current))
  let _3: i32 = add copy _1, copy _2
  return copy _3
}`,
    clones: [],
  },
];
