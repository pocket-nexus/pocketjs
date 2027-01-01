// Verifier cases for the reactive operations and the template forms of Vue. Components
// and slots are in `verify-cases-vue-components.ts`.

import type { HirExprFields } from "../../../microts/compiler/hir/builder.ts";
import type { HirExpr } from "../../../microts/compiler/hir/nodes.ts";
import type { VueIfBranch } from "../../../microts/compiler/hir/ops-vue.ts";
import type { HirRule } from "../../../microts/compiler/hir/verify.ts";
import type { TyId } from "../../../microts/compiler/support/ids.ts";
import type { CellAccess, CellFlavor } from "../../../microts/compiler/types/ty.ts";
import { field, object } from "../types/helpers.ts";
import { type FnKit, Kit, type Sample, SPAN } from "./kit.ts";
import { exprCase, inFn, type RuleCase } from "./verify-kit.ts";

type Build = (k: Kit, f: FnKit) => HirExpr;
const vueCase = (rule: HirRule, when: string, valid: Build, broken: Build): RuleCase => exprCase(rule, when, valid, broken, "vue");

const bool = (k: Kit): HirExpr => k.b.bool(true, SPAN);
const ref = (k: Kit, init: HirExpr | null, inner: TyId, flavor: CellFlavor = "vue-ref"): HirExpr => k.b.expr("vue.ref", { init, shallow: false }, k.t.cell(inner, "readwrite", flavor), SPAN);
const count = (k: Kit): HirExpr => ref(k, k.i32(0), k.t.i32);
const refValue = (k: Kit, target: HirExpr, ty: TyId): HirExpr => k.b.expr("vue.refValue", { ref: target }, ty, SPAN);
const getter = (k: Kit, f: FnKit): HirExpr => f.arrow("get", [], k.t.i32, () => k.i32(0));
const handler = (f: FnKit): HirExpr => f.lambda("handler", {}, () => {});
/** A function of values of the given types, without a result. */
const taking = (f: FnKit, ...params: TyId[]): HirExpr => f.lambda("taking", { params: params.map((ty, i) => [`p${i}`, ty]) }, () => {});
const stop = (k: Kit): TyId => k.t.fn([], k.t.unit);

const computed = (k: Kit, get: HirExpr, set: HirExpr | null, access: CellAccess): HirExpr => k.b.expr("vue.computed", { get, set }, k.t.cell(k.t.i32, access, "vue-computed"), SPAN);

const stateTy = (k: Kit): TyId => object(k.t, [field("open", k.t.bool)]);
const plainState = (k: Kit): HirExpr => k.object(stateTy(k), { open: bool(k) });
/** `reactive({ open: true })` with the given flavor and value type. */
const reactive = (k: Kit, flavor: CellFlavor = "vue-reactive", inner = stateTy(k), value = plainState(k)): HirExpr =>
  k.b.expr("vue.reactive", { value, shallow: false }, k.t.cell(inner, "readwrite", flavor), SPAN);
const reactiveValue = (k: Kit, cell: HirExpr, ty = stateTy(k)): HirExpr => k.b.expr("vue.reactiveValue", { reactive: cell }, ty, SPAN);

function watch(k: Kit, callback: HirExpr, fields: Partial<HirExprFields<"vue.watch">> = {}): HirExpr {
  return k.b.expr("vue.watch", { sources: [count(k)], single: true, callback, immediate: false, once: false, deep: false, flush: "pre", ...fields }, stop(k), SPAN);
}

const toRef = (k: Kit, source: HirExpr, key: string): HirExpr => k.b.expr("vue.toRef", { source, key }, k.t.cell(k.t.bool, "readwrite", "vue-ref"), SPAN);
const trigger = (k: Kit, target: HirExpr): HirExpr => k.b.expr("vue.triggerRef", { ref: target }, k.t.unit, SPAN);
const cleanup = (k: Kit, fn: HirExpr): HirExpr => k.b.expr("vue.onWatcherCleanup", { fn }, k.t.unit, SPAN);

