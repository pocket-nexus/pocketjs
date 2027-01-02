// What counts against the step budget: an operation costs what it makes and goes through.

import { describe, expect, test } from "bun:test";
import { proj, rv } from "../../../microts/compiler/mir/builder.ts";
import { countPure, countUpdate, sizeOf, StepBudget } from "../../../microts/compiler/mir/interp-steps.ts";
import { seq, UNIT, type Value } from "../../../microts/compiler/mir/interp-value.ts";
import type { RtOp } from "../../../microts/compiler/mir/rtops.ts";
import { Kit } from "../mir/verify-kit.ts";
import { expectTrap, runValid } from "./run.ts";

const zeros = (length: number): Value => seq(Array.from({ length }, () => 0));
const LIST = zeros(1000);
const TEXT = "a".repeat(1000);

/** The steps of an operation that gives `result`. */
function stepsOf(op: RtOp, args: readonly Value[], result: Value = UNIT): number {
  const budget = new StepBudget(Infinity);
  countPure(op, args, budget, () => result);
  return budget.used;
}

function stepsOfUpdate(op: RtOp, target: Value, args: readonly Value[], result: Value = UNIT): number {
  const budget = new StepBudget(Infinity);
  countUpdate(op, target, args, budget, () => ({ result }));
  return budget.used;
}

describe("an operation that makes elements or code units counts them", () => {
  for (const [op, args, result, steps] of [
    ["seq.concat", [LIST, zeros(5)], zeros(1005), 1005],
    ["seq.slice", [LIST, 10, 30], zeros(20), 20],
    ["seq.filled", [700, 0], zeros(700), 700],
    ["seq.flat", [seq([LIST, LIST, LIST])], zeros(3000), 3000],
    ["seq.join", [seq([TEXT, TEXT]), "--"], `${TEXT}--${TEXT}`, 2004],
    ["text.format", [TEXT, 12, TEXT], `${TEXT}12${TEXT}`, 2001],
    ["text.repeat", [TEXT, 7], "", 7000],
    ["text.padStart", ["a", 300, "b"], "", 300],
    ["text.padEnd", ["a", 300, ""], "a", 1],
    ["text.toUpperCase", [TEXT], TEXT, 1000],
    ["text.split", [TEXT, ""], zeros(1000), 1000],
    ["text.chars", [TEXT], zeros(1000), 1000],
  ] as const satisfies readonly (readonly [RtOp, readonly Value[], Value, number])[]) {
    test(op, () => expect(stepsOf(op, args, result)).toBe(steps));
  }

  test("appended text, inserted elements and the elements that are taken out", () => {
    expect(stepsOfUpdate("text.append", TEXT, ["abc", 1])).toBe(4);
    expect(stepsOfUpdate("seq.splice", LIST, [0, 300, zeros(500)], zeros(300))).toBe(800 + 15);
    expect(stepsOfUpdate("seq.fillRange", LIST, [100, 5000, 0])).toBe(900 + 15);
  });

  test("rows outside of the array", () => {
    expect(stepsOfUpdate("seq.fillRect", LIST, [0, 0, 10, 2_000_000_000, 1])).toBeGreaterThan(2_000_000_000);
    expect(stepsOfUpdate("seq.copyRect", LIST, [0, 0, LIST, 0, 0, 0, 2_000_000_000, 1])).toBeGreaterThanOrEqual(2_000_000_000);
  });
});

test("the length of a replacement is known before it is made", () => {
  for (const text of ["", "a", "banana", "aaaa", "x$&y"]) {
    for (const from of ["", "a", "an", "aa", "$", "q"]) {
      for (const to of ["", "bc", "$", "$$", "$$$", "[$&]", "$`", "$'", "$`$'$&$1$<", "$$&"]) {
        expect([text, from, to, stepsOf("text.replaceAll", [text, from, to])]).toEqual([text, from, to, text.replaceAll(from, to).length]);
        expect([text, from, to, stepsOf("text.replace", [text, from, to])]).toEqual([text, from, to, text.replace(from, to).length]);
      }
    }
  }
});

