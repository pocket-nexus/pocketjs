// Cases of the rules about what the program tables define: dialects, instances, tasks,
// dependencies, layouts, statics and exports.

import { dep, op, rv, via } from "../../../microts/compiler/mir/builder.ts";
import type { ConstTree, MirConst, MirEntry, MirPhase, StaticValue } from "../../../microts/compiler/mir/nodes.ts";
import { type EnumId, idOf, type ModuleId, type ShapeId, type TyId, type UnitId } from "../../../microts/compiler/support/ids.ts";
import { NO_SPAN } from "../../../microts/compiler/support/span.ts";
import { field, optional, variant } from "../types/helpers.ts";
import { literalEnum } from "./verify-cases-tables.ts";
import { dependency } from "./verify-cases-state.ts";
import { type Accepted, type Case, type Kit, must, SOLID } from "./verify-kit.ts";

const GONE = idOf<TyId>(999);
const int = (value: number): ConstTree => ({ kind: "scalar", value: { kind: "int", value: BigInt(value) } });
const str = (value: string): ConstTree => ({ kind: "scalar", value: { kind: "str", value } });
const parts = (variant: string | null, ...items: readonly ConstTree[]): ConstTree => ({ kind: "aggregate", variant, items });
const scalar = (value: MirConst): ConstTree => ({ kind: "scalar", value });