/** An injection of the type `ty` in a function before those that provide `values` under its key. */
function injection(values: (k: Kit) => HirExpr[], ty: (k: Kit) => TyId): Sample {
  const key = { kind: "name", name: "a" } as const;
  return inFn(
    (f, k) => {
      f.do(k.b.expr("vue.inject", { key, default: null }, ty(k), SPAN));
      for (const value of values(k)) f.do(k.b.expr("vue.provide", { key, value }, k.t.unit, SPAN));
    },
    undefined,
    "vue",
  );
}

const reactivityCases: readonly RuleCase[] = [
  vueCase("vue.ref", "the ref holds another type than the initial value", (k) => count(k), (k) => ref(k, k.i32(0), k.t.str)),
  vueCase("vue.ref", "a deep ref has the flavor of a shallow one", (k) => count(k), (k) => ref(k, k.i32(0), k.t.i32, "vue-shallow-ref")),
  vueCase("vue.refValue", "the value has another type", (k) => refValue(k, count(k), k.t.i32), (k) => refValue(k, count(k), k.t.str)),
  vueCase("vue.refValue", "the operand is a reactive object", (k) => refValue(k, count(k), k.t.i32), (k) => refValue(k, reactive(k), stateTy(k))),
  vueCase(
    "assign-mutable",
    "a read-only computed is written",
    (k, f) => k.set(refValue(k, count(k), k.t.i32), k.call(getter(k, f))),
    (k, f) => k.set(refValue(k, computed(k, getter(k, f), null, "read"), k.t.i32), k.i32(1)),
  ),
  vueCase("assign-place", "the target is a property of a plain object", (k) => k.set(k.field(reactiveValue(k, reactive(k)), "open"), bool(k)), (k) => k.set(k.field(plainState(k), "open"), bool(k))),

  vueCase("vue.computed", "a computed without a setter is writable", (k, f) => computed(k, getter(k, f), null, "read"), (k, f) => computed(k, getter(k, f), null, "readwrite")),
  vueCase("vue.computed", "the getter yields nothing", (k, f) => computed(k, getter(k, f), null, "read"), (k, f) => computed(k, handler(f), null, "read")),
  vueCase("vue.computed", "the setter takes nothing", (k, f) => computed(k, getter(k, f), taking(f, k.t.i32), "readwrite"), (k, f) => computed(k, getter(k, f), handler(f), "readwrite")),

  vueCase("vue.reactive", "the result is a ref", (k) => reactive(k), (k) => reactive(k, "vue-ref")),
  vueCase("vue.reactive", "the cell holds another type", (k) => reactive(k), (k) => reactive(k, "vue-reactive", k.t.bool)),
  vueCase("vue.reactive", "the operand is a number", (k) => reactive(k, "vue-reactive", k.t.array(k.t.i32), k.array(k.t.i32)), (k) => reactive(k, "vue-reactive", k.t.i32, k.i32(1))),
  vueCase("vue.reactiveValue", "the operand is a ref", (k) => reactiveValue(k, reactive(k)), (k) => reactiveValue(k, count(k), k.t.i32)),
  vueCase("vue.reactiveValue", "the value has another type", (k) => reactiveValue(k, reactive(k)), (k) => reactiveValue(k, reactive(k), k.t.bool)),
  vueCase("vue.toRef", "the source has no such property", (k) => toRef(k, reactiveValue(k, reactive(k)), "open"), (k) => toRef(k, reactiveValue(k, reactive(k)), "closed")),
  vueCase("vue.toRef", "the source is a new object", (k) => toRef(k, reactiveValue(k, reactive(k)), "open"), (k) => toRef(k, plainState(k), "open")),
  vueCase("vue.triggerRef", "the operand is a reactive object", (k) => trigger(k, count(k)), (k) => trigger(k, reactive(k))),

  vueCase("vue.watch", "the callback takes another type", (k, f) => watch(k, taking(f, k.t.i32, k.t.option(k.t.i32))), (k, f) => watch(k, taking(f, k.t.str, k.t.str))),
  vueCase("vue.watch", "the callback takes the value only", (k, f) => watch(k, taking(f, k.t.i32, k.t.i32)), (k, f) => watch(k, taking(f, k.t.i32))),
  vueCase(
    "vue.watch",
    "the first run of an immediate watcher has no old value",
    (k, f) => watch(k, taking(f, k.t.i32, k.t.option(k.t.i32)), { immediate: true }),
    (k, f) => watch(k, taking(f, k.t.i32, k.t.i32), { immediate: true }),
  ),
  vueCase(
    "vue.watch",
    "the old values of two sources have other types",
    (k, f) => watch(k, taking(f, k.t.tuple([k.t.i32, k.t.i32]), k.t.tuple([k.t.option(k.t.i32), k.t.option(k.t.i32)])), { sources: [count(k), getter(k, f)], single: false, immediate: true }),
    (k, f) => watch(k, taking(f, k.t.tuple([k.t.i32, k.t.i32]), k.t.tuple([k.t.option(k.t.i32), k.t.str])), { sources: [count(k), getter(k, f)], single: false }),
  ),
  vueCase("vue.watch", "the source is a number", (k, f) => watch(k, taking(f, stateTy(k), stateTy(k)), { sources: [reactive(k)] }), (k, f) => watch(k, taking(f, k.t.i32, k.t.i32), { sources: [k.i32(1)] })),
  vueCase(
    "vue.watch",
    "there is no source",
    (k, f) => watch(k, taking(f, k.t.tuple([k.t.i32]), k.t.tuple([k.t.i32])), { sources: [count(k)], single: false }),
    (k, f) => watch(k, taking(f, k.t.tuple([]), k.t.tuple([])), { sources: [], single: false }),
  ),
  vueCase("vue.watchEffect", "the result is unit", (k, f) => k.b.expr("vue.watchEffect", { fn: handler(f), flush: "pre" }, stop(k), SPAN), (k, f) => k.b.expr("vue.watchEffect", { fn: handler(f), flush: "pre" }, k.t.unit, SPAN)),
  vueCase("vue.watchEffect", "the function has a result", (k, f) => k.b.expr("vue.watchEffect", { fn: handler(f), flush: "pre" }, stop(k), SPAN), (k, f) => k.b.expr("vue.watchEffect", { fn: getter(k, f), flush: "pre" }, stop(k), SPAN)),
  vueCase("vue.onWatcherCleanup", "the function takes a parameter", (k, f) => cleanup(k, handler(f)), (k, f) => cleanup(k, taking(f, k.t.i32))),
  vueCase(
    "vue.provide",
    "the result is the value",
    (k) => k.b.expr("vue.provide", { key: { kind: "name", name: "a" }, value: k.i32(1) }, k.t.unit, SPAN),
    (k) => k.b.expr("vue.provide", { key: { kind: "name", name: "a" }, value: k.i32(1) }, k.t.i32, SPAN),
  ),
  vueCase(
    "vue.inject",
    "an injection without a default is always present",
    (k) => k.b.expr("vue.inject", { key: { kind: "name", name: "a" }, default: null }, k.t.option(k.t.i32), SPAN),
    (k) => k.b.expr("vue.inject", { key: { kind: "name", name: "a" }, default: null }, k.t.i32, SPAN),
  ),
  {
    rule: "vue.inject",
    when: "the program provides another type under the key",
    valid: () => injection((k) => [k.i32(1)], (k) => k.t.option(k.t.i32)),
    broken: () => injection((k) => [k.str("a")], (k) => k.t.option(k.t.i32)),
  },
  {
    rule: "vue.provide",
    when: "two values under one key have two types",
    valid: () => injection((k) => [k.i32(1), k.i32(2)], (k) => k.t.option(k.t.i32)),
    broken: () => injection((k) => [k.i32(1), k.str("a")], (k) => k.t.option(k.t.i32)),
  },
  vueCase("vue.nextTick", "the result is unit", (k) => k.b.expr("vue.nextTick", { fn: null }, k.t.task(k.t.unit), SPAN), (k) => k.b.expr("vue.nextTick", { fn: null }, k.t.unit, SPAN)),
  vueCase("vue.lifecycle", "the operand is a number", (k, f) => k.b.expr("vue.lifecycle", { hook: "mounted", fn: handler(f) }, k.t.unit, SPAN), (k) => k.b.expr("vue.lifecycle", { hook: "mounted", fn: k.i32(1) }, k.t.unit, SPAN)),
];

