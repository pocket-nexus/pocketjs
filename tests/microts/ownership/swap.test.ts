// Two elements of an array that change places: what becomes one operation, and what keeps its
// reads and stores because a statement could tell the difference.

import { expect, test } from "bun:test";
import { printProgram } from "../../../microts/compiler/mir/print.ts";
import { copiesOf, input, issuesOf, observe, owned } from "./kit.ts";
import { MAIN as M, OTHER as O, stateProgram } from "./state.ts";

const ITEMS = `${M}.cell(items)`;

/** `_<at + 2>` says whether the element is in the array. */
const isThere = (at: number, position: string, array = ITEMS) => `let _${at}: usize = cast<usize>(read ${position})
let _${at + 1}: usize = rt seq.length(read ${array}) : usize
let _${at + 2}: bool = lt read _${at}, read _${at + 1}`;
const tested = (at: number, position: string, array = ITEMS) => `${isThere(at, position, array)}
let _${at + 3}: bool = not read _${at + 2}
if read _${at + 3} {
  trap assert-present
}`;
const stored = (at: number, position: string, value: string, array = ITEMS) => `${isThere(at, position, array)}
if read _${at + 2} {
  ${array}[read ${position}] = read ${value}
} else {
  eval rt seq.push(read ${array}, read ${value}) : unit
}`;

interface Parts {
  /** Both elements are read and no store has been made. */
  readonly between?: string;
  /** One store has been made. */
  readonly halfway?: string;
  readonly after?: string;
  readonly tests?: string;
  readonly reads?: string;
  readonly stores?: readonly [string, string];
}

/** The text with its locals numbered in the order of their first mention, as a function has to number them. */
function numbered(body: string): string {
  const numbers = new Map([["_0", "_0"], ["_1", "_1"]]);
  return body.replace(/\b_\d+\b/g, (local) => {
    const known = numbers.get(local) ?? `_${numbers.size}`;
    numbers.set(local, known);
    return known;
  });
}

/** The exchange of the elements at `_0` and `_1`, once for two positions and once for one. */
function exchange({ between = "", halfway = "", after = "", tests = `${tested(10, "_0")}\n${tested(20, "_1")}`, reads = `let _2: Item = read ${ITEMS}[read _0]\nlet _3: Item\n_3 = take ${ITEMS}[read _1]`, stores = [stored(30, "_0", "_3"), stored(40, "_1", "_2")] }: Parts = {}): string {
  return stateProgram(
    `fn @length() -> i32 role=function {
  return read ${ITEMS}[0i32].n
}
fn @f(_0: i32, _1: i32) -> unit role=function {
${numbered([tests, reads, between, stores[0], halfway, stores[1], after].filter((part) => part !== "").join("\n"))}
}
fn @run() -> unit role=function {
  eval call @f(0i32, 2i32)
  eval call @f(1i32, 1i32)
  eval call @f(2i32, 1i32)
}`,
    ["run"],
  );
}

/** The copies of the program. The pass changes nothing the program shows. */
function copies(source: string, swaps: boolean): readonly string[] {
  const before = observe(input(source));
  const result = owned(source);
  expect(issuesOf(result)).toEqual([]);
  expect(before).not.toBeNull();
  expect(observe(result)).toEqual(before);
  expect(printProgram(result.program, result.types).includes("seq.swap")).toBe(swaps);
  return copiesOf(result.program);
}

const count = (value: string) => `${M}.cell(count) = add read ${M}.cell(count), ${value}`;
const indices = `let _4: i32 = read _0\nlet _5: i32 = read _1\n${tested(10, "_4")}\nlet _6: i32 = read _5\n${tested(20, "_6")}`;

