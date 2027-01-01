import { describe, expect, test } from "bun:test";
import { solveBackward, solveForward } from "../../../microts/compiler/mir/dataflow.ts";
import type { MirBlock, MirStmt } from "../../../microts/compiler/mir/nodes.ts";
import { forEachStmt, rvalueOf } from "../../../microts/compiler/mir/walk.ts";
import { assert } from "../../../microts/compiler/support/assert.ts";
import { randomOwnershipProgram } from "../ownership/random-program.ts";
import { functions, parse } from "../passes/kit.ts";
import { random } from "../support/random.ts";
import { walk } from "./dataflow-walk.ts";
import { fnNamed } from "./verify-kit.ts";

function join<T>(into: Set<T>, from: ReadonlySet<T>): boolean {
  const { size } = into;
  for (const each of from) into.add(each);
  return into.size > size;
}

function copy<T>(state: ReadonlySet<T>): Set<T> {
  return new Set(state);
}

/** The statements that may run after each one, and the ones that may have run before it. */
function solve(body: MirBlock) {
  const later = solveBackward<Set<MirStmt>>(body, { copy, join, bottom: () => new Set(), exit: () => new Set(), stmt: (stmt, state) => void state.add(stmt) });
  const earlier = solveForward<Set<MirStmt>>(body, { copy, join, start: () => new Set(), stmt: (stmt, state) => void state.add(stmt) });
  return { later, earlier };
}

function bodyOf(text: string, name = "f"): MirBlock {
  const { body } = fnNamed(parse(text).program, name);
  assert(body !== null, "the function has a body");
  return body;
}

/** `m<n>` calls mark points of the program. */
const MARKS = Array.from({ length: 6 }, (_, i) => `fn @m${i}() -> unit role=function {}`).join("\n");

const SHAPES: readonly (readonly [name: string, lines: string])[] = [
  ["a branch without else", "eval call @m0()\nif read _0 {\neval call @m1()\n}\neval call @m2()"],
  ["a branch whose sides both leave", "if read _0 {\neval call @m0()\nreturn\n} else {\neval call @m1()\ntrap unreachable\n}"],
  ["a loop that is left in the middle", "eval call @m0()\nloop 'l0 {\neval call @m1()\nif read _0 {\nbreak 'l0\n}\neval call @m2()\n}\neval call @m3()"],
  ["a loop that goes on in the middle", "for 'l0 _1: i32 in range(0i32, 3i32) {\neval call @m0()\nif read _0 {\ncontinue 'l0\n}\neval call @m1()\n}\neval call @m2()"],
  ["a jump out of two loops", "for 'l0 _1: i32 in range(0i32, 3i32) {\neval call @m0()\nfor 'l1 _2: i32 in range(0i32, 3i32) {\nif read _0 {\nbreak 'l0\n}\neval call @m1()\n}\neval call @m2()\n}\neval call @m3()"],
  ["a labelled block", "block 'l0 {\neval call @m0()\nif read _0 {\nbreak 'l0\n}\neval call @m1()\n}\neval call @m2()"],
  ["a loop without an end", "loop 'l0 {\neval call @m0()\neval call @m1()\n}"],
  ["an exhaustive match", "match _0 exhaustive {\nconst true => {\neval call @m0()\n}\nconst false => {\neval call @m1()\n}\n}\neval call @m2()"],
  ["a match that may choose nothing", "match _0 {\nconst true => {\neval call @m0()\nreturn\n}\n}\neval call @m1()"],
];

