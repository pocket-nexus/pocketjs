// Verifier cases for modules and their exports, the roles of functions, the signature of
// the root component and what the macros of a component declare.

import type { HirExpr, HirFnRole } from "../../../microts/compiler/hir/nodes.ts";
import type { VueSfcInfo } from "../../../microts/compiler/hir/ops-vue.ts";
import type { DefId, TyId } from "../../../microts/compiler/support/ids.ts";
import { field, object, optional } from "../types/helpers.ts";
import { type FnKit, type FnSpec, Kit, type Sample, SPAN } from "./kit.ts";
import { defNamed, inFn, patchFn, patchModule, type RuleCase } from "./verify-kit.ts";

const nothing = (): void => {};

/** The module `m` with the exported function `helper`, its binding `n` and the function `local` with a lambda. */
function exporting(): Sample {
  const k = new Kit("solid");
  const m = k.module("m");
  const n = m.global("n", k.t.i32, { exported: true });
  m.fn("helper", { exported: true }, nothing);
  m.fn("local", {}, (f) => f.do(f.lambda("inner", {}, nothing)));
  m.finish((f) => f.add(k.b.globalInit(n, k.i32(0), SPAN)));
  return k.sample("exporting", { kind: "headless", module: m.id });
}

/** The module `m` with the same exports under other names. */
const exportsOf = (names: readonly string[]) => (): Sample => {
  const sample = exporting();
  return patchModule(sample, "m", () => ({ exports: new Map(names.map((name) => [name, defNamed(sample.program, name).id])) }));
};

/** `c` refers to `helper` of `a`. `b` imports `a`, and `c` imports the modules `imports`. */
const importing = (imports: readonly ("a" | "b")[]) => (): Sample => {
  const k = new Kit("solid");
  const a = k.module("a");
  const helper = a.fn("helper", { exported: true }, nothing);
  a.finish();
  const b = k.module("b");
  b.finish(undefined, [a.id]);
  const c = k.module("c");
  c.finish((f) => f.do(k.fnRef(helper)), imports.map((name) => (name === "a" ? a.id : b.id)));
  return k.sample("importing", { kind: "headless", module: c.id });
};

/** A module-level function of a role. */
const withRole = (role: HirFnRole, spec: (k: Kit, self: TyId) => FnSpec) => (): Sample =>
  inFn((_, k, m) => {
    const self = object(k.t, [field("x", k.t.i32)], "Counter");
    const { ret = k.t.unit } = spec(k, self);
    m.fn("member", { role, ...spec(k, self) }, (f) => f.return(ret === self ? k.object(self, { x: k.i32(1) }) : k.i32(1)));
  });

/** A Solid application whose root component is the function `App`. */
const solidApp = (spec: (k: Kit) => FnSpec, generic = false) => (): Sample => {
  const k = new Kit("solid");
  const m = k.module("App");
  const { params = [], ret = k.t.view } = spec(k);
  const body = (f: FnKit): void => f.return(ret === k.t.view ? k.solidText("a") : k.i32(1));
  const component = generic ? m.item("App", false, k.generic(m.id, null, "App", () => ({ params, ret }), body)) : m.fn("App", { ret, ...spec(k) }, body);
  m.finish();
  return k.sample("solid-app", { kind: "app", module: m.id, component });
};

