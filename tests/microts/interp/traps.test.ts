// Every way a program stops, and what the interpreter reports about it.

import { describe, expect, test } from "bun:test";
import { proj, rv } from "../../../microts/compiler/mir/builder.ts";
import { idOf, type FileId } from "../../../microts/compiler/support/ids.ts";
import { Span } from "../../../microts/compiler/support/span.ts";
import { Kit } from "../mir/verify-kit.ts";
import { expectTrap, runValid, trapOf } from "./run.ts";

describe("places that do not exist", () => {
  const k = new Kit();
  const list = k.t.array(k.t.i32);
  const sum = k.t.sum(k.b.addSum("Step", "closure-set", [{ name: "add", fields: [{ name: "by", ty: k.t.i32, boxed: false }] }, { name: "twice", fields: [] }]));
  k.fn({ name: "read", params: [{ name: "xs", ty: list }, { name: "i", ty: k.t.i32 }], ret: k.t.i32 }, (f, xs, i) => f.ret(f.read(xs, proj.index(f.read(i)))));
  k.fn({ name: "write", params: [{ name: "xs", ty: list, mutable: true }, { name: "i", ty: k.t.i32 }], ret: list }, (f, xs, i) => {
    f.assign(f.local(xs, proj.index(f.read(i))), rv.use(f.i32(0)));
    f.ret(f.read(xs));
  });
  k.fn({ name: "refer", params: [{ name: "xs", ty: list }, { name: "i", ty: k.t.i32 }] }, (f, xs, i) => void f.letRef("ref", f.local(xs, proj.index(f.read(i)))));
  k.fn({ name: "content", params: [{ name: "x", ty: k.t.option(k.t.i32) }], ret: k.t.i32 }, (f, x) => f.ret(f.read(x, proj.some)));
  k.fn({ name: "variant", ret: k.t.i32 }, (f) => {
    const s = f.let(sum, rv.sum(sum, "twice"));
    f.ret(f.read(s, proj.variantField("add", "by")));
  });
  const run = runValid(k.finish(), k.t);

  test("an index outside the array, for a read, a write and a reference", () => {
    expect(run.call("read", "[4,5]", "1")).toBe("5");
    for (const fn of ["read", "write", "refer"]) for (const index of ["2", "-1"]) expectTrap("index-out-of-range", () => run.call(fn, "[4,5]", index));
    // A write at the length does not append.
    expectTrap("index-out-of-range", () => run.call("write", "[]", "0"));
  });

  test("an absent option and another variant", () => {
    expectTrap("assert-present", () => run.call("content", "undefined"));
    expectTrap("assert-variant", () => run.call("variant"));
  });
});

test("a trap names the innermost function and its statement, and the program can be called again", () => {
  const k = new Kit();
  const main = k.module();
  const hits = k.plain(main, "hits", k.t.i32);
  const span = Span.of(idOf<FileId>(0), 10, 20);
  const inner = k.fn({ name: "inner" }, (f) => {
    f.assign(f.cell(hits, f.singleton(main), "raw"), rv.use(f.i32(1)));
    f.withSpan(span, () => f.trap("throw", f.str("no")));
  });
  const outer = k.fn({ name: "outer" }, (f) => f.eval(rv.call(inner)));
  for (const fn of [inner, outer]) k.uses(fn, [k.capOf(main), "exclusive"]);
  k.b.addExport({ kind: "state", name: "hits", cell: hits, writable: false });
  const run = runValid(k.finish(), k.t);
  for (let i = 0; i < 2; i++) {
    const caught = trapOf(() => run.call("outer"));
    expect([caught.fn, caught.span]).toEqual(["inner", span]);
  }
  // The effects before the trap stay.
  expect(run.interp.text(run.interp.readExport("hits"))).toBe("1");
});

describe("limits", () => {
  test("a loop without an end uses up its steps; each call has a budget of its own", () => {
    const k = new Kit();
    k.fn({ name: "spin" }, (f) => f.loop(() => {}));
    k.fn({ name: "count", ret: k.t.i32 }, (f) => {
      const n = f.let(k.t.i32, rv.use(f.i32(0)), "n", { mutable: true });
      f.forRange({ name: "i", from: f.i32(0), to: f.i32(30) }, () => f.assign(f.local(n), rv.binary("add", f.read(n), f.i32(1))));
      f.ret(f.read(n));
    });
    const run = runValid(k.finish(), k.t, { stepLimit: 100 });
    expectTrap("step-limit", () => run.call("spin"));
    for (let i = 0; i < 3; i++) expect(run.call("count")).toBe("30");
    expectTrap("step-limit", () => runValid(run.program, k.t, { stepLimit: 20 }).call("count"));
  });

  /** `down(n)` calls itself `n` times, from inside nested blocks. */
  function recursion(k: Kit): void {
    const down = k.b.declareFn({ name: "down", role: "function", params: [{ name: "n", ty: k.t.i32 }], ret: k.t.i32 });
    k.b.defineFn(down, (f, n) => {
      const more = f.let(k.t.bool, rv.binary("gt", f.read(n), f.i32(0)));
      f.if_(f.read(more), () => f.scope(() => f.loop(() => f.block(() => {
        const less = f.let(k.t.i32, rv.binary("sub", f.read(n), f.i32(1)));
        const rest = f.let(k.t.i32, rv.call(down, [f.read(less)]));
        f.ret(f.read(f.let(k.t.i32, rv.binary("add", f.read(rest), f.i32(1)))));
      }))));
      f.ret(f.i32(0));
    });
  }

  test("a recursion below the limit runs, and a deeper one stops", () => {
    const k = new Kit();
    recursion(k);
    const program = k.finish();
    expect(runValid(program, k.t).call("down", "999")).toBe("999");
    expectTrap("recursion-limit", () => runValid(program, k.t).call("down", "1000"));
    expect(runValid(program, k.t, { depthLimit: 3 }).call("down", "2")).toBe("2");
    expectTrap("recursion-limit", () => runValid(program, k.t, { depthLimit: 3 }).call("down", "3"));
  });

  test("a limit beyond the stack of the engine gives the same trap", () => {
    const k = new Kit();
    recursion(k);
    const run = runValid(k.finish(), k.t, { depthLimit: 10_000_000 });
    expectTrap("recursion-limit", () => run.call("down", "5000000"));
    expect(run.call("down", "1")).toBe("1");
  });
});
