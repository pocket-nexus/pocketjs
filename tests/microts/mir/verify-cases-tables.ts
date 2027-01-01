// Cases of the rules about tables and types.

import { base, dep, op, rv, via } from "../../../microts/compiler/mir/builder.ts";
import type { MirEntry } from "../../../microts/compiler/mir/nodes.ts";
import {
  type CapId, type CellId, type FnId, idOf, type LabelId, type MirLocalId, type ModuleId, type ReactionId, type StaticId, type SumId, type UnitId,
} from "../../../microts/compiler/support/ids.ts";
import { NO_SPAN } from "../../../microts/compiler/support/span.ts";
import { def, field, optional, unitId, variant } from "../types/helpers.ts";
import { type Case, type Kit, must, SOLID } from "./verify-kit.ts";

const GONE = 99;

export const TABLE_CASES: readonly Case[] = [
  {
    rule: "table-id",
    name: "a cell with the id of another position",
    says: 'the cell "c" has the id 7 at the position 0',
    build: (k) => {
      const c = k.plain(k.module(), "c", k.t.i32);
      k.b.cells.set(c, { ...k.b.cells.get(c), id: idOf<CellId>(7) });
      return k.finish();
    },
  },
  {
    rule: "table-id",
    name: "a capability with the id of another position, in a program that uses it",
    says: 'the capability "host" has the id 99 at the position 0',
    build: (k) => {
      const host = k.b.addCap("host", { kind: "host" });
      k.b.caps.set(host, { ...k.b.caps.get(host), id: idOf<CapId>(GONE) });
      return k.body((f) => f.eval(rv.rt("host.log", [], k.t.unit)));
    },
  },
  {
    rule: "table-id",
    name: "a struct under the key of another shape",
    says: 'the struct "A"',
    build: (k) => {
      const a = k.t.internShape([field("x", k.t.i32)]);
      const b = k.t.internShape([field("y", k.t.i32)]);
      k.b.types.structs.set(b, { shape: a, name: "A", fields: [{ name: "x", ty: k.t.i32, boxed: false }] });
      return k.finish();
    },
  },
  ...danglingCases(),
  {
    rule: "unit-member",
    name: "a cell its unit does not list",
    says: 'the unit "main" lists its cell "c" 0 times',
    build: (k) => {
      const main = k.module();
      k.plain(main, "c", k.t.i32);
      k.b.units.get(main).cells.pop();
      return k.finish();
    },
  },
  {
    rule: "unit-member",
    name: "a reaction listed by another unit as well",
    says: 'the unit "b" lists "effect0", which belongs to another unit',
    build: (k) => {
      const effect = k.reaction(k.module("a"), "effect");
      k.b.units.get(k.module("b")).reactions.push(effect);
      return k.finish();
    },
  },
  {
    rule: "cap-owner",
    name: "two units that share a capability",
    says: 'the capability of the unit "b" stands for something else',
    build: (k) => {
      const a = k.module("a");
      const b = k.module("b");
      k.b.units.set(b, { ...k.b.units.get(b), cap: k.capOf(a) });
      return k.finish();
    },
  },
  {
    rule: "cap-owner",
    name: "a capability no extern module uses",
    says: 'no extern module uses the capability "store"',
    build: (k) => {
      k.b.addCap("store", { kind: "extern", module: idOf<ModuleId>(3) });
      return k.finish();
    },
  },
  {
    rule: "cap-owner",
    name: "two capabilities for the host",
    says: '"host2" is a second capability of the kind host',
    build: (k) => {
      k.b.addCap("host", { kind: "host" });
      k.b.addCap("host2", { kind: "host" });
      return k.finish();
    },
  },
  {
    rule: "derived-cell",
    name: "a memo reaction without a cell",
    says: 'no cell holds the value of the memo reaction "memo0"',
    build: (k) => {
      k.reaction(k.module(), "memo", k.t.i32);
      return k.finish();
    },
  },
  {
    rule: "derived-cell",
    name: "a memo cell computed by an effect",
    says: "a reaction of the role effect",
    build: (k) => {
      const main = k.module();
      const reaction = k.reaction(main, "effect");
      k.b.addCell({ name: "m", unit: main, ty: k.t.unit, kind: { kind: "memo", reaction, equals: { kind: "never" } } });
      return k.finish();
    },
  },
  {
    rule: "derived-cell",
    name: "two computed cells with one reaction",
    says: 'the reaction "memo0" computes both "a" and "b"',
    build: (k) => {
      const main = k.module();
      const reaction = k.reaction(main, "memo", k.t.i32);
      for (const name of ["a", "b"]) k.b.addCell({ name, unit: main, ty: k.t.i32, kind: { kind: "computed", reaction } });
      return k.finish();
    },
  },
  {
    rule: "derived-cell",
    name: "a memo body of another type",
    says: "have different types",
    build: (k) => {
      const main = k.module();
      const reaction = k.reaction(main, "memo", k.t.bool);
      k.b.addCell({ name: "m", unit: main, ty: k.t.i32, kind: { kind: "computed", reaction } });
      return k.finish();
    },
  },
  {
    rule: "derived-cell",
    name: "a memo cell in another unit than its reaction",
    says: "are in different units",
    build: (k) => {
      const reaction = k.reaction(k.module("a"), "memo", k.t.i32);
      k.b.addCell({ name: "m", unit: k.module("b"), ty: k.t.i32, kind: { kind: "computed", reaction } });
      return k.finish();
    },
  },
  {
    rule: "fn-body",
    name: "a function without a body",
    says: "a function of the role function has no body",
    build: (k) => {
      const f = k.fn({ name: "f" });
      const program = k.finish();
      program.fns.get(f).body = null;
      return program;
    },
  },
  {
    rule: "extern-fn",
    name: "an extern function of no module",
    says: "a function of the role extern is listed 0 times",
    build: (k) => {
      k.b.declareFn({ name: "load", role: "extern", ret: k.t.unit });
      return k.finish();
    },
  },
  {
    rule: "duplicate-name",
    name: "two sums with one name",
    says: 'two sums have the name "S"',
    build: (k) => {
      k.b.addSum("S", "closure-set", []);
      k.b.addSum("S", "cell-set", []);
      return k.finish();
    },
  },
  {
    rule: "duplicate-name",
    name: "two variants of an enum with one name",
    says: 'two variants of the enum "Mode" have the name "A"',
    build: (k) => {
      k.b.addEnum({ def: k.t.internEnum(["a", "A"]), name: "Mode", variantNames: ["A", "A"] });
      return k.finish();
    },
  },
  {
    rule: "duplicate-name",
    name: "two exports with one name",
    says: 'two exports have the name "x"',
    build: (k) => {
      const fn = k.fn({ name: "f" });
      for (let i = 0; i < 2; i++) k.b.addExport({ kind: "fn", name: "x", fn });
      return k.finish();
    },
  },
];