// Templates

const text = (k: Kit, ...values: HirExpr[]): HirExpr => k.b.expr("vue.text", { parts: values.map((value) => ({ kind: "expr", value }) as const) }, k.t.view, SPAN);
const element = (k: Kit, fields: Partial<HirExprFields<"vue.element">>): HirExpr => k.b.expr("vue.element", { element: "View", attrs: [], children: [], show: null, key: null, ...fields }, k.t.view, SPAN);
const test = (k: Kit, f: FnKit): HirExpr => f.thunk("cond", () => bool(k));
const body = (k: Kit, f: FnKit): HirExpr => f.thunk("body", () => text(k));
const branches = (k: Kit, ...list: readonly Omit<VueIfBranch, "span">[]): HirExpr => k.b.expr("vue.if", { branches: list.map((branch) => ({ ...branch, span: SPAN })) }, k.t.view, SPAN);

/** `v-for` over an array of strings, or over the range of an integer. */
function rows(k: Kit, f: FnKit, row: HirExpr, fields: Partial<HirExprFields<"vue.for">> = {}): HirExpr {
  return k.b.expr("vue.for", { source: f.thunk("source", () => k.array(k.t.str)), sourceKind: "array", row, key: null, ...fields }, k.t.view, SPAN);
}
const rowOf = (k: Kit, f: FnKit, ...params: TyId[]): HirExpr => f.arrow("row", params.map((ty, i) => [`p${i}`, ty]), k.t.view, () => text(k));
const keyOf = (k: Kit, f: FnKit, ...params: TyId[]): HirExpr => f.arrow("key", params.map((ty, i) => [`p${i}`, ty]), k.t.i32, () => k.i32(0));
const range = (k: Kit, f: FnKit): Partial<HirExprFields<"vue.for">> => ({ source: f.thunk("source", () => k.i32(3)), sourceKind: "range" });
/** A function value that is no lambda node. */
const held = (k: Kit, f: FnKit, fn: HirExpr): HirExpr => k.local(f.const("held", fn));