export const DEFINITION_CASES: readonly Case[] = [
  typeIdCase("the type of a cell", 'the cell "c" has the type 999', (k) => void k.plain(k.module(), "c", GONE)),
  typeIdCase("the type of a local", "the local _0 has the type 999", (k) => void k.fn({ name: "f", params: [{ name: "x", ty: GONE }] })),
  typeIdCase("the type of a constant", "a constant has the type 999", (k) => void k.fn({ name: "f" }, (f) => f.eval(rv.use(op.constant({ kind: "unit" }, GONE))))),
  typeIdCase("the type of a place", "a place has the type 999", (k) =>
    void k.fn({ name: "f", params: [{ name: "x", ty: k.t.i32 }] }, (f, x) => f.eval(rv.use(op.read({ ...f.local(must(x)), ty: GONE })))),
  ),
  typeIdCase("the target of a cast", "a value has the type 999", (k) => void k.fn({ name: "f" }, (f) => f.eval(rv.cast(f.i32(1), GONE)))),
  typeIdCase("the shape of a struct", 'the struct "S" lays out a definition', (k) => k.b.types.structs.set(idOf<ShapeId>(999), { shape: idOf(999), name: "S", fields: [] })),
  typeIdCase("the definition of an enum", 'the enum "E" lays out a definition', (k) => k.b.types.enums.set(idOf<EnumId>(999), { def: idOf(999), name: "E", variantNames: [] })),
  {
    rule: "dialect",
    name: "a Vue cell in a Solid program",
    says: 'the cell "r" has the kind ref, which solid does not have',
    build: (k) => {
      k.cell(k.module(), "r", k.t.i32, { kind: "ref", deep: true });
      return k.finish();
    },
  },
  {
    rule: "dialect",
    name: "a Vue reaction in a Solid program",
    says: 'the reaction "watch" is one of vue in a program of solid',
    build: (k) => {
      const main = k.module();
      const body = k.fn({ name: "watch", role: "reaction", params: k.self(main) });
      k.b.addReaction({ name: "watch", unit: main, role: "effect", body, info: { dialect: "vue", flush: "pre", explicitDeps: false, immediate: false, once: false } });
      return k.finish();
    },
  },
  storageCase("a module with many instances", 'the module unit "main" has the storage arena', (k) => void k.unit("main", "module", null, { kind: "arena" })),
  storageCase("a pool without room", "a pool of 0 instances", (k) => void k.component("view", { kind: "pool", capacity: 0 })),
  storageCase("a pool of half an instance", "a pool of 1.5 instances", (k) => void k.component("view", { kind: "pool", capacity: 1.5 })),
  storageCase("a child with fewer instances than its parent", 'each instance of "list" has one of "item", whose storage pool has room for fewer', (k) => {
    const item = k.component("item", { kind: "pool", capacity: 4 });
    k.b.addChild(k.component("list"), { unit: item, via: "child", controller: null });
  }),
  {
    rule: "child-site",
    name: "a component mounted as a row",
    says: 'the unit "main" mounts the component unit "view" as a row',
    build: (k) => {
      const main = k.module();
      k.b.addChild(main, { unit: k.component("view"), via: "row", controller: k.reaction(main, "region") });
      return k.finish();
    },
  },
  {
    rule: "node-cell",
    name: "a node handle in an integer",
    says: 'the cell "text" holds a UI node in the type i32',
    build: (k) => {
      k.cell(k.component("view"), "text", k.t.i32, { kind: "node" });
      return k.finish();
    },
  },
  {
    rule: "reaction-state-cell",
    name: "two states of one reaction",
    says: 'the cell "b" holds the state of a reaction that has another such cell',
    build: (k) => {
      const main = k.module();
      const reaction = k.reaction(main, "effect");
      for (const name of ["a", "b"]) k.cell(main, name, k.t.u32, { kind: "reactionState", reaction });
      return k.finish("reactive-lowered", { runReaction: k.dispatchEntry("react") });
    },
  },
  {
    rule: "dep-duplicate",
    name: "one dependency at two bits of the mask",
    says: 'lists one dependency on the cell "own" twice',
    build: (k) => {
      const key = () => dep.key(idOf(1), via.self, dep.elem, dep.field("x"));
      const program = dependency(k, key);
      for (const reaction of program.reactions) reaction.mayRead.push(key());
      return program;
    },
  },
  {
    rule: "slot-fn",
    name: "an async reaction body",
    says: 'the body of the reaction "log" is "log.fn", which is async',
    build: (k) => {
      // An async function needs a task, and the function of a task has another role.
      const body = k.task({ name: "log.fn", ret: k.t.unit });
      const unit = firstUnit(k);
      k.b.addReaction({ name: "log", unit, role: "effect", body, info: SOLID });
      return k.finish();
    },
  },
  {
    rule: "slot-fn",
    name: "a dispose function that returns a reference",
    says: 'the dispose of the unit "main" is "stop", which returns a reference',
    build: (k) => {
      const main = k.module();
      const dispose = k.fn({ name: "stop", role: "unit-dispose", params: k.self(main), retRef: { kind: "cap", cap: k.capOf(main) } });
      k.uses(dispose, [k.capOf(main), "shared"]);
      k.b.units.get(main).dispose = dispose;
      return k.finish("owned");
    },
  },
  {
    rule: "slot-fn",
    name: "a task whose function does not take its instance",
    says: 'the function of the task "load" is "load", which has no parameter 0 of the type unitref<main>',
    build: (k) => {
      k.b.addTask({ name: "load", unit: k.module(), fn: k.fn({ name: "load", role: "task-start", async: true }), result: k.t.unit });
      return k.finish();
    },
  },
  {
    rule: "refresh-fn",
    name: "a memo without a refresh function after the reactive lowering",
    says: 'the memo reaction "memo0" has no refresh function in the phase reactive-lowered',
    build: (k) => {
      const main = k.module();
      const reaction = k.reaction(main, "memo", k.t.i32);
      k.cell(main, "m", k.t.i32, { kind: "memo", reaction, equals: { kind: "never" } });
      return k.finish("reactive-lowered", { runReaction: k.dispatchEntry("react") });
    },
  },
  {
    rule: "async-fn",
    name: "an async function without a task",
    says: "an async function that is not the function of a task",
    build: (k) => {
      k.fn({ name: "f", async: true });
      return k.finish();
    },
  },
  {
    rule: "async-fn",
    name: "two tasks with one function",
    says: '"load" is the function of the tasks "load" and "again"',
    build: (k) => {
      const fn = k.task({ name: "load", ret: k.t.unit });
      k.b.addTask({ name: "again", unit: firstUnit(k), fn, result: k.t.unit });
      return k.finish();
    },
  },
  taskCase("a state of another origin", 'has the state "State", a sum of the origin closure-set', { origin: "closure-set" }),
  taskCase("a cell of another type", 'in the cell "state" of the type i32, not State', { ty: (k) => k.t.i32 }),
  taskCase("a cell of another unit", 'in the cell "state" of another unit', { foreign: true }),
  {
    rule: "task-state",
    name: "one cell for two tasks",
    says: 'the task "b" has its state in the cell "state", like the task "a"',
    build: (k) => lowered(k, ["a", "b"], {}),
  },
  {
    rule: "local-declaration",
    name: "a local of an extern function that is not a parameter",
    says: "the local _0 of a function without a body is 0 times a parameter",
    build: (k) => {
      const store = k.b.addExtern(idOf<ModuleId>(1), "store");
      const load = k.b.declareExternFn(store, { name: "load", params: [{ name: "x", ty: k.t.i32 }], ret: k.t.unit });
      k.uses(load, [store.cap, "exclusive"]);
      k.b.fns.get(load).params = [];
      return k.finish();
    },
  },
  {
    rule: "cap-owner",
    name: "two entries for one extern module",
    says: '"again" is a second entry for the module 1',
    build: (k) => {
      for (const name of ["store", "again"]) k.b.addExtern(idOf<ModuleId>(1), name);
      return k.finish();
    },
  },
  {
    rule: "export-state",
    name: "a cell of a component",
    says: 'is in the unit "view", which can have several instances',
    build: (k) => {
      k.b.addExport({ kind: "state", name: "c", cell: k.plain(k.component("view"), "c", k.t.i32), writable: false });
      return k.finish();
    },
  },
  {
    rule: "export-state",
    name: "a memo the host writes",
    says: 'the exported cell "m" holds a computed value and is writable',
    build: (k) => exported(k, true),
  },
  {
    rule: "type-layout",
    name: "the fields of a struct in another order",
    says: 'the struct "P" does not have its fields in declaration order',
    build: (k) => {
      const shape = k.t.internShape([field("y", k.t.i32), field("x", k.t.i32)]);
      k.b.addStruct({ shape, name: "P", fields: ["x", "y"].map((name) => ({ name, ty: k.t.i32, boxed: false })) });
      return k.finish();
    },
  },
  { rule: "struct-boxed", name: "a list node that stores the next one inline", says: 'the field "Node.next" stores a value of its own struct', build: (k) => list(k, []) },
  { rule: "struct-boxed", name: "a box around an integer", says: 'the field "Node.value" is boxed and stores no value of its own struct', build: (k) => list(k, ["next", "value"]) },
  { rule: "struct-boxed", name: "a box around an array of the struct", says: 'the field "Node.all" is boxed', build: (k) => list(k, ["next", "all"]) },
  {
    rule: "sum-boxed",
    name: "a box around an integer",
    says: 'the field "S::a.by" is boxed and stores no value of its own sum',
    build: (k) => {
      k.b.addSum("S", "closure-set", [{ name: "a", fields: [{ name: "by", ty: k.t.i32, boxed: true }] }]);
      return k.finish();
    },
  },
  staticCase("a string in a table of integers", 'a constant of the kind "str" is not a value of the type i32', (k) => k.t.array(k.t.i32), parts(null, int(1), str("a"))),
  staticCase("an integer out of range in an array", "the integer 300", (k) => k.t.array(k.t.u8), parts(null, int(300))),
  staticCase("a fixed array of another length", "has 2 parts, not 1", (k) => k.t.fixed(k.t.i32, 2), parts(null, int(1))),
  staticCase("a tuple with its parts exchanged", 'of the kind "str"', (k) => k.t.tuple([k.t.i32, k.t.str]), parts(null, str("a"), int(1))),
  staticCase("an aggregate of an integer", "a value of the type i32 has no parts", (k) => k.t.i32, parts(null, int(1))),
  staticCase("an array with a variant", 'a value of the type [i32] has no variant "a"', (k) => k.t.array(k.t.i32), parts("a", int(1))),
  staticCase("more elements than the capacity", "2 elements in a buffer", (k) => k.t.cap(k.t.array(k.t.i32), 1), parts(null, int(1), int(2))),
  staticCase("an option without its case", "has a variant, and none is named", (k) => k.t.option(k.t.i32), parts(null, int(1))),
  staticCase("a variant the sum does not have", 'S has no variant "b"', addedSum, parts("b")),
  staticCase("the fields of a member without its struct", "has 1 parts, not 2", (k) => shapes(k).union, parts("A", scalar({ kind: "enum", variant: 0 }), int(1))),
  staticCase("a struct without a field", "has 2 parts, not 1", (k) => shapes(k).member, parts(null, int(1))),
  {
    rule: "static-type",
    name: "a file as a string",
    says: "the bytes of a file have the type [u8], not str",
    build: (k) => withStatic(k, k.t.str, { kind: "bytes", path: "a.bin" }),
  },
];

