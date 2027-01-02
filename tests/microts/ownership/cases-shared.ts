// Calls with two operands that are one object, an object and a part of it, or elements nothing
// tells apart, the two elements of a sort, and recursions whose argument is in something the
// function also reaches another way.

import type { OwnershipCase } from "./cases.ts";
import { MAIN as M, OTHER as O, stateProgram } from "./state.ts";

const SHAPES = `mir phase=repr-selected dialect=solid
struct Body { n: i32, tags: [str] }
struct Round { kind: RoundKind, body: Body }
struct Flat { kind: FlatKind, body: Body, next: Body }
enum RoundKind { round = "round" }
enum FlatKind { flat = "flat" }
union Shape by kind { round = "round": Round, flat = "flat": Flat }
export fn f = @f
entry init=@init
fn @init() -> unit role=entry {}`;

const TREE = `mir phase=repr-selected dialect=solid
recursive struct Tree { n: i32, m: i32, kids: [Tree] }
cap %main unit main
unit main {
  kind module
  storage singleton
  cap %main
  cells root
  setup @main.setup
  dispose @main.dispose
}
cell root: Tree unit main kind plain
export state root = root
export fn f = @f
entry init=@init
fn @main.setup() -> unitref<main> role=unit-setup {
  return singleton<main>
}
fn @main.dispose(_0:self: unitref<main>) -> unit role=unit-dispose {}
fn @init() -> unit role=entry {
  eval call @main.setup()
  let _0: Tree = call @tree()
  ${M}.cell(root) = read _0
}
fn @tree() -> Tree role=function {
  let _0: [Tree] = array<Tree>[]
  let _1: Tree = make struct Tree { n = 3i32, m = 30i32, kids = read _0 }
  let _2: [Tree] = array<Tree>[read _1]
  let _3: Tree = make struct Tree { n = 2i32, m = 20i32, kids = read _2 }
  let _4: [Tree] = array<Tree>[read _3]
  let _5: Tree = make struct Tree { n = 1i32, m = 10i32, kids = read _4 }
  return read _5
}`;

