// MIR programs shared by the tests of the printer, the parser, the verifier and the
// passes. Each call builds a new program with a TypeInterner of its own, so a test may
// change what it gets. Every program is well formed for its phase.

import { MirBuilder, op, proj, rv } from "../../../microts/compiler/mir/builder.ts";
import type { CapMode, MirProgram } from "../../../microts/compiler/mir/nodes.ts";
import type { CapId, FnId, TyId, UnitId } from "../../../microts/compiler/support/ids.ts";
import { TypeInterner } from "../../../microts/compiler/types/interner.ts";
import { field } from "../types/helpers.ts";

export interface Sample {
  readonly types: TypeInterner;
  readonly program: MirProgram;
}

/** Every sample by name, for tests that run over all of them. */
export const SAMPLES: readonly { readonly name: string; readonly build: () => Sample }[] = [
  { name: "arithmetic", build: arithmeticSample },
  { name: "push", build: pushSample },
  { name: "counter", build: counterSample },
  { name: "closure-set", build: closureSetSample },
  { name: "async", build: asyncSample },
  { name: "owned", build: ownedSample },
];

/** Pure arithmetic: `norm` over floats and a recursive `factorial` over integers. */
export function arithmeticSample(): Sample {
  const { types: t, b } = start();
  b.addFn(
    { name: "norm", role: "function", params: [{ name: "x", ty: t.f64 }, { name: "y", ty: t.f64 }], ret: t.f64 },
    (f, x, y) => {
      const xx = f.let(t.f64, rv.binary("mul", f.read(x), f.read(x)));
      const yy = f.let(t.f64, rv.binary("mul", f.read(y), f.read(y)));
      const sum = f.let(t.f64, rv.binary("add", f.read(xx), f.read(yy)), "sum");
      const root = f.let(t.f64, rv.rt("math.sqrt", [f.read(sum)], t.f64));
      f.ret(f.read(root));
    },
  );
  const factorial = b.declareFn({ name: "factorial", role: "function", params: [{ name: "n", ty: t.i32 }], ret: t.i32 });
  b.defineFn(factorial, (f, n) => {
    const done = f.let(t.bool, rv.binary("le", f.read(n), f.i32(1)));
    f.if_(f.read(done), () => f.ret(f.i32(1)));
    const less = f.let(t.i32, rv.binary("sub", f.read(n), f.i32(1)));
    const rest = f.let(t.i32, rv.call(factorial, [f.read(less)]), "rest");
    const product = f.let(t.i32, rv.binary("mul", f.read(n), f.read(rest)));
    f.ret(f.read(product));
  });
  return { types: t, program: b.finish({ init: emptyInit(b) }) };
}

/** A loop over an array that pushes some of the elements to another one. */
export function pushSample(): Sample {
  const { types: t, b } = start();
  const ints = t.array(t.i32);
  b.addFn({ name: "evens", role: "function", params: [{ name: "xs", ty: ints }], ret: ints }, (f, xs) => {
    const out = f.let(ints, rv.array(t.i32, []), "out", { mutable: true });
    f.forEach({ item: "x", source: f.local(xs) }, (x) => {
      const rest = f.let(t.i32, rv.rt("num.imod", [f.read(x), f.i32(2)], t.i32));
      const even = f.let(t.bool, rv.binary("eq", f.read(rest), f.i32(0)));
      f.if_(f.read(even), () => f.eval(rv.rt("seq.push", [f.read(out), f.read(x)], t.unit)));
    });
    f.ret(f.read(out));
  });
  return { types: t, program: b.finish({ init: emptyInit(b) }) };
}

