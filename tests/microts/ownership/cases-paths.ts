// Values that each path gives a local and that are only read afterwards: branches.ts binds a
// reference on each path, and keeps the copies whose source does not stay as it is.

import type { OwnershipCase } from "./cases.ts";
import { MAIN as M, OTHER as O, stateProgram } from "./state.ts";

/** Runs `@f` once for each of the two values of its parameter. */
const both = (body: string, more = "") =>
  stateProgram(
    `${more}fn @f(_0: bool) -> str role=function {
${body}
}
fn @run() -> str role=function {
  let _0: str = call @f(true)
  let _1: str = call @f(false)
  let _2: str = rt text.format(read _0, read _1) : str
  return read _2
}`,
    ["run"],
  );

export const pathCases: readonly OwnershipCase[] = [
  {
    name: "every path copies a place",
    source: both(`  let _1: str
  if read _0 {
    _1 = read ${M}.cell(current).name
  } else {
    _1 = read ${O}.cell(label)
  }
  let _2: i32 = rt text.length(read _1) : i32
  let _3: str = rt text.format(read _1, read _2) : str
  return read _3`),
    after: `fn @f(_0: bool) -> str role=function caps=[%main shared, %other shared] {
  let _1: &str
  if copy _0 {
    _1 = ref ${M}.cell(current).name
  } else {
    _1 = ref ${O}.cell(label)
  }
  let _2: i32 = rt text.length(&_1) : i32
  let _3: str = rt text.format(&_1, &_2) : str
  return move _3
}`,
    clones: [],
  },
  {
    name: "one path copies a place and the others make a value",
    source: both(`  let _1: str
  if read _0 {
    _1 = read ${M}.cell(current).name
  } else {
    _1 = rt text.format("no ", read ${O}.cell(label)) : str
  }
  let _2: str = rt text.format(read _1, read _1) : str
  return read _2`),
    after: `fn @f(_0: bool) -> str role=function caps=[%main shared, %other shared] {
  let mut _3:made: str
  let _1: &str
  if copy _0 {
    _1 = ref ${M}.cell(current).name
  } else {
    _3 = rt text.format("no ", &${O}.cell(label)) : str
    _1 = ref _3
  }
  let _2: str = rt text.format(&_1, &_1) : str
  return move _2
}`,
    clones: [],
  },
  {
    name: "the source of one path is written while the value is in use",
    source: both(`  let _1: str
  if read _0 {
    _1 = read ${M}.cell(current).name
  } else {
    _1 = read ${O}.cell(label)
  }
  eval rt text.append(read ${M}.cell(current).name, "!") : unit
  let _2: str = rt text.format(read _1, read ${M}.cell(current).name) : str
  return read _2`),
    after: `fn @f(_0: bool) -> str role=function caps=[%main exclusive, %other shared] {
  let mut _3:made: str
  let _1: &str
  if copy _0 {
    _3 = clone[borrowed-source](&${M}.cell(current).name)
    _1 = ref _3
  } else {
    _1 = ref ${O}.cell(label)
  }
  eval rt text.append(&mut ${M}.cell(current).name, "!") : unit
  let _2: str = rt text.format(&_1, &${M}.cell(current).name) : str
  return move _2
}`,
    clones: ["f borrowed-source"],
  },
  {
    name: "the source of one path is written on that path before the copy, and after the last use",
    source: both(`  let _1: str
  ${M}.cell(current).name = "first"
  if read _0 {
    ${M}.cell(current).name = "second"
    _1 = read ${M}.cell(current).name
  } else {
    _1 = read ${O}.cell(label)
    ${M}.cell(current).name = "third"
  }
  let _2: str = rt text.format(read _1) : str
  eval rt text.append(read ${M}.cell(current).name, "!") : unit
  eval rt text.append(read ${O}.cell(label), "!") : unit
  return read _2`),
    after: `fn @f(_0: bool) -> str role=function caps=[%main exclusive, %other exclusive] {
  let _1: &str
  ${M}.cell(current).name = "first"
  if copy _0 {
    ${M}.cell(current).name = "second"
    _1 = ref ${M}.cell(current).name
  } else {
    _1 = ref ${O}.cell(label)
    ${M}.cell(current).name = "third"
  }
  let _2: str = rt text.format(&_1) : str
  eval rt text.append(&mut ${M}.cell(current).name, "!") : unit
  eval rt text.append(&mut ${O}.cell(label), "!") : unit
  return move _2
}`,
    clones: [],
  },
  {
    name: "a path takes what nothing reads again",
    source: both(`  let _1: str
  if read _0 {
    _1 = read ${M}.cell(current).name
  } else {
    _1 = read ${O}.cell(label)
  }
  ${M}.cell(current).name = "later"
  let _2: str = rt text.format(read _1, read ${M}.cell(current).name) : str
  return read _2`),
    after: `fn @f(_0: bool) -> str role=function caps=[%main exclusive, %other shared] {
  let mut _3:made: str
  let _1: &str
  if copy _0 {
    _3 = take ${M}.cell(current).name
    _1 = ref _3
  } else {
    _1 = ref ${O}.cell(label)
  }
  ${M}.cell(current).name = "later"
  let _2: str = rt text.format(&_1, &${M}.cell(current).name) : str
  return move _2
}`,
    clones: [],
  },
  {
    name: "what a path copies goes out of scope",
    source: both(`  let _1: str
  if read _0 {
    let _2: Item = call @item("x", 1i32)
    _1 = read _2.tags[0i32]
    eval rt host.log(read _2.tags[0i32]) : unit
  } else {
    _1 = read ${O}.cell(label)
  }
  let _3: str = rt text.format(read _1) : str
  return read _3`),
    after: `fn @f(_0: bool) -> str role=function caps=[%other shared, %host exclusive] {
  let mut _4:made: str
  let _1: &str
  if copy _0 {
    let _2: Item = call @item("x", 1i32)
    _4 = clone[borrowed-source](&_2.tags[0i32])
    _1 = ref _4
    eval rt host.log(&_2.tags[0i32]) : unit
  } else {
    _1 = ref ${O}.cell(label)
  }
  let _3: str = rt text.format(&_1) : str
  return move _3
}`,
    clones: ["f borrowed-source"],
  },
  {
    name: "the payload of a pattern, in storage that stays",
    source: both(`  let _1: str
  match ${M}.cell(pick) exhaustive {
    some => {
      _1 = read ${M}.cell(pick)?.name
    }
    none => {
      _1 = "none"
    }
  }
  let _2: str = rt text.format(read _1) : str
  return read _2`),
    after: `fn @f(_0: bool) -> str role=function caps=[%main shared] {
  let mut _4:made: str
  let _1: &str
  match ${M}.cell(pick) exhaustive {
    some (_3:payload: &Item) => {
      _1 = ref _3.name
    }
    none => {
      _4 = "none"
      _1 = ref _4
    }
  }
  let _2: str = rt text.format(&_1) : str
  return move _2
}`,
    clones: [],
  },
  {
    name: "a value in a loop, whose source another turn changes",
    source: both(`  let mut _1: str = ""
  for 'l0 _2: i32 in range(0i32, 3i32) {
    let _3: str
    if read _0 {
      _3 = read ${M}.cell(items)[read _2].name
    } else {
      _3 = read ${O}.cell(label)
    }
    eval rt text.append(read _1, read _3) : unit
    ${M}.cell(items)[2i32].name = "changed"
  }
  return read _1`),
    after: `fn @f(_0: bool) -> str role=function caps=[%main exclusive, %other shared] labels=1 {
  let mut _1: str = ""
  for 'l0 _2: i32 in range(0i32, 3i32) {
    let _3: &str
    if copy _0 {
      _3 = ref ${M}.cell(items)[copy _2].name
    } else {
      _3 = ref ${O}.cell(label)
    }
    eval rt text.append(&mut _1, &_3) : unit
    ${M}.cell(items)[2i32].name = "changed"
  }
  return move _1
}`,
    clones: [],
  },
  {
    name: "a callee gets the capability one path copies from",
    source: both(
      `  let _1: str
  if read _0 {
    _1 = read ${M}.cell(current).name
  } else {
    _1 = read ${O}.cell(label)
  }
  eval call @touch()
  let _2: str = rt text.format(read _1) : str
  return read _2`,
      `fn @touch() -> unit role=function {
  ${M}.cell(current).name = "touched"
}
`,
    ),
    after: `fn @f(_0: bool) -> str role=function caps=[%main exclusive, %other shared] {
  let mut _3:made: str
  let _1: &str
  if copy _0 {
    _3 = clone[borrowed-source](&${M}.cell(current).name)
    _1 = ref _3
  } else {
    _1 = ref ${O}.cell(label)
  }
  eval call @touch()
  let _2: str = rt text.format(&_1) : str
  return move _2
}`,
    clones: ["f borrowed-source"],
  },
  {
    name: "a value that is given away stays a value",
    source: both(`  let _1: str
  if read _0 {
    _1 = read ${M}.cell(current).name
  } else {
    _1 = read ${O}.cell(label)
  }
  eval rt seq.push(read ${M}.cell(current).tags, read _1) : unit
  return "done"`),
    after: `fn @f(_0: bool) -> str role=function caps=[%main exclusive, %other shared] {
  let mut _1: str
  if copy _0 {
    _1 = clone[borrowed-source](&${M}.cell(current).name)
  } else {
    _1 = clone[borrowed-source](&${O}.cell(label))
  }
  eval rt seq.push(&mut ${M}.cell(current).tags, move _1) : unit
  return "done"
}`,
    clones: ["f borrowed-source", "f borrowed-source"],
  },
  {
    name: "a value that is changed stays a value",
    source: both(`  let mut _1: str
  if read _0 {
    _1 = read ${M}.cell(current).name
  } else {
    _1 = read ${O}.cell(label)
  }
  eval rt text.append(read _1, "!") : unit
  return read _1`),
    after: `fn @f(_0: bool) -> str role=function caps=[%main shared, %other shared] {
  let mut _1: str
  if copy _0 {
    _1 = clone[borrowed-source](&${M}.cell(current).name)
  } else {
    _1 = clone[borrowed-source](&${O}.cell(label))
  }
  eval rt text.append(&mut _1, "!") : unit
  return move _1
}`,
    clones: ["f borrowed-source", "f borrowed-source"],
  },
];
