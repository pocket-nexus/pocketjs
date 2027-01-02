// Aggregates, statics, unit storage and the rvalues of the phase "owned". The operators are
// in numbers.test.ts, runtime operations in rt-ops.test.ts and references in
// references.test.ts.

import { describe, expect, test } from "bun:test";
import { op, proj, rv } from "../../../microts/compiler/mir/builder.ts";
import type { Value } from "../../../microts/compiler/mir/interp-value.ts";
import type { ConstTree, MirConst } from "../../../microts/compiler/mir/nodes.ts";
import { idOf, type ModuleId, type TyId, type UnitId } from "../../../microts/compiler/support/ids.ts";
import { field, literals, variant } from "../types/helpers.ts";
import { fnNamed, Kit } from "../mir/verify-kit.ts";
import { bugOf, COPIES_SHOW, Run, runValid } from "./run.ts";

/** A union `Shape` of a circle with a radius and an empty shape. */
function shape(k: Kit): { readonly union: TyId; readonly circle: TyId; readonly tag: TyId } {
  const members = [variant(k.t, "circle", field("r", k.t.i32)), variant(k.t, "empty")] as const;
  for (const { tag, shape } of members) {
    k.b.addStructOf(shape, `Shape_${tag}`);
    const ty = k.t.get(literals(k.t, tag));
    if (ty.kind === "enum") k.b.addEnum({ def: ty.def, name: `Tag_${tag}`, variantNames: [String(tag)] });
  }
  const union = k.b.addUnion({ def: k.t.internUnion("kind", members), name: "Shape", variantNames: ["Circle", "Empty"] });
  return { union, circle: k.t.object(members[0].shape), tag: literals(k.t, "circle") };
}

describe("aggregates", () => {
  test("struct, union, tuple, fixed array, option, newtype and array", () => {
    const k = new Kit();
    const { union, circle, tag } = shape(k);
    const pair = k.t.tuple([k.t.i32, k.t.str]);
    const fixed = k.t.fixed(k.t.bool, 2);
    const maybe = k.t.option(pair);
    const id = k.b.addNewtype({ def: k.t.internNewtype("Id", k.t.i32), name: "Id" });
    k.fn({ name: "union", params: [{ name: "r", ty: k.t.i32 }], ret: union }, (f, r) => {
      // The fields of a struct are matched by name.
      const member = f.let(circle, rv.struct(circle, [["r", f.read(r)], ["kind", op.enumVariant(0, tag)]]));
      f.ret(f.read(f.let(union, rv.union(union, "Circle", f.read(member)))));
    });
    k.fn({ name: "some", params: [{ name: "x", ty: k.t.i32 }], ret: maybe }, (f, x) => {
      const both = f.let(pair, rv.tuple(pair, [f.read(x), f.str("s")]));
      f.ret(f.read(f.let(maybe, rv.some(maybe, f.read(both)))));
    });
    k.fn({ name: "fixed", ret: fixed }, (f) => f.ret(f.read(f.let(fixed, rv.fixed(fixed, [f.bool(true), f.bool(false)])))));
    k.fn({ name: "ids", ret: k.t.array(id) }, (f) => {
      const one = f.let(id, rv.newtype(id, f.i32(4)));
      f.ret(f.read(f.let(k.t.array(id), rv.array(id, [f.read(one), f.read(one)]))));
    });
    const run = runValid(k.finish(), k.t);
    expect(run.call("union", "3")).toBe('{kind:"circle",r:3}');
    expect(run.call("some", "1")).toBe('[1,"s"]');
    expect(run.call("fixed")).toBe("[true,false]");
    expect(run.call("ids")).toBe("[4,4]");
  });

  test("an array holds values, not places", () => {
    const k = new Kit();
    const list = k.t.array(k.t.i32);
    const program = k.body((f) => {
      const xs = f.let(list, rv.array(k.t.i32, [f.i32(1)]), "xs", { mutable: true });
      const both = f.let(k.t.array(list), rv.array(list, [f.read(xs), f.read(xs)]));
      f.assign(f.local(xs, proj.index(f.i32(0))), rv.use(f.i32(2)));
      f.ret(f.read(both));
    }, { ret: k.t.array(list) });
    expect(runValid(program, k.t, COPIES_SHOW).call("f")).toBe("[[1],[1]]");
  });
});