describe("an operation that goes through elements or code units counts a part of a step for each", () => {
  const passed = Math.floor(1000 / 64);
  test("searches and comparisons", () => {
    expect(stepsOf("seq.includes", [LIST, 1])).toBe(passed);
    expect(stepsOf("val.equals", [LIST, LIST])).toBe(passed);
    // It ends at the first difference.
    expect(stepsOf("val.equals", [LIST, seq([1, ...Array.from({ length: 999 }, () => 0)])])).toBe(0);
    expect(stepsOf("text.trim", [TEXT], "")).toBe(passed);
  });

  test("changes in place", () => {
    for (const [op, args] of [["seq.push", [0]], ["seq.pop", []], ["seq.reverse", []], ["seq.swap", [0, 1]]] as const) expect([op, stepsOfUpdate(op, LIST, args)]).toEqual([op, passed]);
  });

  test("and the parts that are not a step are not lost", () => {
    const budget = new StepBudget(Infinity);
    for (let i = 0; i < 640; i++) countUpdate("seq.pop", zeros(1), [], budget, () => ({ result: UNIT }));
    expect(budget.used).toBe(10);
  });
});

test("the size of a position, a length and a part is nothing", () => {
  for (const op of ["seq.length", "text.length", "text.charCodeAt", "seq.withCapacity"] as const) expect([op, stepsOf(op, [LIST, 0], 0)]).toEqual([op, 0]);
  expect(sizeOf({ kind: "struct", fields: new Map([["a", LIST]]) })).toBe(0);
});

describe("a run", () => {
  test("what does not fit in the budget is not made", () => {
    const k = new Kit();
    k.fn({ name: "text", ret: k.t.i32 }, (f) => {
      const long = f.let(k.t.str, rv.rt("text.repeat", [f.str("ab"), f.i32(100_000_000)], k.t.str));
      f.ret(f.read(f.let(k.t.i32, rv.rt("text.length", [f.read(long)], k.t.i32))));
    });
    k.fn({ name: "list", ret: k.t.array(k.t.i32) }, (f) => f.ret(f.read(f.let(k.t.array(k.t.i32), rv.rt("seq.filled", [f.i32(60_000_000), f.i32(0)], k.t.array(k.t.i32))))));
    const run = runValid(k.finish(), k.t, { stepLimit: 1000 });
    for (const name of ["text", "list"]) expectTrap("step-limit", () => run.call(name));
  });

  test("a text that is built by appending and an array that is written in place stay cheap", () => {
    const k = new Kit();
    const list = k.t.array(k.t.i32);
    k.fn({ name: "build", ret: k.t.i32 }, (f) => {
      const text = f.let(k.t.str, rv.use(f.str("")), "text", { mutable: true });
      const xs = f.let(list, rv.array(k.t.i32, []), "xs", { mutable: true });
      f.forRange({ name: "i", from: f.i32(0), to: f.i32(6400) }, (i) => {
        f.eval(rv.rt("text.append", [f.read(text), f.str("a")], k.t.unit));
        f.eval(rv.rt("seq.push", [f.read(xs), f.read(i)], k.t.unit));
        f.assign(f.local(xs, proj.index(f.read(i))), rv.use(f.i32(1)));
      });
      f.ret(f.read(f.let(k.t.i32, rv.rt("text.length", [f.read(text)], k.t.i32))));
    });
    const run = runValid(k.finish(), k.t);
    expect(run.call("build")).toBe("6400");
    // Five steps for a turn, and the array is gone through twice in each.
    const turns = 6400 * 5;
    const copies = (6400 * 6400) / 64;
    expect(run.interp.steps).toBeGreaterThan(turns + copies - 1000);
    expect(run.interp.steps).toBeLessThan(turns + copies + 1000);
  });

  test("the canonical text of a value whose parts are shared has a limit too", () => {
    const k = new Kit();
    k.fn({ name: "f", ret: k.t.array(k.t.str) }, (f) => f.ret(f.read(f.let(k.t.array(k.t.str), rv.array(k.t.str, [])))));
    const run = runValid(k.finish(), k.t, { stepLimit: 10_000 });
    expectTrap("step-limit", () => run.interp.text({ value: seq(Array.from({ length: 1000 }, () => TEXT)), ty: k.t.array(k.t.str) }));
  });
});
