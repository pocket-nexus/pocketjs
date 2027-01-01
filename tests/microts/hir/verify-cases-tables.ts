// Verifier cases for the tables of a program and for declared types.

import { type DefId, idOf, type LocalId, type ModuleId, type SumId, type TyId } from "../../../microts/compiler/support/ids.ts";
import { field, object } from "../types/helpers.ts";
import { type FnKit, type FnSpec, Kit, type Sample, SPAN } from "./kit.ts";
import { defNamed, exprCase, inFn, moduleNamed, outside, patch, patchFn, patchLocal, patchModule, type RuleCase } from "./verify-kit.ts";

const def = (n: number): DefId => idOf<DefId>(n);
const local = (n: number): LocalId => idOf<LocalId>(n);
const module = (n: number): ModuleId => idOf<ModuleId>(n);

/** `helper(x)`, `outer()` with the lambda `inner`, and a thunk. */
function functions(): Sample {
  return inFn((f, k, m) => {
    const helper = m.fn("helper", { params: [["x", k.t.i32]], ret: k.t.i32 }, (g, x) => g.return(k.local(x)));
    f.const("value", k.call(k.fnRef(helper), k.i32(1)));
    f.const("lazy", f.lambda("lazy", { role: "thunk", ret: k.t.i32 }, (g) => g.return(k.i32(2))));
    f.const("inner", f.lambda("inner", {}, (g) => g.return()));
  });
}

/** Modules `a` and `b`; `imports` gives the modules each of them imports. */
function twoModules(imports: { readonly a?: readonly number[]; readonly b?: readonly number[] }): Sample {
  const k = new Kit("solid");
  const a = k.module("a");
  const b = k.module("b");
  a.finish(undefined, (imports.a ?? []).map(module));
  b.finish(undefined, (imports.b ?? []).map(module));
  return k.sample("two-modules", { kind: "headless", module: b.id });
}

/** The identity function over its own type parameter. */
function generic(): Sample {
  const k = new Kit("solid");
  const { t, b } = k;
  const m = k.module("m");
  const id = m.item("identity", false, b.declareFn({ name: "identity", module: m.id, span: SPAN, role: "function", parent: null, async: false, exported: false }));
  const T = b.typeParam({ name: "T", span: SPAN, owner: id, constraint: null });
  b.setSignature(id, { typeParams: [T], params: [t.param(T)], ret: t.param(T) });
  k.define(id, m.id, [["x", t.param(T)]], null, (f, x) => f.return(k.local(x)));
  m.finish();
  return k.sample("generic", { kind: "headless", module: m.id });
}

function component(spec: (k: Kit) => FnSpec = (k) => ({ params: [["props", object(k.t, [])]], ret: k.t.view })): Sample {
  const k = new Kit("vue");
  const m = k.module("App");
  const vue = { props: [], emits: [], models: [], slots: [], expose: [] };
  const app = m.fn("App", { role: "sfc-setup", vue, ...spec(k) }, () => {});
  m.finish();
  return k.sample("component", { kind: "app", module: m.id, component: app });
}

function externModule(): Sample {
  const k = new Kit("solid");
  const host = k.b.declareModule({ file: SPAN.file, name: "host", kind: "extern" });
  const now = k.b.externFn({ name: "now", module: host, span: SPAN, params: [], ret: k.t.f64, async: false });
  k.b.finishModule(host, { items: [now], init: null, exports: new Map([["now", now]]), imports: [] });
  const m = k.module("m");
  m.finish(undefined, [host]);
  return k.sample("extern", { kind: "headless", module: m.id });
}

function externInSource(): Sample {
  const k = new Kit("solid");
  const m = k.module("m");
  m.item("now", false, k.b.externFn({ name: "now", module: m.id, span: SPAN, params: [], ret: k.t.f64, async: false }));
  m.finish();
  return k.sample("extern-in-source", { kind: "headless", module: m.id });
}

const nothing = (): Sample => inFn(() => {});

