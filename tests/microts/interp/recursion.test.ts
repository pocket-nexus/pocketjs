// The depth a recursion reaches. The limit of nested calls is a property of the program's
// run: the interpreter raises it at the same depth whatever ran in the process before. What
// ran before decides how the engine compiles the functions of the interpreter, and its
// optimizing compiler puts what it inlines in the stack frame of the caller, so an activation
// takes more of the stack of the engine in a process that has run for a while.

import { beforeAll, describe, expect, test } from "bun:test";
import { rv } from "../../../microts/compiler/mir/builder.ts";
import type { FnBuilder } from "../../../microts/compiler/mir/fn-builder.ts";
import type { MirProgram } from "../../../microts/compiler/mir/nodes.ts";
import type { FnId, MirLocalId } from "../../../microts/compiler/support/ids.ts";
import { Kit } from "../mir/verify-kit.ts";
import { runValid, trapOf } from "./run.ts";

/** The default of `InterpOptions.depthLimit`. */
const LIMIT = 1000;

const k = new Kit();
const { i32, bool } = k.t;

const declare = (name: string): FnId => k.b.declareFn({ name, role: "function", params: [{ name: "n", ty: i32 }], ret: i32 });
const isPositive = (f: FnBuilder, n: MirLocalId): MirLocalId => f.let(bool, rv.binary("gt", f.read(n), f.i32(0)));
const oneLess = (f: FnBuilder, n: MirLocalId): MirLocalId => f.let(i32, rv.binary("sub", f.read(n), f.i32(1)));
/** `return fn(n - 1) + 1`. */
function recur(f: FnBuilder, fn: FnId, n: MirLocalId): void {
  const rest = f.let(i32, rv.call(fn, [f.read(oneLess(f, n))]));
  f.ret(f.read(f.let(i32, rv.binary("add", f.read(rest), f.i32(1)))));
}

/** A call inside an `if`, a block, a loop and a block. */
function nestedInLoop(): void {
  const fn = declare("loop");
  k.b.defineFn(fn, (f, n) => {
    f.if_(f.read(isPositive(f, n)), () => f.scope(() => f.loop(() => f.block(() => recur(f, fn, n)))));
    f.ret(f.i32(0));
  });
}

/** A call inside one statement of each kind that has a block. */
function nestedInAll(): void {
  const fn = declare("statements");
  k.b.defineFn(fn, (f, n) => {
    const once = f.let(k.t.array(i32), rv.array(i32, [f.i32(7)]));
    const body = (): void => f.forRange({ name: "i", from: f.i32(0), to: f.i32(1) }, () => f.forEach({ item: "x", source: f.read(once) }, () => recur(f, fn, n)));
    f.block(() => f.if_(f.read(isPositive(f, n)), () => f.loop(() => f.match(f.local(n), [
      { pattern: { kind: "const", values: [{ kind: "int", value: 0n }] }, body: () => f.trap("unreachable") },
      { pattern: { kind: "default" }, body },
    ], { exhaustive: true }))));
    f.ret(f.i32(0));
  });
}

/** `1 + same(operand(same(n - 1)))`: the call is an argument of a call in an operand. */
function inOperand(): void {
  const same = k.fn({ name: "same", params: [{ name: "x", ty: i32 }], ret: i32 }, (f, x) => f.ret(f.read(x)));
  const fn = declare("operand");
  k.b.defineFn(fn, (f, n) => {
    f.if_(f.read(isPositive(f, n)), () => {
      const inner = f.let(i32, rv.call(same, [f.read(oneLess(f, n))]));
      const rest = f.let(i32, rv.call(fn, [f.read(inner)]));
      const outer = f.let(i32, rv.call(same, [f.read(rest)]));
      f.ret(f.read(f.let(i32, rv.binary("add", f.i32(1), f.read(outer)))));
    });
    f.ret(f.i32(0));
  });
}

/** Two implementations of one method. The receiver is a sum, and a call of the method is a match over it. */
function throughInterface(): void {
  const receiver = k.t.sum(k.b.addSum("Walker", "closure-set", ["Left", "Right"].map((name) => ({ name, fields: [{ name: "by", ty: i32, boxed: false }] }))));
  const implement = (name: string): FnId => k.b.declareFn({ name, role: "function", params: [{ name: "self", ty: receiver, binding: "ref" }, { name: "n", ty: i32 }], ret: i32 });
  const implementations = [["Left", implement("left")], ["Right", implement("right")]] as const;
  for (const [, fn] of implementations) {
    k.b.defineFn(fn, (f, self, n) => {
      // `defineFn` gives one local for each parameter.
      if (self === undefined || n === undefined) throw new Error("a method has two parameters");
      f.if_(f.read(isPositive(f, n)), () => {
        const less = oneLess(f, n);
        const rest = f.let(i32, null, "rest", { mutable: true });
        f.match(f.local(self), implementations.map(([name, callee]) => ({
          pattern: { kind: "variant", name },
          body: () => f.assign(f.local(rest), rv.call(callee, [f.read(self), f.read(less)])),
        })), { exhaustive: true });
        f.ret(f.read(f.let(i32, rv.binary("add", f.read(rest), f.i32(1)))));
      });
      f.ret(f.i32(0));
    });
  }
  k.fn({ name: "interface", params: [{ name: "n", ty: i32 }], ret: i32 }, (f, n) => {
    const self = f.let(receiver, rv.sum(receiver, "Right", [["by", f.i32(1)]]));
    f.ret(f.read(f.let(i32, rv.call(implementations[1][1], [f.read(self), f.read(n)]))));
  });
}

/** A call inside a hundred blocks. */
function nestedDeep(): void {
  const fn = declare("blocks");
  k.b.defineFn(fn, (f, n) => {
    const within = (blocks: number): void => (blocks === 0 ? recur(f, fn, n) : f.scope(() => within(blocks - 1)));
    f.if_(f.read(isPositive(f, n)), () => within(100));
    f.ret(f.i32(0));
  });
}

nestedInLoop();
nestedInAll();
inOperand();
throughInterface();
nestedDeep();
const program: MirProgram = k.finish();

/** Calls that are active in `name(0)`. */
const SHAPES = [["loop", 1], ["statements", 1], ["operand", 1], ["interface", 2], ["blocks", 1]] as const;

describe("a recursion in a process that has run for a while", () => {
  beforeAll(() => {
    // Long enough for the optimizing compiler of the engine.
    const run = runValid(program, k.t);
    for (let i = 0; i < 300; i++) for (const [name] of SHAPES) run.call(name, name === "blocks" ? "2" : "20");
  });

  for (const [name, active] of SHAPES) {
    test(`${name}: the limit is reached at its depth`, () => {
      const run = runValid(program, k.t);
      const deepest = LIMIT - active;
      expect(run.call(name, String(deepest))).toBe(String(deepest));
      const trap = trapOf(() => run.call(name, String(deepest + 1)));
      expect([trap.reason, trap.message]).toEqual(["recursion-limit", `more than ${LIMIT} nested calls`]);
    });

    test(`${name}: the stack of the engine is enough for twice the limit`, () => {
      const depth = String(2 * LIMIT - active);
      expect(runValid(program, k.t, { depthLimit: 2 * LIMIT }).call(name, depth)).toBe(depth);
    });
  }
});
