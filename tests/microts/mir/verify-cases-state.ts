// Cases of the rules about units, the functions in table slots, dependencies and the
// types that stand for unit instances.

import { dep, type FnBuilder, op, rv, via } from "../../../microts/compiler/mir/builder.ts";
import type { DepKey, MirEntry, MirPhase } from "../../../microts/compiler/mir/nodes.ts";
import type { CellId, TyId, UnitId } from "../../../microts/compiler/support/ids.ts";
import { field } from "../types/helpers.ts";
import { type Case, type Kit, params, SOLID } from "./verify-kit.ts";

const ARENA = { kind: "arena" } as const;

export const UNIT_CASES: readonly Case[] = [
  {
    rule: "unit-lexical",
    name: "a component with a lexical unit",
    says: 'the component unit "view" has a lexical unit',
    build: (k) => {
      k.unit("view", "component", k.module());
      return k.finish();
    },
  },
  {
    rule: "unit-lexical",
    name: "a row without a lexical unit",
    says: 'the row unit "row" has no lexical unit',
    build: (k) => {
      k.unit("row", "row", null);
      return k.finish();
    },
  },
  {
    rule: "unit-lexical",
    name: "two branches, each inside the other",
    says: 'the unit "a" is its own lexical ancestor',
    build: (k) => {
      const main = k.module();
      const a = k.b.declareUnit({ name: "a", kind: "branch", lexical: main, storage: { kind: "singleton" } });
      const b = k.b.declareUnit({ name: "b", kind: "branch", lexical: a, storage: { kind: "singleton" } });
      k.b.units.set(a, { ...k.b.units.get(a), lexical: b });
      for (const unit of [a, b]) k.defineUnit(unit);
      return k.finish();
    },
  },
  {
    rule: "unit-link",
    name: "a row in a component without a link",
    says: 'the unit "row" has no link to its lexical unit',
    build: (k) => {
      // The builder adds a link for a lexical unit with several instances, so the unit gets that one afterwards.
      const view = k.component("view");
      const row = k.unit("row", "row", k.module(), ARENA);
      k.b.units.set(row, { ...k.b.units.get(row), lexical: view });
      const ref = k.t.unitref(view);
      k.b.units.get(row).setup = k.fn({ name: "setup", role: "unit-setup", params: params(ref), ret: k.t.unitref(row) }, (f) => f.trap("unreachable"));
      return k.finish();
    },
  },
  {
    rule: "unit-link",
    name: "a link to a singleton",
    says: "a link, but no lexical unit with several instances",
    build: (k) => {
      const main = k.module();
      const row = k.unit("row", "row", main, ARENA);
      k.b.units.get(row).link = k.cell(row, "link", k.t.unitref(main), { kind: "link" });
      return k.finish();
    },
  },
  {
    rule: "unit-link",
    name: "a plain cell as the link",
    says: 'the link of the unit "row" is "outer", which is not a link cell',
    build: (k) => {
      const { view, row } = nested(k);
      const link = k.b.linkOf(row);
      k.b.cells.set(link, { ...k.b.cells.get(link), name: "outer", kind: { kind: "plain" }, ty: k.t.unitref(view) });
      return k.finish();
    },
  },
  {
    rule: "unit-link",
    name: "a link of another type",
    says: 'the link of the unit "row" has the type i32, not unitref<view>',
    build: (k) => {
      const link = k.b.linkOf(nested(k).row);
      k.b.cells.set(link, { ...k.b.cells.get(link), ty: k.t.i32 });
      return k.finish();
    },
  },
  {
    rule: "unit-link",
    name: "a second link cell",
    says: 'the link cell "again" is not the link of the unit "row"',
    build: (k) => {
      const { view, row } = nested(k);
      k.cell(row, "again", k.t.unitref(view), { kind: "link" });
      return k.finish();
    },
  },
  {
    rule: "child-site",
    name: "a child mounted by an effect",
    says: '"effect0" is not a region reaction of the unit "main"',
    build: (k) => {
      const main = k.module();
      k.b.addChild(main, { unit: k.component("view"), via: "child", controller: k.reaction(main, "effect") });
      return k.finish();
    },
  },
  {
    rule: "child-site",
    name: "a child mounted by a region of another unit",
    says: 'is not a region reaction of the unit "main"',
    build: (k) => {
      const view = k.component("view");
      k.b.addChild(k.module(), { unit: view, via: "child", controller: k.reaction(view, "region") });
      return k.finish();
    },
  },
  {
    rule: "row-item-cell",
    name: "the item of a row in a module",
    says: 'the cell "item" holds the item of a row in the module unit "main"',
    build: (k) => {
      k.cell(k.module(), "item", k.t.str, { kind: "rowItem", storage: "lent" });
      return k.finish();
    },
  },
  {
    rule: "reaction-state-cell",
    name: "the state of a reaction before the reactive lowering",
    says: "holds the state of a reaction in the phase view-lowered",
    build: (k) => {
      const main = k.module();
      k.cell(main, "state", k.t.u32, { kind: "reactionState", reaction: k.reaction(main, "effect") });
      return k.finish("view-lowered");
    },
  },
  {
    rule: "reaction-state-cell",
    name: "the state of a reaction of another unit",
    says: "holds the state of a reaction of another unit",
    build: (k) => {
      const reaction = k.reaction(k.component("view"), "effect");
      k.cell(k.module(), "state", k.t.u32, { kind: "reactionState", reaction });
      return k.finish("reactive-lowered", { runReaction: k.dispatchEntry("react") });
    },
  },
  depCase("dep-via", "its own instance for a cell of another unit", "the cell is in another unit", ({ outer }) => dep.key(outer, via.self)),
  depCase("dep-via", "too many links", "the lexical ancestor 2 links up is missing", ({ outer }) => dep.key(outer, via.up(2))),
  depCase("dep-via", "a link to a unit that does not hold the cell", 'the lexical ancestor 1 links up is "view"', ({ own }) => dep.key(own, via.up(1))),
  depCase("dep-via", "no link", "at least one link up, not 0", ({ own }) => ({ cell: own, via: { kind: "up", levels: 0 }, path: [] })),
  depCase("dep-via", "the one instance of a unit with several", 'the unit "view" can have several instances', ({ outer }) => dep.key(outer, via.singleton)),
  depCase("dep-path", "a field the object does not have", 'P has no field "z"', ({ own }) => dep.key(own, via.self, dep.elem, dep.field("z"))),
  depCase("dep-path", "a field of an array", '[P] has no field "xs"', ({ own }) => dep.key(own, via.self, dep.field("xs"))),
  depCase("dep-path", "an element of an object", "P has no elements", ({ own }) => dep.key(own, via.self, dep.elem, dep.elem)),
  depCase("dep-path", "a step after the length", "a step follows the length", ({ own }) => dep.key(own, via.self, dep.length, dep.field("x"))),
];