export const tableCases: readonly RuleCase[] = [
  { rule: "table-ids", when: "a definition has the id of another", valid: functions, broken: () => patchFn(functions(), "helper", () => ({ id: def(0) })) },
  { rule: "table-ids", when: "a local has the id of another", valid: functions, broken: () => patchLocal(functions(), "value", () => ({ id: local(0) })) },
  { rule: "table-ids", when: "a module has the id of another", valid: () => twoModules({}), broken: () => patchModule(twoModules({}), "b", () => ({ id: module(0) })) },

  { rule: "dangling-id", when: "a parameter is not in the local table", valid: functions, broken: () => patchFn(functions(), "helper", () => ({ params: [{ local: local(99), span: SPAN }] })) },
  { rule: "dangling-id", when: "an item is not in the definition table", valid: functions, broken: () => patchModule(functions(), "m", () => ({ items: [def(99)] })) },
  { rule: "dangling-id", when: "an import is not in the module table", valid: () => twoModules({}), broken: () => twoModules({ b: [9] }) },
  { rule: "dangling-id", when: "the entry module does not exist", valid: nothing, broken: () => patch(nothing(), ({ modules }) => ({ entry: { kind: "headless", module: outside(modules, module) } })) },
  exprCase("dangling-id", "an expression names a missing local", (k, f) => k.local(f.const("x", k.i32(1))), (k) => k.b.expr("local", { local: local(99) }, k.t.i32, SPAN)),
  exprCase("dangling-id", "an expression names a missing function", (k) => k.i32(1), (k) => k.b.expr("fnRef", { def: def(99), typeArgs: [] }, k.t.fn([], k.t.unit), SPAN)),

  { rule: "expr-id", when: "fewer ids were issued than are used", valid: functions, broken: () => patch(functions(), (p) => ({ exprCount: p.exprCount - 1 })) },
  {
    rule: "expr-id",
    when: "one node is used twice",
    valid: () => inFn((_, k) => k.bin("add", k.i32(1), k.i32(1))),
    broken: () =>
      inFn((_, k) => {
        const one = k.i32(1);
        return k.bin("add", one, one);
      }),
  },

  { rule: "module-init", when: "a source module has no init function", valid: nothing, broken: () => patchModule(nothing(), "m", () => ({ init: null })) },
  { rule: "module-init", when: "the init function has another role", valid: nothing, broken: () => patchFn(nothing(), "init", () => ({ role: "function" })) },
  {
    rule: "module-init",
    when: "two modules share an init function",
    valid: () => twoModules({}),
    broken: () => {
      const sample = twoModules({});
      const { init } = moduleNamed(sample.program, "a");
      return patchModule(sample, "b", () => ({ init }));
    },
  },
  { rule: "module-init", when: "the init function has a result", valid: nothing, broken: () => patchFn(nothing(), "init", (_, { types }) => ({ ret: types.i32 })) },

  { rule: "module-items", when: "an item belongs to another module", valid: () => twoModules({}), broken: () => patchModule(twoModules({}), "b", () => ({ items: [def(0)] })) },
  { rule: "module-items", when: "an extern definition is in a source module", valid: externModule, broken: externInSource },

  { rule: "module-order", when: "an import comes later", valid: () => twoModules({ b: [0] }), broken: () => twoModules({ a: [1] }) },

  { rule: "entry", when: "the entry module is not the last", valid: () => twoModules({}), broken: () => patch(twoModules({}), () => ({ entry: { kind: "headless", module: module(0) } })) },
  {
    rule: "entry",
    when: "the root component is an init function",
    valid: component,
    broken: () => patch(component(), (p) => ({ entry: { kind: "app", module: module(0), component: defNamed(p, "init").id } })),
  },

  { rule: "sfc-setup", when: "a setup function has no macro declarations", valid: component, broken: () => patchFn(component(), "App", () => ({ vue: null })) },
  { rule: "sfc-setup", when: "a setup function takes no props", valid: component, broken: () => component((k) => ({ ret: k.t.view })) },
  { rule: "sfc-setup", when: "a setup function returns a number", valid: component, broken: () => component((k) => ({ params: [["props", object(k.t, [])]], ret: k.t.i32 })) },

  { rule: "type-param-owner", when: "the owner does not list the parameter", valid: generic, broken: () => patchFn(generic(), "identity", () => ({ typeParams: [] })) },

  { rule: "fn-parent", when: "a lambda is at module level", valid: functions, broken: () => patchFn(functions(), "inner", () => ({ parent: null })) },
  { rule: "fn-parent", when: "a function encloses itself", valid: functions, broken: () => patchFn(functions(), "inner", ({ id }) => ({ parent: id })) },
  { rule: "fn-parent", when: "a module-level function has a parent", valid: functions, broken: () => patchFn(functions(), "helper", () => ({ parent: def(0) })) },

  { rule: "fn-params", when: "a parameter has the origin of a variable", valid: functions, broken: () => patchLocal(functions(), "x", () => ({ origin: "let" })) },

  { rule: "thunk-form", when: "a thunk has no value", valid: functions, broken: thunk({}, () => {}) },
  { rule: "thunk-form", when: "a thunk returns without a value", valid: functions, broken: thunk({}, (f) => f.return()) },
  { rule: "thunk-form", when: "a thunk takes a parameter", valid: functions, broken: thunk({ params: [["x", "unit"]] }, (f, k) => f.return(k.b.unitLit(SPAN))) },
  { rule: "thunk-form", when: "a thunk is async", valid: functions, broken: thunk({ async: true }, (f, k) => f.return(k.b.unitLit(SPAN))) },
  {
    rule: "thunk-form",
    when: "a thunk has a statement before the return",
    valid: functions,
    broken: thunk({}, (f, k) => {
      f.const("x", k.i32(1));
      f.return(k.b.unitLit(SPAN));
    }),
  },

  { rule: "local-table", when: "the owner of a local is a module-level binding", valid: nothing, broken: () => ownedByGlobal() },

  { rule: "type-mir-only", when: "a local has a sum type", valid: functions, broken: () => inFn((f, k) => void f.add(k.b.let(f.local("x", k.t.array(k.t.sum(idOf<SumId>(0))), "let"), null, SPAN))) },
  { rule: "type-mir-only", when: "a result refers to an instance of a unit", valid: nothing, broken: () => patchFn(nothing(), "subject", (_, { types }) => ({ ret: types.option(types.instance()) })) },
  {
    rule: "type-mir-only",
    when: "a type argument of an intrinsic has a sum type",
    valid: () => inFn((_, k) => k.b.expr("intrinsic", { op: "host.now", typeArgs: [k.t.i32], args: [] }, k.t.f64, SPAN)),
    broken: () => inFn((_, k) => k.b.expr("intrinsic", { op: "host.now", typeArgs: [k.t.sum(idOf<SumId>(0))], args: [] }, k.t.f64, SPAN)),
  },
  { rule: "type-mir-only", when: "a prop of a slot has a sum type", valid: () => slot((k) => k.t.i32), broken: () => slot((k) => k.t.sum(idOf<SumId>(0))) },
  { rule: "type-error", when: "a result has the error type", valid: nothing, broken: () => patchFn(nothing(), "subject", (_, { types }) => ({ ret: types.array(types.error) })) },
  {
    rule: "type-undefined",
    when: "a local has a reserved shape without fields",
    valid: nothing,
    broken: () =>
      inFn((f, k) => {
        const open = k.t.object(k.t.reserveShape({ name: "Open", span: SPAN, args: [] }));
        f.add(k.b.let(f.local("x", open, "let"), null, SPAN));
      }),
  },
  { rule: "type-param-scope", when: "another function uses the type parameter", valid: generic, broken: () => foreignTypeParam() },
];