/** One program per kind of reference. */
function danglingCases(): Case[] {
  const make = (name: string, says: string, build: Case["build"]): Case => ({ rule: "dangling-id", name: `a dangling ${name}`, says, build });
  return [
    make("function of a call", "the function 99", (k) => k.body((f) => f.eval(rv.call(idOf<FnId>(GONE))))),
    make("function of an until", "the function 99", (k) =>
      k.body((f) => f.eval(rv.await({ kind: "any", members: [{ kind: "until", fn: idOf<FnId>(GONE), args: [] }] })), { async: true }),
    ),
    make("entry function", "the entry table refers to the function 99", (k) => k.finish("built", { runHandler: idOf<FnId>(GONE) } satisfies Partial<MirEntry>)),
    make("local of a place", "the local 99", (k) =>
      k.body((f) => f.eval(rv.use(op.read({ base: { kind: "local", local: idOf<MirLocalId>(GONE) }, proj: [], ty: k.t.i32 })))),
    ),
    make("local of a let", "the local 99", (k) => k.body((f) => f.push({ kind: "let", local: idOf<MirLocalId>(GONE), value: null, span: f.span }))),
    make("label", "the label 99", (k) => k.body((f) => f.break_(idOf<LabelId>(GONE)))),
    make("cell of a place", "the cell 99", (k) =>
      k.body((f) => f.eval(rv.use(op.read({ base: base.cell(idOf<CellId>(GONE), f.unit(), "raw"), proj: [], ty: k.t.i32 })))),
    ),
    make("static of a place", "the static 99", (k) =>
      k.body((f) => f.eval(rv.use(op.read({ base: { kind: "static", static: idOf<StaticId>(GONE) }, proj: [], ty: k.t.i32 })))),
    ),
    make("reaction of a runtime operation", "the reaction 99", (k) =>
      k.body((f) => f.eval(rv.rt("val.default", [], k.t.i32, { statics: [{ kind: "reaction", reaction: idOf<ReactionId>(GONE) }] }))),
    ),
    make("capability of a function", "the capability 99", (k) => {
      k.uses(k.fn({ name: "f" }), [idOf<CapId>(GONE), "shared"]);
      return k.finish();
    }),
    make("unit of a capability", "the unit 99", (k) => {
      k.b.addCap("ghost", { kind: "unit", unit: idOf<UnitId>(GONE) });
      return k.finish();
    }),
    make("cell of a dependency", "the cell 99", (k) => {
      k.b.reactions.get(k.reaction(k.module(), "effect")).mayWrite.push(dep.key(idOf<CellId>(GONE), via.self));
      return k.finish();
    }),
    make("lexical unit", "the unit 99", (k) => {
      const row = k.unit("row", "row", k.module());
      k.b.units.set(row, { ...k.b.units.get(row), lexical: unitId(GONE) });
      return k.finish();
    }),
    make("link of a unit", "the cell 99", (k) => {
      k.b.units.get(k.module()).link = idOf<CellId>(GONE);
      return k.finish();
    }),
    make("refresh function", "the function 99", (k) => {
      k.b.reactions.get(k.reaction(k.module(), "effect")).refresh = idOf<FnId>(GONE);
      return k.finish();
    }),
    make("reaction of a cell", "the reaction 99", (k) => {
      k.cell(k.module(), "state", k.t.u32, { kind: "reactionState", reaction: idOf<ReactionId>(GONE) });
      return k.finish();
    }),
    make("parameter a result points into", "the local 99", (k) => {
      k.b.fns.get(k.fn({ name: "f" })).retRef = { kind: "param", local: idOf<MirLocalId>(GONE) };
      return k.finish("owned");
    }),
    make("capability a result points into", "the capability 99", (k) => {
      k.b.fns.get(k.fn({ name: "f" })).retRef = { kind: "cap", cap: idOf<CapId>(GONE) };
      return k.finish("owned");
    }),
    make("local of a bind", "the local 99", (k) =>
      k.body(
        (f, p) => f.push({ kind: "unwrap", place: f.local(must(p)), pattern: { kind: "some" }, binds: [{ field: null, local: idOf<MirLocalId>(GONE) }], trap: "assert-present", span: f.span }),
        { params: [k.t.option(k.t.i32)], phase: "owned" },
      ),
    ),
    make("unit of a storage type", "the unit 99 does not exist", (k) => k.body(() => {}, { params: [{ ty: k.t.unitdata(unitId(GONE)), binding: "ref" }] })),
    make("sum inside a type", "the sum 99 does not exist", (k) => {
      k.plain(k.module(), "c", k.t.array(k.t.sum(idOf<SumId>(GONE))));
      return k.finish();
    }),
    make("unit inside a type", "the unit 99 does not exist", (k) => k.body(() => {}, { params: [k.t.option(k.t.unitref(unitId(GONE)))] })),
  ];
}

