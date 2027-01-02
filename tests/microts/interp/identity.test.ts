// The identity check: for each way a value of MIR can stop being the object of JavaScript, a
// program that reads such a value, and its neighbour that reads what is still the same.

import { describe, expect, test } from "bun:test";
import { StaleReadError } from "../../../microts/compiler/mir/interp.ts";
import { formatParseError, parseMir } from "../../../microts/compiler/mir/parse.ts";
import { COPIES_SHOW, type Run, runValid } from "./run.ts";

const DEFINITIONS = `mir phase=built dialect=solid
struct P { n: i32 }
struct Two { a: P, b: P }
struct Box { p: P, xs: [P] }
cap %Main unit Main
unit Main {
  kind module
  storage singleton
  cap %Main
  cells g
  setup @setup
  dispose @dispose
}
cell g: P unit Main kind plain
entry init=@init
fn @setup() -> unitref<Main> role=unit-setup {
  return singleton<Main>
}
fn @dispose(_0:self: unitref<Main>) -> unit role=unit-dispose {
  return
}
fn @init() -> unit role=entry caps=[%Main exclusive] {
  eval call @setup()
  let _0: P = make struct P { n = 1i32 }
  cell(g @ singleton<Main>, raw) = read _0
  return
}
fn @set(_0:p: &mut P) -> unit role=function {
  _0.n = 9i32
  return
}
fn @get(_0:p: &P) -> i32 role=function {
  return read _0.n
}
fn @replace(_0:p: &mut P) -> unit role=closure {
  let _1: P = make struct P { n = 9i32 }
  _0 = read _1
  return
}
fn @addTo(_0:p: &mut P) -> unit role=closure {
  eval call @set(read _0)
  return
}
`;

interface Program {
  /** The header of the function behind its name. Default: a function that returns an integer. */
  readonly head?: string;
  readonly body: string;
}

function load({ head = "() -> i32 role=function", body }: Program, options: { readonly checkIdentity?: boolean } = {}): Run {
  const parsed = parseMir(`${DEFINITIONS}fn @f${head} {\n${body}\n}\n`);
  if ("errors" in parsed) throw new Error(parsed.errors.map(formatParseError).join("\n"));
  const run = runValid(parsed.program, parsed.types, options);
  run.interp.init();
  return run;
}

function staleRead(program: Program): StaleReadError {
  try {
    load(program).call("f");
  } catch (error) {
    if (error instanceof StaleReadError) return error;
    throw error;
  }
  throw new Error("no read is stale");
}

/** `stale` reads a value that JavaScript does not have at the place, and `same` does not. */
function rule(name: string, { stale, same, gives, says }: { readonly stale: Program; readonly same: Program; /** What `same` returns. */ readonly gives: string; /** A part of the message. */ readonly says: string }): void {
  test(name, () => {
    const { message } = staleRead(stale);
    expect(message).toContain("alias-stale-read: ");
    expect(message).toContain(says);
    // The program runs to its end when nothing compares.
    load(stale, COPIES_SHOW).call("f");
    expect(load(same).call("f")).toBe(gives);
  });
}

/** A record `_1:a` and a second name `_2:b` of it. */
const TWO_NAMES = `let _0: P = make struct P { n = 1i32 }
  let mut _1:a: P = read _0
  let mut _2:b: P = read _1`;

/** An array `_3:xs` of two records, 1 and 2. */
const ARRAY = `let _0: P = make struct P { n = 1i32 }
  let _1: P = make struct P { n = 2i32 }
  let _2: [P] = array<P>[read _0, read _1]
  let mut _3:xs: [P] = read _2`;

const SAME_ROLE = "() -> i32 role=function";

