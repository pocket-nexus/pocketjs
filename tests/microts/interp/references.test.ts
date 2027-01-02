// Places and references: what a local names, under every kind of aliasing.

import { describe, expect, test } from "bun:test";
import { op, proj, rv } from "../../../microts/compiler/mir/builder.ts";
import type { TyId } from "../../../microts/compiler/support/ids.ts";
import { field } from "../types/helpers.ts";
import { Kit } from "../mir/verify-kit.ts";
import { bugOf, COPIES_SHOW, expectTrap, Run, runValid } from "./run.ts";

const ints = (k: Kit): TyId => k.t.array(k.t.i32);

describe("a reference local names a place", () => {
  test("a write through another name to a sibling element is kept", () => {
    const k = new Kit();
    const program = k.body((f) => {
      const xs = f.let(ints(k), rv.array(k.t.i32, [f.i32(1), f.i32(2), f.i32(3)]), "xs", { mutable: true });
      const first = f.letRef("mut", f.local(xs, proj.index(f.i32(0))), "first");
      f.assign(f.local(xs, proj.index(f.i32(1))), rv.use(f.i32(20)));
      f.assign(f.local(first), rv.use(f.i32(10)));
      f.ret(f.read(xs));
    }, { ret: ints(k) });
    expect(runValid(program, k.t).call("f")).toBe("[10,20,3]");
  });

  test("two references into one array see each other's writes", () => {
    const k = new Kit();
    const program = k.body((f, i, j) => {
      const xs = f.let(ints(k), rv.array(k.t.i32, [f.i32(1), f.i32(2)]), "xs", { mutable: true });
      const a = f.letRef("mut", f.local(xs, proj.index(f.read(i))), "a");
      const b = f.letRef("mut", f.local(xs, proj.index(f.read(j))), "b");
      f.assign(f.local(a), rv.binary("add", f.read(b), f.i32(100)));
      f.assign(f.local(b), rv.binary("add", f.read(a), f.i32(1000)));
      f.ret(f.read(xs));
    }, { params: [k.t.i32, k.t.i32], ret: ints(k) });
    const run = runValid(program, k.t);
    expect(run.call("f", "0", "1")).toBe("[102,1102]");
    expect(run.call("f", "1", "1")).toBe("[1,1102]");
  });

  test("the index is the one at the declaration", () => {
    const k = new Kit();
    const program = k.body((f) => {
      const xs = f.let(ints(k), rv.array(k.t.i32, [f.i32(1), f.i32(2)]), "xs", { mutable: true });
      const i = f.let(k.t.i32, rv.use(f.i32(0)), "i", { mutable: true });
      const item = f.letRef("mut", f.local(xs, proj.index(f.read(i))), "item");
      f.assign(f.local(i), rv.use(f.i32(1)));
      f.assign(f.local(item), rv.use(f.i32(9)));
      f.assign(f.local(xs, proj.index(f.read(i))), rv.use(f.i32(8)));
      f.ret(f.read(xs));
    }, { ret: ints(k) });
    expect(runValid(program, k.t).call("f")).toBe("[9,8]");
  });

  test("a shared reference shows what is written to its place later, and an index keeps its position when the array shifts", () => {
    const k = new Kit();
    const program = k.body((f) => {
      const xs = f.let(ints(k), rv.array(k.t.i32, [f.i32(1), f.i32(2)]), "xs", { mutable: true });
      const first = f.letRef("ref", f.local(xs, proj.index(f.i32(0))), "first");
      f.eval(rv.rt("seq.unshift", [f.read(xs), f.i32(7)], k.t.unit));
      f.ret(f.read(first));
    }, { ret: k.t.i32 });
    expect(runValid(program, k.t, COPIES_SHOW).call("f")).toBe("7");
  });

  test("a reference through a reference, into nested values", () => {
    const k = new Kit();
    const point = k.b.addStructOf(k.t.internShape([field("x", k.t.i32), field("tags", k.t.array(k.t.str))]), "Point");
    const points = k.t.array(point);
    const program = k.body((f, given) => {
      const all = f.let(points, rv.use(f.read(given)), "all", { mutable: true });
      const last = f.letRef("mut", f.local(all, proj.index(f.i32(1))), "last");
      const tags = f.letRef("mut", f.local(last, proj.field("tags")), "tags");
      f.eval(rv.rt("seq.push", [f.read(tags), f.str("new")], k.t.unit));
      f.assign(f.local(last, proj.field("x")), rv.use(f.i32(5)));
      f.ret(f.read(all));
    }, { params: [points], ret: points });
    expect(runValid(program, k.t).call("f", '[{x:1,tags:[]},{x:2,tags:["a"]}]')).toBe('[{tags:[],x:1},{tags:["a","new"],x:5}]');
  });

  test("a place whose element is gone traps when it is used", () => {
    const k = new Kit();
    const program = k.body((f) => {
      const xs = f.let(ints(k), rv.array(k.t.i32, [f.i32(1)]), "xs", { mutable: true });
      const first = f.letRef("ref", f.local(xs, proj.index(f.i32(0))), "first");
      f.eval(rv.rt("seq.clear", [f.read(xs)], k.t.unit));
      f.ret(f.read(first));
    }, { ret: k.t.i32 });
    expectTrap("index-out-of-range", () => new Run(program, k.t).call("f"));
  });

  test("each turn of a loop declares storage of its own", () => {
    const k = new Kit();
    const program = k.body((f) => {
      const out = f.let(ints(k), rv.array(k.t.i32, []), "out", { mutable: true });
      f.forRange({ name: "i", from: f.i32(0), to: f.i32(3) }, (i) => {
        const x = f.let(k.t.i32, null, "x", { mutable: true });
        f.assign(f.local(x), rv.use(f.read(i)));
        const same = f.letRef("mut", f.local(x), "same");
        f.assign(f.local(same), rv.binary("add", f.read(same), f.i32(10)));
        f.eval(rv.rt("seq.push", [f.read(out), f.read(x)], k.t.unit));
      });
      f.ret(f.read(out));
    }, { ret: ints(k) });
    expect(runValid(program, k.t).call("f")).toBe("[10,11,12]");
  });
});

