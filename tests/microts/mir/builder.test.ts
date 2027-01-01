import { beforeEach, describe, expect, test } from "bun:test";
import { dep, MirBuilder, op, proj, rv, via } from "../../../microts/compiler/mir/builder.ts";
import { FnBuilder } from "../../../microts/compiler/mir/fn-builder.ts";
import type { MirFn } from "../../../microts/compiler/mir/nodes.ts";
import { type FnId, idOf, type ModuleId } from "../../../microts/compiler/support/ids.ts";
import { type FileId, NO_SPAN, Span } from "../../../microts/compiler/support/span.ts";
import { TypeInterner } from "../../../microts/compiler/types/interner.ts";
import { field, optional } from "../types/helpers.ts";
import { arithmeticSample, counterSample } from "./samples.ts";

let t: TypeInterner;
let b: MirBuilder;

beforeEach(() => {
  t = new TypeInterner();
  b = new MirBuilder(t, "solid");
});

function fnNamed(fns: Iterable<MirFn>, name: string): MirFn {
  for (const fn of fns) if (fn.name === name) return fn;
  throw new Error(`no function ${name}`);
}

describe("MirBuilder", () => {
  test("a declared function can be called before it has a body", () => {
    const { program } = arithmeticSample();
    const factorial = fnNamed(program.fns, "factorial");
    expect(factorial.body?.stmts[3]).toMatchObject({ kind: "let", value: { kind: "call", fn: factorial.id } });
  });

  test("a finished program is in the phase built and has null entry slots", () => {
    const init = b.addFn({ name: "init", role: "entry", ret: t.unit }, () => {});
    const program = b.finish({ init });
    expect(program.phase).toBe("built");
    expect(program.dialect).toBe("solid");
    expect(program.entry).toEqual({ init, unmount: null, runReaction: null, runHandler: null, resumeTask: null });
  });

  test("units list their cells, reactions and tasks in creation order", () => {
    const { program } = counterSample();
    const [main] = program.units;
    expect(main?.cells).toEqual([...program.cells.ids()]);
    expect(main?.reactions).toEqual([...program.reactions.ids()]);
    expect(program.caps.get(main?.cap ?? idOf(-1)).kind).toEqual({ kind: "unit", unit: idOf(0) });
  });

  test("the struct of a shape stores options and boxed back edges", () => {
    const shape = t.internShape([field("b", t.i32), optional("a", t.str)]);
    const ty = b.addStructOf(shape, "S", new Set(["a"]));
    expect(ty).toBe(t.object(shape));
    expect(b.types.structs.get(shape).fields).toEqual([
      { name: "b", ty: t.i32, boxed: false },
      { name: "a", ty: t.option(t.str), boxed: true },
    ]);
  });

  test("a sum can mention itself", () => {
    const list = b.declareSum("List", "closure-set");
    b.defineSum(list, [{ name: "cons", fields: [{ name: "rest", ty: t.array(t.sum(list)), boxed: false }] }]);
    expect(b.types.sums.get(list)).toMatchObject({ id: list, name: "List", variants: [{ name: "cons" }] });
    expect(() => b.defineSum(list, [])).toThrow("defined twice");
  });

  test("an extern module has a capability and functions without a body", () => {
    const store = b.addExtern(idOf<ModuleId>(4), "store");
    const load = b.declareExternFn(store, { name: "load", ret: t.i32 });
    expect(store.fns).toEqual([load]);
    expect(b.caps.get(store.cap)).toMatchObject({ name: "store", kind: { kind: "extern", module: 4 } });
    expect(() => b.defineFn(load, () => {})).toThrow("has no body");
    const init = b.addFn({ name: "init", role: "entry", ret: t.unit }, () => {});
    expect(b.finish({ init }).fns.get(load).body).toBeNull();
  });

  test("finish rejects what is declared and not defined", () => {
    const finish = () => b.finish({ init: idOf<FnId>(0) });
    const fn = b.declareFn({ name: "f", role: "entry", ret: t.unit });
    expect(finish).toThrow('the function "f" has no body');
    b.defineFn(fn, () => {});
    expect(() => b.defineFn(fn, () => {})).toThrow("has a body already");
    const sum = b.declareSum("S", "task-state");
    expect(finish).toThrow('the sum "S" is declared but not defined');
    b.defineSum(sum, []);
    const unit = b.declareUnit({ name: "u", kind: "module", lexical: null, storage: { kind: "singleton" } });
    expect(finish).toThrow('the unit "u" has no setup or dispose function');
    b.defineUnit(unit, { setup: fn, dispose: fn });
    expect(finish).not.toThrow();
  });

  test("a unit has a link cell exactly when its lexical unit can have several instances", () => {
    const pool = { kind: "pool", capacity: 4 } as const;
    const main = b.declareUnit({ name: "main", kind: "module", lexical: null, storage: { kind: "singleton" } });
    const view = b.declareUnit({ name: "View", kind: "component", lexical: null, storage: pool });
    const row = b.declareUnit({ name: "row", kind: "row", lexical: view, storage: { kind: "arena" } });
    const branch = b.declareUnit({ name: "branch", kind: "branch", lexical: main, storage: pool });
    expect([main, view, row, branch].map((unit) => b.units.get(unit).link === null)).toEqual([true, true, false, true]);
    expect([main, view, row, branch].map((unit) => b.units.get(unit).lexical)).toEqual([null, null, view, main]);
    const link = b.linkOf(row);
    expect(b.cells.get(link)).toMatchObject({ unit: row, kind: { kind: "link" }, ty: t.unitref(view) });
    expect(() => b.linkOf(branch)).toThrow('the unit "branch" has no link cell');

    const own = b.addCell({ name: "own", unit: row, ty: t.i32, kind: { kind: "plain" } });
    expect(b.units.get(row).cells).toEqual([link, own]);
    const fn = b.addFn({ name: "f", role: "entry", ret: t.unit }, () => {});
    for (const unit of [main, view, row, branch]) b.defineUnit(unit, { setup: fn, dispose: fn });
    expect(b.finish({ init: fn }).units.get(row)).toMatchObject({ lexical: view, link });
  });

  test("dependency keys name the cell, the instance and the path", () => {
    const unit = b.declareUnit({ name: "u", kind: "module", lexical: null, storage: { kind: "singleton" } });
    const cell = b.addCell({ name: "c", unit, ty: t.array(t.i32), kind: { kind: "plain" } });
    expect(dep.key(cell, via.self)).toEqual({ cell, via: { kind: "self" }, path: [] });
    expect(dep.key(cell, via.up(2), dep.field("xs"), dep.elem, dep.length)).toEqual({
      cell,
      via: { kind: "up", levels: 2 },
      path: [{ kind: "field", name: "xs" }, { kind: "elem" }, { kind: "length" }],
    });
    for (const levels of [0, -1, 1.5]) expect(() => via.up(levels)).toThrow("at least one link up");
  });

  test("a reaction has a refresh function when one is given", () => {
    const unit = b.declareUnit({ name: "u", kind: "module", lexical: null, storage: { kind: "singleton" } });
    const body = b.addFn({ name: "f", role: "refresh", ret: t.unit }, () => {});
    const info = { dialect: "solid", firstRun: "immediate", explicitDeps: false, defer: false } as const;
    const spec = { name: "r", unit, role: "memo", body, info } as const;
    expect(b.reactions.get(b.addReaction(spec)).refresh).toBeNull();
    expect(b.reactions.get(b.addReaction({ ...spec, refresh: body })).refresh).toBe(body);
  });

  test("parameters have a passing mode and a function may return a reference", () => {
    const { cap } = b.units.get(b.declareUnit({ name: "u", kind: "module", lexical: null, storage: { kind: "singleton" } }));
    const params = [{ name: "a", ty: t.i32 }, { name: "b", ty: t.str, binding: "ref" }] as const;
    const fn = (retRef?: { kind: "param"; index: number } | { kind: "cap"; cap: typeof cap }) =>
      b.fns.get(b.declareFn({ name: "f", role: "function", params, ret: t.str, ...(retRef && { retRef }) }));
    const plain = fn();
    expect([...plain.locals].map((local) => local.binding)).toEqual(["value", "ref"]);
    expect(plain.retRef).toBeNull();
    const second = fn({ kind: "param", index: 1 });
    expect(second.retRef).toEqual({ kind: "param", local: second.params[1] ?? idOf(-1) });
    expect(fn({ kind: "cap", cap }).retRef).toEqual({ kind: "cap", cap });
    expect(() => fn({ kind: "param", index: 2 })).toThrow("no parameter 2");
  });

  test("layouts are checked against their definitions", () => {
    const def = t.internEnum(["a", "b"]);
    expect(() => b.addEnum({ def, name: "E", variantNames: ["A"] })).toThrow("one name per variant");
    b.addEnum({ def, name: "E", variantNames: ["A", "B"] });
    expect(() => b.addEnum({ def, name: "E", variantNames: ["A", "B"] })).toThrow("defined twice");
  });
});

