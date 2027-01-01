// Values that move, are copied, are taken out of their storage or change in place.

import type { OwnershipCase } from "./cases.ts";
import { MAIN as M, OTHER as O, stateProgram } from "./state.ts";

const POINTS = `mir phase=repr-selected dialect=solid
struct Point { x: i32, y: i32 }
cap %main unit main
unit main {
  kind module
  storage singleton
  cap %main
  cells at, path
  setup @main.setup
  dispose @main.dispose
}
cell at: Point unit main kind plain
cell path: [Point] unit main kind plain
export state at = at
export fn f = @f
entry init=@init
fn @init() -> unit role=entry {
  eval call @main.setup()
}
fn @main.setup() -> unitref<main> role=unit-setup {
  let _0: Point = make struct Point { x = 1i32, y = 2i32 }
  ${M}.cell(at) = read _0
  ${M}.cell(path) = array<Point>[read _0]
  return singleton<main>
}
fn @main.dispose(_0: unitref<main>) -> unit role=unit-dispose {}`;

export const valueCases: readonly OwnershipCase[] = [
  {
    name: "state of bitwise copies",
    source: `${POINTS}
fn @step(_0: Point, _1: i32) -> Point role=function {
  let _2: i32 = add read _0.x, read _1
  let _3: Point = make struct Point { x = read _2, y = read _0.y }
  return read _3
}
fn @f() -> i32 role=function {
  let _0: Point = read ${M}.cell(at)
  let _1: Point = call @step(read _0, 4i32)
  eval rt seq.push(read ${M}.cell(path), read _0) : unit
  ${M}.cell(at) = read _1
  ${M}.cell(path)[0i32] = read _1
  return read ${M}.cell(path)[1i32].x
}`,
    after: `fn @step(_0: Point, _1: i32) -> Point role=function {
  let _2: i32 = add copy _0.x, copy _1
  let _3: Point = make struct Point { x = copy _2, y = copy _0.y }
  return copy _3
}
fn @f() -> i32 role=function caps=[%main exclusive] {
  let _0: Point = copy ${M}.cell(at)
  let _1: Point = call @step(copy _0, 4i32)
  eval rt seq.push(&mut ${M}.cell(path), copy _0) : unit
  ${M}.cell(at) = copy _1
  ${M}.cell(path)[0i32] = copy _1
  return copy ${M}.cell(path)[1i32].x
}`,
    clones: [],
  },
  {
    name: "a value through a chain of functions",
    source: stateProgram(
      `fn @store(_0: Item) -> unit role=function {
  eval rt seq.push(read ${M}.cell(items), read _0) : unit
}
fn @forward(_0: Item) -> unit role=function {
  eval call @store(read _0)
}
fn @size(_0: Item) -> i32 role=function {
  let _1: i32 = rt seq.length(read _0.tags) : i32
  return read _1
}
fn @f() -> i32 role=function {
  let _0: Item = call @item("new", 1i32)
  let _1: i32 = call @size(read _0)
  eval call @forward(read _0)
  return read _1
}`,
      ["f"],
    ),
    after: `fn @store(_0: Item) -> unit role=function caps=[%main exclusive] {
  eval rt seq.push(&mut ${M}.cell(items), move _0) : unit
}
fn @forward(_0: Item) -> unit role=function caps=[%main exclusive] {
  eval call @store(move _0)
}
fn @size(_0: &Item) -> i32 role=function {
  let _1: i32 = rt seq.length(&_0.tags) : i32
  return copy _1
}
fn @f() -> i32 role=function caps=[%main exclusive] {
  let _0: Item = call @item("new", 1i32)
  let _1: i32 = call @size(&_0)
  eval call @forward(move _0)
  return copy _1
}`,
    clones: [],
  },
  {
    name: "a parameter that one path stores",
    source: stateProgram(
      `fn @keep(_0: Item, _1: bool) -> i32 role=function {
  if read _1 {
    ${M}.cell(current) = read _0
  }
  return read _0.n
}
fn @f() -> i32 role=function {
  let _0: i32 = call @keep(read ${O}.cell(archive)[1i32], true)
  return read _0
}`,
      ["f"],
    ),
    after: `fn @keep(_0: Item, _1: bool) -> i32 role=function caps=[%main exclusive] {
  if copy _1 {
  ${M}.cell(current) = clone[live-after-consume](&_0)
  }
  return copy _0.n
}
fn @f() -> i32 role=function caps=[%main exclusive, %other shared] {
  let _1:value: Item = clone[borrowed-source](&${O}.cell(archive)[1i32])
  let _0: i32 = call @keep(move _1, true)
  return copy _0
}`,
    clones: ["keep live-after-consume", "f borrowed-source"],
  },
  {
    name: "a part of a parameter that is stored",
    source: stateProgram(
      `fn @label(_0: Item) -> unit role=function {
  ${O}.cell(label) = read _0.name
}
fn @f() -> i32 role=function {
  let _0: Item = call @item("x", 1i32)
  eval call @label(read _0)
  return read _0.n
}`,
      ["f"],
    ),
    after: `fn @label(_0: &Item) -> unit role=function caps=[%other exclusive] {
  ${O}.cell(label) = clone[borrowed-source](&_0.name)
}
fn @f() -> i32 role=function caps=[%other exclusive] {
  let _0: Item = call @item("x", 1i32)
  eval call @label(&_0)
  return copy _0.n
}`,
    clones: ["label borrowed-source"],
  },
  {
    name: "an element that is stored elsewhere",
    source: stateProgram(
      `fn @f() -> i32 role=function {
  ${M}.cell(current) = read ${M}.cell(items)[1i32]
  return read ${M}.cell(current).n
}`,
      ["f"],
    ),
    after: `fn @f() -> i32 role=function caps=[%main exclusive] {
  ${M}.cell(current) = clone[borrowed-source](&${M}.cell(items)[1i32])
  return copy ${M}.cell(current).n
}`,
    clones: ["f borrowed-source"],
  },
  {
    name: "a swap",
    source: stateProgram(
      `fn @f() -> i32 role=function {
  let _0: str = read ${M}.cell(current).name
  ${M}.cell(current).name = read ${O}.cell(label)
  ${O}.cell(label) = read _0
  return 0i32
}`,
      ["f"],
    ),
    after: `fn @f() -> i32 role=function caps=[%main exclusive, %other exclusive] {
  let _0: str = take ${M}.cell(current).name
  ${M}.cell(current).name = take ${O}.cell(label)
  ${O}.cell(label) = move _0
  return 0i32
}`,
    clones: [],
  },
  {
    name: "two elements that change places",
    source: stateProgram(
      `fn @f() -> i32 role=function {
  let _0: Item = read ${M}.cell(items)[0i32]
  ${M}.cell(items)[0i32] = read ${M}.cell(items)[2i32]
  ${M}.cell(items)[2i32] = read _0
  return read ${M}.cell(items)[0i32].n
}`,
      ["f"],
    ),
    after: `fn @f() -> i32 role=function caps=[%main exclusive] {
  let _0: Item = take ${M}.cell(items)[0i32]
  ${M}.cell(items)[0i32] = take ${M}.cell(items)[2i32]
  ${M}.cell(items)[2i32] = move _0
  return copy ${M}.cell(items)[0i32].n
}`,
    clones: [],
  },
  {
    name: "updates in place",
    source: stateProgram(
      `fn @f() -> i32 role=function {
  ${M}.cell(count) = add read ${M}.cell(count), 1i32
  ${M}.cell(items)[1i32].n = mul read ${M}.cell(items)[1i32].n, 3i32
  ${O}.cell(label) = rt text.format(read ${O}.cell(label), "!") : str
  eval rt seq.push(read ${M}.cell(current).tags, "late") : unit
  return read ${M}.cell(items)[1i32].n
}`,
      ["f"],
    ),
    after: `fn @f() -> i32 role=function caps=[%main exclusive, %other exclusive] {
  ${M}.cell(count) = add copy ${M}.cell(count), 1i32
  ${M}.cell(items)[1i32].n = mul copy ${M}.cell(items)[1i32].n, 3i32
  ${O}.cell(label) = rt text.format(&${O}.cell(label), "!") : str
  eval rt seq.push(&mut ${M}.cell(current).tags, "late") : unit
  return copy ${M}.cell(items)[1i32].n
}`,
    clones: [],
  },
  {
    name: "a loop over an array nobody needs again",
    source: stateProgram(
      `fn @f() -> i32 role=function {
  let _0: Item = call @item("x", 1i32)
  let _1: Item = call @item("y", 2i32)
  let _2: [Item] = array<Item>[read _0, read _1]
  for 'l0 _3: Item in each read _2 {
    eval rt seq.push(read ${M}.cell(items), read _3) : unit
  }
  return 0i32
}`,
      ["f"],
    ),
    after: `fn @f() -> i32 role=function caps=[%main exclusive] labels=1 {
  let _0: Item = call @item("x", 1i32)
  let _1: Item = call @item("y", 2i32)
  let _2: [Item] = array<Item>[move _0, move _1]
  for 'l0 _3: Item in each move _2 {
  eval rt seq.push(&mut ${M}.cell(items), move _3) : unit
  }
  return 0i32
}`,
    clones: [],
  },
  {
    name: "a loop over an array that stays",
    source: stateProgram(
      `fn @f() -> i32 role=function {
  let mut _0: [str] = array<str>[]
  for 'l0 _1: Item in each read ${M}.cell(items) {
    let _2: bool = gt read _1.n, 1i32
    if read _2 {
      eval rt seq.push(read _0, read _1.name) : unit
    }
  }
  ${M}.cell(current).tags = read _0
  return 0i32
}`,
      ["f"],
    ),
    after: `fn @f() -> i32 role=function caps=[%main exclusive] labels=1 {
  let mut _0: [str] = array<str>[]
  for 'l0 _1: &Item in each &${M}.cell(items) {
  let _2: bool = gt copy _1.n, 1i32
  if copy _2 {
  let _3:value: str = clone[collect-from-borrow](&_1.name)
  eval rt seq.push(&mut _0, move _3) : unit
  }
  }
  ${M}.cell(current).tags = move _0
  return 0i32
}`,
    clones: ["f collect-from-borrow"],
  },
  {
    name: "a value that each turn needs",
    source: stateProgram(
      `fn @f() -> i32 role=function {
  let _0: Item = call @item("x", 1i32)
  for 'l0 _1: i32 in range(0i32, 3i32) {
    eval rt seq.push(read ${O}.cell(archive), read _0) : unit
  }
  return 0i32
}`,
      ["f"],
    ),
    after: `fn @f() -> i32 role=function caps=[%other exclusive] labels=1 {
  let _0: Item = call @item("x", 1i32)
  for 'l0 _1: i32 in range(0i32, 3i32) {
  let _2:value: Item = clone[loop-carried](&_0)
  eval rt seq.push(&mut ${O}.cell(archive), move _2) : unit
  }
  return 0i32
}`,
    clones: ["f loop-carried"],
  },
  {
    name: "a value that is read again",
    source: stateProgram(
      `fn @f() -> i32 role=function {
  let _0: Item = call @item("x", 1i32)
  ${M}.cell(current) = read _0
  eval rt seq.push(read ${O}.cell(archive), read _0) : unit
  return 0i32
}`,
      ["f"],
    ),
    after: `fn @f() -> i32 role=function caps=[%main exclusive, %other exclusive] {
  let _0: Item = call @item("x", 1i32)
  ${M}.cell(current) = clone[live-after-consume](&_0)
  eval rt seq.push(&mut ${O}.cell(archive), move _0) : unit
  return 0i32
}`,
    clones: ["f live-after-consume"],
  },
  {
    name: "a snapshot of a cell",
    source: stateProgram(
      `fn @f() -> str role=function {
  let _0: Item = read ${M}.cell(current)
  ${M}.cell(current).name = "later"
  let _1: str = rt text.format(read _0.name, read ${M}.cell(current).name) : str
  return read _1
}`,
      ["f"],
    ),
    after: `fn @f() -> str role=function caps=[%main exclusive] {
  let _0: Item = clone[cell-snapshot](&${M}.cell(current))
  ${M}.cell(current).name = "later"
  let _1: str = rt text.format(&_0.name, &${M}.cell(current).name) : str
  return move _1
}`,
    clones: ["f cell-snapshot"],
  },
];
