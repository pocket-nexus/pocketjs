// Verifier cases for the Solid views.

import type { HirExprFields } from "../../../microts/compiler/hir/builder.ts";
import type { HirExpr } from "../../../microts/compiler/hir/nodes.ts";
import type { SolidPropInit } from "../../../microts/compiler/hir/ops-solid.ts";
import type { TyId } from "../../../microts/compiler/support/ids.ts";
import { field, object, optional } from "../types/helpers.ts";
import { type FnKit, Kit, type Sample, SPAN } from "./kit.ts";
import { exprCase, inFn, type RuleCase } from "./verify-kit.ts";

const bool = (k: Kit): HirExpr => k.b.bool(true, SPAN);
const view = (k: Kit): HirExpr => k.solidText("a");
/** The content of a region. */
const content = (k: Kit, f: FnKit): HirExpr => f.thunk("content", () => view(k));
const accessor = (k: Kit, ty: TyId): TyId => k.t.fn([], ty);
const unit = (k: Kit): HirExpr => k.b.unitLit(SPAN);

const insert = (k: Kit, value: HirExpr, bound: boolean): HirExpr => k.b.expr("solid.insert", { value, bound }, k.t.view, SPAN);
const cond = (k: Kit, test: HirExpr, then: HirExpr, otherwise: HirExpr | null, ty = k.t.view): HirExpr => k.b.expr("solid.cond", { test, then, else: otherwise }, ty, SPAN);
const test = (k: Kit, f: FnKit): HirExpr => f.thunk("test", () => bool(k));

/** A render function whose parameters have the given types. */
const render = (k: Kit, f: FnKit, ...params: TyId[]): HirExpr => f.arrow("render", params.map((ty, i) => [`p${i}`, ty]), k.t.view, () => view(k));

/** A function value that is no lambda node. */
const held = (k: Kit, f: FnKit, fn: HirExpr): HirExpr => k.local(f.const("held", fn));

/** `<Show when={…}>` over a `string | undefined`. */
function show(k: Kit, f: FnKit, children: HirExpr, fields: Partial<HirExprFields<"solid.show">> = {}): HirExpr {
  const when = f.thunk("when", () => k.b.none(k.t.option(k.t.str), SPAN));
  return k.b.expr("solid.show", { when, keyed: false, fallback: null, children, ...fields }, k.t.view, SPAN);
}

function match(k: Kit, f: FnKit, children: HirExpr, when: HirExpr = f.thunk("when", () => k.i32(1)), keyed = false): HirExpr {
  return k.b.expr("solid.switch", { fallback: null, matches: [{ when, keyed, children, span: SPAN }] }, k.t.view, SPAN);
}

type Flavor = HirExprFields<"solid.for">["flavor"];
/** A list of strings. */
const list = (k: Kit, f: FnKit, flavor: Flavor, by: HirExpr | null, children: HirExpr, each: HirExpr = k.array(k.t.str)): HirExpr =>
  k.b.expr("solid.for", { flavor, each: f.thunk("each", () => each), by, fallback: null, children }, k.t.view, SPAN);
const key = (k: Kit, f: FnKit, item = k.t.str): HirExpr => f.arrow("by", [["item", item]], item, (_, it) => k.local(it));
/** The children of a list of strings of the given flavor. */
function rowOf(k: Kit, f: FnKit, flavor: Flavor): HirExpr {
  const item = flavor === "for" ? k.t.str : accessor(k, k.t.str);
  return render(k, f, item, flavor === "index" ? k.t.i32 : accessor(k, k.t.i32));
}

function provider(k: Kit, value: HirExpr, children: HirExpr): HirExpr {
  const context = k.b.expr("solid.createContext", { default: null }, k.t.cell(k.t.str, "read", "context"), SPAN);
  return k.b.expr("solid.provider", { context, value, children }, k.t.view, SPAN);
}

/** `<Child title={…} />` with the given props. */
function component(props: (k: Kit, f: FnKit) => SolidPropInit[]): () => Sample {
  return () =>
    inFn((f, k, m) => {
      const propsTy = object(k.t, [field("title", k.t.str), optional("size", k.t.i32)], "Props");
      const child = m.fn("Child", { params: [["props", propsTy]], ret: k.t.view }, (g) => g.return(view(k)));
      return k.b.expr("solid.component", { callee: k.fnRef(child), props: props(k, f) }, k.t.view, SPAN);
    });
}

