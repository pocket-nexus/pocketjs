// Every kind of statement.

import { describe, expect, test } from "bun:test";
import { op, proj, rv } from "../../../microts/compiler/mir/builder.ts";
import type { FnBuilder } from "../../../microts/compiler/mir/fn-builder.ts";
import { field, literals, variant } from "../types/helpers.ts";
import { Kit } from "../mir/verify-kit.ts";
import type { MirLocalId, TyId } from "../../../microts/compiler/support/ids.ts";
import { bugOf, COPIES_SHOW, expectTrap, type Run, Run as Unchecked, runValid, trapOf } from "./run.ts";

/** A run of a program with one function `f`. */
function body(params: (k: Kit) => readonly TyId[], ret: (k: Kit) => TyId, fill: (k: Kit, f: FnBuilder, ...params: MirLocalId[]) => void, options?: Parameters<typeof runValid>[2]): Run {
  const k = new Kit();
  const program = k.body((f, ...locals) => fill(k, f, ...locals), { params: params(k), ret: ret(k) });
  return runValid(program, k.t, options);
}

const i32 = (k: Kit): TyId => k.t.i32;
const ints = (k: Kit): TyId => k.t.array(k.t.i32);

/** `local = local + by`. */
function bump(k: Kit, f: FnBuilder, local: MirLocalId, by: ReturnType<FnBuilder["read"]>): void {
  f.assign(f.local(local), rv.binary("add", f.read(local), by));
}

/** A union with a payload and without, a sum and the types of its fields. */
function shapes(k: Kit): { readonly union: TyId; readonly sum: TyId } {
  const members = [variant(k.t, "circle", field("r", k.t.i32)), variant(k.t, "empty")];
  for (const { tag, shape } of members) {
    k.b.addStructOf(shape, `Shape_${tag}`);
    const ty = k.t.get(literals(k.t, tag));
    if (ty.kind === "enum") k.b.addEnum({ def: ty.def, name: `Tag_${tag}`, variantNames: [String(tag)] });
  }
  const union = k.b.addUnion({ def: k.t.internUnion("kind", members), name: "Shape", variantNames: ["Circle", "Empty"] });
  const sum = k.t.sum(k.b.addSum("Step", "closure-set", [{ name: "add", fields: [{ name: "by", ty: k.t.i32, boxed: false }] }, { name: "twice", fields: [] }]));
  return { union, sum };
}

describe("let and assign", () => {
  test("a local without a value receives one later", () => {
    const run = body((k) => [k.t.bool], i32, (_k, f, flag) => {
      const x = f.let(_k.t.i32, null, "x");
      f.if_(f.read(flag), () => f.assign(f.local(x), rv.use(f.i32(1))), () => f.assign(f.local(x), rv.use(f.i32(2))));
      f.ret(f.read(x));
    });
    expect([run.call("f", "true"), run.call("f", "false")]).toEqual(["1", "2"]);
  });

  test("a part of a value is written, and a copy made before keeps its content", () => {
    const run = body((k) => [ints(k)], (k) => k.t.fixed(ints(k), 2), (k, f, xs) => {
      const a = f.let(ints(k), rv.use(f.read(xs)), "a", { mutable: true });
      const before = f.let(ints(k), rv.use(f.read(a)), "before");
      f.assign(f.local(a, proj.index(f.i32(1))), rv.use(f.i32(9)));
      const both = f.let(k.t.fixed(ints(k), 2), rv.fixed(k.t.fixed(ints(k), 2), [f.read(before), f.read(a)]));
      f.ret(f.read(both));
    }, COPIES_SHOW);
    expect(run.call("f", "[1,2,3]")).toBe("[[1,2,3],[1,9,3]]");
  });

  test("eval drops the result of a call and keeps its effect", () => {
    const run = body((k) => [ints(k)], ints, (k, f, xs) => {
      const a = f.let(ints(k), rv.use(f.read(xs)), "a", { mutable: true });
      f.eval(rv.rt("seq.pop", [f.read(a)], k.t.option(k.t.i32)));
      f.ret(f.read(a));
    });
    expect(run.call("f", "[1,2]")).toBe("[1]");
  });

  test("a local read before it has a value is a defect of the compiler", () => {
    const k = new Kit();
    const program = k.body((f) => {
      const x = f.let(k.t.i32, null, "x");
      f.ret(f.read(x));
    }, { ret: k.t.i32 });
    const message = bugOf(() => new Unchecked(program, k.t).call("f"));
    expect(message).toContain("_0:x is used before it has a value");
    expect(message).toContain('in "f" at `return');
  });
});