export const DEFINITIONS_ACCEPTED: readonly Accepted[] = [
  {
    rule: "unit-storage",
    name: "a child of a region in a parent with more instances, and one pool in another",
    build: (k) => {
      const list = k.component("list");
      const item = k.component("item", { kind: "pool", capacity: 2 });
      k.b.addChild(list, { unit: item, via: "child", controller: k.reaction(list, "region") });
      k.b.addChild(item, { unit: k.component("icon", { kind: "pool", capacity: 2 }), via: "child", controller: null });
      return k.finish();
    },
  },
  {
    rule: "node-cell",
    name: "a handle and an optional handle",
    build: (k) => {
      const view = k.component("view");
      k.cell(view, "a", k.t.noderef, { kind: "node" });
      k.cell(view, "b", k.t.option(k.t.noderef), { kind: "node" });
      return k.finish();
    },
  },
  {
    rule: "dep-duplicate",
    name: "keys that differ in the path or the way",
    build: (k) => {
      const program = dependency(k, ({ own }) => dep.key(own, via.self));
      const own = [...program.cells].find((cell) => cell.name === "own");
      if (own === undefined) return program;
      const keys = [dep.key(own.id, via.self, dep.elem), dep.key(own.id, via.self, dep.length), dep.key(own.id, via.dynamic), dep.key(own.id, via.self, dep.elem, dep.field("x"))];
      for (const reaction of program.reactions) reaction.mayRead.push(...keys);
      return program;
    },
  },
  { rule: "task-state", name: "a state in a cell of the unit", build: (k) => lowered(k, ["a"], {}) },
  {
    rule: "async-fn",
    name: "an async function of an extern module",
    build: (k) => {
      const store = k.b.addExtern(idOf<ModuleId>(1), "store");
      k.uses(k.b.declareExternFn(store, { name: "load", ret: k.t.str, async: true }), [store.cap, "exclusive"]);
      return k.finish();
    },
  },
  { rule: "export-state", name: "a memo the host reads", build: (k) => exported(k, false) },
  { rule: "struct-boxed", name: "a list with a boxed link and an array of itself", build: (k) => list(k, ["next"]) },
  {
    rule: "struct-boxed",
    name: "a cycle of a struct and a sum with one box",
    build: (k) => {
      const sum = k.b.declareSum("S", "closure-set");
      const node = k.b.addStructOf(k.t.internShape([field("run", k.t.sum(sum))]), "Node", new Set(["run"]));
      k.b.defineSum(sum, [{ name: "a", fields: [{ name: "node", ty: node, boxed: false }] }]);
      return k.finish();
    },
  },
  {
    rule: "static-type",
    name: "a value of every type with parts",
    build: (k) => {
      const { union, member } = shapes(k);
      const px = k.b.addNewtype({ def: k.t.internNewtype("Px", k.t.f32, "px"), name: "Px" });
      const [absent, tag] = [scalar({ kind: "none" }), scalar({ kind: "enum", variant: 0 })];
      const values: readonly (readonly [TyId, ConstTree])[] = [
        [k.t.array(k.t.str), parts(null)],
        [k.t.fixed(k.t.i32, 2), parts(null, int(1), int(2))],
        [k.t.tuple([k.t.i32, k.t.str]), parts(null, int(1), str("a"))],
        [k.t.cap(k.t.array(k.t.i32), 2), parts(null, int(1), int(2))],
        [k.t.array(k.t.option(k.t.i32)), parts(null, absent, parts("some", int(1)))],
        [member, parts(null, tag, int(1))],
        [union, parts("A", parts(null, tag, int(1)))],
        [addedSum(k), parts("a", int(1))],
        [px, parts(null, scalar({ kind: "float", value: 1 }))],
      ];
      for (const [i, [ty, value]] of values.entries()) k.b.addStatic({ name: `s${i}`, ty, value: { kind: "const", value } });
      return withStatic(k, k.t.array(k.t.u8), { kind: "bytes", path: "a.bin" });
    },
  },
];

