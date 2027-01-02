// Verifier cases for the reactive operations of Solid. The views are in
// `verify-cases-solid-views.ts`.

import type { HirExpr } from "../../../microts/compiler/hir/nodes.ts";
import type { TyId } from "../../../microts/compiler/support/ids.ts";
import { field, object, optional } from "../types/helpers.ts";
import { type FnKit, Kit, SPAN } from "./kit.ts";
import { exprCase, type RuleCase } from "./verify-kit.ts";

const handler = (f: FnKit): HirExpr => f.lambda("handler", {}, () => {});
const getter = (k: Kit, f: FnKit, value: HirExpr = k.i32(0)): HirExpr => f.arrow("get", [], value.ty, () => value);
const setter = (k: Kit, f: FnKit): HirExpr => k.local(f.signal("get", "set", k.i32(0))[1]);
const setSignal = (k: Kit, f: FnKit, value: HirExpr, updater: boolean): HirExpr => k.b.expr("solid.setSignal", { setter: setter(k, f), value, updater }, k.t.i32, SPAN);
const context = (k: Kit, value: HirExpr | null, inner: TyId = k.t.str): HirExpr => k.b.expr("solid.createContext", { default: value }, k.t.cell(inner, "read", "context"), SPAN);
const memo = (k: Kit, compute: HirExpr, ty: TyId = k.t.i32): HirExpr => k.b.expr("solid.createMemo", { compute, init: null, equals: { kind: "identity" } }, k.t.fn([], ty), SPAN);
const effect = (k: Kit, fn: HirExpr, init: HirExpr | null = null): HirExpr => k.b.expr("solid.createEffect", { flavor: "effect", fn, init }, k.t.unit, SPAN);
/** A function of the previous result whose result is `value`. */
const rerun = (k: Kit, f: FnKit, previous: TyId, value: HirExpr = k.i32(1)): HirExpr => f.arrow("run", [["previous", previous]], value.ty, () => value);
const maybe = (k: Kit, ty: TyId = k.t.i32): TyId => k.t.option(ty);
const unary = (k: Kit, kind: "solid.onMount" | "solid.onCleanup", fn: HirExpr): HirExpr => k.b.expr(kind, { fn }, k.t.unit, SPAN);

/** `on(deps, fn)` over one accessor of an `i32` with an effect function of the given parameters. */
function on(k: Kit, f: FnKit, params: readonly TyId[], single = true, ty = k.t.fn([k.t.unit], k.t.unit)): HirExpr {
  const fn = f.lambda("changed", { params: params.map((param, i) => [`p${i}`, param]) }, () => {});
  return k.b.expr("solid.on", { deps: [getter(k, f)], single, fn, defer: false }, ty, SPAN);
}

const equalTo = (k: Kit, f: FnKit, params: number, ret: HirExpr): HirExpr => {
  const fn = f.arrow("equals", ["a", "b"].slice(0, params).map((name) => [name, k.t.i32]), ret.ty, () => ret);
  return k.b.expr("solid.createSignal", { init: k.i32(0), equals: { kind: "fn", fn } }, k.signalTy(k.t.i32), SPAN);
};

/** `{ title: string; size?: i32 }` */
const propsTy = (k: Kit): TyId => object(k.t, [field("title", k.t.str), optional("size", k.t.i32)], "Props");

/** An expression over the parameter `props` of a component. */
const withProps = (build: (k: Kit, props: HirExpr) => HirExpr) => (k: Kit, f: FnKit): HirExpr =>
  f.lambda("Child", { params: [["props", propsTy(k)]] }, (g, props) => g.do(build(k, k.local(props))));

/** `mergeProps` over parameters of the given types. */
const merged = (sources: (k: Kit) => TyId[], result: (k: Kit) => TyId) => (k: Kit, f: FnKit): HirExpr =>
  f.lambda("Child", { params: sources(k).map((ty, i) => [`p${i}`, ty]) }, (g, ...locals) => g.do(k.b.expr("solid.mergeProps", { sources: locals.map((local) => k.local(local)) }, result(k), SPAN)));