describe("an object with two names", () => {
  rule("is written through one and read through the other", {
    stale: { body: `${TWO_NAMES}\n  _2.n = 5i32\n  return read _1.n` },
    same: { body: `${TWO_NAMES}\n  _2.n = 5i32\n  return read _2.n` },
    gives: "5",
    says: "_1:a.n is 1, and in JavaScript it is 5",
  });

  rule("is written with the value it has, which JavaScript cannot tell", {
    stale: { body: `${TWO_NAMES}\n  _2.n = 2i32\n  return read _1.n` },
    same: { body: `${TWO_NAMES}\n  _2.n = 1i32\n  return read _1.n` },
    gives: "1",
    says: "written in \"f\" at `_2.n = 2i32`",
  });

  rule("is written by a callee", {
    stale: { body: `${TWO_NAMES}\n  eval call @set(read _2)\n  return read _1.n` },
    same: { body: `${TWO_NAMES}\n  eval call @set(read _2)\n  return read _2.n` },
    gives: "9",
    says: 'written in "set" at `_0.n = 9i32`',
  });

  rule("is read by a callee", {
    stale: { body: `${TWO_NAMES}\n  _2.n = 5i32\n  let _3: i32 = call @get(read _1)\n  return read _3` },
    same: { body: `${TWO_NAMES}\n  _2.n = 5i32\n  let _3: i32 = call @get(read _2)\n  return read _3` },
    gives: "5",
    says: 'read in "get" at `return read _0.n`',
  });

  rule("is written by a closure, through the variable it captures", {
    stale: { body: `${TWO_NAMES}\n  eval call @addTo(read _2)\n  return read _1.n` },
    same: { body: `${TWO_NAMES}\n  eval call @addTo(read _2)\n  return read _2.n` },
    gives: "9",
    says: "_1:a.n is 1, and in JavaScript it is 9",
  });

  // `same`: one of the names gets another object, so the object of the other one is as it was.
  rule("is replaced in one of them, and written after", {
    stale: { body: `${TWO_NAMES}\n  let _3: P = make struct P { n = 7i32 }\n  let mut _4:c: P = read _1\n  _1 = read _3\n  _4.n = 5i32\n  return read _2.n` },
    same: { body: `${TWO_NAMES}\n  let _3: P = make struct P { n = 7i32 }\n  _1 = read _3\n  _1.n = 5i32\n  return read _2.n` },
    gives: "1",
    says: "_2:b.n is 1, and in JavaScript it is 5",
  });

  rule("is assigned by a closure, which changes the variable and no object", {
    stale: { body: `${TWO_NAMES}\n  eval call @replace(read _1)\n  let mut _3:c: P = read _1\n  _3.n = 4i32\n  return read _1.n` },
    same: { body: `${TWO_NAMES}\n  eval call @replace(read _1)\n  return read _2.n` },
    gives: "1",
    says: "_1:a.n is 9, and in JavaScript it is 4",
  });

  rule("is at two places of one value", {
    stale: { body: `let _0: P = make struct P { n = 1i32 }\n  let _1: Two = make struct Two { a = read _0, b = read _0 }\n  let mut _2:t: Two = read _1\n  _2.a.n = 5i32\n  return read _2.b.n` },
    same: { body: `let _0: P = make struct P { n = 1i32 }\n  let _1: Two = make struct Two { a = read _0, b = read _0 }\n  let mut _2:t: Two = read _1\n  _2.a.n = 5i32\n  return read _2.a.n` },
    gives: "5",
    says: "_2:t.b.n is 1, and in JavaScript it is 5",
  });

  rule("is at a variable of a module", {
    stale: { head: "() -> i32 role=function caps=[%Main exclusive]", body: "let mut _0:a: P = read cell(g @ singleton<Main>, raw)\n  _0.n = 5i32\n  return read cell(g @ singleton<Main>, raw).n" },
    same: { head: "() -> i32 role=function caps=[%Main exclusive]", body: "let mut _0:a: P = read cell(g @ singleton<Main>, raw)\n  _0.n = 5i32\n  return read _0.n" },
    gives: "5",
    says: 'the cell "g".n is 1, and in JavaScript it is 5',
  });

  rule("is in an option, which is no object", {
    stale: { body: `${TWO_NAMES}\n  let _3: P? = make some P? { read _1 }\n  _1.n = 5i32\n  let _4: i32\n  match _3 exhaustive {\n    some => {\n      _4 = read _3?.n\n    }\n    none => {\n      _4 = 0i32\n    }\n  }\n  return read _4` },
    same: { body: `${TWO_NAMES}\n  let _3: P? = make some P? { read _1 }\n  _1.n = 5i32\n  let _4: i32\n  match _3 exhaustive {\n    some => {\n      _4 = 3i32\n    }\n    none => {\n      _4 = 0i32\n    }\n  }\n  return read _4` },
    gives: "3",
    says: "_3?.n is 1, and in JavaScript it is 5",
  });
});