const templateCases: readonly RuleCase[] = [
  vueCase("vue.element", "v-show tests a number", (k, f) => element(k, { children: [text(k)], show: test(k, f) }), (k, f) => element(k, { show: f.thunk("show", () => k.i32(1)) })),
  vueCase("vue.element", "a child is a string", (k, f) => element(k, { key: f.thunk("key", () => k.str("a")) }), (k) => element(k, { children: [k.str("a")] })),
  vueCase("deferred", "the condition of v-show is a value", (k, f) => element(k, { show: test(k, f) }), (k) => element(k, { show: bool(k) })),
  vueCase("deferred", "the key of an element is a value", (k, f) => element(k, { key: f.thunk("key", () => k.i32(1)) }), (k) => element(k, { key: k.i32(1) })),
  vueCase("vue.element", "the key is a list", (k, f) => element(k, { key: f.thunk("key", () => k.i32(1)) }), (k, f) => element(k, { key: f.thunk("key", () => k.array(k.t.i32)) })),
  vueCase("vue.text", "a function is interpolated", (k, f) => text(k, f.thunk("text", () => k.i32(1))), (k, f) => text(k, f.thunk("text", () => handler(f)))),
  vueCase("deferred", "an interpolation is a value", (k, f) => text(k, f.thunk("text", () => k.i32(1))), (k) => text(k, k.i32(1))),

  vueCase("vue.if", "the branch without a condition is the first", (k, f) => branches(k, { cond: test(k, f), body: body(k, f) }, { cond: null, body: body(k, f) }), (k, f) => branches(k, { cond: null, body: body(k, f) })),
  vueCase(
    "vue.if",
    "the branch without a condition is not the last",
    (k, f) => branches(k, { cond: test(k, f), body: body(k, f) }, { cond: test(k, f), body: body(k, f) }),
    (k, f) => branches(k, { cond: test(k, f), body: body(k, f) }, { cond: null, body: body(k, f) }, { cond: test(k, f), body: body(k, f) }),
  ),
  vueCase("vue.if", "a condition is a number", (k, f) => branches(k, { cond: test(k, f), body: body(k, f) }), (k, f) => branches(k, { cond: f.thunk("cond", () => k.i32(1)), body: body(k, f) })),
  vueCase("vue.if", "the content of a branch is a string", (k, f) => branches(k, { cond: test(k, f), body: body(k, f) }), (k, f) => branches(k, { cond: test(k, f), body: f.thunk("body", () => k.str("a")) })),
  vueCase("deferred", "the content of a branch is a view", (k, f) => branches(k, { cond: test(k, f), body: body(k, f) }), (k, f) => branches(k, { cond: test(k, f), body: text(k) })),
  vueCase("deferred", "a condition is a value", (k, f) => branches(k, { cond: test(k, f), body: body(k, f) }), (k, f) => branches(k, { cond: bool(k), body: body(k, f) })),

  vueCase("vue.for", "the row takes another type than the items", (k, f) => rows(k, f, rowOf(k, f, k.t.str, k.t.i32)), (k, f) => rows(k, f, rowOf(k, f, k.t.i32, k.t.i32))),
  vueCase("vue.for", "the row takes the item only", (k, f) => rows(k, f, rowOf(k, f, k.t.str, k.t.i32)), (k, f) => rows(k, f, rowOf(k, f, k.t.str))),
  vueCase("vue.for", "the row is no lambda", (k, f) => rows(k, f, rowOf(k, f, k.t.str, k.t.i32)), (k, f) => rows(k, f, held(k, f, rowOf(k, f, k.t.str, k.t.i32)))),
  vueCase(
    "vue.for",
    "the key takes the item only",
    (k, f) => rows(k, f, rowOf(k, f, k.t.str, k.t.i32), { key: keyOf(k, f, k.t.str, k.t.i32) }),
    (k, f) => rows(k, f, rowOf(k, f, k.t.str, k.t.i32), { key: keyOf(k, f, k.t.str) }),
  ),
  vueCase(
    "vue.for",
    "the key is a list",
    (k, f) => rows(k, f, rowOf(k, f, k.t.str, k.t.i32), { key: keyOf(k, f, k.t.str, k.t.i32) }),
    (k, f) => rows(k, f, rowOf(k, f, k.t.str, k.t.i32), { key: f.arrow("key", [["item", k.t.str], ["at", k.t.i32]], k.t.array(k.t.str), () => k.array(k.t.str)) }),
  ),
  vueCase("vue.for", "the source of a range is an array", (k, f) => rows(k, f, rowOf(k, f, k.t.i32, k.t.i32), range(k, f)), (k, f) => rows(k, f, rowOf(k, f, k.t.str, k.t.i32), { sourceKind: "range" })),
  vueCase("vue.for", "the source of a list is an integer", (k, f) => rows(k, f, rowOf(k, f, k.t.i32, k.t.i32), range(k, f)), (k, f) => rows(k, f, rowOf(k, f, k.t.i32, k.t.i32), { ...range(k, f), sourceKind: "array" })),
  vueCase("deferred", "the source of a list is an array", (k, f) => rows(k, f, rowOf(k, f, k.t.str, k.t.i32)), (k, f) => rows(k, f, rowOf(k, f, k.t.str, k.t.i32), { source: k.array(k.t.str) })),

  vueCase("vue.fragment", "a child is a string", (k) => k.b.expr("vue.fragment", { children: [text(k)] }, k.t.view, SPAN), (k) => k.b.expr("vue.fragment", { children: [k.str("a")] }, k.t.view, SPAN)),
];

export const vueCases: readonly RuleCase[] = [...reactivityCases, ...templateCases];