export const sharedCases: readonly OwnershipCase[] = [
  {
    name: "the parameters of a sort in a payload",
    source: stateProgram(
      `fn @f() -> i32 role=function {
  sortBy ${M}.cell(pick)?.tags (_0: &str, _1: &str) -> _2: i32 {
    let _3: i32 = rt text.length(read _0) : i32
    let _4: i32 = rt text.length(read _1) : i32
    _2 = sub read _4, read _3
  }
  return read ${M}.cell(pick)?.n
}`,
      ["f"],
    ),
    after: `fn @f() -> i32 role=function caps=[%main exclusive] {
  unwrap some (_5:payload: &mut Item) = ${M}.cell(pick) else trap assert-present
  sortBy _5.tags (_0: &str, _1: &str) -> mut _2: i32 {
    let _3: i32 = rt text.length(&_0) : i32
    let _4: i32 = rt text.length(&_1) : i32
    _2 = sub copy _4, copy _3
  }
  unwrap some (_6:payload: &Item) = ${M}.cell(pick) else trap assert-present
  return copy _6.n
}`,
    clones: [],
  },
  {
    name: "one object as two arguments",
    source: stateProgram(
      `fn @copyName(_0: &mut Item, _1: &Item) -> unit role=function {
  let _2: i32 = read _1.n
  _0.name = rt text.format(read _1.name, read _2) : str
  _0.n = add read _1.n, read _0.n
}
fn @f() -> i32 role=function {
  eval call @copyName(read ${M}.cell(current), read ${M}.cell(current))
  return read ${M}.cell(current).n
}`,
      ["f"],
    ),
    after: `fn @copyName(_0: &mut Item, _1: &Item) -> unit role=function {
  let _2: i32 = copy _1.n
  _0.name = rt text.format(&_1.name, &_2) : str
  _0.n = add copy _1.n, copy _0.n
}
fn @f() -> i32 role=function caps=[%main exclusive] {
  eval call @copyName.in_one(&mut ${M}.cell(current))
  return copy ${M}.cell(current).n
}
fn @copyName.in_one(_1:around: &mut Item) -> unit role=function {
  let _0: i32 = copy _1.n
  _1.name = rt text.format(&_1.name, &_0) : str
  _1.n = add copy _1.n, copy _1.n
}`,
    clones: [],
  },
  {
    name: "an object and a part of it",
    source: stateProgram(
      `fn @extend(_0: &mut Item, _1: &mut [str]) -> i32 role=function {
  eval rt seq.push(read _1, read _0.name) : unit
  let _2: i32 = rt seq.length(read _0.tags) : i32
  _0.n = read _2
  return read _2
}
fn @f() -> i32 role=function {
  let _0: i32 = read ${M}.cell(count)
  let _1: i32 = call @extend(read ${O}.cell(archive)[read _0], read ${O}.cell(archive)[read _0].tags)
  return read _1
}`,
      ["f"],
    ),
    after: `fn @extend(_0: &mut Item, _1: &mut [str]) -> i32 role=function {
  let _3:value: str = clone[borrowed-source](&_0.name)
  eval rt seq.push(&mut _1, move _3) : unit
  let _2: i32 = rt seq.length(&_0.tags) : i32
  _0.n = copy _2
  return copy _2
}
fn @f() -> i32 role=function caps=[%main shared, %other exclusive] {
  let _0: i32 = copy ${M}.cell(count)
  let _1: i32 = call @extend.in_tags(&mut ${O}.cell(archive)[copy _0])
  return copy _1
}
fn @extend.in_tags(_2:around: &mut Item) -> i32 role=function {
  let _0: &mut [str] = ref mut _2.tags
  let _3:value: str = clone[borrowed-source](&_2.name)
  eval rt seq.push(&mut _0, move _3) : unit
  let _1: i32 = rt seq.length(&_2.tags) : i32
  _2.n = copy _1
  return copy _1
}`,
    clones: ["extend borrowed-source", "extend.in_tags borrowed-source"],
  },
  {
    name: "elements at positions that can be one",
    source: stateProgram(
      `fn @hit(_0: &mut Item, _1: &mut Item) -> unit role=function {
  _0.n = add read _0.n, read _1.n
  eval rt seq.push(read _1.tags, "hit") : unit
  _1.n = sub read _1.n, 1i32
}
fn @f() -> i32 role=function labels=1 {
  for 'l0 _0: i32 in range(0i32, 3i32) {
    let _1: i32 = sub 2i32, read _0
    eval call @hit(read ${M}.cell(items)[read _0], read ${M}.cell(items)[read _1])
  }
  return 0i32
}`,
      ["f"],
    ),
    after: `fn @hit(_0: &mut Item, _1: &mut Item) -> unit role=function {
  _0.n = add copy _0.n, copy _1.n
  eval rt seq.push(&mut _1.tags, "hit") : unit
  _1.n = sub copy _1.n, 1i32
}
fn @f() -> i32 role=function caps=[%main exclusive] labels=1 {
  for 'l0 _0: i32 in range(0i32, 3i32) {
    let _1: i32 = sub 2i32, copy _0
    eval call @hit.in_one(&mut ${M}.cell(items), copy _0, copy _1)
  }
  return 0i32
}
fn @hit.in_one(_0:around: &mut [Item], _1: i32, _2: i32) -> unit role=function {
  let _3: &Item = ref _0[copy _1]
  let _4: &Item = ref _0[copy _2]
  _0[copy _1].n = add copy _0[copy _1].n, copy _0[copy _2].n
  eval rt seq.push(&mut _0[copy _2].tags, "hit") : unit
  _0[copy _2].n = sub copy _0[copy _2].n, 1i32
}`,
    clones: [],
  },
  {
    name: "values exchanged between elements at two positions",
    source: stateProgram(
      `fn @exchange(_0: &mut Item, _1: &mut Item) -> unit role=function {
  let _2: str = read _0.name
  _0.name = read _1.name
  _1.name = read _2
}
fn @f() -> i32 role=function labels=1 {
  let _0: i32 = rt seq.length(read ${M}.cell(items)) : i32
  let _1: i32 = sub read _0, 1i32
  for 'l0 _2: i32 in range(0i32, read _1) {
    let _3: i32 = add read _2, 1i32
    eval call @exchange(read ${M}.cell(items)[read _2], read ${M}.cell(items)[read _3])
  }
  return 0i32
}`,
      ["f"],
    ),
    after: `fn @exchange(_0: &mut Item, _1: &mut Item) -> unit role=function {
  let _2: str = take _0.name
  _0.name = take _1.name
  _1.name = move _2
}
fn @f() -> i32 role=function caps=[%main exclusive] labels=1 {
  let _0: i32 = rt seq.length(&${M}.cell(items)) : i32
  let _1: i32 = sub copy _0, 1i32
  for 'l0 _2: i32 in range(0i32, copy _1) {
    let _3: i32 = add copy _2, 1i32
    let _4:same: bool = eq copy _2, copy _3
    if copy _4 {
      trap unreachable
    }
    let mut _5:outside: Item = take ${M}.cell(items)[copy _2]
    eval call @exchange(&mut _5, &mut ${M}.cell(items)[copy _3])
    ${M}.cell(items)[copy _2] = move _5
  }
  return 0i32
}`,
    clones: [],
  },
  {
    name: "payloads of two variants",
    source: `${SHAPES}
fn @touch(_0: &mut Body, _1: &mut Body) -> unit role=function {
  _0.n = add read _0.n, 1i32
  eval rt seq.push(read _1.tags, "t") : unit
}
fn @f() -> i32 role=function labels=1 {
  let _0: [str] = array<str>[]
  let _1: Body = make struct Body { n = 1i32, tags = read _0 }
  let _2: Round = make struct Round { kind = RoundKind::round, body = read _1 }
  let mut _3: Shape = make union Shape::round { read _2 }
  let _6: i32 = 0i32
  match _3 exhaustive {
    variant round => {
      eval call @touch(read _3 as round.body, read _3 as round.body)
      match _3 exhaustive {
        variant round => {}
        variant flat => {
          eval call @touch(read _3 as round.body, read _3 as flat.body)
        }
      }
    }
    variant flat => {
      eval call @touch(read _3 as flat.body, read _3 as flat.next)
    }
  }
  let _4: i32 = rt seq.length(read _3 as round.body.tags) : i32
  let _5: i32 = add read _4, read _3 as round.body.n
  return read _5
}`,
    after: `fn @touch(_0: &mut Body, _1: &mut Body) -> unit role=function {
  _0.n = add copy _0.n, 1i32
  eval rt seq.push(&mut _1.tags, "t") : unit
}
fn @f() -> i32 role=function labels=1 {
  let _0: [str] = array<str>[]
  let _1: Body = make struct Body { n = 1i32, tags = move _0 }
  let _2: Round = make struct Round { kind = RoundKind::round, body = move _1 }
  let mut _3: Shape = make union Shape::round { move _2 }
  let _6: i32 = 0i32
  match _3 exhaustive {
    variant round (_7:payload: &mut Round) => {
      eval call @touch.parts.parts(&mut _7.body.n, &mut _7.body.tags)
      match _3 exhaustive {
        variant round => {
        }
        variant flat => {
          unwrap variant round (_10:payload: &mut Round) = _3 else trap assert-variant
          let mut _9:outside: Body = take _10.body
          unwrap variant flat (_11:payload: &mut Flat) = _3 else trap assert-variant
          eval call @touch(&mut _9, &mut _11.body)
          unwrap variant round (_12:payload: &mut Round) = _3 else trap assert-variant
          _12.body = move _9
        }
      }
    }
    variant flat (_8:payload: &mut Flat) => {
      eval call @touch(&mut _8.body, &mut _8.next)
    }
  }
  unwrap variant round (_13:payload: &Round) = _3 else trap assert-variant
  let _4: i32 = rt seq.length(&_13.body.tags) : i32
  unwrap variant round (_14:payload: &Round) = _3 else trap assert-variant
  let _5: i32 = add copy _4, copy _14.body.n
  return copy _5
}
fn @touch.parts(_1:n: &mut i32, _0: &mut Body) -> unit role=function {
  _1 = add copy _1, 1i32
  eval rt seq.push(&mut _0.tags, "t") : unit
}
fn @touch.parts.parts(_0:n: &mut i32, _1:tags: &mut [str]) -> unit role=function {
  _0 = add copy _0, 1i32
  eval rt seq.push(&mut _1, "t") : unit
}`,
    clones: [],
  },
  {
    name: "a recursion into the state it also writes",
    source: `${TREE}
fn @visit(_0: &mut Tree) -> unit role=function labels=1 {
  ${M}.cell(root).n = add read ${M}.cell(root).n, 1i32
  _0.n = add read _0.n, read ${M}.cell(root).n
  for 'l0 _1: &mut Tree in each read _0.kids {
    eval call @visit(read _1)
  }
}
fn @f() -> i32 role=function {
  eval call @visit(read ${M}.cell(root).kids[0i32])
  return read ${M}.cell(root).kids[0i32].kids[0i32].n
}`,
    after: `fn @visit(_0: &mut Tree) -> unit role=function caps=[%main exclusive] labels=1 {
  ${M}.cell(root).n = add copy ${M}.cell(root).n, 1i32
  _0.n = add copy _0.n, copy ${M}.cell(root).n
  for 'l0 _1: &mut Tree in each &mut _0.kids {
    eval call @visit(&mut _1)
  }
}
fn @f() -> i32 role=function caps=[%main exclusive] {
  eval call @visit.in_kids()
  return copy ${M}.cell(root).kids[0i32].kids[0i32].n
}
fn @visit.in_kids() -> unit role=function caps=[%main exclusive] labels=1 {
  let _4: &Tree = ref ${M}.cell(root).kids[0i32]
  ${M}.cell(root).n = add copy ${M}.cell(root).n, 1i32
  ${M}.cell(root).kids[0i32].n = add copy ${M}.cell(root).kids[0i32].n, copy ${M}.cell(root).n
  let _1:length: usize = rt seq.length(&${M}.cell(root).kids[0i32].kids) : usize
  for 'l0 _2:position: usize in range(0usize, copy _1) {
    let _0: &mut Tree = ref mut ${M}.cell(root).kids[0i32].kids[copy _2]
    let mut _3:outside: Tree = take ${M}.cell(root).kids[0i32].kids[copy _2]
    eval call @visit(&mut _3)
    ${M}.cell(root).kids[0i32].kids[copy _2] = move _3
  }
}`,
    clones: [],
  },
  {
    name: "a recursion into the state it also reads",
    source: `${TREE}
fn @visit(_0: &mut Tree) -> unit role=function labels=1 {
  let _1: i32 = rt seq.length(read ${M}.cell(root).kids) : i32
  _0.n = add read _0.n, read _1
  for 'l0 _2: &mut Tree in each read _0.kids {
    eval call @visit(read _2)
  }
}
fn @f() -> i32 role=function {
  eval call @visit(read ${M}.cell(root).kids[0i32])
  return read ${M}.cell(root).kids[0i32].kids[0i32].n
}`,
    after: `fn @visit(_0: &mut Tree) -> unit role=function caps=[%main shared] labels=1 {
  let _1: i32 = rt seq.length(&${M}.cell(root).kids) : i32
  _0.n = add copy _0.n, copy _1
  for 'l0 _2: &mut Tree in each &mut _0.kids {
    eval call @visit(&mut _2)
  }
}
fn @f() -> i32 role=function caps=[%main exclusive] {
  eval call @visit.in_kids()
  return copy ${M}.cell(root).kids[0i32].kids[0i32].n
}
fn @visit.in_kids() -> unit role=function caps=[%main exclusive] labels=1 {
  let _5: &Tree = ref ${M}.cell(root).kids[0i32]
  let _0: i32 = rt seq.length(&${M}.cell(root).kids) : i32
  ${M}.cell(root).kids[0i32].n = add copy ${M}.cell(root).kids[0i32].n, copy _0
  let _2:length: usize = rt seq.length(&${M}.cell(root).kids[0i32].kids) : usize
  for 'l0 _3:position: usize in range(0usize, copy _2) {
    let _1: &mut Tree = ref mut ${M}.cell(root).kids[0i32].kids[copy _3]
    let mut _4:outside: Tree = clone[borrowed-source](&${M}.cell(root).kids[0i32].kids[copy _3])
    eval call @visit(&mut _4)
    ${M}.cell(root).kids[0i32].kids[copy _3] = move _4
  }
}`,
    clones: ["visit.in_kids borrowed-source"],
  },
  {
    name: "a recursion with an object and a part further and further inside",
    source: `${TREE}
fn @visit(_0: &mut Tree, _1: &mut Tree) -> unit role=function labels=1 {
  _1.n = add read _1.n, 1i32
  _0.kids[0i32].m = add read _0.kids[0i32].m, 1i32
  for 'l0 _2: &mut Tree in each read _1.kids {
    eval call @visit(read _0, read _2)
  }
}
fn @f() -> i32 role=function {
  let mut _0: Tree = call @tree()
  eval call @visit(read _0, read _0.kids[0i32])
  let _1: i32 = add read _0.kids[0i32].m, read _0.kids[0i32].kids[0i32].n
  return read _1
}`,
    after: `fn @visit(_0: &mut Tree, _1: &mut Tree) -> unit role=function labels=1 {
  _1.n = add copy _1.n, 1i32
  _0.kids[0i32].m = add copy _0.kids[0i32].m, 1i32
  for 'l0 _2: &mut Tree in each &mut _1.kids {
    eval call @visit(&mut _0, &mut _2)
  }
}
fn @f() -> i32 role=function {
  let mut _0: Tree = call @tree()
  eval call @visit.in_kids(&mut _0)
  let _1: i32 = add copy _0.kids[0i32].m, copy _0.kids[0i32].kids[0i32].n
  return copy _1
}
fn @visit.in_kids(_1:around: &mut Tree) -> unit role=function labels=1 {
  let _5: &Tree = ref _1.kids[0i32]
  _1.kids[0i32].n = add copy _1.kids[0i32].n, 1i32
  _1.kids[0i32].m = add copy _1.kids[0i32].m, 1i32
  let _2:length: usize = rt seq.length(&_1.kids[0i32].kids) : usize
  for 'l0 _3:position: usize in range(0usize, copy _2) {
    let _0: &mut Tree = ref mut _1.kids[0i32].kids[copy _3]
    let mut _4:outside: Tree = take _1.kids[0i32].kids[copy _3]
    eval call @visit(&mut _1, &mut _4)
    _1.kids[0i32].kids[copy _3] = move _4
  }
}`,
    clones: [],
  },
];