describe("FnBuilder", () => {
  test("nested blocks receive the statements of their callback", () => {
    const fn = b.addFn({ name: "f", role: "function", params: [{ name: "xs", ty: t.array(t.i32) }], ret: t.unit }, (f, xs) => {
      f.forEach({ item: "x", source: f.read(xs), index: { name: "i", ty: t.usize } }, (x, i, label) => {
        expect(f.fn.locals.get(x).ty).toBe(t.i32);
        expect(i).not.toBeNull();
        f.loop((inner) => {
          expect(inner).not.toBe(label);
          f.if_(f.bool(true), () => f.break_(inner), () => f.continue_(label));
        });
      });
      f.ret();
    });
    const { body, labelCount } = b.fns.get(fn);
    expect(labelCount).toBe(2);
    expect(body).toMatchObject({
      stmts: [
        { kind: "forEach", body: { stmts: [{ kind: "loop", body: { stmts: [{ kind: "if", then: { stmts: [{ kind: "break" }] }, else: { stmts: [{ kind: "continue" }] } }] } }] } },
        { kind: "return", value: null },
      ],
    });
  });

  test("a missing else differs from an empty one", () => {
    const fn = b.addFn({ name: "f", role: "function", ret: t.unit }, (f) => {
      f.if_(f.bool(true), () => {});
      f.if_(f.bool(true), () => {}, () => {});
    });
    expect(b.fns.get(fn).body?.stmts).toMatchObject([{ else: null }, { else: { stmts: [] } }]);
  });

  test("locals start as values; mutability is an option", () => {
    b.addFn({ name: "f", role: "function", params: [{ name: "a", ty: t.i32 }], ret: t.unit }, (f, a) => {
      const x = f.let(t.i32, rv.use(f.read(a)), "x", { mutable: true });
      expect([...f.fn.locals]).toEqual([
        { name: "a", ty: t.i32, mutable: false, binding: "value", span: NO_SPAN },
        { name: "x", ty: t.i32, mutable: true, binding: "value", span: NO_SPAN },
      ]);
      expect(f.param(0)).toBe(a);
      expect(x).not.toBe(a);
      expect(() => f.param(1)).toThrow("no parameter 1");
    });
  });

  test("statements carry the current span", () => {
    const outer = Span.of(idOf<FileId>(0), 0, 9);
    const inner = Span.of(idOf<FileId>(0), 2, 4);
    const fn = b.addFn({ name: "f", role: "function", ret: t.unit, origin: { def: null, span: outer } }, (f) => {
      f.if_(f.bool(true), () => f.withSpan(inner, () => f.ret()));
      f.ret();
    });
    expect(b.fns.get(fn).body?.stmts).toMatchObject([{ span: outer, then: { stmts: [{ span: inner }] } }, { span: outer }]);
  });

  test("places have the type their projections reach", () => {
    const point = b.addStructOf(t.internShape([field("x", t.f32)]), "P");
    b.addFn({ name: "f", role: "function", params: [{ name: "ps", ty: t.array(point) }], ret: t.unit }, (f, ps) => {
      const first = f.local(ps, proj.index(f.i32(0)));
      expect(first.ty).toBe(point);
      expect(f.project(first, proj.field("x")).ty).toBe(t.f32);
      expect(f.read(ps, proj.index(f.i32(0)), proj.field("x"))).toEqual(op.read(f.project(first, proj.field("x"))));
      expect(() => f.project(first, proj.some)).toThrow("ill-typed place");
      expect(() => f.forEach({ item: "x", source: op.read(first) }, () => {})).toThrow("forEach over");
    });
  });

  /** A builder whose statements go to a list, with an array of structs and a sum to work on. */
  function bench() {
    const point = b.addStructOf(t.internShape([field("x", t.f32), optional("note", t.str)]), "P");
    const sum = t.sum(b.addSum("S", "closure-set", [{ name: "add", fields: [{ name: "by", ty: t.i32, boxed: false }, { name: "of", ty: t.str, boxed: false }] }]));
    const params = [{ name: "ps", ty: t.array(point), mutable: true }, { name: "s", ty: sum }, { name: "o", ty: t.option(t.str) }];
    const f = b.fnBuilder(b.declareFn({ name: "f", role: "function", params, ret: t.unit }));
    const last = (fill: () => void) => f.collect(fill).stmts.at(-1);
    return { f, last, point, ps: f.param(0), s: f.param(1), o: f.param(2) };
  }

  test("letRef declares a local that names a place", () => {
    const { f, last, point, ps } = bench();
    const first = f.local(ps, proj.index(f.i32(0)));
    for (const binding of ["ref", "mut"] as const) {
      const stmt = last(() => f.letRef(binding, first, "p"));
      expect(stmt).toMatchObject({ kind: "let", value: { kind: "ref", place: first, mutable: binding === "mut" } });
      expect([...f.fn.locals].at(-1)).toMatchObject({ name: "p", ty: point, binding, mutable: false });
    }
  });

  test("a local that receives a returned reference takes its binding as an option", () => {
    const { f, last } = bench();
    last(() => f.let(t.str, rv.call(f.fn.id), "r", { binding: "ref" }));
    expect([...f.fn.locals].at(-1)).toMatchObject({ name: "r", binding: "ref" });
  });

  test("match declares the locals of each arm before its body", () => {
    const { f, last, s, o } = bench();
    const stmt = last(() =>
      f.match(
        f.local(s),
        [
          {
            pattern: { kind: "variant", name: "add" },
            binds: [{ name: "n", field: "by", mutable: true }, { name: "text", field: "of", binding: "ref" }],
            body: (n, text) => {
              expect(f.fn.locals.get(n)).toMatchObject({ name: "n", ty: t.i32, binding: "value", mutable: true });
              expect(f.fn.locals.get(text)).toMatchObject({ name: "text", ty: t.str, binding: "ref", mutable: false });
              f.ret();
            },
          },
        ],
        { exhaustive: true },
      ),
    );
    expect(stmt).toMatchObject({ kind: "match", exhaustive: true, arms: [{ binds: [{ field: "by" }, { field: "of" }], body: { stmts: [{ kind: "return" }] } }] });
    expect(last(() => f.match(f.local(o), [{ pattern: { kind: "none" }, body: () => {} }]))).toMatchObject({ exhaustive: false, arms: [{ binds: [] }] });
  });

  test("a bind has to name a part of the payload", () => {
    const { f, last, s, o } = bench();
    const bind = (place: typeof s, pattern: Parameters<typeof f.match>[1][number]["pattern"], spec: string | undefined) => () =>
      last(() => f.match(f.local(place), [{ pattern, binds: [{ name: "x", ...(spec !== undefined && { field: spec }) }], body: () => {} }]));
    expect(bind(s, { kind: "variant", name: "add" }, "by")).not.toThrow();
    expect(bind(s, { kind: "variant", name: "add" }, "zz")).toThrow('has no field "zz"');
    // The payload of a sum variant has no type of its own.
    expect(bind(s, { kind: "variant", name: "add" }, undefined)).toThrow("does not apply");
    expect(bind(o, { kind: "some" }, undefined)).not.toThrow();
    expect(bind(o, { kind: "some" }, "x")).toThrow('the payload of "some" has no field "x"');
    expect(bind(o, { kind: "none" }, undefined)).toThrow("no payload to bind");
  });

  test("unwrap returns one local per bind", () => {
    const { f, last, s, o } = bench();
    const stmt = last(() => {
      const [by, of] = f.unwrap(f.local(s), { kind: "variant", name: "add" }, [{ name: "by", field: "by" }, { name: "of", field: "of", binding: "ref" }], "assert-variant");
      expect([by, of].map((local) => f.fn.locals.get(local).ty)).toEqual([t.i32, t.str]);
    });
    expect(stmt).toMatchObject({ kind: "unwrap", trap: "assert-variant", binds: [{ field: "by" }, { field: "of" }] });
    const next = f.fn.locals.length;
    expect(last(() => void f.unwrap(f.local(o), { kind: "some" }, [{ name: "t" }], "unreachable"))).toMatchObject({ binds: [{ field: null, local: next }] });
  });

  test("sortBy declares two elements and a result", () => {
    const { f, last, point, ps, o } = bench();
    const stmt = last(() =>
      f.sortBy({ target: f.local(ps), result: { ty: t.i32, name: "sign" } }, (x, y, order) => {
        expect([x, y].map((local) => f.fn.locals.get(local))).toMatchObject([
          { name: "a", ty: point, binding: "ref" },
          { name: "b", ty: point, binding: "ref" },
        ]);
        expect(f.fn.locals.get(order)).toMatchObject({ name: "sign", ty: t.i32, binding: "value", mutable: false });
        f.assign(f.local(order), rv.use(f.i32(0)));
      }),
    );
    expect(stmt).toMatchObject({ kind: "sortBy", body: { stmts: [{ kind: "assign" }] } });
    expect(() => f.sortBy({ target: f.local(o), result: { ty: t.i32 } }, () => {})).toThrow("sortBy over");
    expect(() => f.sortBy({ target: f.local(ps), result: { ty: t.bool } }, () => {})).toThrow("is a number");
  });

  test("forEach gives its item the binding of the spec", () => {
    const { f, last, ps } = bench();
    last(() => f.forEach({ item: "p", binding: "mut", source: f.read(ps) }, (p) => expect(f.fn.locals.get(p).binding).toBe("mut")));
    last(() => f.forEach({ item: "p", source: f.read(ps) }, (p) => expect(f.fn.locals.get(p).binding).toBe("value")));
  });

  test("a trap has a message exactly for the reason throw", () => {
    const { f, last } = bench();
    expect(last(() => f.trap("throw", f.str("no")))).toMatchObject({ reason: "throw", message: { kind: "const" } });
    expect(last(() => f.trap("unreachable"))).toMatchObject({ message: null });
    expect(() => last(() => f.trap("throw"))).toThrow("needs a message");
  });

  test("the operands inside a place are constants or whole locals", () => {
    const unit = b.declareUnit({ name: "u", kind: "row", lexical: null, storage: { kind: "arena" } });
    const index = b.addCell({ name: "index", unit, ty: t.i32, kind: { kind: "plain" } });
    const self = b.addCell({ name: "self", unit, ty: t.unitref(unit), kind: { kind: "plain" } });
    const params = [{ name: "xs", ty: t.array(t.i32) }, { name: "me", ty: t.unitref(unit) }];
    const f = b.fnBuilder(b.declareFn({ name: "g", role: "function", params, ret: t.unit }));
    const [xs, me] = [f.param(0), f.param(1)];
    const inner = op.read(f.cell(index, f.read(me), "raw"));
    const other = op.read(f.cell(self, f.read(me), "raw"));
    const message = "is a constant or an unprojected local";
    expect(() => f.local(xs, proj.index(inner))).toThrow(message);
    expect(() => f.local(xs, proj.index(f.read(xs, proj.index(f.i32(0)))))).toThrow(message);
    expect(() => f.cell(index, other, "tracked")).toThrow(message);
    expect(() => f.stored(index, other)).toThrow(message);
    expect(() => f.local(xs, proj.index(op.int(0, t.i32)))).not.toThrow();
    expect(f.instance(unit, f.read(me)).ty).toBe(t.unitdata(unit));
  });

  test("a statement outside a block is an error", () => {
    const f = b.fnBuilder(b.declareFn({ name: "f", role: "function", ret: t.unit }));
    expect(() => f.ret()).toThrow("no open block");
  });

  test("a pass extends a function of a finished program", () => {
    const { types, program } = counterSample();
    const increment = fnNamed(program.fns, "increment");
    const labels = increment.labelCount;
    const f = new FnBuilder(types, program, increment);
    const extra = f.collect(() => {
      f.block(() => f.let(types.i32, rv.use(f.i32(0)), "fresh"));
    });
    expect(increment.labelCount).toBe(labels + 1);
    expect(increment.locals.length).toBe(2);
    expect(extra.stmts).toHaveLength(1);
    expect(increment.body?.stmts).toHaveLength(2);
  });
});
