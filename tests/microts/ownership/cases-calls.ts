// Conflicts among the arguments of a call and the capabilities the callee uses.

import type { OwnershipCase } from "./cases.ts";
import { MAIN as M, OTHER as O, stateProgram } from "./state.ts";

const TREES = `mir phase=repr-selected dialect=solid
recursive struct Tree { n: i32, kids: [Tree] }
cap %main unit main
unit main {
  kind module
  storage singleton
  cap %main
  cells tree, sum
  setup @main.setup
  dispose @main.dispose
}
cell tree: Tree unit main kind plain
cell sum: i32 unit main kind plain
export state tree = tree
export state sum = sum
export fn f = @f
entry init=@init
fn @init() -> unit role=entry {
  eval call @main.setup()
}
fn @main.setup() -> unitref<main> role=unit-setup {
  let _0: [Tree] = array<Tree>[]
  let _1: Tree = make struct Tree { n = 1i32, kids = read _0 }
  let _2: [Tree] = array<Tree>[read _1]
  let _3: Tree = make struct Tree { n = 2i32, kids = read _2 }
  let _4: [Tree] = array<Tree>[read _3]
  ${M}.cell(tree) = make struct Tree { n = 3i32, kids = read _4 }
  ${M}.cell(sum) = 0i32
  return singleton<main>
}
fn @main.dispose(_0: unitref<main>) -> unit role=unit-dispose {}`;

