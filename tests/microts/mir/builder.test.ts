import { beforeEach, describe, expect, test } from "bun:test";
import { MirBuilder, op, proj, rv } from "../../../microts/compiler/mir/builder.ts";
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
    b.defineSum(list, [{ name: "cons", fields: [{ name: "rest", ty: t.array(t.sum(list)) }] }]);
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
    const unit = b.declareUnit({ name: "u", kind: "module", parent: null, storage: { kind: "singleton" } });
    expect(finish).toThrow('the unit "u" has no setup or dispose function');
    b.defineUnit(unit, { setup: fn, dispose: fn });
    expect(finish).not.toThrow();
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
      f.forEach({ item: "x", source: f.local(xs), index: { name: "i", ty: t.usize } }, (x, i, label) => {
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
      expect(() => f.forEach({ item: "x", source: first }, () => {})).toThrow("forEach over");
    });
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