describe("match", () => {
  test("constants, several in one arm, and a default", () => {
    const run = body((k) => [k.t.i32], i32, (_k, f, x) => {
      const int = (value: number) => ({ kind: "int", value: BigInt(value) }) as const;
      f.match(f.local(x), [
        { pattern: { kind: "const", values: [int(1), int(2)] }, body: () => f.ret(f.i32(10)) },
        { pattern: { kind: "const", values: [int(-3)] }, body: () => f.ret(f.i32(20)) },
        { pattern: { kind: "default" }, body: () => f.ret(f.i32(30)) },
      ], { exhaustive: true });
    });
    expect(["1", "2", "-3", "7"].map((x) => run.call("f", x))).toEqual(["10", "10", "20", "30"]);
  });

  test("strings and enums", () => {
    const k = new Kit();
    const side = literals(k.t, "left", "right");
    const def = k.t.get(side);
    if (def.kind === "enum") k.b.addEnum({ def: def.def, name: "Side", variantNames: ["Left", "Right"] });
    k.fn({ name: "text", params: [{ name: "x", ty: k.t.str }], ret: k.t.i32 }, (f, x) => {
      f.match(f.local(x), [{ pattern: { kind: "const", values: [{ kind: "str", value: "a" }] }, body: () => f.ret(f.i32(1)) }]);
      f.ret(f.i32(0));
    });
    k.fn({ name: "side", params: [{ name: "x", ty: side }], ret: k.t.i32 }, (f, x) => {
      f.match(f.local(x), [
        { pattern: { kind: "const", values: [{ kind: "enum", variant: 0 }] }, body: () => f.ret(f.i32(1)) },
        { pattern: { kind: "const", values: [{ kind: "enum", variant: 1 }] }, body: () => f.ret(f.i32(2)) },
      ], { exhaustive: true });
    });
    const run = runValid(k.finish(), k.t);
    expect([run.call("text", '"a"'), run.call("text", '"b"')]).toEqual(["1", "0"]);
    expect([run.call("side", '"left"'), run.call("side", '"right"')]).toEqual(["1", "2"]);
  });

  test("the payload of a variant is a part of the matched place", () => {
    const k = new Kit();
    const { union, sum } = shapes(k);
    k.fn({ name: "area", params: [{ name: "x", ty: union }], ret: k.t.i32 }, (f, x) => {
      f.match(f.local(x), [
        { pattern: { kind: "variant", name: "Circle" }, body: () => f.ret(f.read(x, proj.variant("Circle"), proj.field("r"))) },
        { pattern: { kind: "variant", name: "Empty" }, body: () => f.ret(f.i32(0)) },
      ], { exhaustive: true });
    });
    k.fn({ name: "step", params: [{ name: "flag", ty: k.t.bool }], ret: k.t.i32 }, (f, flag) => {
      const s = f.let(sum, rv.sum(sum, "twice"), "s", { mutable: true });
      f.if_(f.read(flag), () => f.assign(f.local(s), rv.sum(sum, "add", [["by", f.i32(5)]])));
      const by = proj.variantField("add", "by");
      f.match(f.local(s), [
        { pattern: { kind: "variant", name: "add" }, body: () => f.assign(f.local(s, by), rv.binary("add", f.read(s, by), f.i32(1))) },
        { pattern: { kind: "variant", name: "twice" }, body: () => f.ret(f.i32(2)) },
      ], { exhaustive: true });
      f.ret(f.read(s, by));
    });
    k.fn({ name: "or", params: [{ name: "x", ty: k.t.option(k.t.i32) }], ret: k.t.i32 }, (f, x) => {
      f.match(f.local(x), [
        { pattern: { kind: "some" }, body: () => f.ret(f.read(x, proj.some)) },
        { pattern: { kind: "none" }, body: () => f.ret(f.i32(-1)) },
      ], { exhaustive: true });
    });
    const run = runValid(k.finish(), k.t);
    expect([run.call("area", '{kind:"circle",r:4}'), run.call("area", '{kind:"empty"}')]).toEqual(["4", "0"]);
    expect([run.call("step", "true"), run.call("step", "false")]).toEqual(["6", "2"]);
    expect([run.call("or", "3"), run.call("or", "undefined")]).toEqual(["3", "-1"]);
  });

  test("an arm of the phase owned binds the payload by value, as a reference and as a mutable reference", () => {
    const k = new Kit();
    const text = k.t.option(k.t.str);
    const sum = k.t.sum(k.b.addSum("Entry", "closure-set", [{ name: "item", fields: [{ name: "size", ty: k.t.i32, boxed: false }, { name: "name", ty: k.t.str, boxed: false }] }, { name: "gap", fields: [] }]));
    k.fn({ name: "moved", params: [{ name: "x", ty: text }], ret: k.t.str }, (f, x) => {
      f.match(f.local(x), [
        { pattern: { kind: "some" }, binds: [{ name: "value" }], body: (value) => f.ret(op.move(f.local(value))) },
        { pattern: { kind: "none" }, body: () => f.ret(f.str("none")) },
      ], { exhaustive: true });
    });
    k.fn({ name: "grown", params: [{ name: "name", ty: k.t.str }], ret: k.t.i32 }, (f, name) => {
      const entry = f.let(sum, rv.sum(sum, "item", [["size", f.i32(5)], ["name", op.move(f.local(name))]]), "entry", { mutable: true });
      f.match(f.local(entry), [
        {
          pattern: { kind: "variant", name: "item" },
          binds: [{ name: "size", field: "size", binding: "mut" }, { name: "name", field: "name", binding: "ref" }],
          body: (size, label) => {
            const length = f.let(k.t.i32, rv.rt("text.length", [op.borrow(f.local(label))], k.t.i32));
            f.assign(f.local(size), rv.binary("add", op.copy(f.local(size)), op.copy(f.local(length))));
          },
        },
        { pattern: { kind: "variant", name: "gap" }, body: () => {} },
      ], { exhaustive: true });
      const [size] = f.unwrap(f.local(entry), { kind: "variant", name: "item" }, [{ name: "size", field: "size" }], "assert-variant");
      f.ret(op.copy(f.local(size)));
    });
    const run = runValid(k.finish("owned"), k.t);
    expect([run.call("moved", '"a"'), run.call("moved", "undefined")]).toEqual(['"a"', '"none"']);
    expect(run.call("grown", '"abc"')).toBe("8");
  });

  test("an exhaustive match that has no arm for the value is a defect of the compiler", () => {
    const k = new Kit();
    const program = k.body((f, x) => f.match(f.local(x), [{ pattern: { kind: "none" }, body: () => {} }], { exhaustive: true }), { params: [k.t.option(k.t.i32)] });
    expect(bugOf(() => new Unchecked(program, k.t).call("f", "1"))).toContain("no arm of an exhaustive match");
  });
});