export const TYPE_CASES: readonly Case[] = [
  {
    rule: "type-kind",
    name: "a function type in a parameter",
    says: '"fn" is not a type of MIR',
    build: (k) => k.body(() => {}, { params: [k.t.array(k.t.fn([], k.t.unit))] }),
  },
  {
    rule: "type-kind",
    name: "a type parameter in a struct",
    says: 'the field "Box.value"',
    build: (k) => {
      k.b.addStructOf(k.t.internShape([field("value", k.t.param(def(1)))]), "Box");
      return k.finish();
    },
  },
  {
    rule: "type-kind",
    name: "a cell type in a sum",
    says: '"cell" is not a type of MIR',
    build: (k) => {
      k.b.addSum("S", "cell-set", [{ name: "a", fields: [{ name: "of", ty: k.t.cell(k.t.i32, "read", "vue-ref"), boxed: false }] }]);
      return k.finish();
    },
  },
  {
    rule: "type-kind",
    name: "the error type as a type argument",
    says: '"error" is not a type of MIR',
    build: (k) => k.body((f) => f.eval(rv.rt("val.default", [], k.t.i32, { tyArgs: [k.t.error] }))),
  },
  {
    rule: "type-layout",
    name: "an object type without a struct",
    says: "has no layout",
    build: (k) => k.body(() => {}, { params: [k.t.object(k.t.internShape([field("x", k.t.i32)]))] }),
  },
  {
    rule: "type-layout",
    name: "a struct that lacks a field",
    says: 'the struct "P" does not have the fields of its shape',
    build: (k) => {
      const shape = k.t.internShape([field("x", k.t.i32), field("y", k.t.i32)]);
      k.b.addStruct({ shape, name: "P", fields: [{ name: "x", ty: k.t.i32, boxed: false }] });
      return k.finish();
    },
  },
  {
    rule: "type-layout",
    name: "a struct with a field of another type",
    says: 'the field "P.x" has the type str, the shape i32?',
    build: (k) => {
      const shape = k.t.internShape([optional("x", k.t.i32)]);
      k.b.addStruct({ shape, name: "P", fields: [{ name: "x", ty: k.t.str, boxed: false }] });
      return k.finish();
    },
  },
  {
    rule: "type-layout",
    name: "a shape that has a function where the struct has a sum",
    says: 'the field "P.run" has the type Run, the shape',
    build: (k) => {
      const run = k.t.sum(k.b.addSum("Run", "closure-set", []));
      k.b.addStruct({ shape: k.t.internShape([field("run", k.t.fn([], k.t.unit))]), name: "P", fields: [{ name: "run", ty: run, boxed: false }] });
      return k.finish();
    },
  },
  {
    rule: "type-layout",
    name: "the struct of a recursive shape without fields",
    says: 'the shape of the struct "Node" is not defined',
    build: (k) => {
      const shape = k.t.reserveShape({ name: "Node", span: NO_SPAN, args: [] });
      k.b.addStruct({ shape, name: "Node", fields: [] });
      return k.finish();
    },
  },
  {
    rule: "type-layout",
    name: "a union member without a struct",
    says: 'the member "b" of the union "U" has no struct',
    build: (k) => {
      const [a, b] = [variant(k.t, "a"), variant(k.t, "b")];
      literalEnum(k, "a");
      k.b.addStructOf(a.shape, "A");
      k.b.addUnion({ def: k.t.internUnion("kind", [a, b]), name: "U", variantNames: ["A", "B"] });
      return k.finish();
    },
  },
  {
    rule: "view-value",
    name: "a view in a local",
    says: "the local _0 has the type view",
    build: (k) => k.body((f) => void f.let(k.t.view, null, "content")),
  },
];