describe("the elements of an array", () => {
  rule("move below a name of one of them", {
    stale: { body: `${ARRAY}\n  let _4:x: &P = ref _3[0i32]\n  eval rt seq.reverse(read _3) : unit\n  return read _4.n` },
    same: { body: `${ARRAY}\n  let _4:x: &P = ref _3[0i32]\n  let _5: P = make struct P { n = 3i32 }\n  eval rt seq.push(read _3, read _5) : unit\n  return read _4.n` },
    gives: "1",
    says: "_3:xs[0]",
  });

  rule("are sorted below a name of one of them", {
    stale: { head: `${SAME_ROLE} labels=1`, body: `${ARRAY}\n  let _4:x: &P = ref _3[0i32]\n  sortBy _3 (_5:a: &P, _6:b: &P) -> _7:order: i32 {\n    _7 = sub read _6.n, read _5.n\n  }\n  return read _4.n` },
    same: { head: `${SAME_ROLE} labels=1`, body: `${ARRAY}\n  let _4:x: &P = ref _3[0i32]\n  sortBy _3 (_5:a: &P, _6:b: &P) -> _7:order: i32 {\n    _7 = sub read _5.n, read _6.n\n  }\n  return read _4.n` },
    gives: "1",
    says: "written in \"f\" at `sortBy",
  });

  rule("are removed, and the one removed is written", {
    stale: { body: `${ARRAY}\n  let _4:x: P = read _3[1i32]\n  let mut _5:last: P? = rt seq.pop(read _3) : P?\n  match _5 exhaustive {\n    some => {\n      _5?.n = 7i32\n    }\n    none => {\n    }\n  }\n  return read _4.n` },
    same: { body: `${ARRAY}\n  let _4:x: P = read _3[0i32]\n  let mut _5:last: P? = rt seq.pop(read _3) : P?\n  match _5 exhaustive {\n    some => {\n      _5?.n = 7i32\n    }\n    none => {\n    }\n  }\n  return read _4.n` },
    gives: "1",
    says: "_4:x.n is 2, and in JavaScript it is 7",
  });

  rule("are in a spread, which is another array of the same objects", {
    stale: { body: `${ARRAY}\n  let _4: [P] = read _3 makes array\n  let mut _5:ys: [P] = read _4\n  _5[0i32].n = 7i32\n  return read _3[0i32].n` },
    same: { body: `${ARRAY}\n  let _4: [P] = read _3 makes array\n  let mut _5:ys: [P] = read _4\n  let _6: P = make struct P { n = 7i32 }\n  _5[0i32] = read _6\n  return read _3[0i32].n` },
    gives: "1",
    says: "_3:xs[0].n is 1, and in JavaScript it is 7",
  });

  rule("are in a second name of the array, whose length is the one length", {
    stale: { body: `${ARRAY}\n  let mut _4:ys: [P] = read _3\n  eval rt seq.clear(read _4) : unit\n  let _5: i32 = rt seq.length(read _3) : i32\n  return read _5` },
    same: { body: `${ARRAY}\n  let _4: [P] = read _3 makes array\n  let mut _5:ys: [P] = read _4\n  eval rt seq.clear(read _5) : unit\n  let _6: i32 = rt seq.length(read _3) : i32\n  return read _6` },
    gives: "2",
    says: "the length of a value is 2, and in JavaScript it is 0",
  });

  rule("are in a slice, which reads the elements it has", {
    stale: { body: `${ARRAY}\n  let mut _4:ys: [P] = rt seq.slice(read _3, 0i32, 1i32) : [P]\n  _4[0i32].n = 7i32\n  return read _3[0i32].n` },
    same: { body: `${ARRAY}\n  let mut _4:ys: [P] = rt seq.slice(read _3, 0i32, 1i32) : [P]\n  _4[0i32].n = 7i32\n  return read _3[1i32].n` },
    gives: "2",
    says: "written in \"f\" at `_4[0i32].n = 7i32`",
  });

  rule("are compared one by one when an operation reads some of them", {
    stale: { body: `let _0: [i32] = array<i32>[1i32, 2i32]\n  let mut _1:xs: [i32] = read _0\n  let mut _2:ys: [i32] = read _1\n  _2[1i32] = 7i32\n  let _3: [i32] = rt seq.slice(read _1, 1i32, 2i32) : [i32]\n  return read _3[0i32]` },
    same: { body: `let _0: [i32] = array<i32>[1i32, 2i32]\n  let mut _1:xs: [i32] = read _0\n  let mut _2:ys: [i32] = read _1\n  _2[1i32] = 7i32\n  let _3: [i32] = rt seq.slice(read _1, 0i32, 1i32) : [i32]\n  return read _3[0i32]` },
    gives: "1",
    says: "the element 1 of a value is 2, and in JavaScript it is 7",
  });

  rule("are written by a loop that goes through them", {
    stale: { head: `${SAME_ROLE} labels=1`, body: `${ARRAY}\n  let _4:first: P = read _3[0i32]\n  for 'l0 _5:x: &mut P in each read _3 {\n    _5.n = 7i32\n  }\n  return read _4.n` },
    same: { head: `${SAME_ROLE} labels=1`, body: `${ARRAY}\n  let _4:first: P = read _3[0i32]\n  for 'l0 _5:x: &mut P in each read _3 {\n    _5.n = 7i32\n  }\n  return read _3[0i32].n` },
    gives: "7",
    says: "_4:first.n is 1, and in JavaScript it is 7",
  });
});