test("unwrap binds the payload or stops the program with its reason", () => {
  const k = new Kit();
  const { union } = shapes(k);
  k.fn({ name: "present", params: [{ name: "x", ty: k.t.option(k.t.i32) }], ret: k.t.i32 }, (f, x) => {
    const [value] = f.unwrap(f.local(x), { kind: "some" }, [{ name: "value", binding: "ref" }], "assert-present");
    f.ret(op.copy(f.local(value)));
  });
  k.fn({ name: "circle", params: [{ name: "x", ty: union }], ret: k.t.i32 }, (f, x) => {
    const [circle] = f.unwrap(f.local(x), { kind: "variant", name: "Circle" }, [{ name: "circle", binding: "ref" }], "assert-variant");
    f.ret(op.copy(f.local(circle, proj.field("r"))));
  });
  const run = runValid(k.finish("owned"), k.t);
  expect([run.call("present", "0"), run.call("circle", '{kind:"circle",r:7}')]).toEqual(["0", "7"]);
  expectTrap("assert-present", () => run.call("present", "undefined"));
  expectTrap("assert-variant", () => run.call("circle", '{kind:"empty"}'));
});

describe("loops", () => {
  test("break and continue name the loop they mean", () => {
    // Counts the pairs (i, j) below n with j <= i, without i = 1, and stops at i = 4.
    const run = body((k) => [k.t.i32], i32, (k, f, n) => {
      const count = f.let(k.t.i32, rv.use(f.i32(0)), "count", { mutable: true });
      const i = f.let(k.t.i32, rv.use(f.i32(-1)), "i", { mutable: true });
      const when = (o: "eq" | "gt" | "ge", a: ReturnType<FnBuilder["read"]>, b: ReturnType<FnBuilder["read"]>, then: () => void) =>
        f.if_(f.read(f.let(k.t.bool, rv.binary(o, a, b))), then);
      f.loop((outer) => {
        bump(k, f, i, f.i32(1));
        when("ge", f.read(i), f.i32(4), () => f.break_(outer));
        f.forRange({ name: "j", from: f.i32(0), to: f.read(n) }, (j) => {
          when("gt", f.read(j), f.read(i), () => f.continue_(outer));
          when("eq", f.read(i), f.i32(1), () => f.continue_(outer));
          bump(k, f, count, f.i32(1));
        });
      });
      f.ret(f.read(count));
    });
    expect([run.call("f", "3"), run.call("f", "0")]).toEqual([String(1 + 3 + 3), "0"]);
  });

  test("forRange reads its bounds once, and can run backwards", () => {
    const collect = (reverse: boolean, ty: (k: Kit) => TyId) => body((k) => [ty(k), ty(k)], (k) => k.t.array(ty(k)), (k, f, from, to) => {
      const end = f.let(ty(k), rv.use(f.read(to)), "end", { mutable: true });
      const out = f.let(k.t.array(ty(k)), rv.array(ty(k), []), "out", { mutable: true });
      f.forRange({ name: "i", from: f.read(from), to: f.read(end), reverse }, (i) => {
        f.assign(f.local(end), rv.use(op.int(0, ty(k))));
        f.eval(rv.rt("seq.push", [f.read(out), f.read(i)], k.t.unit));
      });
      f.ret(f.read(out));
    });
    for (const ty of [i32, (k: Kit) => k.t.i64]) {
      expect(collect(false, ty).call("f", "-1", "3")).toBe("[-1,0,1,2]");
      expect(collect(true, ty).call("f", "-1", "3")).toBe("[2,1,0,-1]");
      expect(collect(false, ty).call("f", "3", "3")).toBe("[]");
      expect(collect(true, ty).call("f", "3", "1")).toBe("[]");
    }
    // The last turn of an unsigned range backwards is at 0.
    expect(collect(true, (k) => k.t.u8).call("f", "0", "255").startsWith("[254,253,")).toBe(true);
    expect(collect(true, (k) => k.t.u8).call("f", "0", "2")).toBe("[1,0]");
  });

  test("forEach gives values, references and an index", () => {
    const k = new Kit();
    const list = k.t.array(k.t.i32);
    k.fn({ name: "weighted", params: [{ name: "xs", ty: list }], ret: k.t.i32 }, (f, xs) => {
      const sum = f.let(k.t.i32, rv.use(f.i32(0)), "sum", { mutable: true });
      f.forEach({ item: "x", binding: "ref", source: f.read(xs), index: { name: "i", ty: k.t.i32 } }, (x, i) => {
        if (i === null) throw new Error("the loop has an index");
        bump(k, f, sum, f.read(f.let(k.t.i32, rv.binary("mul", f.read(x), f.read(i)))));
      });
      f.ret(f.read(sum));
    });
    k.fn({ name: "doubled", params: [{ name: "xs", ty: list, mutable: true }], ret: list }, (f, xs) => {
      f.forEach({ item: "x", binding: "mut", source: f.read(xs) }, (x) => f.assign(f.local(x), rv.binary("add", f.read(x), f.read(x))));
      f.ret(f.read(xs));
    });
    k.fn({ name: "first", params: [{ name: "xs", ty: list }], ret: k.t.i32 }, (f, xs) => {
      f.forEach({ item: "x", source: f.read(xs) }, (x) => f.ret(f.read(x)));
      f.ret(f.i32(-1));
    });
    const run = runValid(k.finish(), k.t);
    expect(run.call("weighted", "[5,6,7]")).toBe("20");
    expect(run.call("doubled", "[1,2]")).toBe("[2,4]");
    expect([run.call("first", "[8,9]"), run.call("first", "[]")]).toEqual(["8", "-1"]);
  });

  test("a loop whose body changes the array it goes through is a defect of the compiler", () => {
    const k = new Kit();
    const program = k.body((f) => {
      const xs = f.let(ints(k), rv.array(k.t.i32, [f.i32(1), f.i32(2)]), "xs", { mutable: true });
      f.forEach({ item: "x", binding: "mut", source: f.read(xs) }, () => f.eval(rv.rt("seq.pop", [f.read(xs)], k.t.option(k.t.i32))));
    });
    expect(bugOf(() => new Unchecked(program, k.t).call("f"))).toContain("the body of a loop over _0:xs changes the array");
  });
});

