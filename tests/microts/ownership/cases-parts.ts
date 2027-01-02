// Values that leave as a part of a parameter, calls that get the parts of an object the callee
// uses, references a function hands on, and values that leave at a later store.

import type { OwnershipCase } from "./cases.ts";
import { MAIN as M, OTHER as O, stateProgram } from "./state.ts";

/** An object whose methods use its own fields beside a reference into one of them. */
export const WORLD = `mir phase=repr-selected dialect=solid
struct Node { n: i32, tags: [str] }
struct World { w: i32, total: i32, label: str, items: [Node] }
export fn f = @f
entry init=@init
fn @init() -> unit role=entry {}
fn @world() -> World role=function {
  let _0: str = rt text.format("t") : str
  let _1: [str] = array<str>[read _0]
  let _6: [str] = array<str>[]
  let _2: Node = make struct Node { n = 1i32, tags = read _6 }
  let _3: Node = make struct Node { n = 2i32, tags = read _1 }
  let _4: [Node] = array<Node>[read _2, read _3]
  let _5: World = make struct World { w = 3i32, total = 0i32, label = "ab", items = read _4 }
  return read _5
}`;

export const partCases: readonly OwnershipCase[] = [
  {
    name: "one value twice",
    source: stateProgram(
      `fn @f() -> i32 role=function {
  let _0: Item = call @item("x", 1i32)
  ${O}.cell(archive) = array<Item>[read _0, read _0]
  return 0i32
}`,
      ["f"],
    ),
    after: `fn @f() -> i32 role=function caps=[%other exclusive] {
  let _0: Item = call @item("x", 1i32)
  let _1:value: Item = clone[live-after-consume](&_0)
  ${O}.cell(archive) = array<Item>[move _1, move _0]
  return 0i32
}`,
    clones: ["f live-after-consume"],
  },
  {
    name: "one value twice, once through a reference",
    source: stateProgram(
      `fn @f() -> i32 role=function {
  let _0: Item = call @item("x", 1i32)
  let _1:other: &Item = ref _0
  ${O}.cell(archive) = array<Item>[read _0, read _1]
  return 0i32
}`,
      ["f"],
    ),
    after: `fn @f() -> i32 role=function caps=[%other exclusive] {
  let _0: Item = call @item("x", 1i32)
  let _1:other: &Item = ref _0
  let _2:value: Item = clone[live-after-consume](&_0)
  ${O}.cell(archive) = array<Item>[move _2, move _0]
  return 0i32
}`,
    clones: ["f live-after-consume"],
  },
  {
    name: "a part that is stored, of a value the caller keeps",
    source: stateProgram(
      `fn @label(_0: Item) -> unit role=function {
  ${O}.cell(label) = read _0.name
}
fn @f() -> i32 role=function {
  let _0: Item = call @item("x", 1i32)
  eval call @label(read _0)
  eval rt host.log(read _0.name) : unit
  return read _0.n
}`,
      ["f"],
    ),
    after: `fn @label(_0: &Item) -> unit role=function caps=[%other exclusive] {
  ${O}.cell(label) = clone[borrowed-source](&_0.name)
}
fn @f() -> i32 role=function caps=[%other exclusive, %host exclusive] {
  let _0: Item = call @item("x", 1i32)
  eval call @label(&_0)
  eval rt host.log(&_0.name) : unit
  return copy _0.n
}`,
    clones: ["label borrowed-source"],
  },
  {
    name: "a part that is returned",
    source: stateProgram(
      `fn @nameOf(_0: Item) -> str role=function {
  return read _0.name
}
fn @f() -> str role=function {
  let _0: Item = call @item("x", 1i32)
  let _1: str = call @nameOf(read _0)
  return read _1
}`,
      ["f"],
    ),
    after: `fn @nameOf(_0: Item) -> str role=function {
  return move _0.name
}
fn @f() -> str role=function {
  let _0: Item = call @item("x", 1i32)
  let _1: str = call @nameOf(move _0)
  return move _1
}`,
    clones: [],
  },
  {
    name: "the elements of a parameter",
    source: stateProgram(
      `fn @names(_0: [Item]) -> [str] role=function labels=1 {
  let mut _1: [str] = array<str>[]
  for 'l0 _2: Item in each read _0 {
    eval rt seq.push(read _1, read _2.name) : unit
  }
  return read _1
}
fn @f() -> [str] role=function {
  let _0: Item = call @item("x", 1i32)
  let _1: Item = call @item("y", 2i32)
  let _2: [Item] = array<Item>[read _0, read _1]
  let _3: [str] = call @names(read _2)
  return read _3
}`,
      ["f"],
    ),
    after: `fn @names(_0: [Item]) -> [str] role=function labels=1 {
  let mut _1: [str] = array<str>[]
  for 'l0 _2: Item in each move _0 {
    eval rt seq.push(&mut _1, move _2.name) : unit
  }
  return move _1
}
fn @f() -> [str] role=function {
  let _0: Item = call @item("x", 1i32)
  let _1: Item = call @item("y", 2i32)
  let _2: [Item] = array<Item>[move _0, move _1]
  let _3: [str] = call @names(move _2)
  return move _3
}`,
    clones: [],
  },
  {
    name: "the payload of a parameter",
    source: stateProgram(
      `fn @nameOf(_0: Item?) -> str role=function {
  match _0 exhaustive {
    some => {
      return read _0?.name
    }
    none => {
      return ""
    }
  }
}
fn @f() -> str role=function {
  let _0: Item = call @item("x", 1i32)
  let _1: Item? = make some Item? { read _0 }
  let _2: str = call @nameOf(read _1)
  return read _2
}`,
      ["f"],
    ),
    after: `fn @nameOf(_0: Item?) -> str role=function {
  match _0 exhaustive {
    some (_1:payload: Item) => {
      return move _1.name
    }
    none => {
      return ""
    }
  }
}
fn @f() -> str role=function {
  let _0: Item = call @item("x", 1i32)
  let _1: Item? = make some Item? { move _0 }
  let _2: str = call @nameOf(move _1)
  return move _2
}`,
    clones: [],
  },
  {
    name: "bits that are read after the value has left",
    source: stateProgram(
      `fn @f() -> i32 role=function {
  let _0: Item = call @item("x", 1i32)
  eval rt seq.push(read ${M}.cell(items), read _0) : unit
  ${M}.cell(count) = read _0.n
  let _1: i32 = rt seq.length(read _0.tags) : i32
  return read _1
}`,
      ["f"],
    ),
    after: `fn @f() -> i32 role=function caps=[%main exclusive] {
  let _0: Item = call @item("x", 1i32)
  let _2:part: i32 = copy _0.n
  let _3:length: i32 = rt seq.length(&_0.tags) : i32
  eval rt seq.push(&mut ${M}.cell(items), move _0) : unit
  ${M}.cell(count) = copy _2
  let _1: i32 = copy _3
  return copy _1
}`,
    clones: [],
  },
  {
    name: "a method on the elements of a field",
    source: `${WORLD}
fn @one(_0:this: &mut World, _1:x: &mut Node) -> unit role=function {
  _1.n = add read _1.n, read _0.w
  _0.total = add read _0.total, read _1.n
  eval rt seq.push(read _1.tags, read _0.label) : unit
}
fn @all(_0:this: &mut World) -> unit role=function labels=1 {
  for 'l0 _1:x: &mut Node in each read _0.items {
    eval call @one(read _0, read _1)
  }
}
fn @f() -> World role=function {
  let mut _0: World = call @world()
  eval call @all(read _0)
  return read _0
}`,
    after: `fn @one(_0:this: &mut World, _1:x: &mut Node) -> unit role=function {
  _1.n = add copy _1.n, copy _0.w
  _0.total = add copy _0.total, copy _1.n
  let _2:value: str = clone[borrowed-source](&_0.label)
  eval rt seq.push(&mut _1.tags, move _2) : unit
}
fn @all(_0:this: &mut World) -> unit role=function labels=1 {
  for 'l0 _1:x: &mut Node in each &mut _0.items {
    eval call @one.parts(copy _0.w, &mut _0.total, &_0.label, &mut _1)
  }
}
fn @f() -> World role=function {
  let mut _0: World = call @world()
  eval call @all(&mut _0)
  return move _0
}
fn @one.parts(_1:w: i32, _2:total: &mut i32, _3:label: &str, _0:x: &mut Node) -> unit role=function {
  _0.n = add copy _0.n, copy _1
  _2 = add copy _2, copy _0.n
  let _4:value: str = clone[borrowed-source](&_3)
  eval rt seq.push(&mut _0.tags, move _4) : unit
}`,
    clones: ["one borrowed-source", "one.parts borrowed-source"],
  },
  {
    name: "a method that calls methods, and calls itself",
    source: `${WORLD}
fn @size(_0:this: World) -> i32 role=function {
  let _1: i32 = rt text.length(read _0.label) : i32
  return read _1
}
fn @deep(_0:this: &mut World, _1:x: &mut Node, _2:left: i32) -> unit role=function {
  let _3: bool = gt read _2, 0i32
  if read _3 {
    let _4: i32 = call @size(read _0)
    _1.n = add read _1.n, read _4
    let _5: i32 = sub read _2, 1i32
    eval call @again(read _0, read _1, read _5)
  }
}
fn @again(_0:this: &mut World, _1:x: &mut Node, _2:left: i32) -> unit role=function {
  _0.total = add read _0.total, read _2
  eval call @deep(read _0, read _1, read _2)
}
fn @all(_0:this: &mut World) -> unit role=function {
  let _1:first: &mut Node = ref mut _0.items[0i32]
  eval call @deep(read _0, read _1, 2i32)
}
fn @f() -> World role=function {
  let mut _0: World = call @world()
  eval call @all(read _0)
  return read _0
}`,
    after: `fn @size(_0:this: &World) -> i32 role=function {
  let _1: i32 = rt text.length(&_0.label) : i32
  return copy _1
}
fn @deep(_0:this: &mut World, _1:x: &mut Node, _2:left: i32) -> unit role=function {
  let _3: bool = gt copy _2, 0i32
  if copy _3 {
    let _4: i32 = call @size(&_0)
    _1.n = add copy _1.n, copy _4
    let _5: i32 = sub copy _2, 1i32
    eval call @again(&mut _0, &mut _1, copy _5)
  }
}
fn @again(_0:this: &mut World, _1:x: &mut Node, _2:left: i32) -> unit role=function {
  _0.total = add copy _0.total, copy _2
  eval call @deep(&mut _0, &mut _1, copy _2)
}
fn @all(_0:this: &mut World) -> unit role=function {
  let _1:first: &mut Node = ref mut _0.items[0i32]
  eval call @deep.parts(&_0.label, &mut _0.total, &mut _1, 2i32)
}
fn @f() -> World role=function {
  let mut _0: World = call @world()
  eval call @all(&mut _0)
  return move _0
}
fn @deep.parts(_5:label: &str, _6:total: &mut i32, _0:x: &mut Node, _1:left: i32) -> unit role=function {
  let _2: bool = gt copy _1, 0i32
  if copy _2 {
    let _3: i32 = call @size.parts(&_5)
    _0.n = add copy _0.n, copy _3
    let _4: i32 = sub copy _1, 1i32
    eval call @again.parts(&mut _6, &_5, &mut _0, copy _4)
  }
}
fn @size.parts(_1:label: &str) -> i32 role=function {
  let _0: i32 = rt text.length(&_1) : i32
  return copy _0
}
fn @again.parts(_2:total: &mut i32, _3:label: &str, _0:x: &mut Node, _1:left: i32) -> unit role=function {
  _2 = add copy _2, copy _1
  eval call @deep.parts(&_3, &mut _2, &mut _0, copy _1)
}`,
    clones: [],
  },
  {
    name: "a reference a function gets from another one",
    source: stateProgram(
      `fn @first() -> Item role=function {
  return read ${M}.cell(items)[0i32]
}
fn @pick() -> Item role=function {
  let _0: Item = call @first()
  return read _0
}
fn @f() -> i32 role=function {
  let _0: Item = call @pick()
  return read _0.n
}`,
      ["f"],
    ),
    after: `fn @first() -> Item role=function retref=cap(%main) caps=[%main shared] {
  return &${M}.cell(items)[0i32]
}
fn @pick() -> Item role=function retref=cap(%main) caps=[%main shared] {
  let _0: &Item = call @first()
  return &_0
}
fn @f() -> i32 role=function caps=[%main shared] {
  let _0: &Item = call @pick()
  return copy _0.n
}`,
    clones: [],
  },
  {
    name: "a reference from the function itself",
    source: stateProgram(
      `fn @find(_0: [Item], _1: i32) -> Item role=function {
  let _2: bool = gt read _0[read _1].n, 1i32
  if read _2 {
    return read _0[read _1]
  }
  let _3: i32 = add read _1, 1i32
  let _4: Item = call @find(read _0, read _3)
  return read _4
}
fn @f() -> i32 role=function {
  let _0: Item = call @find(read ${M}.cell(items), 1i32)
  return read _0.n
}`,
      ["f"],
    ),
    after: `fn @find(_0: &[Item], _1: i32) -> Item role=function retref=param(_0) {
  let _2: bool = gt copy _0[copy _1].n, 1i32
  if copy _2 {
    return &_0[copy _1]
  }
  let _3: i32 = add copy _1, 1i32
  let _4: &Item = call @find(&_0, copy _3)
  return &_4
}
fn @f() -> i32 role=function caps=[%main shared] {
  let _0: &Item = call @find(&${M}.cell(items), 1i32)
  return copy _0.n
}`,
    clones: [],
  },
  {
    name: "a value without a default that is replaced later",
    source: stateProgram(
      `fn @f() -> i32 role=function {
  let _0: Job = read ${M}.cell(job)
  let _1: Item = call @item("x", 1i32)
  eval rt host.log(read _1.name) : unit
  ${M}.cell(job) = make sum Job::Run { item = read _1, left = 1i32 }
  match _0 {
    variant Run => {
      ${M}.cell(current) = read _0 as Run::item
      return read _0 as Run::left
    }
  }
  return 0i32
}`,
      ["f"],
    ),
    after: `fn @f() -> i32 role=function caps=[%main exclusive, %host exclusive] {
  let _1: Item = call @item("x", 1i32)
  eval rt host.log(&_1.name) : unit
  let _2:next: Job = make sum Job::Run { item = move _1, left = 1i32 }
  let _0: Job = replace ${M}.cell(job) with move _2
  match _0 {
    variant Run (item = _3:item: Item, left = _4:left: i32) => {
      ${M}.cell(current) = move _3
      return copy _4
    }
  }
  return 0i32
}`,
    clones: [],
  },
  {
    name: "a part of a payload beside the whole that leaves",
    source: stateProgram(
      `fn @keep(_0: i32, _1: Item?) -> i32 role=function {
  ${M}.cell(pick) = read _1
  return read _0
}
fn @f() -> i32 role=function {
  let _0: Item = call @item("x", 4i32)
  let _1: Item? = make some Item? { read _0 }
  let _2: i32 = call @keep(read _1?.n, read _1)
  return read _2
}`,
      ["f"],
    ),
    after: `fn @keep(_0: i32, _1: Item?) -> i32 role=function caps=[%main exclusive] {
  ${M}.cell(pick) = move _1
  return copy _0
}
fn @f() -> i32 role=function caps=[%main exclusive] {
  let _0: Item = call @item("x", 4i32)
  let _1: Item? = make some Item? { move _0 }
  unwrap some (_4:payload: &Item) = _1 else trap assert-present
  let _3:value: i32 = copy _4.n
  let _2: i32 = call @keep(copy _3, move _1)
  return copy _2
}`,
    clones: [],
  },
  {
    name: "a part that leaves beside a copy of the whole",
    source: stateProgram(
      `fn @keep(_0: Item, _1: str, _2: i32) -> i32 role=function {
  ${M}.cell(current) = read _0
  ${O}.cell(label) = read _1
  return read _2
}
fn @f() -> i32 role=function {
  let _0: Item = call @item("x", 4i32)
  let _1: i32 = call @keep(read _0, read _0.name, read _0.n)
  eval rt host.log(read _0.tags[0i32]) : unit
  return read _1
}`,
      ["f"],
    ),
    after: `fn @keep(_0: Item, _1: str, _2: i32) -> i32 role=function caps=[%main exclusive, %other exclusive] {
  ${M}.cell(current) = move _0
  ${O}.cell(label) = move _1
  return copy _2
}
fn @f() -> i32 role=function caps=[%main exclusive, %other exclusive, %host exclusive] {
  let _0: Item = call @item("x", 4i32)
  let _2:value: Item = clone[live-after-consume](&_0)
  let _1: i32 = call @keep(move _2, move _0.name, copy _0.n)
  eval rt host.log(&_0.tags[0i32]) : unit
  return copy _1
}`,
    clones: ["f live-after-consume"],
  },
];