describe("one value at each position of an array", () => {
  const filled = (n: number, makes = ""): string => `let _0: P = make struct P { n = 1i32 }\n  let mut _1:xs: [P] = rt seq.filled(2i32, read _0) : [P]${makes}\n  _1[0i32].n = 5i32\n  return read _1[${n}i32].n`;

  rule("is one object after Array.fill", {
    stale: { body: filled(1) },
    same: { body: filled(0) },
    gives: "5",
    says: "_1:xs[1].n is 1, and in JavaScript it is 5",
  });

  test("is a copy of its own after the fill of the library", () => {
    expect(load({ body: filled(1, " makes deep") }).call("f")).toBe("1");
  });
});

describe("a take", () => {
  rule("leaves a slot that nothing reads", {
    stale: { body: `${ARRAY}\n  let _4: [P]\n  _4 = take _3\n  let _5: i32 = rt seq.length(read _3) : i32\n  return read _5` },
    same: { body: `${ARRAY}\n  let _4: [P]\n  _4 = take _3\n  let _5: i32 = rt seq.length(read _4) : i32\n  return read _5` },
    gives: "2",
    says: "what a take left",
  });

  rule("leaves a slot that can be written", {
    stale: { body: `${ARRAY}\n  let _4: [P]\n  _4 = take _3\n  let _5: P = make struct P { n = 7i32 }\n  eval rt seq.push(read _3, read _5) : unit\n  return 0i32` },
    same: { body: `${ARRAY}\n  let _4: [P]\n  _4 = take _3\n  _3 = read _4\n  return read _3[1i32].n` },
    gives: "2",
    says: "taken in \"f\" at `_4 = take _3`",
  });

  rule("leaves a value that can be passed on, which is no read", {
    stale: { body: `${ARRAY}\n  let _4: P = make struct P { n = 3i32 }\n  let _5: Box = make struct Box { p = read _4, xs = read _3 }\n  let mut _6:box: Box = read _5\n  let _7: [P]\n  _7 = take _6.xs\n  let _8:other: Box = read _6\n  let _9: i32 = rt seq.length(read _8.xs) : i32\n  return read _9` },
    same: { body: `${ARRAY}\n  let _4: P = make struct P { n = 3i32 }\n  let _5: Box = make struct Box { p = read _4, xs = read _3 }\n  let mut _6:box: Box = read _5\n  let _7: [P]\n  _7 = take _6.xs\n  let _8:other: Box = read _6\n  return read _8.p.n` },
    gives: "3",
    says: "is what a take left",
  });
});

describe("a name of a place", () => {
  const BOX = `let _0: P = make struct P { n = 1i32 }\n  let _1: [P] = array<P>[]\n  let _2: Box = make struct Box { p = read _0, xs = read _1 }\n  let mut _3:box: Box = read _2`;

  rule("keeps its object when the place gets another one", {
    stale: { body: `${BOX}\n  let _4:p: &P = ref _3.p\n  let _5: P = make struct P { n = 7i32 }\n  _3.p = read _5\n  return read _4.n` },
    same: { body: `${BOX}\n  let _4:p: &P = ref _3.p\n  _3.p.n = 7i32\n  return read _4.n` },
    gives: "7",
    says: "written in \"f\" at `_3.p = read _5`",
  });

  rule("is passed on with what it holds", {
    stale: { body: `${BOX}\n  let _4:p: &P = ref _3.p\n  let _5: P = make struct P { n = 7i32 }\n  _3.p = read _5\n  let _6: i32 = call @get(read _4)\n  return read _6` },
    same: { body: `${BOX}\n  let _4:p: &P = ref _3.p\n  let _5: P = make struct P { n = 7i32 }\n  _3.p = read _5\n  let _6: i32 = call @get(read _3.p)\n  return read _6` },
    gives: "7",
    says: 'read in "get"',
  });
});

describe("a value that leaves the program", () => {
  const head = "() -> P role=function";

  rule("is read as a whole", {
    stale: { head, body: `${TWO_NAMES}\n  _2.n = 5i32\n  return read _1` },
    same: { head, body: `${TWO_NAMES}\n  _2.n = 5i32\n  return read _2` },
    gives: "{n:5}",
    says: "read from outside the program",
  });
});