/** The unit `Kit.task` made for a task. */
function firstUnit(k: Kit): UnitId {
  const [unit] = k.b.units.ids();
  if (unit === undefined) throw new Error("the case declares no unit");
  return unit;
}

function typeIdCase(name: string, says: string, add: (k: Kit) => void): Case {
  return {
    rule: "dangling-id",
    name: `a dangling id for ${name}`,
    says,
    build: (k) => {
      add(k);
      return k.finish();
    },
  };
}

function storageCase(name: string, says: string, add: (k: Kit) => void): Case {
  return {
    rule: "unit-storage",
    name,
    says,
    build: (k) => {
      add(k);
      return k.finish();
    },
  };
}

interface TaskChange {
  readonly origin?: "closure-set";
  readonly ty?: (k: Kit) => TyId;
  readonly foreign?: boolean;
}

/** Lowered tasks of one unit that share a state sum and the cell that stores it. */
function lowered(k: Kit, names: readonly string[], { origin, ty, foreign = false }: TaskChange) {
  const main = k.module();
  const state = k.b.addSum("State", origin ?? "task-state", []);
  const cell = k.plain(foreign ? k.module("other") : main, "state", ty?.(k) ?? k.t.sum(state));
  for (const name of names) {
    const fn = k.fn({ name, role: "task-start", params: k.self(main) });
    const resume = k.fn({ name: `${name}.resume`, role: "task-resume", params: k.self(main) });
    Object.assign(k.b.tasks.get(k.b.addTask({ name, unit: main, fn, result: k.t.unit })), { state, cell, resume });
  }
  const phase: MirPhase = "tasks-lowered";
  return k.finish(phase, { resumeTask: k.dispatchEntry("resume") } satisfies Partial<MirEntry>);
}