describe("the solver follows every path and no other", () => {
  test.each(SHAPES)("%s", (_, lines) => {
    const body = bodyOf(functions(`${MARKS}\nfn @f(_0: bool) -> unit role=function {\n${lines}\n}`));
    const { later, earlier } = solve(body);
    const after = new Map<MirStmt, Set<MirStmt>>();
    const before = new Map<MirStmt, Set<MirStmt>>();
    const below = random(1);
    for (let i = 0; i < 400; i++) {
      const trace = walk(body, below, 60);
      trace.forEach((stmt, at) => {
        join(entry(after, stmt), new Set(trace.slice(at + 1)));
        join(entry(before, stmt), new Set(trace.slice(0, at)));
      });
    }
    forEachStmt(body, (stmt) => {
      const reached = after.get(stmt);
      expect(earlier.before(stmt) !== undefined).toBe(reached !== undefined);
      // The blocks of a statement come after its own effect, and so does what follows a jump.
      if (reached !== undefined) expect([...later.within(stmt)].map(mark).sort()).toEqual([...reached].map(mark).sort());
      if (reached !== undefined) expect([...(earlier.before(stmt) ?? [])].map(mark).sort()).toEqual([...entry(before, stmt)].map(mark).sort());
    });
  });

  function mark(stmt: MirStmt): string {
    const value = rvalueOf(stmt);
    return value?.kind === "call" ? `call ${value.fn}` : stmt.kind;
  }
});

function entry(map: Map<MirStmt, Set<MirStmt>>, stmt: MirStmt): Set<MirStmt> {
  let found = map.get(stmt);
  if (found === undefined) map.set(stmt, (found = new Set()));
  return found;
}

test("what a walk through a random body meets is in the solution", () => {
  for (let seed = 1; seed <= 60; seed++) {
    const body = bodyOf(randomOwnershipProgram(seed), "f0");
    const { later, earlier } = solve(body);
    const below = random(seed);
    for (let i = 0; i < 5; i++) {
      const trace = walk(body, below, 80);
      trace.forEach((stmt, at) => {
        const [within, before] = [later.within(stmt), earlier.before(stmt)];
        expect(trace.slice(at + 1).every((other) => within.has(other))).toBe(true);
        expect(before !== undefined && trace.slice(0, at).every((other) => before.has(other))).toBe(true);
      });
    }
  }
});

describe("the parts of a result", () => {
  const body = bodyOf(functions(`${MARKS}\nfn @f(_0: bool) -> unit role=function {\nif read _0 {\neval call @m0()\n}\neval call @m1()\n}`));
  const [branch, last] = body.stmts;
  assert(branch?.kind === "if" && last !== undefined, "the body starts with the branch");

  test("within a statement its blocks are still to come, after it they are not", () => {
    const { later } = solve(body);
    expect(later.within(branch).size).toBe(2);
    expect([...later.after(branch)]).toEqual([last]);
    expect(later.before(branch).size).toBe(3);
    expect([...later.entry(branch.then)]).toHaveLength(2);
    expect(later.entry(body)).toEqual(later.before(branch));
  });

  test("every way out of the function has its own state", () => {
    const leaving = bodyOf(functions("fn @f(_0: bool, _1: bool) -> unit role=function {\nif read _0 {\nreturn\n}\nif read _1 {\ntrap unreachable\n}\n}"));
    const exits = solveBackward<Set<string>>(leaving, { copy, join, bottom: () => new Set(), exit: (by) => new Set([by]), stmt: () => {} });
    const states: string[] = [];
    forEachStmt(leaving, (stmt) => void states.push(`${stmt.kind}: ${[...exits.before(stmt)].sort().join(" ")} -> ${[...exits.after(stmt)].sort().join(" ")}`));
    expect(states).toEqual(["if: end return trap -> end trap", "return: return -> return", "if: end trap -> end", "trap: trap -> trap"]);
  });

  test("the end of a body control does not reach has no state", () => {
    const { earlier } = solve(bodyOf(functions("fn @f() -> unit role=function {\nreturn\n}")));
    expect(earlier.end).toBeNull();
    expect(solve(body).earlier.end?.size).toBe(3);
  });

  test("a statement of another body is a bug", () => {
    const { later } = solve(body);
    expect(() => later.after({ ...last })).toThrow("not part of the body");
  });
});