describe("what a value makes", () => {
  const copied = (makes: string): string => `${TWO_NAMES}\n  let _3: P = read _1${makes}\n  let mut _4:c: P = read _3\n  _4.n = 5i32\n  return read _1.n`;

  test("copy(x) makes an object of its own", () => {
    expect(load({ body: copied(" makes deep") }).call("f")).toBe("1");
  });

  test("a use without a mark gives the object itself", () => {
    expect(staleRead({ body: copied("") }).message).toContain("_1:a.n is 1, and in JavaScript it is 5");
  });

  const converted = (makes: string, read: number): string =>
    `${TWO_NAMES}\n  note @0 = _1\n  let _3: i32 = read _1.n\n  let mut _4:c: P = make struct P { n = read _3 }${makes}\n  _1.n = 5i32\n  return read _${read}.n`;

  rule("a conversion makes none: the value is the object of the note", {
    stale: { body: converted(" makes same @0", 4) },
    same: { body: converted("", 4) },
    gives: "1",
    says: "_4:c.n is 1, and in JavaScript it is 5",
  });

  rule("an array that gets its elements back is the array it was", {
    stale: { body: `${ARRAY}\n  let mut _4:ys: [P] = read _3\n  note @0 = _3\n  let _5: [P] = array<P>[]\n  _3 = read _5 makes content @0\n  let _6: i32 = rt seq.length(read _4) : i32\n  return read _6` },
    same: { body: `${ARRAY}\n  let mut _4:ys: [P] = read _3\n  let _5: [P] = array<P>[]\n  _3 = read _5\n  let _6: i32 = rt seq.length(read _4) : i32\n  return read _6` },
    gives: "2",
    says: "the length of a value is 2, and in JavaScript it is 0",
  });
});

describe("a note", () => {
  const REPLACED = `let _4: P = make struct P { n = 7i32 }\n  _3[0i32] = read _4`;

  rule("has the object of its statement when the place gets another one", {
    stale: { body: `${ARRAY}\n  note @0 = _3[0i32]\n  ${REPLACED}\n  return read _3[0i32]@0.n` },
    same: { body: `${ARRAY}\n  ${REPLACED}\n  note @0 = _3[0i32]\n  return read _3[0i32]@0.n` },
    gives: "7",
    says: "written in \"f\" at `_3[0i32] = read _4`",
  });

  // The array is the same one, and its element is another.
  rule("is of the object before the first projections, whatever is behind the others", {
    stale: { body: `${ARRAY}\n  note @0 = _3\n  let _4: [P] = array<P>[read _0]\n  _3 = read _4\n  return read _3@0[0i32].n` },
    same: { body: `${ARRAY}\n  note @0 = _3\n  ${REPLACED}\n  return read _3@0[0i32].n` },
    gives: "7",
    says: "_3:xs is an object, and in JavaScript it is another object",
  });

  rule("is tested at a write too", {
    stale: { body: `${ARRAY}\n  note @0 = _3[0i32]\n  ${REPLACED}\n  _3[0i32]@0.n = 8i32\n  return 0i32` },
    same: { body: `${ARRAY}\n  note @0 = _3[0i32]\n  _3[0i32]@0.n = 8i32\n  return read _3[0i32].n` },
    gives: "8",
    says: "_3:xs[0]",
  });

  rule("has the object of the last run of its statement", {
    stale: { body: `${ARRAY}\n  note @0 = _3[0i32]\n  note @0 = _3[1i32]\n  return read _3[0i32]@0.n` },
    same: { body: `${ARRAY}\n  note @0 = _3[0i32]\n  note @0 = _3[1i32]\n  return read _3[1i32]@0.n` },
    gives: "2",
    says: "_3:xs[0]",
  });
});

test("the message names the places that hold the object", () => {
  expect(staleRead({ body: `${TWO_NAMES}\n  _2.n = 5i32\n  return read _1.n` }).message).toMatch(/the object is at .*_1:a, _2:b/);
});

test("a value is compared at every depth, however deep", () => {
  const error = staleRead({ head: "() -> [Two] role=function", body: `let _0: P = make struct P { n = 1i32 }\n  let _1: Two = make struct Two { a = read _0, b = read _0 }\n  let _2: [Two] = array<Two>[read _1]\n  let mut _3:ts: [Two] = read _2\n  _3[0i32].a.n = 5i32\n  return read _3` });
  expect(error.message).toContain('the field "n" is 1, and in JavaScript it is 5');
});