export const SLOT_CASES: readonly Case[] = [
  {
    rule: "slot-fn",
    name: "an entry function with another role",
    says: 'the entry unmount is "stop", a function of the role function and not entry',
    build: (k) => k.finish("built", { unmount: k.fn({ name: "stop" }) }),
  },
  {
    rule: "slot-fn",
    name: "an unmount function with a parameter",
    says: "which takes 1 parameters and not 0",
    build: (k) => k.finish("built", { unmount: k.fn({ name: "stop", role: "entry", params: params(k.t.i32) }) }),
  },
  entryCase("runReaction", "the entry runReaction is \"run\", which has no parameter 0 of the type u32", () => []),
  entryCase("resumeTask", "which has no parameter 1 of the type instance", (k) => [k.t.u32]),
  entryCase("runHandler", "a program without an input-event sum", (k) => [k.t.u32, k.t.instance()]),
  entryCase("runHandler", "which has no parameter 2 of the type Event", (k) => {
    k.b.addSum("Event", "input-event", []);
    return [k.t.u32, k.t.instance()];
  }),
  slotCase("a setup function that returns nothing", 'the setup of the unit "main"', (k, main) => {
    k.b.units.get(main).setup = k.fn({ name: "setup", role: "unit-setup" });
  }),
  slotCase("the setup of a branch without the lexical reference", 'the setup of the unit "branch" is "setup", which has no parameter 0 of the type unitref<main>', (k, main) => {
    const branch = k.unit("branch", "branch", main);
    k.b.units.get(branch).setup = k.fn({ name: "setup", role: "unit-setup", ret: k.t.unitref(branch) }, (f) => f.ret(f.singleton(branch)));
  }),
  slotCase("a dispose function without its instance", 'the dispose of the unit "main" is "stop", which has no parameter 0', (k, main) => {
    k.b.units.get(main).dispose = k.fn({ name: "stop", role: "unit-dispose" });
  }),
  slotCase("a dispose function with an ancestor", "which takes 2 parameters and not 1", (k, main) => {
    k.b.units.get(main).dispose = k.fn({ name: "stop", role: "unit-dispose", params: params(k.t.unitref(main), k.t.unitref(main)) });
  }),
  slotCase("a reaction body that takes an instance of another unit", 'the body of the reaction "log" is', (k, main) => {
    const body = k.fn({ name: "log", role: "reaction", params: k.self(k.module("other")) });
    k.b.addReaction({ name: "log", unit: main, role: "effect", body, info: SOLID });
  }),
  slotCase("a handler with its instance in the second place", 'the function of the handler "press" is', (k, unit) => {
    const fn = k.fn({ name: "press", role: "handler", params: params(k.t.i32, k.t.unitref(unit)) });
    k.b.addHandler({ name: "press", unit, fn, source: "press", event: "press" });
  }),
  {
    rule: "slot-fn",
    name: "a resume function without its instance",
    says: 'the resume function of the task "load" is "resume", which has no parameter 0',
    build: (k) => {
      const main = k.module();
      const task = k.b.tasks.get(k.b.addTask({ name: "load", unit: main, fn: k.fn({ name: "load", role: "task-start", params: k.self(main) }), result: k.t.unit }));
      task.state = k.b.addSum("State", "task-state", []);
      task.cell = k.plain(main, "state", k.t.sum(task.state));
      task.resume = k.fn({ name: "resume", role: "task-resume" });
      return k.finish("tasks-lowered", { resumeTask: k.dispatchEntry("resumeTask") });
    },
  },
  slotCase("a task whose function is not async", 'the function of the task "load" is not async', (k, unit) => {
    k.b.addTask({ name: "load", unit, fn: k.fn({ name: "load", role: "task-start", params: k.self(unit) }), result: k.t.unit });
  }),
  slotCase("an equality function with one parameter", "does not compare two of its values", (k, main) => {
    const fn = k.fn({ name: "same", params: params(k.t.i32), ret: k.t.bool }, (f) => f.ret(f.bool(true)));
    k.cell(main, "c", k.t.i32, { kind: "signal", equals: { kind: "fn", fn } });
  }),
  {
    rule: "slot-fn",
    name: "a refresh function of another role",
    says: 'the refresh function of the reaction "memo0" is "fresh", a function of the role function',
    build: (k) => refreshed(k, "memo", "function", "reactive-lowered"),
  },
  {
    rule: "refresh-fn",
    name: "a refresh function of an effect",
    says: 'the reaction "effect0" of the role effect has a refresh function',
    build: (k) => refreshed(k, "effect", "refresh", "reactive-lowered"),
  },
  {
    rule: "refresh-fn",
    name: "a refresh function before the reactive lowering",
    says: "has a refresh function in the phase view-lowered",
    build: (k) => refreshed(k, "memo", "refresh", "view-lowered"),
  },
];

