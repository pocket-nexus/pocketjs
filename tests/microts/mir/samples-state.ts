// Samples of units and cells: lexical links, dependencies across units, access modes.

import { dep, op, rv, via } from "../../../microts/compiler/mir/builder.ts";
import type { SolidReactionInfo } from "../../../microts/compiler/mir/nodes.ts";
import { allocation, emptyDispose, type Sample, selfOf, start, uses } from "./samples-kit.ts";

const IDENTITY = { kind: "signal", equals: { kind: "identity" } } as const;
const IMMEDIATE: SolidReactionInfo = { dialect: "solid", firstRun: "immediate", explicitDeps: false, defer: false };

/** A component with a list region: each row reads its own cells and, through its link, those of the component. */
export function rowsSample(): Sample {
  const { types: t, b } = start();
  const host = b.addCap("host", { kind: "host" });
  const main = b.declareUnit({ name: "main", kind: "module", lexical: null, storage: { kind: "singleton" } });
  const list = b.declareUnit({ name: "List", kind: "component", lexical: null, storage: { kind: "pool", capacity: 2 } });
  const row = b.declareUnit({ name: "row", kind: "row", lexical: list, storage: { kind: "arena" } });
  const listCap = b.units.get(list).cap;
  const rowCap = b.units.get(row).cap;
  const link = b.linkOf(row);

  const items = b.addCell({ name: "items", unit: list, ty: t.array(t.str), kind: IDENTITY });
  const selected = b.addCell({ name: "selected", unit: list, ty: t.i32, kind: IDENTITY });
  const item = b.addCell({ name: "item", unit: row, ty: t.str, kind: { kind: "rowItem", storage: "owned" } });
  const key = b.addCell({ name: "key", unit: row, ty: t.i32, kind: { kind: "plain" } });
  const open = b.addCell({ name: "open", unit: row, ty: t.bool, kind: IDENTITY });

  const allocRow = allocation(b, row);
  const setupRow = b.addFn(
    {
      name: "row.setup",
      role: "unit-setup",
      params: [{ name: "outer", ty: t.unitref(list) }, { name: "item", ty: t.str }, { name: "key", ty: t.i32 }],
      ret: t.unitref(row),
    },
    (f, outer, text, id) => {
      const me = f.let(t.unitref(row), rv.call(allocRow), "me");
      f.assign(f.cell(link, f.read(me), "raw"), rv.use(f.read(outer)));
      f.assign(f.cell(item, f.read(me), "raw"), rv.use(f.read(text)));
      f.assign(f.cell(key, f.read(me), "raw"), rv.use(f.read(id)));
      f.assign(f.cell(open, f.read(me), "raw"), rv.use(f.bool(false)));
      f.ret(f.read(me));
    },
  );
  b.defineUnit(row, { setup: setupRow, dispose: emptyDispose(b, row) });

  const mount = b.addFn({ name: "List.rows", role: "reaction", params: [selfOf(b, list)], ret: t.unit }, (f, me) => {
    const source = op.read(f.cell(items, f.read(me), "tracked"));
    f.forEach({ item: "item", source, index: { name: "i", ty: t.usize } }, (text, i) => {
      if (i === null) return;
      const id = f.let(t.i32, rv.cast(f.read(i), t.i32));
      f.eval(rv.call(setupRow, [f.read(me), f.read(text), f.read(id)]));
    });
  });
  const region = b.addReaction({
    name: "rows",
    unit: list,
    role: "region",
    body: mount,
    mayRead: [dep.key(items, via.self, dep.length), dep.key(items, via.self, dep.elem)],
    dynamicDeps: false,
    info: IMMEDIATE,
  });

  const show = b.addFn({ name: "row.text", role: "reaction", params: [selfOf(b, row)], ret: t.unit }, (f, me) => {
    const outer = f.let(t.unitref(list), rv.use(op.read(f.cell(link, f.read(me), "raw"))), "outer");
    const on = f.let(t.bool, rv.binary("eq", op.read(f.cell(selected, f.read(outer), "tracked")), op.read(f.cell(key, f.read(me), "raw"))), "on");
    const wide = op.read(f.cell(open, f.read(me), "tracked"));
    f.eval(rv.rt("host.log", [op.read(f.cell(item, f.read(me), "tracked")), f.read(on), wide], t.unit));
  });
  b.addReaction({
    name: "text",
    unit: row,
    role: "render",
    body: show,
    mayRead: [dep.key(selected, via.up(1)), dep.key(open, via.self), dep.key(item, via.self)],
    dynamicDeps: false,
    info: IMMEDIATE,
  });

  const press = b.addFn({ name: "row.press", role: "handler", params: [selfOf(b, row)], ret: t.unit }, (f, me) => {
    const outer = f.let(t.unitref(list), rv.use(op.read(f.cell(link, f.read(me), "raw"))), "outer");
    f.assign(f.cell(selected, f.read(outer), "tracked"), rv.use(op.read(f.cell(key, f.read(me), "raw"))));
    const next = f.let(t.bool, rv.unary("not", op.read(f.cell(open, f.read(me), "untracked"))));
    f.assign(f.cell(open, f.read(me), "tracked"), rv.use(f.read(next)));
  });
  b.addHandler({ name: "press", unit: row, fn: press, source: "press", event: "press" });

  const allocList = allocation(b, list);
  const setupList = b.addFn({ name: "List.setup", role: "unit-setup", ret: t.unitref(list) }, (f) => {
    const me = f.let(t.unitref(list), rv.call(allocList), "me");
    f.assign(f.cell(items, f.read(me), "raw"), rv.array(t.str, [f.str("a"), f.str("b")]));
    f.assign(f.cell(selected, f.read(me), "raw"), rv.use(f.i32(-1)));
    f.eval(rv.call(mount, [f.read(me)]));
    f.ret(f.read(me));
  });
  b.defineUnit(list, { setup: setupList, dispose: emptyDispose(b, list) });
  const setupMain = b.addFn({ name: "main.setup", role: "unit-setup", ret: t.unitref(main) }, (f) => f.ret(f.singleton(main)));
  b.defineUnit(main, { setup: setupMain, dispose: emptyDispose(b, main) });
  b.addChild(main, { unit: list, via: "child", controller: null });
  b.addChild(list, { unit: row, via: "row", controller: region });
  const init = b.addFn({ name: "init", role: "entry", ret: t.unit }, (f) => {
    f.eval(rv.call(setupMain));
    f.eval(rv.call(setupList));
  });

  uses(b, setupRow, [rowCap, "exclusive"]);
  uses(b, mount, [listCap, "shared"], [rowCap, "exclusive"]);
  uses(b, show, [host, "exclusive"], [listCap, "shared"], [rowCap, "shared"]);
  for (const fn of [press, setupList, init]) uses(b, fn, [listCap, "exclusive"], [rowCap, "exclusive"]);
  return { types: t, program: b.finish({ init }) };
}