/** A module unit: the signal `count`, the memo `doubled` and an effect that logs it. */
export function counterSample(): Sample {
  const { types: t, b } = start();
  const host = b.addCap("host", { kind: "host" });
  const main = b.declareUnit({ name: "main", kind: "module", parent: null, storage: { kind: "singleton" } });
  const { cap } = b.units.get(main);
  const self = [{ name: "self", ty: t.unitref(main) }];

  const count = b.addCell({ name: "count", unit: main, ty: t.i32, kind: { kind: "signal", equals: { kind: "identity" } } });
  const double = b.declareFn({ name: "main.doubled", role: "reaction", params: self, ret: t.i32 });
  const memo = b.addReaction({
    name: "doubled",
    unit: main,
    role: "memo",
    body: double,
    mayRead: [{ cell: count, path: [] }],
    dynamicDeps: false,
    info: { dialect: "solid", firstRun: "immediate", explicitDeps: false, defer: false },
  });
  const doubled = b.addCell({ name: "doubled", unit: main, ty: t.i32, kind: { kind: "memo", reaction: memo, equals: { kind: "identity" } } });
  const log = b.declareFn({ name: "main.log", role: "reaction", params: self, ret: t.unit });
  b.addReaction({
    name: "log",
    unit: main,
    role: "effect",
    body: log,
    mayRead: [{ cell: doubled, path: [] }],
    dynamicDeps: false,
    info: { dialect: "solid", firstRun: "after-setup", explicitDeps: false, defer: false },
  });

  b.defineFn(double, (f, me) => {
    const value = f.let(t.i32, rv.binary("mul", op.read(f.cell(count, f.read(me))), f.i32(2)));
    f.ret(f.read(value));
  });
  b.defineFn(log, (f, me) => {
    f.eval(rv.rt("host.log", [f.str("doubled "), op.read(f.cell(doubled, f.read(me)))], t.unit));
  });
  const increment = b.addFn({ name: "increment", role: "function", ret: t.unit }, (f) => {
    const cell = f.cell(count, f.singleton(main));
    const next = f.let(t.i32, rv.binary("add", op.read(cell), f.i32(1)), "next");
    f.assign(cell, rv.use(f.read(next)));
  });
  const setup = b.addFn({ name: "main.setup", role: "unit-setup", ret: t.unitref(main) }, (f) => {
    f.assign(f.cell(count, f.singleton(main)), rv.use(f.i32(0)));
    f.ret(f.singleton(main));
  });
  b.defineUnit(main, { setup, dispose: emptyDispose(b, main) });
  const init = b.addFn({ name: "init", role: "entry", ret: t.unit }, (f) => f.eval(rv.call(setup)));

  uses(b, double, [cap, "shared"]);
  uses(b, log, [host, "exclusive"], [cap, "exclusive"]);
  for (const fn of [increment, setup, init]) uses(b, fn, [cap, "exclusive"]);
  b.addExport({ kind: "state", name: "count", cell: count, writable: true });
  b.addExport({ kind: "fn", name: "increment", fn: increment });
  return { types: t, program: b.finish({ init }) };
}

/** A function value that is one of two lambdas: a closure-set sum with its dispatch function. */
export function closureSetSample(): Sample {
  const { types: t, b } = start();
  const int = (name: string) => ({ name, ty: t.i32 });
  const set = b.addSum("Step", "closure-set", [{ name: "add", fields: [int("by")] }, { name: "twice", fields: [] }]);
  const step = t.sum(set);

  const add = b.addFn({ name: "add", role: "closure", params: [int("by"), int("x")], ret: t.i32 }, (f, by, x) => {
    const sum = f.let(t.i32, rv.binary("add", f.read(x), f.read(by)));
    f.ret(f.read(sum));
  });
  const twice = b.addFn({ name: "twice", role: "closure", params: [int("x")], ret: t.i32 }, (f, x) => {
    const product = f.let(t.i32, rv.binary("mul", f.read(x), f.i32(2)));
    f.ret(f.read(product));
  });
  const dispatch = b.addFn(
    { name: "call.Step", role: "dispatch", params: [{ name: "callee", ty: step }, int("x")], ret: t.i32 },
    (f, callee, x) => {
      f.match(f.local(callee), [
        {
          pattern: { kind: "variant", name: "add" },
          body: () => {
            const by = f.read(callee, proj.variant("add"), proj.field("by"));
            const result = f.let(t.i32, rv.call(add, [by, f.read(x)]));
            f.ret(f.read(result));
          },
        },
        {
          pattern: { kind: "variant", name: "twice" },
          body: () => {
            const result = f.let(t.i32, rv.call(twice, [f.read(x)]));
            f.ret(f.read(result));
          },
        },
      ]);
      f.trap("unreachable");
    },
  );
  b.addFn(
    { name: "run", role: "function", params: [{ name: "flag", ty: t.bool }, int("x")], ret: t.i32 },
    (f, flag, x) => {
      const chosen = f.let(step, null, "chosen");
      f.if_(
        f.read(flag),
        () => f.assign(f.local(chosen), rv.sum(step, "add", [["by", f.i32(10)]])),
        () => f.assign(f.local(chosen), rv.sum(step, "twice")),
      );
      const result = f.let(t.i32, rv.call(dispatch, [f.read(chosen), f.read(x)]));
      f.ret(f.read(result));
    },
  );
  return { types: t, program: b.finish({ init: emptyInit(b) }) };
}