describe("statics", () => {
  const scalar = (value: MirConst): ConstTree => ({ kind: "scalar", value });
  const int = (value: number): ConstTree => scalar({ kind: "int", value: BigInt(value) });
  const text = (value: string): ConstTree => scalar({ kind: "str", value });
  const several = (items: readonly ConstTree[], name: string | null = null): ConstTree => ({ kind: "aggregate", items, variant: name });

  test("the type of a constant tree decides what its items are", () => {
    const k = new Kit();
    const { union } = shape(k);
    const point = k.b.addStructOf(k.t.internShape([field("y", k.t.i32), field("x", k.t.option(k.t.str))]), "Point");
    const id = k.b.addNewtype({ def: k.t.internNewtype("Id", k.t.i32), name: "Id" });
    const given: readonly (readonly [TyId, ConstTree, string])[] = [
      [k.t.array(k.t.i32), several([int(1), int(2)]), "[1,2]"],
      [k.t.tuple([k.t.i32, k.t.str]), several([int(1), text("a")]), '[1,"a"]'],
      [point, several([int(7), several([text("p")])]), '{x:"p",y:7}'],
      [point, several([int(7), scalar({ kind: "none" })]), "{y:7}"],
      [union, several([several([scalar({ kind: "enum", variant: 0 }), int(2)])], "Circle"), '{kind:"circle",r:2}'],
      [id, several([int(5)]), "5"],
      [k.t.fixed(k.t.i32, 2), several([int(5), int(6)]), "[5,6]"],
    ];
    for (const [i, [ty, value]] of given.entries()) {
      const id = k.b.addStatic({ name: `S${i}`, ty, value: { kind: "const", value } });
      k.fn({ name: `s${i}`, ret: ty }, (f) => f.ret(op.read(f.static(id))));
    }
    const run = new Run(k.finish(), k.t);
    for (const [i, [, , expected]] of given.entries()) expect(run.call(`s${i}`)).toBe(expected);
  });

  test("the bytes of a file come from the option readBytes", () => {
    const k = new Kit();
    const bytes = k.t.array(k.t.u8);
    const id = k.b.addStatic({ name: "FONT", ty: bytes, value: { kind: "bytes", path: "font.bin" } });
    const program = k.body((f) => f.ret(op.read(f.static(id, proj.index(f.i32(1))))), { ret: k.t.u8 });
    expect(new Run(program, k.t, { readBytes: (path) => (path === "font.bin" ? new Uint8Array([7, 200]) : new Uint8Array()) }).call("f")).toBe("200");
    expect(bugOf(() => new Run(program, k.t).call("f"))).toContain("readBytes");
  });
});

describe("unit storage", () => {
  test("a plain cell of a module keeps its value between two calls", () => {
    const k = new Kit();
    const main = k.module();
    const hits = k.plain(main, "hits", k.t.i32);
    const cell = (f: Parameters<Parameters<Kit["fn"]>[1] & object>[0]) => f.cell(hits, f.singleton(main), "raw");
    const reset = k.fn({ name: "reset" }, (f) => f.assign(cell(f), rv.use(f.i32(0))));
    const hit = k.fn({ name: "hit", ret: k.t.i32 }, (f) => {
      f.assign(cell(f), rv.binary("add", op.read(cell(f)), f.i32(1)));
      f.ret(op.read(cell(f)));
    });
    for (const fn of [reset, hit]) k.uses(fn, [k.capOf(main), "exclusive"]);
    k.b.addExport({ kind: "state", name: "hits", cell: hits, writable: false });
    const run = runValid(k.finish(), k.t);
    expect(bugOf(() => run.call("hit"))).toContain('the cell "hits" is used before it has a value');
    run.call("reset");
    expect([run.call("hit"), run.call("hit")]).toEqual(["1", "2"]);
    expect(run.interp.text(run.interp.readExport("hits"))).toBe("2");
  });

  test("from reactive-lowered on, a signal is storage behind the capability of its unit", () => {
    const k = new Kit();
    const main = k.module();
    const count = k.cell(main, "count", k.t.i32, { kind: "signal", equals: { kind: "identity" } });
    const f = k.fn({ name: "f", ret: k.t.i32 }, (f) => {
      f.assign(f.stored(count, f.singleton(main)), rv.use(f.i32(3)));
      const data = f.letRef("mut", f.instance(main, f.singleton(main)), "data");
      f.assign(f.local(data, proj.cell(count)), rv.binary("add", f.read(data, proj.cell(count)), f.i32(1)));
      f.ret(op.read(f.stored(count, f.singleton(main))));
    });
    k.uses(f, [k.capOf(main), "exclusive"]);
    expect(runValid(k.finish("reactive-lowered"), k.t).call("f")).toBe("4");
  });
});