/** One signal read in each access mode, and a raw write followed by its notification. */
export function cellAccessSample(): Sample {
  const { types: t, b } = start();
  const host = b.addCap("host", { kind: "host" });
  const sched = b.addCap("sched", { kind: "sched" });
  const main = b.declareUnit({ name: "main", kind: "module", lexical: null, storage: { kind: "singleton" } });
  const { cap } = b.units.get(main);
  const count = b.addCell({ name: "count", unit: main, ty: t.i32, kind: IDENTITY });
  const limit = b.addCell({ name: "limit", unit: main, ty: t.i32, kind: IDENTITY });

  const bump = b.addFn({ name: "bump", role: "function", params: [selfOf(b, main)], ret: t.unit }, (f, me) => {
    const before = f.let(t.i32, rv.use(op.read(f.cell(count, f.read(me), "untracked"))), "before");
    const after = f.let(t.i32, rv.binary("add", f.read(before), f.i32(1)), "after");
    f.assign(f.cell(count, f.read(me), "raw"), rv.use(f.read(after)));
    const changed = f.let(t.bool, rv.binary("ne", f.read(after), f.read(before)));
    f.if_(f.read(changed), () => f.eval(rv.rt("cell.notify", [f.read(me)], t.unit, { statics: [{ kind: "cell", cell: count }] })));
  });
  const watch = b.addFn({ name: "main.watch", role: "reaction", params: [selfOf(b, main)], ret: t.unit }, (f, me) => {
    // The explicit form of a tracked read of `count`, beside a tracked read of `limit`.
    f.eval(rv.rt("cell.track", [f.read(me)], t.unit, { statics: [{ kind: "cell", cell: count }] }));
    const seen = f.let(t.i32, rv.use(op.read(f.cell(count, f.read(me), "raw"))), "seen");
    const over = f.let(t.bool, rv.binary("gt", f.read(seen), op.read(f.cell(limit, f.read(me), "tracked"))));
    f.eval(rv.rt("host.log", [f.read(seen), f.read(over)], t.unit));
  });
  b.addReaction({
    name: "watch",
    unit: main,
    role: "effect",
    body: watch,
    mayRead: [dep.key(count, via.self), dep.key(limit, via.self)],
    dynamicDeps: false,
    info: IMMEDIATE,
  });

  const setup = b.addFn({ name: "main.setup", role: "unit-setup", ret: t.unitref(main) }, (f) => {
    f.assign(f.cell(count, f.singleton(main), "raw"), rv.use(f.i32(0)));
    f.assign(f.cell(limit, f.singleton(main), "raw"), rv.use(f.i32(9)));
    f.ret(f.singleton(main));
  });
  b.defineUnit(main, { setup, dispose: emptyDispose(b, main) });
  const init = b.addFn({ name: "init", role: "entry", ret: t.unit }, (f) => {
    const me = f.let(t.unitref(main), rv.call(setup));
    f.eval(rv.call(bump, [f.read(me)]));
  });
  uses(b, bump, [sched, "exclusive"], [cap, "exclusive"]);
  uses(b, watch, [host, "exclusive"], [sched, "exclusive"], [cap, "exclusive"]);
  uses(b, setup, [cap, "exclusive"]);
  uses(b, init, [sched, "exclusive"], [cap, "exclusive"]);
  return { types: t, program: b.finish({ init }) };
}