/** Async functions of a module unit: awaits in a counted loop, in an endless loop and of another task. */
export function asyncSample(): Sample {
  const { types: t, b } = start();
  const main = b.declareUnit({ name: "main", kind: "module", parent: null, storage: { kind: "singleton" } });
  const { cap } = b.units.get(main);
  const self = { name: "self", ty: t.unitref(main) };
  const on = b.addCell({ name: "on", unit: main, ty: t.bool, kind: { kind: "signal", equals: { kind: "identity" } } });
  const stop = b.addCell({ name: "stop", unit: main, ty: t.bool, kind: { kind: "plain" } });

  const isOn = b.addFn({ name: "isOn", role: "closure", params: [self], ret: t.bool }, (f, me) => {
    const value = f.let(t.bool, rv.use(op.read(f.cell(on, f.read(me)))));
    f.ret(f.read(value));
  });
  const blink = b.addFn(
    { name: "blink", role: "task-start", async: true, params: [self, { name: "times", ty: t.i32 }], ret: t.i32 },
    (f, me, times) => {
      const turns = f.let(t.i32, rv.use(f.i32(0)), "turns", { mutable: true });
      f.forRange({ name: "i", from: f.i32(0), to: f.read(times) }, (_i, label) => {
        f.eval(rv.await({ kind: "frames", count: f.i32(10) }));
        f.if_(op.read(f.cell(stop, f.read(me))), () => f.break_(label));
        const next = f.let(t.bool, rv.unary("not", op.read(f.cell(on, f.read(me)))));
        f.assign(f.cell(on, f.read(me)), rv.use(f.read(next)));
        f.assign(f.local(turns), rv.binary("add", f.read(turns), f.i32(1)));
      });
      f.ret(f.read(turns));
    },
  );
  const watch = b.addFn({ name: "watch", role: "task-start", async: true, params: [self], ret: t.unit }, (f, me) => {
    f.loop((label) => {
      f.eval(rv.await({ kind: "until", fn: isOn, args: [f.read(me)] }));
      const task = f.let(t.task(t.i32), rv.call(blink, [f.read(me), f.i32(3)]), "task");
      const turns = f.let(t.i32, rv.await({ kind: "task", task: f.read(task) }), "turns");
      const idle = f.let(t.bool, rv.binary("eq", f.read(turns), f.i32(0)));
      f.if_(f.read(idle), () => f.break_(label));
      f.eval(rv.await({ kind: "any", members: [{ kind: "after", ms: op.float(250, t.f64) }, { kind: "flush" }] }));
    });
  });
  b.addTask({ name: "blink", unit: main, fn: blink, result: t.i32 });
  b.addTask({ name: "watch", unit: main, fn: watch, result: t.unit });

  const setup = b.addFn({ name: "main.setup", role: "unit-setup", ret: t.unitref(main) }, (f) => {
    f.assign(f.cell(on, f.singleton(main)), rv.use(f.bool(false)));
    f.assign(f.cell(stop, f.singleton(main)), rv.use(f.bool(false)));
    f.ret(f.singleton(main));
  });
  b.defineUnit(main, { setup, dispose: emptyDispose(b, main) });
  const init = b.addFn({ name: "init", role: "entry", ret: t.unit }, (f) => {
    const me = f.let(t.unitref(main), rv.call(setup));
    f.let(t.task(t.unit), rv.call(watch, [f.read(me)]));
  });
  uses(b, isOn, [cap, "shared"]);
  for (const fn of [blink, watch, setup, init]) uses(b, fn, [cap, "exclusive"]);
  return { types: t, program: b.finish({ init }) };
}

