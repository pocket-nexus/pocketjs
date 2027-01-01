// Reference locals, payloads of options and sums, sorts, and functions that return references.

import type { OwnershipCase } from "./cases.ts";
import { MAIN as M, OTHER as O, stateProgram } from "./state.ts";

export const referenceCases: readonly OwnershipCase[] = [
  {
    name: "a reference that stays",
    source: stateProgram(
      `fn @f() -> i32 role=function {
  let _0: &mut Item = ref mut ${M}.cell(items)[1i32]
  _0.name = "first"
  _0.n = add read _0.n, 1i32
  return read _0.n
}`,
      ["f"],
    ),
    after: `fn @f() -> i32 role=function caps=[%main exclusive] {
  let _0: &mut Item = ref mut ${M}.cell(items)[1i32]
  _0.name = "first"
  _0.n = add copy _0.n, 1i32
  return copy _0.n
}`,
    clones: [],
  },
  {
    name: "a reference in the way of an access",
    source: stateProgram(
      `fn @f() -> i32 role=function {
  let _0: &mut Item = ref mut ${M}.cell(current)
  _0.name = "first"
  ${M}.cell(current).n = 7i32
  _0.n = add read _0.n, 1i32
  return read _0.n
}`,
      ["f"],
    ),
    after: `fn @f() -> i32 role=function caps=[%main exclusive] {
  ${M}.cell(current).name = "first"
  ${M}.cell(current).n = 7i32
  ${M}.cell(current).n = add copy ${M}.cell(current).n, 1i32
  return copy ${M}.cell(current).n
}`,
    clones: [],
  },
  {
    name: "a reference that alone keeps a value",
    source: stateProgram(
      `fn @f() -> str role=function {
  let _0: Item = call @item("x", 1i32)
  let _1: &Item = ref _0
  let _2: i32 = read _0.n
  ${M}.cell(current).tags = read _1.tags
  ${M}.cell(count) = read _2
  return read _1.name
}`,
      ["f"],
    ),
    after: `fn @f() -> str role=function caps=[%main exclusive] {
  let _0: Item = call @item("x", 1i32)
  let _1: i32 = copy _0.n
  ${M}.cell(current).tags = move _0.tags
  ${M}.cell(count) = copy _1
  return move _0.name
}`,
    clones: [],
  },
  {
    name: "a loop whose body calls a method on the state",
    source: stateProgram(
      `fn @bump(_0: &mut Item) -> unit role=function {
  ${M}.cell(count) = add read ${M}.cell(count), read _0.n
  _0.n = 0i32
}
fn @f() -> i32 role=function {
  for 'l0 _0: &mut Item in each read ${M}.cell(items) {
    eval call @bump(read _0)
  }
  return read ${M}.cell(count)
}`,
      ["f"],
    ),
    after: `fn @bump(_0: &mut Item) -> unit role=function caps=[%main exclusive] {
  ${M}.cell(count) = add copy ${M}.cell(count), copy _0.n
  _0.n = 0i32
}
fn @f() -> i32 role=function caps=[%main exclusive] labels=1 {
  let _1:length: usize = rt seq.length(&${M}.cell(items)) : usize
  for 'l0 _2:position: usize in range(0usize, copy _1) {
  let _0: &mut Item = ref mut ${M}.cell(items)[copy _2]
  eval call @bump.in_items(copy _2)
  }
  return copy ${M}.cell(count)
}
fn @bump.in_items(_1:position: usize) -> unit role=function caps=[%main exclusive] {
  let _0: &mut Item = ref mut ${M}.cell(items)[copy _1]
  ${M}.cell(count) = add copy ${M}.cell(count), copy _0.n
  _0.n = 0i32
}`,
    clones: [],
  },
  {
    name: "a sort by a function of the state",
    source: stateProgram(
      `fn @order(_0: &Item, _1: &Item) -> i32 role=function {
  ${M}.cell(count) = add read ${M}.cell(count), 1i32
  let _2: i32 = sub read _0.n, read _1.n
  return read _2
}
fn @f() -> i32 role=function {
  sortBy ${M}.cell(items) (_0: &Item, _1: &Item) -> _2: i32 {
    _2 = call @order(read _0, read _1)
  }
  return read ${M}.cell(items)[0i32].n
}`,
      ["f"],
    ),
    after: `fn @order(_0: &Item, _1: &Item) -> i32 role=function caps=[%main exclusive] {
  ${M}.cell(count) = add copy ${M}.cell(count), 1i32
  let _2: i32 = sub copy _0.n, copy _1.n
  return copy _2
}
fn @f() -> i32 role=function caps=[%main exclusive] {
  let mut _3:sorted: [Item] = take ${M}.cell(items)
  sortBy _3 (_0: &Item, _1: &Item) -> mut _2: i32 {
  _2 = call @order(&_0, &_1)
  }
  ${M}.cell(items) = move _3
  return copy ${M}.cell(items)[0i32].n
}`,
    clones: [],
  },
  {
    name: "the payload of an option",
    source: stateProgram(
      `fn @f() -> str role=function {
  ${M}.cell(pick)?.n = add read ${M}.cell(pick)?.n, 1i32
  let _0: str = rt text.format(read ${M}.cell(pick)?.name, read ${M}.cell(pick)?.n) : str
  return read _0
}`,
      ["f"],
    ),
    after: `fn @f() -> str role=function caps=[%main exclusive] {
  unwrap some (_2:payload: &Item) = ${M}.cell(pick) else trap assert-present
  let _1:value: i32 = add copy _2.n, 1i32
  unwrap some (_3:payload: &mut Item) = ${M}.cell(pick) else trap assert-present
  _3.n = copy _1
  unwrap some (_4:payload: &Item) = ${M}.cell(pick) else trap assert-present
  let _0: str = rt text.format(&_4.name, &_4.n) : str
  return move _0
}`,
    clones: [],
  },
  {
    name: "the payloads of a match",
    source: stateProgram(
      `fn @f() -> str role=function {
  let _0: Job = read ${M}.cell(job)
  ${M}.cell(job) = make sum Job::Idle {}
  match _0 exhaustive {
    variant Idle => {
      return "idle"
    }
    variant Run => {
      ${M}.cell(current) = read _0 as Run::item
      ${M}.cell(count) = read _0 as Run::left
      return "run"
    }
    variant Done => {
      return read _0 as Done::text
    }
  }
  trap unreachable
}`,
      ["f"],
    ),
    after: `fn @f() -> str role=function caps=[%main exclusive] {
  let _1:next: Job = make sum Job::Idle {}
  let _0: Job = replace ${M}.cell(job) with move _1
  match _0 exhaustive {
  variant Idle => {
  return "idle"
  }
  variant Run (item = _2:item: Item, left = _3:left: i32) => {
  ${M}.cell(current) = move _2
  ${M}.cell(count) = copy _3
  return "run"
  }
  variant Done (text = _4:text: str) => {
  return move _4
  }
  }
  trap unreachable
}`,
    clones: [],
  },
  {
    name: "functions that return what they find",
    source: stateProgram(
      `fn @first(_0: [Item]) -> Item role=function {
  return read _0[0i32]
}
fn @now() -> Item role=function {
  return read ${M}.cell(current)
}
fn @f() -> str role=function {
  let _0: Item = call @first(read ${O}.cell(archive))
  let _1: Item = call @now()
  let _2: str = rt text.format(read _0.name, read _1.name) : str
  return read _2
}`,
      ["f"],
    ),
    after: `fn @first(_0: &[Item]) -> Item role=function retref=param(_0) {
  return &_0[0i32]
}
fn @now() -> Item role=function retref=cap(%main) caps=[%main shared] {
  return &${M}.cell(current)
}
fn @f() -> str role=function caps=[%main shared, %other shared] {
  let _0: &Item = call @first(&${O}.cell(archive))
  let _1: &Item = call @now()
  let _2: str = rt text.format(&_0.name, &_1.name) : str
  return move _2
}`,
    clones: [],
  },
  {
    name: "a result that is stored",
    source: stateProgram(
      `fn @first(_0: [Item]) -> Item role=function {
  return read _0[0i32]
}
fn @f() -> str role=function {
  let _0: Item = call @first(read ${O}.cell(archive))
  let _1: str = read _0.name
  ${M}.cell(current) = read _0
  return read _1
}`,
      ["f"],
    ),
    after: `fn @first(_0: &[Item]) -> Item role=function {
  let _1:value: Item = clone[borrowed-source](&_0[0i32])
  return move _1
}
fn @f() -> str role=function caps=[%main exclusive, %other shared] {
  let _0: Item = call @first(&${O}.cell(archive))
  let _1: &str = ref _0.name
  ${M}.cell(current) = clone[live-after-consume](&_0)
  return move _0.name
}`,
    clones: ["first borrowed-source", "f live-after-consume"],
  },
  {
    name: "the payload of a sum in the state",
    source: stateProgram(
      `fn @f() -> str role=function {
  match ${M}.cell(job) {
    variant Run => {
      ${M}.cell(job) as Run::left = add read ${M}.cell(job) as Run::left, 1i32
      let _0: str = rt text.format(read ${M}.cell(job) as Run::item.name, read ${M}.cell(job) as Run::left) : str
      return read _0
    }
  }
  return "none"
}`,
      ["f"],
    ),
    after: `fn @f() -> str role=function caps=[%main exclusive] {
  match ${M}.cell(job) {
  variant Run (left = _1:left: &mut i32, item = _2:item: &Item) => {
  _1 = add copy _1, 1i32
  let _0: str = rt text.format(&_2.name, &_1) : str
  return move _0
  }
  }
  return "none"
}`,
    clones: [],
  },
  {
    name: "a result whose storage changes",
    source: stateProgram(
      `fn @now() -> Item role=function {
  return read ${M}.cell(current)
}
fn @f() -> str role=function {
  let _0: Item = call @now()
  ${M}.cell(current).n = 1i32
  let _1: str = rt text.format(read _0.name, read _0.n) : str
  return read _1
}`,
      ["f"],
    ),
    after: `fn @now() -> Item role=function caps=[%main shared] {
  let _0:value: Item = clone[borrowed-source](&${M}.cell(current))
  return move _0
}
fn @f() -> str role=function caps=[%main exclusive] {
  let _0: Item = call @now()
  ${M}.cell(current).n = 1i32
  let _1: str = rt text.format(&_0.name, &_0.n) : str
  return move _1
}`,
    clones: ["now borrowed-source"],
  },
];