function taskCase(name: string, says: string, change: TaskChange): Case {
  return { rule: "task-state", name, says, build: (k) => lowered(k, ["a"], change) };
}

function exported(k: Kit, writable: boolean) {
  const main = k.module();
  const cell = k.cell(main, "m", k.t.i32, { kind: "memo", reaction: k.reaction(main, "memo", k.t.i32), equals: { kind: "never" } });
  k.b.addExport({ kind: "state", name: "m", cell, writable });
  return k.finish();
}

/** `Node { value: i32, next?: Node, all: Node[] }` with the named fields boxed. */
function list(k: Kit, boxed: readonly string[]) {
  const shape = k.t.reserveShape({ kind: "type", name: "Node", span: NO_SPAN, args: [] });
  const self = k.t.object(shape);
  k.t.defineShape(shape, [field("value", k.t.i32), optional("next", self), field("all", k.t.array(self))]);
  k.b.addStructOf(shape, "Node", new Set(boxed));
  return k.finish();
}

function addedSum(k: Kit): TyId {
  return k.t.sum(k.b.addSum("S", "closure-set", [{ name: "a", fields: [{ name: "by", ty: k.t.i32, boxed: false }] }]));
}

/** A union with the members `A { kind, x }` and `B { kind }`, and the struct of the first. */
function shapes(k: Kit): { readonly union: TyId; readonly member: TyId } {
  const members = [variant(k.t, "a", field("x", k.t.i32)), variant(k.t, "b")];
  const [member] = members.map(({ tag, shape }) => {
    literalEnum(k, String(tag));
    return k.b.addStructOf(shape, `Member_${tag}`);
  });
  const union = k.b.addUnion({ def: k.t.internUnion("kind", members), name: "U", variantNames: ["A", "B"] });
  return { union, member: member ?? union };
}

function withStatic(k: Kit, ty: TyId, value: StaticValue) {
  k.b.addStatic({ name: "table", ty, value });
  return k.finish();
}

function staticCase(name: string, says: string, ty: (k: Kit) => TyId, value: ConstTree): Case {
  return { rule: "static-type", name, says, build: (k) => withStatic(k, ty(k), { kind: "const", value }) };
}