const tableRules: readonly RuleCase[] = [
  { rule: "module-exports", when: "an exported definition is not marked", valid: exporting, broken: () => patchFn(exporting(), "helper", () => ({ exported: false })) },
  { rule: "module-exports", when: "a definition marked as exported is no export", valid: exporting, broken: exportsOf(["n"]) },
  { rule: "module-exports", when: "a nested function is an export", valid: exportsOf(["n", "helper"]), broken: exportsOf(["n", "helper", "inner"]) },
  { rule: "module-items", when: "a definition is missing in the items", valid: exporting, broken: () => patchModule(exporting(), "m", ({ items }) => ({ items: items.slice(0, -1) })) },
  { rule: "module-items", when: "a definition is listed twice", valid: exporting, broken: () => patchModule(exporting(), "m", ({ items }) => ({ items: [...items, ...items.slice(0, 1)] })) },
  {
    rule: "module-items",
    when: "a nested function is an item",
    valid: exporting,
    broken: () => {
      const sample = exporting();
      return patchModule(sample, "m", ({ items }) => ({ items: [...items, defNamed(sample.program, "inner").id] }));
    },
  },
  { rule: "module-order", when: "a module is imported twice", valid: importing(["b", "a"]), broken: importing(["a", "a"]) },
  { rule: "module-imports", when: "a function of a module that is not imported is named", valid: importing(["b"]), broken: importing([]) },
  { rule: "module-init", when: "the init function is async", valid: exporting, broken: () => patchFn(exporting(), "init", () => ({ async: true })) },

  { rule: "fn-role", when: "a method has no receiver", valid: withRole("method", (k, self) => ({ params: [["self", self]], ret: k.t.i32 })), broken: withRole("method", (k) => ({ ret: k.t.i32 })) },
  { rule: "fn-role", when: "the receiver of a method is a number", valid: withRole("method", (k, self) => ({ params: [["self", self], ["by", k.t.i32]], ret: k.t.i32 })), broken: withRole("method", (k) => ({ params: [["self", k.t.i32]], ret: k.t.i32 })) },
  { rule: "fn-role", when: "a constructor returns a number", valid: withRole("constructor", (_, self) => ({ ret: self })), broken: withRole("constructor", (k) => ({ ret: k.t.i32 })) },
  { rule: "fn-role", when: "a constructor is async", valid: withRole("constructor", (_, self) => ({ ret: self })), broken: withRole("constructor", (_, self) => ({ ret: self, async: true })) },

  { rule: "entry", when: "the root component returns a number", valid: solidApp(() => ({})), broken: solidApp((k) => ({ ret: k.t.i32 })) },
  { rule: "entry", when: "the root component takes two values", valid: solidApp((k) => ({ params: [["props", object(k.t, [])]] })), broken: solidApp((k) => ({ params: [["a", k.t.i32], ["b", k.t.i32]] })) },
  { rule: "entry", when: "the root component has a type parameter", valid: solidApp(() => ({})), broken: solidApp(() => ({}), true) },
  { rule: "entry", when: "the root component is async", valid: solidApp(() => ({})), broken: solidApp(() => ({ async: true })) },
];

// Macros

const NOTHING: VueSfcInfo = { props: [], emits: [], models: [], slots: [], expose: [] };
const prop = (name: string, ty: TyId): VueSfcInfo["props"][number] => ({ name, ty, required: true, absent: "none", default: null, span: SPAN });
const emit = (event: string): VueSfcInfo["emits"][number] => ({ event, params: [], span: SPAN });
const model = (name: string, ty: TyId): VueSfcInfo["models"][number] => ({ name, ty, required: false, default: null, span: SPAN });
const slot = (name: string): VueSfcInfo["slots"][number] => ({ name, props: null, span: SPAN });
const expose = (name: string, value: HirExpr): VueSfcInfo["expose"][number] => ({ name, value, span: SPAN });

/** A component with the given macros and the props object `{ a?: i32 }`, or another one. */
const setup = (macros: (k: Kit) => Partial<VueSfcInfo>, props = (k: Kit): TyId => object(k.t, [optional("a", k.t.i32)]), spec: FnSpec = {}) => (): Sample => {
  const k = new Kit("vue");
  const m = k.module("App");
  const vue = { ...NOTHING, props: [{ ...prop("a", k.t.i32), required: false }], ...macros(k) };
  const component: DefId = m.fn("App", { role: "sfc-setup", vue, params: [["props", props(k)]], ret: k.t.view, ...spec }, (f) => f.return(k.b.expr("vue.text", { parts: [] }, k.t.view, SPAN)));
  m.finish();
  return k.sample("setup", { kind: "app", module: m.id, component });
};
const plain = setup(() => ({}));
const noProps = (k: Kit): TyId => object(k.t, []);