test.each([
  ["through one local", exchange()],
  ["the second value without a local", exchange({ reads: `let _2: Item = read ${ITEMS}[read _0]`, stores: [`${isThere(30, "_0")}\nif read _32 {\n  ${ITEMS}[read _0] = read ${ITEMS}[read _1]\n} else {\n  trap index-out-of-range\n}`, stored(40, "_1", "_2")] })],
  ["the second value through a reference", exchange({ reads: `let _4: &mut Item = ref mut ${ITEMS}[read _1]\nlet _2: Item = read ${ITEMS}[read _0]\nlet _3: Item\n_3 = take _4` })],
  ["a value that one local hands on to another", exchange({ reads: `let _4: Item\n_4 = take ${ITEMS}[read _0]\nlet _2: Item = read _4\nlet _3: Item = read ${ITEMS}[read _1]` })],
  ["the stores the other way round", exchange({ reads: `let _2: Item = read ${ITEMS}[read _0]\nlet _3: Item = read ${ITEMS}[read _1]`, stores: [stored(30, "_1", "_2"), stored(40, "_0", "_3")] })],
  ["positions in several locals", exchange({ tests: indices, reads: `let _2: Item = read ${ITEMS}[read _4]\nlet _3: Item = read ${ITEMS}[read _5]`, stores: [stored(30, "_0", "_3"), stored(40, "_6", "_2")] })],
  ["stores without a test of their own", exchange({ stores: [`${ITEMS}[read _0] = read _3`, `${ITEMS}[read _1] = read _2`] })],
  ["numbers that are computed in between", exchange({ between: "let _4: i32 = add read _0, read _1", halfway: `let _5: usize = rt seq.length(read ${ITEMS}) : usize` })],
])("one operation: %s", (_, source) => {
  expect(copies(source, true)).toEqual([]);
});

/** The first element stays where it is until the second one is read. */
const TAKEN = ["f cell-snapshot"];
test.each([
  ["a part of an element is read between the stores", exchange({ halfway: count(`read ${ITEMS}[0i32].n`) }), TAKEN],
  ["the length of a part of an element is read between the stores", exchange({ halfway: `let _4: i32 = rt seq.length(read ${ITEMS}[0i32].tags) : i32` }), TAKEN],
  ["a function that reads an element is called between the stores", exchange({ halfway: `let _4: i32 = call @length()\n${count("read _4")}` }), TAKEN],
  ["an element is written between the reads and the stores", exchange({ between: `${ITEMS}[0i32].n = 7i32` }), TAKEN],
  ["the array gets longer between the stores", exchange({ halfway: `let _4: Item = call @item("new", 1i32)\neval rt seq.push(read ${ITEMS}, read _4) : unit` }), TAKEN],
  ["the value is used after the stores", exchange({ after: count("read _2.n"), reads: `let _2: Item = read ${ITEMS}[read _0]\nlet _3: Item = read ${ITEMS}[read _1]` }), ["f cell-snapshot", "f borrowed-source", "f call-overlap", "f live-after-consume", "f live-after-consume"]],
  ["a position changes between the stores", exchange({ tests: `let mut _4: i32 = read _1\n${tested(10, "_0")}\n${tested(20, "_1")}`, halfway: "_4 = read _0", stores: [stored(30, "_0", "_3"), stored(40, "_4", "_2")] }), TAKEN],
  ["no test says that the second element is there", exchange({ tests: tested(10, "_0") }), TAKEN],
  ["the elements are of two arrays", exchange({ tests: `let _5: i32 = 0i32\n${tested(10, "_0")}\n${tested(20, "_5", `${O}.cell(archive)`)}`, reads: `let _2: Item = read ${ITEMS}[read _0]\nlet _3: Item = read ${O}.cell(archive)[0i32]`, stores: [stored(30, "_0", "_3"), stored(40, "_5", "_2", `${O}.cell(archive)`)] }), ["f borrowed-source", "f borrowed-source"]],
  ["one element goes to a third place", exchange({ tests: `let _5: i32 = 0i32\n${tested(10, "_0")}\n${tested(20, "_1")}\n${tested(50, "_5")}`, stores: [stored(30, "_0", "_3"), stored(40, "_5", "_2")] }), TAKEN],
])("its statements: %s", (_, source, expected) => {
  expect(copies(source, false)).toEqual(expected);
});