/** A thunk without a result, whose definition is given field by field. A parameter of the type "unit" stands for any. */
function thunk(spec: { readonly params?: readonly (readonly [name: string, ty: "unit"])[]; readonly async?: boolean }, body: (f: FnKit, k: Kit) => void): () => Sample {
  return () =>
    inFn((f, k) => {
      const params = (spec.params ?? []).map(([name]) => [name, k.t.unit] as const);
      f.const("lazy", f.lambda("lazy", { role: "thunk", params, async: spec.async ?? false }, (g) => body(g, k)));
    });
}

/** A component with a slot whose props have one property of the given type. */
function slot(ty: (k: Kit) => TyId): Sample {
  return component((k) => {
    const props = k.t.internShape([field("value", ty(k))]);
    return { params: [["props", object(k.t, [])]], ret: k.t.view, vue: { props: [], emits: [], models: [], slots: [{ name: "row", props, span: SPAN }], expose: [] } };
  });
}

function ownedByGlobal(): Sample {
  const k = new Kit("solid");
  const m = k.module("m");
  const g = m.global("g", k.t.i32);
  k.b.local({ name: "x", ty: k.t.i32, mutable: false, owner: g, origin: "let", span: SPAN });
  m.finish((f) => f.add(k.b.globalInit(g, k.i32(0), SPAN)));
  return k.sample("owned-by-global", { kind: "headless", module: m.id });
}

function foreignTypeParam(): Sample {
  const k = new Kit("solid");
  const { t, b } = k;
  const m = k.module("m");
  const signature = { typeParams: [], params: [], ret: t.unit };
  const owner = b.declareFn({ name: "owner", module: m.id, span: SPAN, role: "function", parent: null, async: false, exported: false });
  const T = b.typeParam({ name: "T", span: SPAN, owner, constraint: null });
  b.setSignature(owner, { ...signature, typeParams: [T] });
  k.define(owner, m.id, [], null, () => {});
  m.fn("other", { ret: t.param(T) }, () => {});
  m.finish();
  return k.sample("foreign-type-param", { kind: "headless", module: m.id });
}
