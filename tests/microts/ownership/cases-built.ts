// Objects that are built from copies and used for their parts only, and the ones beside them
// that have to stay whole or keep a copy.

import type { OwnershipCase } from "./cases.ts";
import { MAIN as M, OTHER as O, stateProgram } from "./state.ts";

const BUILT = `let _0: str = read ${M}.cell(current).name
  let _1: [str] = array<str>[]
  let _2: Item = make struct Item { name = read _0, tags = read _1, n = 3i32 }`;

export const builtCases: readonly OwnershipCase[] = [
  {
    name: "an object that a function inspects",
    source: stateProgram(
      `fn @size(_0: Item) -> i32 role=function {
  let _1: i32 = rt text.length(read _0.name) : i32
  let _2: i32 = add read _1, read _0.n
  return read _2
}
fn @f() -> i32 role=function {
  ${BUILT}
  let _3: i32 = call @size(read _2)
  return read _3
}`,
      ["f"],
    ),
    after: `fn @size(_0: &Item) -> i32 role=function {
  let _1: i32 = rt text.length(&_0.name) : i32
  let _2: i32 = add copy _1, copy _0.n
  return copy _2
}
fn @f() -> i32 role=function caps=[%main shared] {
  let _0: &str = ref ${M}.cell(current).name
  let _1: [str] = array<str>[]
  let _3:name: &str = ref _0
  let _4:tags: [str] = move _1
  let _5:n: i32 = 3i32
  let _2: i32 = call @size.parts(&_3, copy _5)
  return copy _2
}
fn @size.parts(_2:name: &str, _3:n: i32) -> i32 role=function {
  let _0: i32 = rt text.length(&_2) : i32
  let _1: i32 = add copy _0, copy _3
  return copy _1
}`,
    clones: [],
  },
  {
    name: "a part that is read after the write of its source",
    source: stateProgram(
      `fn @f() -> i32 role=function {
  ${BUILT}
  eval rt text.append(read ${M}.cell(current).name, "other") : unit
  let _3: i32 = rt text.length(read _2.name) : i32
  return read _3
}`,
      ["f"],
    ),
    after: `fn @f() -> i32 role=function caps=[%main exclusive] {
  let _0: &str = ref ${M}.cell(current).name
  let _1: [str] = array<str>[]
  let _4:value: str = clone[borrowed-source](&_0)
  let _2: Item = make struct Item { name = move _4, tags = move _1, n = 3i32 }
  eval rt text.append(&mut ${M}.cell(current).name, "other") : unit
  let _3: i32 = rt text.length(&_2.name) : i32
  return copy _3
}`,
    clones: ["f borrowed-source"],
  },
  {
    name: "a part that is read for the last time before the write of its source",
    source: stateProgram(
      `fn @f() -> i32 role=function {
  ${BUILT}
  let _3: i32 = rt text.length(read _2.name) : i32
  eval rt text.append(read ${M}.cell(current).name, "other") : unit
  return read _3
}`,
      ["f"],
    ),
    after: `fn @f() -> i32 role=function caps=[%main exclusive] {
  let _0: &str = ref ${M}.cell(current).name
  let _1: [str] = array<str>[]
  let _3:name: &str = ref _0
  let _4:tags: [str] = move _1
  let _5:n: i32 = 3i32
  let _2: i32 = rt text.length(&_3) : i32
  eval rt text.append(&mut ${M}.cell(current).name, "other") : unit
  return copy _2
}`,
    clones: [],
  },
  {
    name: "a reference to an object, in a function that writes where a part came from",
    source: stateProgram(
      `fn @sizeAfter(_0: &Item) -> i32 role=function {
  ${M}.cell(current).name = "other"
  let _1: i32 = rt text.length(read _0.name) : i32
  return read _1
}
fn @f() -> i32 role=function {
  ${BUILT}
  let _3: i32 = call @sizeAfter(read _2)
  return read _3
}`,
      ["f"],
    ),
    after: `fn @sizeAfter(_0: &Item) -> i32 role=function caps=[%main exclusive] {
  ${M}.cell(current).name = "other"
  let _1: i32 = rt text.length(&_0.name) : i32
  return copy _1
}
fn @f() -> i32 role=function caps=[%main exclusive] {
  let _0: &str = ref ${M}.cell(current).name
  let _1: [str] = array<str>[]
  let _4:value: str = clone[borrowed-source](&_0)
  let _2: Item = make struct Item { name = move _4, tags = move _1, n = 3i32 }
  let _3: i32 = call @sizeAfter(&_2)
  return copy _3
}`,
    clones: ["f borrowed-source"],
  },
  {
    name: "a value, in a function that writes where a part came from",
    source: stateProgram(
      `fn @sizeAfter(_0: Item) -> i32 role=function {
  let _1: i32 = rt text.length(read _0.name) : i32
  ${M}.cell(current).name = "other"
  return read _1
}
fn @f() -> i32 role=function {
  ${BUILT}
  let _3: i32 = call @sizeAfter(read _2)
  return read _3
}`,
      ["f"],
    ),
    after: `fn @sizeAfter(_0: &Item) -> i32 role=function caps=[%main exclusive] {
  let _1: i32 = rt text.length(&_0.name) : i32
  ${M}.cell(current).name = "other"
  return copy _1
}
fn @f() -> i32 role=function caps=[%main exclusive] {
  let _0: &str = ref ${M}.cell(current).name
  let _1: [str] = array<str>[]
  let _3:name: &str = ref _0
  let _4:tags: [str] = move _1
  let _5:n: i32 = 3i32
  let _2: i32 = call @sizeAfter.parts.in_name()
  return copy _2
}
fn @sizeAfter.parts(_1:name: &str) -> i32 role=function caps=[%main exclusive] {
  let _0: i32 = rt text.length(&_1) : i32
  ${M}.cell(current).name = "other"
  return copy _0
}
fn @sizeAfter.parts.in_name() -> i32 role=function caps=[%main exclusive] {
  let _1:name: &str = ref ${M}.cell(current).name
  let _0: i32 = rt text.length(&_1) : i32
  ${M}.cell(current).name = "other"
  return copy _0
}`,
    clones: [],
  },
  {
    name: "an object that gives a part to a function and is stored whole",
    source: stateProgram(
      `fn @f() -> i32 role=function {
  ${BUILT}
  let _3: i32 = rt text.length(read _2.name) : i32
  eval rt seq.push(read ${O}.cell(archive), read _2) : unit
  return read _3
}`,
      ["f"],
    ),
    after: `fn @f() -> i32 role=function caps=[%main shared, %other exclusive] {
  let _0: &str = ref ${M}.cell(current).name
  let _1: [str] = array<str>[]
  let _4:value: str = clone[borrowed-source](&_0)
  let _2: Item = make struct Item { name = move _4, tags = move _1, n = 3i32 }
  let _3: i32 = rt text.length(&_2.name) : i32
  eval rt seq.push(&mut ${O}.cell(archive), move _2) : unit
  return copy _3
}`,
    clones: ["f borrowed-source"],
  },
  {
    name: "a tuple with a part that leaves it",
    source: stateProgram(
      `fn @f() -> i32 role=function {
  let _0: str = read ${M}.cell(current).name
  let _1: str = read ${M}.cell(items)[0i32].name
  let _2: (str, i32, str) = make tuple (str, i32, str) { read _0, 1i32, read _1 }
  ${O}.cell(label) = read _2.2
  let _3: i32 = rt text.length(read _2.0) : i32
  return read _3
}`,
      ["f"],
    ),
    after: `fn @f() -> i32 role=function caps=[%main shared, %other exclusive] {
  let _0: &str = ref ${M}.cell(current).name
  let _1: &str = ref ${M}.cell(items)[0i32].name
  let _3:part: &str = ref _0
  let _4:part: &str = ref _1
  let _5:part: i32 = 1i32
  ${O}.cell(label) = clone[borrowed-source](&_4)
  let _2: i32 = rt text.length(&_3) : i32
  return copy _2
}`,
    clones: ["f borrowed-source"],
  },
  {
    name: "an object that a turn of a loop builds again",
    source: stateProgram(
      `fn @f() -> i32 role=function labels=1 {
  let mut _0: i32 = 0i32
  for 'l0 _1: Item in each read ${M}.cell(items) {
    let _2: str = read _1.name
    let _3: (str, i32) = make tuple (str, i32) { read _2, read _1.n }
    let _4: i32 = rt text.length(read _3.0) : i32
    _0 = add read _0, read _4
    _0 = add read _0, read _3.1
  }
  return read _0
}`,
      ["f"],
    ),
    after: `fn @f() -> i32 role=function caps=[%main shared] labels=1 {
  let mut _0: i32 = 0i32
  for 'l0 _1: &Item in each &${M}.cell(items) {
    let _2: &str = ref _1.name
    let _4:part: &str = ref _2
    let _5:part: i32 = copy _1.n
    let _3: i32 = rt text.length(&_4) : i32
    _0 = add copy _0, copy _3
    _0 = add copy _0, copy _5
  }
  return copy _0
}`,
    clones: [],
  },
];