export const HANDLE_CASES: readonly Case[] = [
  {
    rule: "instance-type",
    name: "an instance as the parameter of an ordinary function",
    says: "the local _0 has the type instance",
    build: (k) => k.body(() => {}, { params: [k.t.instance()] }),
  },
  {
    rule: "instance-type",
    name: "instances in an array that a cell stores",
    says: 'the cell "all" has the type [instance]',
    build: (k) => {
      k.plain(k.module(), "all", k.t.array(k.t.instance()));
      return k.finish();
    },
  },
  {
    rule: "instance-type",
    name: "an instance that is logged",
    says: "an operand of the type instance is not that of unit.cast",
    options: { capabilities: false },
    build: (k) => erased(k, (f, operand) => f.eval(rv.rt("host.log", [operand], k.t.unit))),
  },
  {
    rule: "unitdata-type",
    name: "the storage of an instance in a local of its own",
    says: "the local _0 has the type unitdata<main>",
    build: (k) => {
      const ty = k.t.unitdata(k.module());
      return k.body((f) => void f.let(ty, null));
    },
  },
  {
    rule: "unitdata-type",
    name: "a read of the storage of an instance",
    says: "the storage of a unit instance is used as a value",
    options: { capabilities: false },
    build: (k) => {
      const main = k.module();
      return k.body((f) => f.eval(rv.use(op.read(f.instance(main, f.singleton(main))))), { phase: "reactive-lowered" });
    },
  },
  {
    rule: "sum-boxed",
    name: "a field that stores its own sum through a struct and another sum",
    says: 'the field "S::a.next" stores a value of its own sum',
    build: (k) => recursiveSum(k, false),
  },
  {
    rule: "input-event-sum",
    name: "two sums of input events",
    says: '"B" is a second sum with the origin input-event',
    build: (k) => {
      for (const name of ["A", "B"]) k.b.addSum(name, "input-event", []);
      return k.finish();
    },
  },
];