/** The layout of the one-variant enum of a discriminant field. */
export function literalEnum(k: Kit, tag: string): void {
  k.b.addEnum({ def: k.t.internEnum([tag]), name: `Tag_${tag}`, variantNames: [tag] });
}

/** A program that uses every table in a valid way, for tests that change one entry. */
export function tablesProgram(k: Kit) {
  const main = k.module();
  const view = k.component("view");
  const region = k.reaction(main, "region");
  k.b.addChild(main, { unit: view, via: "child", controller: region });
  const memo = k.reaction(main, "memo", k.t.i32);
  const same = k.fn({ name: "same", params: [{ name: "a", ty: k.t.i32 }, { name: "b", ty: k.t.i32 }], ret: k.t.bool }, (f) => f.ret(f.bool(false)));
  k.b.addCell({ name: "memo", unit: main, ty: k.t.i32, kind: { kind: "memo", reaction: memo, equals: { kind: "fn", fn: same } } });
  const load = k.fn({ name: "load", role: "task-start", async: true });
  k.b.addTask({ name: "load", unit: main, fn: load, result: k.t.unit });
  k.b.addHandler({ name: "press", unit: view, fn: k.fn({ name: "press", role: "handler", params: k.self(view) }), source: "press", event: "press" });
  const store = k.b.addExtern(idOf<ModuleId>(1), "store");
  k.uses(k.b.declareExternFn(store, { name: "store.load", ret: k.t.unit }), [store.cap, "exclusive"]);
  const tags = ["circle", "square"].map((tag) => {
    literalEnum(k, tag);
    const member = variant(k.t, tag, field("size", k.t.i32));
    k.b.addStructOf(member.shape, tag);
    return member;
  });
  k.b.addUnion({ def: k.t.internUnion("kind", tags), name: "Shape", variantNames: ["Circle", "Square"] });
  k.b.addNewtype({ def: k.t.internNewtype("Px", k.t.f32, "px"), name: "Px" });
  k.b.addReaction({ name: "log", unit: main, role: "effect", body: k.fn({ name: "log", role: "reaction", params: k.self(main) }), info: SOLID });
  return k.finish("built", { unmount: k.entry("unmount") });
}