test("sortBy is stable, and its body reads the state around it", () => {
  const k = new Kit();
  const pair = k.t.fixed(k.t.i32, 2);
  const list = k.t.array(pair);
  const program = k.body(
    (f, given, sign) => {
      const xs = f.let(list, rv.use(f.read(given)), "xs", { mutable: true });
      const turns = f.let(k.t.i32, rv.use(f.i32(0)), "turns", { mutable: true });
      f.sortBy({ target: f.local(xs), result: { ty: k.t.i32, mutable: true } }, (a, b, order) => {
        bump(k, f, turns, f.i32(1));
        f.assign(f.local(order), rv.binary("sub", f.read(a, proj.index(f.i32(0))), f.read(b, proj.index(f.i32(0)))));
        f.assign(f.local(order), rv.binary("mul", f.read(order), f.read(sign)));
      });
      f.ret(f.read(xs));
    },
    { params: [list, k.t.i32], ret: list },
  );
  const run = runValid(program, k.t);
  expect(run.call("f", "[[2,0],[1,1],[2,2],[1,3]]", "1")).toBe("[[1,1],[1,3],[2,0],[2,2]]");
  expect(run.call("f", "[[2,0],[1,1],[2,2],[1,3]]", "-1")).toBe("[[2,0],[2,2],[1,1],[1,3]]");
});

