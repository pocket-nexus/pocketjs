// Options that a callee reads, for an output that has references that can be absent: the
// calls that lend an object in place of a copy, and the ones beside them that keep the copy.

import type { OwnershipCase } from "./cases.ts";
import { MAIN as M, stateProgram } from "./state.ts";

const SIZE = `fn @size(_0:of: Item?) -> i32 role=function {
  let mut _1: i32
  match _0 exhaustive {
    some => {
      let _2: i32 = rt text.length(read _0?.name) : i32
      _1 = add read _2, read _0?.n
    }
    none => {
      _1 = -1i32
    }
  }
  return read _1
}`;

export const optionalReadCases: readonly OwnershipCase[] = [
  {
    name: "an object for a parameter that is read",
    source: stateProgram(
      `${SIZE}
fn @f() -> i32 role=function labels=1 {
  let mut _0: i32 = call @size(none:Item?)
  for 'l0 _1: Item in each read ${M}.cell(items) {
    let _2: Item? = make some Item? { read _1 }
    let _3: i32 = call @size(read _2)
    _0 = add read _0, read _3
  }
  let _4: i32 = call @size(read ${M}.cell(pick))
  _0 = add read _0, read _4
  return read _0
}`,
      ["f"],
    ),
    after: `fn @size(_0:of: &?Item?) -> i32 role=function {
  let mut _1: i32
  match _0 exhaustive {
    some (_3:payload: &Item) => {
      let _2: i32 = rt text.length(&_3.name) : i32
      _1 = add copy _2, copy _3.n
    }
    none => {
      _1 = -1i32
    }
  }
  return copy _1
}
fn @f() -> i32 role=function caps=[%main shared] labels=1 {
  let mut _0: i32 = call @size(none:Item?)
  for 'l0 _1: &Item in each &${M}.cell(items) {
    let _2: i32 = call @size(&_1)
    _0 = add copy _0, copy _2
  }
  let _3: i32 = call @size(&${M}.cell(pick))
  _0 = add copy _0, copy _3
  return copy _0
}`,
    clones: [],
  },
  {
    name: "an object that is handed on for reading, twice",
    source: stateProgram(
      `${SIZE}
fn @both(_0:of: Item?) -> i32 role=function {
  let _1: i32 = call @size(read _0)
  let _2: i32 = call @size(read _0)
  let _3: i32 = add read _1, read _2
  return read _3
}
fn @f() -> i32 role=function {
  let _0: Item? = make some Item? { read ${M}.cell(current) }
  let _1: i32 = call @both(read _0)
  return read _1
}`,
      ["f"],
    ),
    after: `fn @size(_0:of: &?Item?) -> i32 role=function {
  let mut _1: i32
  match _0 exhaustive {
    some (_3:payload: &Item) => {
      let _2: i32 = rt text.length(&_3.name) : i32
      _1 = add copy _2, copy _3.n
    }
    none => {
      _1 = -1i32
    }
  }
  return copy _1
}
fn @both(_0:of: &?Item?) -> i32 role=function {
  let _1: i32 = call @size(&_0)
  let _2: i32 = call @size(&_0)
  let _3: i32 = add copy _1, copy _2
  return copy _3
}
fn @f() -> i32 role=function caps=[%main shared] {
  let _0: i32 = call @both(&${M}.cell(current))
  return copy _0
}`,
    clones: [],
  },
  {
    name: "a callee that writes where the object came from",
    source: stateProgram(
      `fn @renamed(_0:of: Item?) -> i32 role=function {
  ${M}.cell(current).name = "longer than before"
  let mut _1: i32 = 0i32
  match _0 exhaustive {
    some => {
      _1 = rt text.length(read _0?.name) : i32
    }
    none => {
    }
  }
  return read _1
}
fn @f() -> i32 role=function {
  let _0: Item? = make some Item? { read ${M}.cell(current) }
  let _1: i32 = call @renamed(read _0)
  return read _1
}`,
      ["f"],
    ),
    after: `fn @renamed(_0:of: &Item?) -> i32 role=function caps=[%main exclusive] {
  ${M}.cell(current).name = "longer than before"
  let mut _1: i32 = 0i32
  match _0 exhaustive {
    some (_2:payload: &Item) => {
      _1 = rt text.length(&_2.name) : i32
    }
    none => {
    }
  }
  return copy _1
}
fn @f() -> i32 role=function caps=[%main exclusive] {
  let _2:value: Item = clone[borrowed-source](&${M}.cell(current))
  let _0: Item? = make some Item? { move _2 }
  let _1: i32 = call @renamed(&_0)
  return copy _1
}`,
    clones: ["f borrowed-source"],
  },
  {
    name: "a callee that keeps the option",
    source: stateProgram(
      `fn @keep(_0:of: Item?) -> i32 role=function {
  ${M}.cell(pick) = read _0
  let mut _1: i32 = 0i32
  match _0 exhaustive {
    some => {
      _1 = read _0?.n
    }
    none => {
    }
  }
  return read _1
}
fn @f() -> i32 role=function {
  let _0: Item? = make some Item? { read ${M}.cell(current) }
  let _1: i32 = call @keep(read _0)
  return read _1
}`,
      ["f"],
    ),
    after: `fn @keep(_0:of: Item?) -> i32 role=function caps=[%main exclusive] {
  ${M}.cell(pick) = clone[live-after-consume](&_0)
  let mut _1: i32 = 0i32
  match _0 exhaustive {
    some (_2:payload: &Item) => {
      _1 = copy _2.n
    }
    none => {
    }
  }
  return copy _1
}
fn @f() -> i32 role=function caps=[%main exclusive] {
  let _2:value: Item = clone[borrowed-source](&${M}.cell(current))
  let _0: Item? = make some Item? { move _2 }
  let _1: i32 = call @keep(move _0)
  return copy _1
}`,
    clones: ["keep live-after-consume", "f borrowed-source"],
  },
  {
    name: "an option that two calls get",
    source: stateProgram(
      `${SIZE}
fn @f() -> i32 role=function {
  let _0: Item? = make some Item? { read ${M}.cell(current) }
  let _1: i32 = call @size(read _0)
  let _2: i32 = call @size(read _0)
  let _3: i32 = add read _1, read _2
  return read _3
}`,
      ["f"],
    ),
    after: `fn @size(_0:of: &Item?) -> i32 role=function {
  let mut _1: i32
  match _0 exhaustive {
    some (_3:payload: &Item) => {
      let _2: i32 = rt text.length(&_3.name) : i32
      _1 = add copy _2, copy _3.n
    }
    none => {
      _1 = -1i32
    }
  }
  return copy _1
}
fn @f() -> i32 role=function caps=[%main shared] {
  let _4:value: Item = clone[borrowed-source](&${M}.cell(current))
  let _0: Item? = make some Item? { move _4 }
  let _1: i32 = call @size(&_0)
  let _2: i32 = call @size(&_0)
  let _3: i32 = add copy _1, copy _2
  return copy _3
}`,
    clones: ["f borrowed-source"],
  },
  {
    name: "a call that also writes the object",
    source: stateProgram(
      `fn @moved(_0:of: Item?, _1:to: &mut Item) -> i32 role=function {
  _1.n = add read _1.n, 1i32
  let mut _2: i32 = 0i32
  match _0 exhaustive {
    some => {
      _2 = read _0?.n
    }
    none => {
    }
  }
  return read _2
}
fn @f() -> i32 role=function {
  let mut _0: Item = call @item("x", 4i32)
  let _1: Item? = make some Item? { read _0 }
  let _2: i32 = call @moved(read _1, read _0)
  let _3: i32 = add read _2, read _0.n
  return read _3
}`,
      ["f"],
    ),
    after: `fn @moved(_0:of: &Item?, _1:to: &mut Item) -> i32 role=function {
  _1.n = add copy _1.n, 1i32
  let mut _2: i32 = 0i32
  match _0 exhaustive {
    some (_3:payload: &Item) => {
      _2 = copy _3.n
    }
    none => {
    }
  }
  return copy _2
}
fn @f() -> i32 role=function {
  let mut _0: Item = call @item("x", 4i32)
  let _4:value: Item = clone[live-after-consume](&_0)
  let _1: Item? = make some Item? { move _4 }
  let _2: i32 = call @moved(&_1, &mut _0)
  let _3: i32 = add copy _2, copy _0.n
  return copy _3
}`,
    clones: ["f live-after-consume"],
  },
  {
    name: "a function that hands the option to one that compares it as a whole",
    source: stateProgram(
      `fn @same(_0:of: str?, _1:with: str?) -> bool role=function {
  let _2: bool = rt val.equals(read _0, read _1) : bool
  return read _2
}
fn @named(_0:of: str?) -> bool role=function {
  let _1: str? = make some str? { "now" }
  let _2: bool = call @same(read _0, read _1)
  return read _2
}
fn @f() -> bool role=function {
  let _0: str? = make some str? { read ${M}.cell(current).name }
  let _1: bool = call @named(read _0)
  return read _1
}`,
      ["f"],
    ),
    after: `fn @same(_0:of: &str?, _1:with: &str?) -> bool role=function {
  let _2: bool = rt val.equals(&_0, &_1) : bool
  return copy _2
}
fn @named(_0:of: &str?) -> bool role=function {
  let _1: str? = make some str? { "now" }
  let _2: bool = call @same(&_0, &_1)
  return copy _2
}
fn @f() -> bool role=function caps=[%main shared] {
  let _2:value: str = clone[borrowed-source](&${M}.cell(current).name)
  let _0: str? = make some str? { move _2 }
  let _1: bool = call @named(&_0)
  return copy _1
}`,
    clones: ["f borrowed-source"],
  },
  {
    name: "an object that moves before the call",
    source: stateProgram(
      `${SIZE}
fn @f() -> i32 role=function {
  let _0: Item = call @item("x", 4i32)
  let _1: Item? = make some Item? { read _0 }
  let _2: [Item] = array<Item>[read _0]
  let _3: i32 = call @size(read _1)
  ${M}.cell(items) = read _2
  return read _3
}`,
      ["f"],
    ),
    after: `fn @size(_0:of: &Item?) -> i32 role=function {
  let mut _1: i32
  match _0 exhaustive {
    some (_3:payload: &Item) => {
      let _2: i32 = rt text.length(&_3.name) : i32
      _1 = add copy _2, copy _3.n
    }
    none => {
      _1 = -1i32
    }
  }
  return copy _1
}
fn @f() -> i32 role=function caps=[%main exclusive] {
  let _0: Item = call @item("x", 4i32)
  let _4:value: Item = clone[live-after-consume](&_0)
  let _1: Item? = make some Item? { move _4 }
  let _2: [Item] = array<Item>[move _0]
  let _3: i32 = call @size(&_1)
  ${M}.cell(items) = move _2
  return copy _3
}`,
    clones: ["f live-after-consume"],
  },
];