const give = (name: string, value: HirExpr, getter = false): SolidPropInit => ({ kind: "prop", name, value, getter, span: SPAN });
const spread = (value: HirExpr): SolidPropInit => ({ kind: "spread", value, span: SPAN });
/** An object with the property `title`. */
const titled = (k: Kit, value: HirExpr): HirExpr => k.object(object(k.t, [field("title", value.ty)]), { title: value });
const withTitle = component((k) => [give("title", k.str("a"))]);
const withGetter = component((k, f) => [give("title", f.thunk("title", () => k.str("a")), true)]);

const elementCases: readonly RuleCase[] = [
  exprCase("dialect", "a Vue program contains a Solid view", (k) => k.b.expr("vue.text", { parts: [] }, k.t.view, SPAN), (k) => k.solidText("a"), "vue"),
  exprCase("dialect", "a Solid program contains a Vue template", (k) => k.solidText("a"), (k) => k.b.expr("vue.text", { parts: [] }, k.t.view, SPAN)),

  exprCase("solid.element", "a child is a string", (k) => k.textElement(view(k)), (k) => k.textElement(k.str("a"))),
  exprCase("solid.element", "a child is a thunk", (k) => k.textElement(view(k)), (k, f) => k.textElement(content(k, f))),
  exprCase("solid.text", "the type is a string", (k) => view(k), (k) => k.b.expr("solid.text", { value: "a" }, k.t.str, SPAN)),
  exprCase("solid.fragment", "a child is a number", (k) => k.b.expr("solid.fragment", { children: [view(k)] }, k.t.view, SPAN), (k) => k.b.expr("solid.fragment", { children: [k.i32(1)] }, k.t.view, SPAN)),

  exprCase("solid.insert", "a number is not converted to a view", (k) => k.insert(k.i32(1)), (k) => insert(k, k.i32(1), false)),
  exprCase("solid.insert", "a bound value gives a number", (k, f) => insert(k, f.thunk("value", () => k.view(k.i32(1))), true), (k, f) => insert(k, f.thunk("value", () => k.i32(1)), true)),
  exprCase("deferred", "a bound insertion holds a view", (k, f) => insert(k, content(k, f), true), (k) => insert(k, view(k), true)),
  exprCase("deferred", "an insertion that is not bound holds a thunk", (k) => insert(k, view(k), false), (k, f) => insert(k, content(k, f), false)),

  exprCase("solid.cond", "the test gives a number", (k, f) => cond(k, test(k, f), content(k, f), content(k, f)), (k, f) => cond(k, f.thunk("test", () => k.i32(1)), content(k, f), content(k, f))),
  exprCase("solid.cond", "a branch gives a string", (k, f) => cond(k, test(k, f), content(k, f), null), (k, f) => cond(k, test(k, f), f.thunk("then", () => k.str("a")), null)),
  exprCase("solid.cond", "the second branch gives a string", (k, f) => cond(k, test(k, f), content(k, f), content(k, f)), (k, f) => cond(k, test(k, f), content(k, f), f.thunk("else", () => k.str("a")))),
  exprCase("solid.cond", "the type is an option", (k, f) => cond(k, test(k, f), content(k, f), null), (k, f) => cond(k, test(k, f), content(k, f), null, k.t.option(k.t.view))),
  exprCase("deferred", "the test of a condition is a bool", (k, f) => cond(k, test(k, f), content(k, f), null), (k, f) => cond(k, bool(k), content(k, f), null)),
];