/** The phase "owned": every operand, parameter and binding has its mode. */
export function ownedSample(): Sample {
  const { types: t, b } = start();
  const texts = t.array(t.str);
  const userShape = t.internShape([field("name", t.str), field("age", t.i32)], { name: "User" });
  const user = b.addStructOf(userShape, "User");
  const main = b.declareUnit({ name: "main", kind: "module", parent: null, storage: { kind: "singleton" } });
  const { cap } = b.units.get(main);
  const names = b.addCell({ name: "names", unit: main, ty: texts, kind: { kind: "plain" } });

  const greet = b.addFn(
    {
      name: "greet",
      role: "function",
      params: [{ name: "user", ty: user }, { name: "seen", ty: texts }, { name: "extra", ty: t.str }],
      ret: t.str,
    },
    (f, who, seen, extra) => {
      const name = f.let(t.str, rv.ref(f.local(who, proj.field("name"))), "name");
      const text = f.let(t.str, rv.rt("text.format", [f.str("hi "), op.borrow(f.local(name))], t.str), "text");
      const age = f.let(t.i32, rv.use(op.copy(f.local(who, proj.field("age")))), "age");
      const adult = f.let(t.bool, rv.binary("ge", op.copy(f.local(age)), f.i32(18)));
      f.if_(op.copy(f.local(adult)), () => {
        const kept = f.let(t.str, rv.clone(op.borrow(f.local(name)), "borrowed-source"), "kept");
        f.eval(rv.rt("seq.push", [op.borrowMut(f.local(seen)), op.move(f.local(kept))], t.unit));
      });
      f.forEach({ item: "other", source: f.local(seen) }, (other, _index, label) => {
        f.fn.locals.get(other).binding = "ref";
        const same = f.let(t.bool, rv.rt("text.eq", [op.borrow(f.local(other)), op.borrow(f.local(extra))], t.bool));
        f.if_(op.copy(f.local(same)), () => f.break_(label));
      });
      f.eval(rv.rt("seq.push", [op.borrowMut(f.local(seen)), op.move(f.local(extra))], t.unit));
      f.ret(op.move(f.local(text)));
      f.fn.locals.get(name).binding = "ref";
      f.fn.locals.get(who).binding = "ref";
      f.fn.locals.get(seen).binding = "mut";
    },
  );
  const record = b.addFn(
    { name: "record", role: "function", params: [{ name: "self", ty: t.unitref(main) }, { name: "user", ty: user }], ret: t.unit },
    (f, me, who) => {
      const list = f.let(texts, rv.ref(f.stored(names, op.copy(f.local(me))), true), "list");
      const text = f.let(t.str, rv.call(greet, [op.borrow(f.local(who)), op.borrowMut(f.local(list)), f.str("!")]), "text");
      f.eval(rv.rt("seq.push", [op.borrowMut(f.local(list)), op.move(f.local(text))], t.unit));
      f.fn.locals.get(list).binding = "mut";
      f.fn.locals.get(who).binding = "ref";
    },
  );
  const setup = b.addFn({ name: "main.setup", role: "unit-setup", ret: t.unitref(main) }, (f) => {
    f.assign(f.stored(names, f.singleton(main)), rv.array(t.str, []));
    f.ret(f.singleton(main));
  });
  b.defineUnit(main, { setup, dispose: emptyDispose(b, main) });
  const init = b.addFn({ name: "init", role: "entry", ret: t.unit }, (f) => {
    const me = f.let(t.unitref(main), rv.call(setup));
    const ada = f.let(user, rv.struct(user, [["name", f.str("Ada")], ["age", f.i32(36)]]), "ada");
    f.eval(rv.call(record, [op.copy(f.local(me)), op.borrow(f.local(ada))]));
  });
  for (const fn of [record, setup, init]) uses(b, fn, [cap, "exclusive"]);
  const program = b.finish({ init });
  program.phase = "owned";
  return { types: t, program };
}

function start(): { types: TypeInterner; b: MirBuilder } {
  const types = new TypeInterner();
  return { types, b: new MirBuilder(types, "solid") };
}

function emptyInit(b: MirBuilder): FnId {
  return b.addFn({ name: "init", role: "entry", ret: b.interner.unit }, () => {});
}

function emptyDispose(b: MirBuilder, unit: UnitId): FnId {
  const ty: TyId = b.interner.unitref(unit);
  return b.addFn(
    { name: `${b.units.get(unit).name}.dispose`, role: "unit-dispose", params: [{ name: "self", ty }], ret: b.interner.unit },
    () => {},
  );
}

function uses(b: MirBuilder, fn: FnId, ...caps: readonly (readonly [cap: CapId, mode: CapMode])[]): void {
  b.fns.get(fn).caps = caps.map(([cap, mode]) => ({ cap, mode }));
}