export const solidCases: readonly RuleCase[] = [
  exprCase(
    "solid.createSignal",
    "the signal holds another type than the initial value",
    (k) => k.createSignal(k.i32(0)),
    (k) => k.b.expr("solid.createSignal", { init: k.i32(0), equals: { kind: "identity" } }, k.signalTy(k.t.str), SPAN),
  ),
  exprCase(
    "solid.createSignal",
    "a signal without an initial value always has one",
    (k) => k.b.expr("solid.createSignal", { init: null, equals: { kind: "never" } }, k.signalTy(k.t.option(k.t.i32)), SPAN),
    (k) => k.b.expr("solid.createSignal", { init: null, equals: { kind: "never" } }, k.signalTy(k.t.i32), SPAN),
  ),
  exprCase("solid.createSignal", "equals yields a number", (k, f) => equalTo(k, f, 2, k.b.bool(true, SPAN)), (k, f) => equalTo(k, f, 2, k.i32(0))),
  exprCase("solid.createSignal", "equals takes one value", (k, f) => equalTo(k, f, 2, k.b.bool(true, SPAN)), (k, f) => equalTo(k, f, 1, k.b.bool(true, SPAN))),
  exprCase("solid.setSignal", "a function is stored as the value", (k, f) => setSignal(k, f, rerun(k, f, k.t.i32), true), (k, f) => setSignal(k, f, rerun(k, f, k.t.i32), false)),
  exprCase("solid.setSignal", "an updater ignores the previous value", (k, f) => setSignal(k, f, k.i32(1), false), (k, f) => setSignal(k, f, getter(k, f), true)),
  exprCase("solid.createMemo", "the computation yields another type", (k, f) => memo(k, rerun(k, f, maybe(k))), (k, f) => memo(k, rerun(k, f, maybe(k)), k.t.str)),
  exprCase("solid.createMemo", "the computation takes no previous value", (k, f) => memo(k, rerun(k, f, maybe(k))), (k, f) => memo(k, getter(k, f))),
  exprCase("solid.createMemo", "the first run has no previous value", (k, f) => memo(k, rerun(k, f, maybe(k))), (k, f) => memo(k, rerun(k, f, k.t.i32))),
  exprCase("solid.createEffect", "the previous result has another type", (k, f) => effect(k, rerun(k, f, maybe(k))), (k, f) => effect(k, rerun(k, f, k.t.str))),
  exprCase("solid.createEffect", "the function takes no previous result", (k, f) => effect(k, rerun(k, f, k.t.unit, k.b.unitLit(SPAN))), (k, f) => effect(k, handler(f))),
  exprCase("solid.createEffect", "the initial value has another type", (k, f) => effect(k, rerun(k, f, k.t.i32), k.i32(0)), (k, f) => effect(k, rerun(k, f, k.t.i32), k.str("0"))),
  exprCase("solid.createEffect", "the function is async", (k, f) => effect(k, rerun(k, f, k.t.unit, k.b.unitLit(SPAN))), (k, f) => effect(k, f.lambda("run", { params: [["previous", k.t.unit]], async: true }, () => {}))),
  exprCase("solid.on", "the input has another type", (k, f) => on(k, f, [k.t.i32, maybe(k), k.t.unit]), (k, f) => on(k, f, [k.t.str, maybe(k, k.t.str), k.t.unit])),
  exprCase("solid.on", "the callback takes the input only", (k, f) => on(k, f, [k.t.i32, maybe(k), k.t.unit]), (k, f) => on(k, f, [k.t.i32])),
  exprCase("solid.on", "the previous input is never absent", (k, f) => on(k, f, [k.t.i32, maybe(k), k.t.unit]), (k, f) => on(k, f, [k.t.i32, k.t.i32, k.t.unit])),
  exprCase("solid.on", "the result takes no previous value", (k, f) => on(k, f, [k.t.i32, maybe(k), k.t.unit]), (k, f) => on(k, f, [k.t.i32, maybe(k), k.t.unit], true, k.t.fn([], k.t.unit))),
  exprCase(
    "solid.on",
    "the input of a list of dependencies is no tuple",
    (k, f) => on(k, f, [k.t.tuple([k.t.i32]), maybe(k, k.t.tuple([k.t.i32])), k.t.unit], false),
    (k, f) => on(k, f, [k.t.i32, maybe(k), k.t.unit], false),
  ),
  exprCase("solid.batch", "the result is not that of the function", (k, f) => k.b.expr("solid.batch", { fn: getter(k, f) }, k.t.i32, SPAN), (k, f) => k.b.expr("solid.batch", { fn: getter(k, f) }, k.t.unit, SPAN)),
  exprCase("solid.untrack", "the operand is no function", (k, f) => k.b.expr("solid.untrack", { fn: getter(k, f) }, k.t.i32, SPAN), (k) => k.b.expr("solid.untrack", { fn: k.i32(1) }, k.t.i32, SPAN)),
  exprCase("solid.onMount", "the operand is no function", (k, f) => unary(k, "solid.onMount", handler(f)), (k) => unary(k, "solid.onMount", k.i32(1))),
  exprCase("solid.onMount", "the function has a result", (k, f) => unary(k, "solid.onMount", handler(f)), (k, f) => unary(k, "solid.onMount", getter(k, f))),
  exprCase(
    "solid.onCleanup",
    "the function takes a parameter",
    (k, f) => unary(k, "solid.onCleanup", handler(f)),
    (k, f) => unary(k, "solid.onCleanup", f.lambda("clean", { params: [["x", k.t.i32]] }, () => {})),
  ),
  exprCase("solid.createContext", "the default has another type", (k) => context(k, k.str("light")), (k) => context(k, k.i32(1))),
  exprCase(
    "solid.useContext",
    "the result has another type",
    (k) => k.b.expr("solid.useContext", { context: context(k, null) }, k.t.option(k.t.str), SPAN),
    (k) => k.b.expr("solid.useContext", { context: context(k, null) }, k.t.i32, SPAN),
  ),
  exprCase(
    "solid.children",
    "the function gives a number",
    (k, f) => k.b.expr("solid.children", { fn: getter(k, f, k.solidText("a")) }, k.t.fn([], k.t.view), SPAN),
    (k, f) => k.b.expr("solid.children", { fn: getter(k, f) }, k.t.fn([], k.t.view), SPAN),
  ),
  exprCase(
    "solid.mergeProps",
    "no source has a property of the result",
    withProps((k, props) => k.b.expr("solid.mergeProps", { sources: [props] }, props.ty, SPAN)),
    withProps((k, props) => k.b.expr("solid.mergeProps", { sources: [props] }, object(k.t, [field("color", k.t.i32)]), SPAN)),
  ),
  exprCase("solid.mergeProps", "the result lacks a property of a source", merged((k) => [propsTy(k)], propsTy), merged((k) => [propsTy(k)], (k) => object(k.t, [field("title", k.t.str)]))),
  exprCase("solid.mergeProps", "a property has the type of no source", merged((k) => [propsTy(k)], propsTy), merged((k) => [propsTy(k)], (k) => object(k.t, [field("title", k.t.i32), optional("size", k.t.i32)]))),
  exprCase(
    "solid.mergeProps",
    "a property that every source may lack is always present",
    // The first source gives the value the second one may lack.
    merged((k) => [object(k.t, [field("size", k.t.i32)]), object(k.t, [optional("size", k.t.i32)])], (k) => object(k.t, [field("size", k.t.i32)])),
    merged((k) => [object(k.t, [optional("size", k.t.i32)]), object(k.t, [field("size", k.t.option(k.t.i32))])], (k) => object(k.t, [field("size", k.t.i32)])),
  ),
  exprCase(
    "solid.mergeProps",
    "a later source with another type may lack the property",
    merged((k) => [object(k.t, [field("size", k.t.i32)]), object(k.t, [field("size", k.t.str)])], (k) => object(k.t, [field("size", k.t.str)])),
    merged((k) => [object(k.t, [field("size", k.t.i32)]), object(k.t, [optional("size", k.t.str)])], (k) => object(k.t, [field("size", k.t.str)])),
  ),
  exprCase(
    "solid.splitProps",
    "a key is no property of the props",
    withProps((k, props) => k.b.expr("solid.splitProps", { props, groups: [] }, k.t.tuple([propsTy(k)]), SPAN)),
    withProps((k, props) => k.b.expr("solid.splitProps", { props, groups: [["color"]] }, k.t.tuple([object(k.t, []), propsTy(k)]), SPAN)),
  ),
  exprCase(
    "solid.splitProps",
    "a part has the property of another",
    withProps((k, props) => k.b.expr("solid.splitProps", { props, groups: [["size"]] }, k.t.tuple([object(k.t, [optional("size", k.t.i32)]), object(k.t, [field("title", k.t.str)])]), SPAN)),
    withProps((k, props) => k.b.expr("solid.splitProps", { props, groups: [["title"]] }, k.t.tuple([object(k.t, [optional("size", k.t.i32)]), object(k.t, [field("title", k.t.str)])]), SPAN)),
  ),
  exprCase(
    "solid.createSelector",
    "the key has another type than the source",
    (k, f) => k.b.expr("solid.createSelector", { source: getter(k, f) }, k.t.fn([k.t.i32], k.t.bool), SPAN),
    (k, f) => k.b.expr("solid.createSelector", { source: getter(k, f) }, k.t.fn([k.t.str], k.t.bool), SPAN),
  ),
];