describe("parameters", () => {
  test("a value parameter is a copy, and a mutable one changes the place of the caller", () => {
    const k = new Kit();
    const own = k.fn({ name: "own", params: [{ name: "xs", ty: ints(k), mutable: true }] }, (f, xs) => f.eval(rv.rt("seq.clear", [f.read(xs)], k.t.unit)));
    const bump = k.fn({ name: "bump", params: [{ name: "x", ty: k.t.i32, binding: "mut" }] }, (f, x) => f.assign(f.local(x), rv.binary("add", f.read(x), f.i32(1))));
    const program = k.body((f, i) => {
      const xs = f.let(ints(k), rv.array(k.t.i32, [f.i32(1), f.i32(2)]), "xs", { mutable: true });
      f.eval(rv.call(own, [f.read(xs)]));
      f.eval(rv.call(bump, [f.read(xs, proj.index(f.read(i)))]));
      f.ret(f.read(xs));
    }, { params: [k.t.i32], ret: ints(k) });
    const run = runValid(program, k.t, COPIES_SHOW);
    expect([run.call("f", "0"), run.call("f", "1")]).toEqual(["[2,2]", "[1,3]"]);
  });

  test("two mutable parameters may name one place", () => {
    const k = new Kit();
    const both = k.fn({ name: "both", params: [{ name: "a", ty: k.t.i32, binding: "mut" }, { name: "b", ty: k.t.i32, binding: "mut" }] }, (f, a, b) => {
      f.assign(f.local(a), rv.use(f.i32(5)));
      f.assign(f.local(b), rv.binary("mul", f.read(a), f.i32(2)));
    });
    const program = k.body((f) => {
      const x = f.let(k.t.i32, rv.use(f.i32(1)), "x", { mutable: true });
      f.eval(rv.call(both, [f.read(x), f.read(x)]));
      f.ret(f.read(x));
    }, { ret: k.t.i32 });
    expect(runValid(program, k.t).call("f")).toBe("10");
  });

  test("a recursion passes its mutable parameter on, and each call has its own locals", () => {
    const k = new Kit();
    const fill = k.b.declareFn({ name: "fill", role: "function", params: [{ name: "out", ty: ints(k), binding: "mut" }, { name: "n", ty: k.t.i32 }], ret: k.t.unit });
    k.b.defineFn(fill, (f, out, n) => {
      f.if_(f.read(f.let(k.t.bool, rv.binary("eq", f.read(n), f.i32(0)))), () => f.ret());
      const less = f.let(k.t.i32, rv.binary("sub", f.read(n), f.i32(1)), "less");
      f.eval(rv.call(fill, [f.read(out), f.read(less)]));
      // `less` still is the one of this call.
      f.eval(rv.rt("seq.push", [f.read(out), f.read(less)], k.t.unit));
    });
    const program = k.body((f) => {
      const out = f.let(ints(k), rv.array(k.t.i32, []), "out", { mutable: true });
      f.eval(rv.call(fill, [f.read(out), f.i32(4)]));
      f.ret(f.read(out));
    }, { ret: ints(k) });
    expect(runValid(program, k.t).call("f")).toBe("[0,1,2,3]");
  });

  test("a write through a shared reference is a defect of the compiler", () => {
    const k = new Kit();
    const set = k.fn({ name: "set", params: [{ name: "x", ty: k.t.i32, binding: "ref" }] }, (f, x) => f.assign(f.local(x), rv.use(f.i32(1))));
    const program = k.body((f) => {
      const x = f.let(k.t.i32, rv.use(f.i32(0)), "x", { mutable: true });
      f.eval(rv.call(set, [f.read(x)]));
    });
    expect(bugOf(() => new Run(program, k.t).call("f"))).toContain("is written through a shared reference");
  });
});

describe("parts of a place", () => {
  test("the operand of an operation is read before the place is written", () => {
    const k = new Kit();
    const program = k.body((f) => {
      const xs = f.let(ints(k), rv.array(k.t.i32, [f.i32(1), f.i32(2), f.i32(3)]), "xs", { mutable: true });
      const args = [f.read(xs), f.i32(1), f.read(xs), f.i32(0), f.i32(2), op.none(k.t.option(k.t.i32))];
      f.eval(rv.rt("seq.copyRange", args, k.t.unit));
      f.ret(f.read(xs));
    }, { ret: ints(k) });
    expect(runValid(program, k.t).call("f")).toBe("[1,1,2]");
  });

  test("a tuple, a newtype and the content of an option are written in place", () => {
    const k = new Kit();
    const id = k.b.addNewtype({ def: k.t.internNewtype("Id", k.t.i32), name: "Id" });
    const maybe = k.t.option(k.t.tuple([id, k.t.str]));
    const program = k.body((f, given) => {
      const x = f.let(maybe, rv.use(f.read(given)), "x", { mutable: true });
      f.assign(f.local(x, proj.some, proj.tupleField(1)), rv.use(f.str("b")));
      const number = f.local(x, proj.some, proj.tupleField(0), proj.inner);
      f.assign(number, rv.binary("add", op.read(number), f.i32(1)));
      f.ret(f.read(x));
    }, { params: [maybe], ret: maybe });
    const run = runValid(program, k.t);
    expect(run.call("f", '[1,"a"]')).toBe('[2,"b"]');
    expectTrap("assert-present", () => run.call("f", "undefined"));
  });
});