const macroCases: readonly RuleCase[] = [
  { rule: "sfc-setup", when: "a setup function is async", valid: plain, broken: setup(() => ({}), undefined, { async: true }) },
  { rule: "sfc-names", when: "a model has the name of a prop", valid: setup((k) => ({ models: [model("b", k.t.i32)] })), broken: setup((k) => ({ models: [model("a", k.t.i32)] })) },
  { rule: "sfc-names", when: "an event is that of a model", valid: setup((k) => ({ emits: [emit("change")], models: [model("b", k.t.i32)] })), broken: setup((k) => ({ emits: [emit("update:b")], models: [model("b", k.t.i32)] })) },
  { rule: "sfc-names", when: "two slots have one name", valid: setup(() => ({ slots: [slot("a"), slot("b")] })), broken: setup(() => ({ slots: [slot("a"), slot("a")] })) },
  { rule: "sfc-names", when: "two exposed values have one name", valid: setup((k) => ({ expose: [expose("a", k.i32(1)), expose("b", k.i32(1))] })), broken: setup((k) => ({ expose: [expose("a", k.i32(1)), expose("a", k.i32(1))] })) },
  { rule: "sfc-props", when: "the props object lacks a prop", valid: plain, broken: setup(() => ({}), noProps) },
  { rule: "sfc-props", when: "the props object has a model", valid: setup((k) => ({ models: [model("b", k.t.i32)] })), broken: setup((k) => ({ models: [model("b", k.t.i32)] }), (k) => object(k.t, [optional("a", k.t.i32), optional("b", k.t.i32)])) },
  { rule: "sfc-props", when: "a property has another type than the prop", valid: plain, broken: setup(() => ({}), (k) => object(k.t, [optional("a", k.t.str)])) },
  { rule: "sfc-props", when: "a property of a prop that can be absent cannot", valid: setup(() => ({}), (k) => object(k.t, [field("a", k.t.option(k.t.i32))])), broken: setup(() => ({}), (k) => object(k.t, [field("a", k.t.i32)])) },
  {
    rule: "sfc-absent",
    when: "a required prop is absent as false",
    valid: setup((k) => ({ props: [prop("a", k.t.bool)] }), (k) => object(k.t, [field("a", k.t.bool)])),
    broken: setup((k) => ({ props: [{ ...prop("a", k.t.bool), absent: "false" }] }), (k) => object(k.t, [field("a", k.t.bool)])),
  },
  {
    rule: "sfc-absent",
    when: "an optional bool is absent as no value",
    valid: setup((k) => ({ props: [{ ...prop("a", k.t.bool), required: false, absent: "false" }] }), (k) => object(k.t, [field("a", k.t.bool)])),
    broken: setup((k) => ({ props: [{ ...prop("a", k.t.bool), required: false }] }), (k) => object(k.t, [optional("a", k.t.bool)])),
  },
];

/** A `vue.text` whose interpolations are two thunks of the function, or one of them twice. */
const interpolated = (twice: boolean) => (): Sample =>
  inFn(
    (f, k) => {
      const thunk = (): HirExpr => f.thunk("text", () => k.i32(1));
      const first = thunk();
      const second = twice && first.kind === "lambda" ? k.b.expr("lambda", { def: first.def, typeArgs: [] }, first.ty, SPAN) : thunk();
      return k.b.expr("vue.text", { parts: [first, second].map((value) => ({ kind: "expr", value }) as const) }, k.t.view, SPAN);
    },
    undefined,
    "vue",
  );

/** A `vue.text` in the function `inner`, whose thunk belongs to `inner` or to the function around it. */
const inner = (own: boolean) => (): Sample =>
  inFn(
    (f, k) =>
      f.lambda("inner", {}, (g) => {
        const value = (own ? g : f).thunk("text", () => k.i32(1));
        g.do(k.b.expr("vue.text", { parts: [{ kind: "expr", value }] }, k.t.view, SPAN));
      }),
    undefined,
    "vue",
  );

const thunkCases: readonly RuleCase[] = [
  { rule: "thunk-node", when: "two positions hold one thunk", valid: interpolated(false), broken: interpolated(true) },
  { rule: "thunk-node", when: "a position holds a thunk of the function around", valid: inner(true), broken: inner(false) },
];

export const moduleCases: readonly RuleCase[] = [...tableRules, ...macroCases, ...thunkCases];