describe("the phase owned", () => {
  test("take leaves the default value, replace returns the old one, and a clone is a second value", () => {
    const k = new Kit();
    const list = k.t.array(k.t.str);
    const all = k.t.fixed(list, 4);
    const program = k.body((f, given) => {
      const xs = f.let(list, rv.use(op.move(f.local(given))), "xs", { mutable: true });
      const copy = f.let(list, rv.clone(op.borrow(f.local(xs)), "live-after-consume"), "copy");
      const old = f.let(list, rv.replace(f.local(xs), op.move(f.local(f.let(list, rv.array(k.t.str, [f.str("n")]))))), "old");
      const taken = f.let(list, rv.take(f.local(xs)), "taken");
      f.ret(op.move(f.local(f.let(all, rv.fixed(all, [copy, old, taken, xs].map((local) => op.move(f.local(local))))))));
    }, { params: [list], ret: all, phase: "owned" });
    expect(runValid(program, k.t).call("f", '["a"]')).toBe('[["a"],["a"],["n"],[]]');
  });

  test("these forms do not exist before it", () => {
    const k = new Kit();
    const program = k.body((f) => void f.let(k.t.str, rv.clone(f.str("a"), "live-after-consume")));
    expect(bugOf(() => new Run(program, k.t).call("f"))).toContain("a form of the phase owned in the phase built");
  });
});

describe("constructs of a later wave", () => {
  const LATER: readonly (readonly [name: string, says: string, build: (k: Kit) => void])[] = [
    ["a signal", 'the cell "x" of the kind "signal"', (k) => {
      const main = k.module();
      const cell = k.cell(main, "x", k.t.i32, { kind: "signal", equals: { kind: "identity" } });
      k.fn({ name: "f" }, (f) => f.assign(f.cell(cell, f.singleton(main), "raw"), rv.use(f.i32(1))));
    }],
    ["a tracked access", 'the tracked access to the cell "x"', (k) => {
      const main = k.module();
      const cell = k.plain(main, "x", k.t.i32);
      k.fn({ name: "f", ret: k.t.i32 }, (f) => f.ret(op.read(f.cell(cell, f.singleton(main), "tracked"))));
    }],
    ["an extern function", 'the extern function "now"', (k) => {
      const extern = k.b.addExtern(idOf<ModuleId>(0), "clock");
      const now = k.b.declareExternFn(extern, { name: "now", ret: k.t.i32 });
      k.fn({ name: "f" }, (f) => f.eval(rv.call(now)));
    }],
    ["a wait", 'a wait for "frames"', (k) => {
      k.fn({ name: "f" }, (f) => f.eval(rv.await({ kind: "frames", count: f.i32(1) })));
    }],
    ["the erasure of a unit reference", 'the operation "unit.erase"', (k) => {
      const main = k.module();
      k.fn({ name: "f" }, (f) => f.eval(rv.rt("unit.erase", [f.singleton(main)], k.t.instance())));
    }],
  ];
  for (const [name, says, build] of LATER) {
    test(`${name} is named`, () => {
      const k = new Kit();
      build(k);
      const message = bugOf(() => new Run(k.finish(), k.t).call("f"));
      expect(message).toContain(says);
      expect(message).toContain("is not supported by the interpreter yet");
    });
  }

  test("an async function is named", () => {
    const k = new Kit();
    const program = k.body(() => {}, { async: true });
    const self: Value = { kind: "unitref", unit: idOf<UnitId>(0), slot: 0 };
    expect(bugOf(() => new Run(program, k.t).interp.call(fnNamed(program, "f").id, [self]))).toContain('the async function "f"');
  });
});