const componentCases: readonly RuleCase[] = [
  { rule: "solid.component", when: "a required prop is not given", valid: withTitle, broken: component(() => []) },
  { rule: "solid.component", when: "a prop has another type", valid: component((k) => [give("title", k.str("a")), give("size", k.i32(1))]), broken: component((k) => [give("title", k.i32(1))]) },
  { rule: "solid.component", when: "a getter gives another type", valid: withGetter, broken: component((k, f) => [give("title", f.thunk("title", () => k.i32(1)), true)]) },
  { rule: "solid.component", when: "a prop is not declared", valid: withTitle, broken: component((k) => [give("title", k.str("a")), give("color", k.i32(1))]) },
  { rule: "solid.component", when: "a spread value is a number", valid: component((k) => [spread(k.object(object(k.t, [field("title", k.t.str)]), { title: k.str("a") }))]), broken: component((k) => [spread(k.i32(1))]) },
  { rule: "solid.component", when: "a prop is written twice", valid: withTitle, broken: component((k) => [give("title", k.str("a")), give("title", k.str("b"))]) },
  { rule: "solid.component", when: "a spread gives a prop another type", valid: component((k) => [spread(titled(k, k.str("a")))]), broken: component((k) => [give("title", k.str("a")), spread(titled(k, k.i32(1)))]) },
  {
    rule: "solid.component",
    when: "a spread may lack a required prop",
    valid: component((k) => [give("title", k.str("a")), spread(k.object(object(k.t, [optional("title", k.t.str)]), {}))]),
    broken: component((k) => [spread(k.object(object(k.t, [optional("title", k.t.str)]), {}))]),
  },
  {
    rule: "solid.component",
    when: "the value of a required prop may be absent",
    // The component has no property `color`, which a spread may bring.
    valid: component((k) => [give("title", k.str("a")), give("size", k.b.none(k.t.option(k.t.i32), SPAN)), spread(k.object(object(k.t, [field("color", k.t.i32)]), { color: k.i32(1) }))]),
    broken: component((k) => [give("title", k.b.none(k.t.option(k.t.str), SPAN))]),
  },
  exprCase(
    "solid.component",
    "the callee is a number",
    (k, f) => k.b.expr("solid.component", { callee: render(k, f), props: [] }, k.t.view, SPAN),
    (k) => k.b.expr("solid.component", { callee: k.i32(1), props: [] }, k.t.view, SPAN),
  ),
  { rule: "deferred", when: "a getter is the value of the prop", valid: withGetter, broken: component((k) => [give("title", k.str("a"), true)]) },
  { rule: "deferred", when: "a prop that is evaluated once is a thunk", valid: withTitle, broken: component((k, f) => [give("title", f.thunk("title", () => k.str("a")))]) },
];