test("a block ends at a break with its label", () => {
  const run = body((k) => [k.t.bool], i32, (k, f, flag) => {
    const x = f.let(k.t.i32, rv.use(f.i32(1)), "x", { mutable: true });
    f.block((label) => {
      f.scope(() => f.if_(f.read(flag), () => f.break_(label)));
      f.assign(f.local(x), rv.use(f.i32(2)));
    });
    f.ret(f.read(x));
  });
  expect([run.call("f", "true"), run.call("f", "false")]).toEqual(["1", "2"]);
});

describe("return and trap", () => {
  test("a function that returns a value has to return one", () => {
    const k = new Kit();
    const program = k.body(() => {}, { ret: k.t.i32 });
    expect(bugOf(() => new Unchecked(program, k.t).call("f"))).toContain('control reaches the end of "f"');
  });

  test("a trap has the message of the program, or the text of its reason", () => {
    const run = body((k) => [k.t.str], (k) => k.t.unit, (_k, f, message) => f.trap("throw", f.read(message)));
    const caught = trapOf(() => run.call("f", '"no luck"'));
    expect([caught.reason, caught.message, caught.fn]).toEqual(["throw", "no luck", "f"]);
    expect(trapOf(() => run.call("f", '""')).message).toBe("exception");
    const plain = body(() => [], (k) => k.t.unit, (_k, f) => f.trap("unreachable"));
    expect(trapOf(() => plain.call("f")).message).toBe("unreachable code");
  });
});