/** A component and a row in it. */
export function nested(k: Kit): { readonly view: UnitId; readonly row: UnitId } {
  const view = k.component("view");
  return { view, row: k.unit("row", "row", view, ARENA) };
}

/** A row with the cell `own`, an array of structs, whose component has the cell `outer`, and an effect of the row with one dependency. */
export function dependency(k: Kit, key: (cells: { readonly own: CellId; readonly outer: CellId }) => DepKey) {
  const { view, row } = nested(k);
  const point = k.b.addStructOf(k.t.internShape([field("x", k.t.i32), field("xs", k.t.array(k.t.i32))]), "P");
  const cells = { own: k.plain(row, "own", k.t.array(point)), outer: k.plain(view, "outer", k.t.i32) };
  k.b.reactions.get(k.reaction(row, "effect")).mayRead.push(key(cells));
  return k.finish();
}

/** An entry function that is a memo's or an effect's `refresh`. */
export function refreshed(k: Kit, role: "memo" | "effect", fnRole: "refresh" | "function", phase: MirPhase) {
  const main = k.module();
  const reaction = k.reaction(main, role, role === "memo" ? k.t.i32 : k.t.unit);
  if (role === "memo") k.cell(main, "m", k.t.i32, { kind: "memo", reaction, equals: { kind: "identity" } });
  k.b.reactions.get(reaction).refresh = k.fn({ name: "fresh", role: fnRole, params: k.self(main) });
  return k.finish(phase, { runReaction: k.dispatchEntry("react") });
}

/** A function that erases the reference of a module instance and uses the result. */
export function erased(k: Kit, use: (f: FnBuilder, operand: ReturnType<FnBuilder["read"]>, main: UnitId) => void) {
  const main = k.module();
  return k.body((f) => {
    const any = f.let(k.t.instance(), rv.rt("unit.erase", [f.singleton(main)], k.t.instance()), "any");
    use(f, f.read(any), main);
  });
}

/** `S::a` holds a struct that holds the sum `T`, which holds an `S`. `S::b` holds an array of `S`. */
export function recursiveSum(k: Kit, boxed: boolean) {
  const s = k.b.declareSum("S", "closure-set");
  const t = k.b.addSum("T", "closure-set", [{ name: "inner", fields: [{ name: "of", ty: k.t.sum(s), boxed }] }]);
  const holder = k.b.addStructOf(k.t.internShape([field("value", k.t.sum(t))]), "Holder");
  k.b.defineSum(s, [
    { name: "a", fields: [{ name: "next", ty: holder, boxed }, { name: "text", ty: k.t.str, boxed: false }] },
    { name: "b", fields: [{ name: "all", ty: k.t.array(k.t.sum(s)), boxed: false }] },
  ]);
  return k.finish();
}

function depCase(rule: "dep-via" | "dep-path", name: string, says: string, key: Parameters<typeof dependency>[1]): Case {
  return { rule, name, says, build: (k) => dependency(k, key) };
}

function entryCase(slot: "runReaction" | "runHandler" | "resumeTask", says: string, types: (k: Kit) => readonly TyId[]): Case {
  return {
    rule: "slot-fn",
    name: `the entry ${slot}: ${says}`,
    says,
    build: (k) => {
      const run = k.fn({ name: "run", role: "entry", params: params(...types(k)) });
      return k.finish("built", { [slot]: run } satisfies Partial<MirEntry>);
    },
  };
}

/** A program with the unit `main`, one slot of which `change` fills with a function of another signature. */
function slotCase(name: string, says: string, change: (k: Kit, main: UnitId) => void): Case {
  return {
    rule: "slot-fn",
    name,
    says,
    build: (k) => {
      change(k, k.module());
      return k.finish();
    },
  };
}
