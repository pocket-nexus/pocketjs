// Programs the emitter has no output for. It adds nothing to make them valid: it stops and
// names the statement.

import { describe, expect, test } from "bun:test";
import { RUNTIME_ABI, type LaterWave } from "../../../microts/compiler/backend/rust/runtime-abi.ts";
import { RT_OPS } from "../../../microts/compiler/mir/rtops.ts";
import { bugOf, functions, withState } from "./kit.ts";
import { OPERATIONS } from "./operations.ts";

describe("a program that needs an ownership decision", () => {
  const CASES: readonly (readonly [what: string, body: string, says: string, statement: string])[] = [
    ["a copy of a string", "fn @f(_0:a: str) -> str role=function {\n  let _1:b: str = copy _0\n  return move _1\n}", "needs a clone", "let _1:b: str = copy _0"],
    ["a reference as a value", "fn @f(_0:a: &str) -> str role=function {\n  return &_0\n}", "needs a clone", "return &_0"],
    ["a move out of a reference", "fn @f(_0:a: &str) -> str role=function {\n  return move _0\n}", "a move out of a place the function does not own", "return move _0"],
    ["a move out of an element", "fn @f(_0:a: [str]) -> str role=function {\n  return move _0[0i32]\n}", "a move out of an element", "return move _0[0i32]"],
    ["an operand without a mode", "fn @f(_0:a: i32) -> i32 role=function {\n  return read _0\n}", "without a mode", "return read _0"],
    ["a write through a shared reference", "fn @f(_0:a: &[i32]) -> unit role=function {\n  eval rt seq.clear(&mut _0) : unit\n}", "shared reference", "eval rt seq.clear(&mut _0) : unit"],
    ["lent elements that are taken", "fn @f(_0:a: &[str]) -> unit role=function labels=1 {\n  for 'l0 _1:x: str in each &_0 {\n  }\n}", "needs a reference or a clone", "for 'l0"],
    ["a payload that no local is bound to", "fn @f(_0:a: i32?) -> i32 role=function {\n  return copy _0?\n}", "not through a bound local", "return copy _0?"],
  ];

  test.each(CASES)("%s", (_, body, says, statement) => {
    const message = bugOf(functions(body));
    expect(message).toContain(says);
    expect(message).toContain(statement);
    expect(message).toContain('"f"');
  });

  test("a call that writes state the function holds shared", () => {
    const message = bugOf(withState(`
fn @write() -> unit role=function caps=[%main exclusive] {
  cap(%main).unit(singleton<main>).cell(count) = 1i32
}
fn @read() -> unit role=function caps=[%main shared] {
  eval call @write()
}`));
    expect(message).toContain("holds shared");
    expect(message).toContain("eval call @write()");
  });
});

describe("what a later wave adds", () => {
  test("a unit with more than one instance", () => {
    const text = withState("").replace("storage singleton", "storage arena");
    expect(bugOf(text)).toContain('the unit "main" has the storage "arena"');
  });

  test("the phase has to be the last one", () => {
    expect(bugOf(functions("").replace("phase=owned", "phase=built"))).toContain('takes a program in the phase "owned", not "built"');
  });

  test("an operation of a later wave names the wave", () => {
    const message = bugOf(withState("fn @f(_0:u: unitref<main>) -> unit role=function {\n  eval rt unit.erase(copy _0) : instance\n}"));
    expect(message).toContain('"unit.erase" belongs to the wave "units"');
  });
});

describe("the runtime operations", () => {
  const LATER: Readonly<Record<string, LaterWave>> = { "cell.notify": "reactive", "cell.track": "reactive", "unit.erase": "units", "unit.cast": "units" };
  /** Operations of the programs in programs/state.mir, which hold the host. */
  const WITH_HOST = ["host.log", "host.random", "host.now"];

  test("each has a form or is on the list of a later wave", () => {
    expect(Object.keys(RUNTIME_ABI).sort()).toEqual(Object.keys(RT_OPS).sort());
    const later = Object.entries(RUNTIME_ABI).flatMap(([op, form]) => (form.kind === "later" ? [[op, form.wave] as const] : []));
    expect(Object.fromEntries(later)).toEqual(LATER);
  });

  test("each that has a form is compiled and run by native.test.ts", () => {
    const covered = new Set<string>([...OPERATIONS.map(({ op }) => op), ...WITH_HOST, ...Object.keys(LATER)]);
    expect(Object.keys(RT_OPS).filter((op) => !covered.has(op))).toEqual([]);
  });
});