export const callCases: readonly OwnershipCase[] = [
  {
    name: "a method on a part of the state its body reads",
    source: stateProgram(
      `fn @bump(_0: &mut Item) -> unit role=function {
  _0.n = add read _0.n, read ${M}.cell(count)
  ${M}.cell(count) = read _0.n
}
fn @f() -> i32 role=function {
  ${M}.cell(count) = 10i32
  eval call @bump(read ${M}.cell(current))
  eval call @bump(read ${M}.cell(current))
  return read ${M}.cell(current).n
}`,
      ["f"],
    ),
    after: `fn @bump(_0: &mut Item) -> unit role=function caps=[%main exclusive] {
  _0.n = add copy _0.n, copy ${M}.cell(count)
  ${M}.cell(count) = copy _0.n
}
fn @f() -> i32 role=function caps=[%main exclusive] {
  ${M}.cell(count) = 10i32
  eval call @bump.in_current()
  eval call @bump.in_current()
  return copy ${M}.cell(current).n
}
fn @bump.in_current() -> unit role=function caps=[%main exclusive] {
  let _0: &mut Item = ref mut ${M}.cell(current)
  _0.n = add copy _0.n, copy ${M}.cell(count)
  ${M}.cell(count) = copy _0.n
}`,
    clones: [],
  },
  {
    name: "a method on an element",
    source: stateProgram(
      `fn @bump(_0: &mut Item) -> unit role=function {
  _0.n = add read _0.n, read ${M}.cell(count)
}
fn @f() -> i32 role=function {
  ${M}.cell(count) = 10i32
  for 'l0 _0: i32 in range(0i32, 3i32) {
    eval call @bump(read ${M}.cell(items)[read _0])
  }
  let mut _1: Item = call @item("own", 1i32)
  eval call @bump(read _1)
  return read _1.n
}`,
      ["f"],
    ),
    after: `fn @bump(_0: &mut Item) -> unit role=function caps=[%main shared] {
  _0.n = add copy _0.n, copy ${M}.cell(count)
}
fn @f() -> i32 role=function caps=[%main exclusive] labels=1 {
  ${M}.cell(count) = 10i32
  for 'l0 _0: i32 in range(0i32, 3i32) {
  eval call @bump.in_items(copy _0)
  }
  let mut _1: Item = call @item("own", 1i32)
  eval call @bump(&mut _1)
  return copy _1.n
}
fn @bump.in_items(_1: i32) -> unit role=function caps=[%main exclusive] {
  let _0: &mut Item = ref mut ${M}.cell(items)[copy _1]
  _0.n = add copy _0.n, copy ${M}.cell(count)
}`,
    clones: [],
  },
  {
    name: "a specialised function that calls itself",
    source: stateProgram(
      `fn @grow(_0: &mut Item, _1: i32) -> unit role=function {
  let _2: bool = gt read _1, 0i32
  if read _2 {
    _0.n = add read _0.n, read ${M}.cell(count)
    let _3: i32 = sub read _1, 1i32
    eval call @grow(read _0, read _3)
  }
}
fn @f() -> i32 role=function {
  ${M}.cell(count) = 10i32
  eval call @grow(read ${M}.cell(current), 3i32)
  return read ${M}.cell(current).n
}`,
      ["f"],
    ),
    after: `fn @grow(_0: &mut Item, _1: i32) -> unit role=function caps=[%main shared] {
  let _2: bool = gt copy _1, 0i32
  if copy _2 {
  _0.n = add copy _0.n, copy ${M}.cell(count)
  let _3: i32 = sub copy _1, 1i32
  eval call @grow(&mut _0, copy _3)
  }
}
fn @f() -> i32 role=function caps=[%main exclusive] {
  ${M}.cell(count) = 10i32
  eval call @grow.in_current(3i32)
  return copy ${M}.cell(current).n
}
fn @grow.in_current(_1: i32) -> unit role=function caps=[%main exclusive] {
  let _0: &mut Item = ref mut ${M}.cell(current)
  let _2: bool = gt copy _1, 0i32
  if copy _2 {
  _0.n = add copy _0.n, copy ${M}.cell(count)
  let _3: i32 = sub copy _1, 1i32
  eval call @grow.in_current(copy _3)
  }
}`,
    clones: [],
  },
  {
    name: "a method that calls a method",
    source: stateProgram(
      `fn @inner(_0: &mut str) -> unit role=function {
  _0 = rt text.format(read _0, read ${M}.cell(count)) : str
}
fn @outer(_0: &mut Item) -> unit role=function {
  eval call @inner(read _0.name)
  _0.n = 0i32
}
fn @f() -> str role=function {
  eval call @outer(read ${M}.cell(current))
  return read ${M}.cell(current).name
}`,
      ["f"],
    ),
    after: `fn @inner(_0: &mut str) -> unit role=function caps=[%main shared] {
  _0 = rt text.format(&_0, &${M}.cell(count)) : str
}
fn @outer(_0: &mut Item) -> unit role=function caps=[%main shared] {
  eval call @inner(&mut _0.name)
  _0.n = 0i32
}
fn @f() -> str role=function caps=[%main exclusive] {
  eval call @outer.in_current()
  let _0:value: str = clone[borrowed-source](&${M}.cell(current).name)
  return move _0
}
fn @outer.in_current() -> unit role=function caps=[%main exclusive] {
  eval call @inner.in_name()
  ${M}.cell(current).n = 0i32
}
fn @inner.in_name() -> unit role=function caps=[%main exclusive] {
  let _0: &mut str = ref mut ${M}.cell(current).name
  _0 = rt text.format(&_0, &${M}.cell(count)) : str
}`,
    clones: ["f borrowed-source"],
  },
  {
    name: "a value next to the place it is read from",
    source: stateProgram(
      `fn @rename(_0: &mut Item, _1: Item) -> i32 role=function {
  _0.name = "renamed"
  let _2: i32 = rt text.length(read _1.name) : i32
  return read _2
}
fn @f() -> i32 role=function {
  let mut _0: Item = call @item("x", 1i32)
  let _1: i32 = call @rename(read _0, read _0)
  return read _1
}`,
      ["f"],
    ),
    after: `fn @rename(_0: &mut Item, _1: &Item) -> i32 role=function {
  _0.name = "renamed"
  let _2: i32 = rt text.length(&_1.name) : i32
  return copy _2
}
fn @f() -> i32 role=function {
  let mut _0: Item = call @item("x", 1i32)
  let _2:before: Item = clone[call-overlap](&_0)
  let _1: i32 = call @rename(&mut _0, &_2)
  return copy _1
}`,
    clones: ["f call-overlap"],
  },
  {
    name: "a method that receives its own object by value",
    source: stateProgram(
      `fn @rename(_0: &mut Item, _1: str) -> unit role=function {
  _0.name = read _1
}
fn @f() -> i32 role=function {
  let mut _0: Item = call @item("x", 1i32)
  eval call @rename(read _0, read _0.tags[1i32])
  return read _0.n
}`,
      ["f"],
    ),
    after: `fn @rename(_0: &mut Item, _1: str) -> unit role=function {
  _0.name = move _1
}
fn @f() -> i32 role=function {
  let mut _0: Item = call @item("x", 1i32)
  let _1:value: str = clone[call-overlap](&_0.tags[1i32])
  eval call @rename(&mut _0, move _1)
  return copy _0.n
}`,
    clones: ["f call-overlap"],
  },
  {
    name: "two fields of one element",
    source: stateProgram(
      `fn @exchange(_0: &mut str, _1: &mut [str]) -> unit role=function {
  let _2: str = read _0
  _0 = read _1[0i32]
  _1[0i32] = read _2
}
fn @f() -> str role=function {
  let _0: i32 = read ${M}.cell(count)
  eval call @exchange(read ${O}.cell(archive)[read _0].name, read ${O}.cell(archive)[read _0].tags)
  return read ${O}.cell(archive)[read _0].name
}`,
      ["f"],
    ),
    after: `fn @exchange(_0: &mut str, _1: &mut [str]) -> unit role=function {
  let _2: str = take _0
  _0 = take _1[0i32]
  _1[0i32] = move _2
}
fn @f() -> str role=function caps=[%main shared, %other exclusive] {
  let _0: i32 = copy ${M}.cell(count)
  let _1:parts: &mut Item = ref mut ${O}.cell(archive)[copy _0]
  eval call @exchange(&mut _1.name, &mut _1.tags)
  let _2:value: str = clone[borrowed-source](&${O}.cell(archive)[copy _0].name)
  return move _2
}`,
    clones: ["f borrowed-source"],
  },
  {
    name: "two elements of one array",
    source: stateProgram(
      `fn @exchange(_0: &mut Item, _1: &mut Item) -> unit role=function {
  let _2: str = read _0.name
  _0.name = read _1.name
  _1.name = read _2
}
fn @f() -> str role=function {
  eval call @exchange(read ${O}.cell(archive)[0i32], read ${O}.cell(archive)[1i32])
  return read ${O}.cell(archive)[0i32].name
}`,
      ["f"],
    ),
    after: `fn @exchange(_0: &mut Item, _1: &mut Item) -> unit role=function {
  let _2: str = take _0.name
  _0.name = take _1.name
  _1.name = move _2
}
fn @f() -> str role=function caps=[%other exclusive] {
  let mut _0:outside: Item = take ${O}.cell(archive)[0i32]
  eval call @exchange(&mut _0, &mut ${O}.cell(archive)[1i32])
  ${O}.cell(archive)[0i32] = move _0
  let _1:value: str = clone[borrowed-source](&${O}.cell(archive)[0i32].name)
  return move _1
}`,
    clones: ["f borrowed-source"],
  },
  {
    name: "a capability next to an operand in it",
    source: stateProgram(
      `fn @add(_0: str) -> unit role=function {
  ${M}.cell(count) = add read ${M}.cell(count), 1i32
  ${O}.cell(label) = read _0
}
fn @f() -> i32 role=function {
  eval call @add(read ${M}.cell(current).name)
  return read ${M}.cell(count)
}`,
      ["f"],
    ),
    after: `fn @add(_0: str) -> unit role=function caps=[%main exclusive, %other exclusive] {
  ${M}.cell(count) = add copy ${M}.cell(count), 1i32
  ${O}.cell(label) = move _0
}
fn @f() -> i32 role=function caps=[%main exclusive, %other exclusive] {
  let _0:value: str = clone[borrowed-source](&${M}.cell(current).name)
  eval call @add(move _0)
  return copy ${M}.cell(count)
}`,
    clones: ["f borrowed-source"],
  },
  {
    name: "a method that goes down a tree",
    source: `${TREES}
fn @visit(_0: &mut Tree) -> unit role=function {
  ${M}.cell(sum) = add read ${M}.cell(sum), read _0.n
  _0.n = read ${M}.cell(sum)
  let _1: i32 = rt seq.length(read _0.kids) : i32
  let _2: bool = gt read _1, 0i32
  if read _2 {
    eval call @visit(read _0.kids[0i32])
  }
}
fn @f() -> i32 role=function {
  eval call @visit(read ${M}.cell(tree))
  return read ${M}.cell(sum)
}`,
    after: `fn @f() -> i32 role=function caps=[%main exclusive] {
  eval call @visit.in_tree()
  return copy ${M}.cell(sum)
}
fn @visit.in_tree() -> unit role=function caps=[%main exclusive] {
  let _0: &mut Tree = ref mut ${M}.cell(tree)
  ${M}.cell(sum) = add copy ${M}.cell(sum), copy _0.n
  _0.n = copy ${M}.cell(sum)
  let _1: i32 = rt seq.length(&_0.kids) : i32
  let _2: bool = gt copy _1, 0i32
  if copy _2 {
    let mut _3:outside: Tree = take ${M}.cell(tree).kids[0i32]
    eval call @visit(&mut _3)
    ${M}.cell(tree).kids[0i32] = move _3
  }
}`,
    clones: [],
  },
  {
    name: "a local that is lent and selects elements in the same statement",
    source: stateProgram(
      `fn @next(_0: &mut i32, _1: str) -> str role=function {
  _0 = add read _0, 1i32
  return read _1
}
fn @f() -> i32 role=function {
  let mut _0: i32 = 0i32
  let _1: &mut i32 = ref mut _0
  ${O}.cell(archive)[read _0].name = call @next(read _1, read ${M}.cell(items)[read _1].name)
  return read _0
}`,
      ["f"],
    ),
    after: `fn @f() -> i32 role=function caps=[%main shared, %other exclusive] {
  let mut _0: i32 = 0i32
  let _1: i32 = copy _0
  let _3: i32 = copy _0
  let _2:value: str = clone[borrowed-source](&${M}.cell(items)[copy _1].name)
  ${O}.cell(archive)[copy _3].name = call @next(&mut _0, move _2)
  return copy _0
}`,
    clones: ["f borrowed-source"],
  },
];