const regionCases: readonly RuleCase[] = [
  exprCase("solid.show", "the children take the value of a region that is not keyed", (k, f) => show(k, f, render(k, f, accessor(k, k.t.str))), (k, f) => show(k, f, render(k, f, k.t.str))),
  exprCase("solid.show", "the children of a keyed region take an accessor", (k, f) => show(k, f, render(k, f, k.t.str), { keyed: true }), (k, f) => show(k, f, render(k, f, accessor(k, k.t.str)), { keyed: true })),
  exprCase("solid.show", "the children take the value with its absent case", (k, f) => show(k, f, render(k, f, k.t.str), { keyed: true }), (k, f) => show(k, f, render(k, f, k.t.option(k.t.str)), { keyed: true })),
  exprCase("solid.show", "the children are a variable that holds a function", (k, f) => show(k, f, render(k, f, accessor(k, k.t.str))), (k, f) => show(k, f, held(k, f, render(k, f, accessor(k, k.t.str))))),
  exprCase("solid.show", "the children give nothing", (k, f) => show(k, f, content(k, f)), (k, f) => show(k, f, f.arrow("render", [["item", accessor(k, k.t.str)]], k.t.unit, () => unit(k)))),
  exprCase("solid.show", "the fallback gives a number", (k, f) => show(k, f, content(k, f), { fallback: content(k, f) }), (k, f) => show(k, f, content(k, f), { fallback: f.thunk("fallback", () => k.i32(1)) })),
  exprCase("deferred", "the condition of a region is a value", (k, f) => show(k, f, content(k, f)), (k, f) => show(k, f, content(k, f), { when: bool(k) })),
  exprCase("deferred", "the children of a region are a function without parameters", (k, f) => show(k, f, content(k, f)), (k, f) => show(k, f, render(k, f))),
  exprCase("deferred", "the children of a region take two parameters", (k, f) => show(k, f, content(k, f)), (k, f) => show(k, f, render(k, f, accessor(k, k.t.str), k.t.i32))),
  exprCase("deferred", "the fallback of a region is a view", (k, f) => show(k, f, content(k, f), { fallback: content(k, f) }), (k, f) => show(k, f, content(k, f), { fallback: view(k) })),

  exprCase("solid.switch", "the children take another type than the condition gives", (k, f) => match(k, f, render(k, f, accessor(k, k.t.i32))), (k, f) => match(k, f, render(k, f, accessor(k, k.t.str)))),
  exprCase(
    "solid.switch",
    "the fallback gives a number",
    (k, f) => k.b.expr("solid.switch", { fallback: content(k, f), matches: [] }, k.t.view, SPAN),
    (k, f) => k.b.expr("solid.switch", { fallback: f.thunk("fallback", () => k.i32(1)), matches: [] }, k.t.view, SPAN),
  ),
  exprCase("deferred", "the condition of a match is a value", (k, f) => match(k, f, content(k, f)), (k, f) => match(k, f, content(k, f), bool(k))),

  exprCase("solid.for", "a keyed list has no key function", (k, f) => list(k, f, "keyed", key(k, f), rowOf(k, f, "keyed")), (k, f) => list(k, f, "keyed", null, rowOf(k, f, "keyed"))),
  exprCase("solid.for", "the key is a list", (k, f) => list(k, f, "keyed", key(k, f), rowOf(k, f, "keyed")), (k, f) => list(k, f, "keyed", f.arrow("by", [["item", k.t.str]], k.t.array(k.t.str), () => k.array(k.t.str)), rowOf(k, f, "keyed"))),
  exprCase("solid.for", "the rows are a variable that holds a function", (k, f) => list(k, f, "for", null, rowOf(k, f, "for")), (k, f) => list(k, f, "for", null, held(k, f, rowOf(k, f, "for")))),
  exprCase("solid.for", "a list by item has a key function", (k, f) => list(k, f, "for", null, rowOf(k, f, "for")), (k, f) => list(k, f, "for", key(k, f), rowOf(k, f, "for"))),
  exprCase("solid.for", "the key function takes another type", (k, f) => list(k, f, "keyed", key(k, f), rowOf(k, f, "keyed")), (k, f) => list(k, f, "keyed", key(k, f, k.t.i32), rowOf(k, f, "keyed"))),
  exprCase("solid.for", "the rows of a list by position take the item", (k, f) => list(k, f, "index", null, rowOf(k, f, "index")), (k, f) => list(k, f, "index", null, render(k, f, k.t.str, k.t.i32))),
  exprCase("solid.for", "the rows of a list by position take an accessor of the position", (k, f) => list(k, f, "index", null, rowOf(k, f, "index")), (k, f) => list(k, f, "index", null, rowOf(k, f, "keyed"))),
  exprCase("solid.for", "the rows of a list by item take the position", (k, f) => list(k, f, "for", null, rowOf(k, f, "for")), (k, f) => list(k, f, "for", null, render(k, f, k.t.str, k.t.i32))),
  exprCase("solid.for", "the rows take the item only", (k, f) => list(k, f, "for", null, rowOf(k, f, "for")), (k, f) => list(k, f, "for", null, render(k, f, k.t.str))),
  exprCase(
    "solid.for",
    "the source is a fixed array",
    (k, f) => list(k, f, "for", null, rowOf(k, f, "for"), k.b.none(k.t.option(k.t.array(k.t.str)), SPAN)),
    (k, f) => list(k, f, "for", null, rowOf(k, f, "for"), k.b.expr("array", { parts: [{ kind: "item", value: k.str("a") }] }, k.t.fixed(k.t.str, 1), SPAN)),
  ),
  exprCase(
    "deferred",
    "the source of a list is an array",
    (k, f) => list(k, f, "for", null, rowOf(k, f, "for")),
    (k, f) => k.b.expr("solid.for", { flavor: "for", each: k.array(k.t.str), by: null, fallback: null, children: rowOf(k, f, "for") }, k.t.view, SPAN),
  ),

  exprCase("solid.provider", "the value has another type than the context", (k, f) => provider(k, k.str("dark"), content(k, f)), (k, f) => provider(k, k.i32(1), content(k, f))),
  exprCase("solid.provider", "the children give a number", (k, f) => provider(k, k.str("dark"), content(k, f)), (k, f) => provider(k, k.str("dark"), f.thunk("children", () => k.i32(1)))),
  exprCase("deferred", "the children of a provider are a view", (k, f) => provider(k, k.str("dark"), content(k, f)), (k) => provider(k, k.str("dark"), view(k))),
];

export const solidViewCases: readonly RuleCase[] = [...elementCases, ...componentCases, ...regionCases];
