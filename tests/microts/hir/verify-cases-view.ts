// Verifier cases for the operations of both dialects: `task.*`, `view.*` and host attributes.

import type { HirExpr } from "../../../microts/compiler/hir/nodes.ts";
import type { HostAttr, HostElement, ViewClassPart } from "../../../microts/compiler/hir/ops-view.ts";
import type { TyId } from "../../../microts/compiler/support/ids.ts";
import { hostVocab } from "../../../microts/compiler/hir/vocab.ts";
import { field, literals, object, optional, variant } from "../types/helpers.ts";
import { classAttr, eventAttr, type FnKit, Kit, propAttr, refAttr, SPAN, styleAttr, styleProp, styleSpread } from "./kit.ts";
import { exprCase, type RuleCase } from "./verify-kit.ts";

// Tasks

const wait = (k: Kit): TyId => k.t.task(k.t.unit);
const frames = (k: Kit, count: HirExpr = k.i32(1), ty: TyId = wait(k)): HirExpr => k.b.expr("task.frames", { count }, ty, SPAN);
const node = (k: Kit): HirExpr => k.b.expr("view.createNodeRef", {}, k.t.noderef, SPAN);

function join(k: Kit, value: TyId | null): HirExpr {
  const done = variant(k.t, "done", ...(value === null ? [] : [field("value", value)]));
  return k.b.expr("task.join", { task: frames(k) }, k.t.task(k.t.unionOf(k.t.internUnion("kind", [done, variant(k.t, "cancelled")]))), SPAN);
}

const animate = (k: Kit, target: HirExpr, prop = "opacity"): HirExpr => k.b.expr("task.animate", { node: target, prop, to: k.f32(1), options: null }, k.t.task(literals(k.t, "ended", "replaced", "dropped")), SPAN);

const taskCases: readonly RuleCase[] = [
  exprCase("task.frames", "the count is a string", (k) => frames(k), (k) => frames(k, k.str("1"))),
  exprCase("task.frames", "the result is no task", (k) => frames(k), (k) => frames(k, k.i32(1), k.t.unit)),
  exprCase("task.after", "the delay is a string", (k) => k.b.expr("task.after", { ms: k.i32(16) }, wait(k), SPAN), (k) => k.b.expr("task.after", { ms: k.str("16") }, wait(k), SPAN)),
  exprCase(
    "task.until",
    "the predicate yields a number",
    (k, f) => k.b.expr("task.until", { predicate: f.arrow("ready", [], k.t.bool, () => k.b.bool(true, SPAN)) }, wait(k), SPAN),
    (k, f) => k.b.expr("task.until", { predicate: f.arrow("ready", [], k.t.i32, () => k.i32(1)) }, wait(k), SPAN),
  ),
  exprCase("task.join", "the result holds another value", (k) => join(k, null), (k) => join(k, k.t.i32)),
  exprCase(
    "task.all",
    "the result has one element too few",
    (k) => k.b.expr("task.all", { members: [frames(k), frames(k)] }, k.t.task(k.t.tuple([k.t.unit, k.t.unit])), SPAN),
    (k) => k.b.expr("task.all", { members: [frames(k), frames(k)] }, k.t.task(k.t.tuple([k.t.unit])), SPAN),
  ),
  exprCase("task.any", "a member is no task", (k) => k.b.expr("task.any", { members: [frames(k)] }, wait(k), SPAN), (k) => k.b.expr("task.any", { members: [k.b.unitLit(SPAN)] }, wait(k), SPAN)),
  exprCase(
    "task.cancel",
    "the target is not async",
    (k, f) => k.b.expr("task.cancel", { target: f.lambda("load", { async: true }, () => {}) }, k.t.unit, SPAN),
    (k, f) => k.b.expr("task.cancel", { target: f.lambda("load", {}, () => {}) }, k.t.unit, SPAN),
  ),
  exprCase("task.animate", "the target is no node", (k) => animate(k, node(k)), (k) => animate(k, k.i32(1))),
  exprCase(
    "task.jump",
    "the value is a bool",
    (k) => k.b.expr("task.jump", { node: node(k), prop: "opacity", value: k.f32(1) }, k.t.unit, SPAN),
    (k) => k.b.expr("task.jump", { node: node(k), prop: "opacity", value: k.b.bool(true, SPAN) }, k.t.unit, SPAN),
  ),
];

// Views

type Build = (k: Kit, f: FnKit) => HirExpr;
/** An element with one attribute. */
const withAttr = (attr: (k: Kit, f: FnKit) => HostAttr, name: HostElement = "View"): Build => (k, f) => k.b.expr("solid.element", { element: name, attrs: [attr(k, f)], children: [] }, k.t.view, SPAN);

const attrCase = (rule: RuleCase["rule"], when: string, valid: (k: Kit, f: FnKit) => HostAttr, broken: (k: Kit, f: FnKit) => HostAttr): RuleCase => exprCase(rule, when, withAttr(valid), withAttr(broken));
/** A case that is checked against the host vocabulary. */
const named = (rule: RuleCase["rule"], when: string, valid: Build, broken: Build): RuleCase => ({ ...exprCase(rule, when, valid, broken), options: { vocab: hostVocab } });

const handler = (f: FnKit): HirExpr => f.lambda("handler", {}, () => {});
const bool = (k: Kit): HirExpr => k.b.bool(true, SPAN);
const absent = (k: Kit, ty: TyId): HirExpr => k.b.none(k.t.option(ty), SPAN);
const classList = (k: Kit, parts: readonly ViewClassPart[], ty = k.styleClass): HirExpr => k.b.expr("view.classList", { parts }, ty, SPAN);
/** A newtype over the same integer as `StyleClass`. */
const color = (k: Kit): HirExpr => k.b.int(1n, k.t.newtypeOf(k.t.internNewtype("Color", k.t.i32, "color")), SPAN);

/** A style object with one absent property. */
function look(k: Kit, name: string, ty: TyId = k.t.f32): HirExpr {
  return k.object(object(k.t, [optional(name, ty)]), {});
}

/** A variable of type `noderef | undefined`. */
const box = (k: Kit, f: FnKit): HirExpr => k.local(f.var("box", absent(k, k.t.noderef)));

const hostCases: readonly RuleCase[] = [
  exprCase("view.classLit", "the type is a number", (k) => k.classLit("p-2"), (k) => k.b.expr("view.classLit", { text: "p-2" }, k.t.i32, SPAN)),
  exprCase("view.createNodeRef", "the type is a view", (k) => node(k), (k) => k.b.expr("view.createNodeRef", {}, k.t.view, SPAN)),
  exprCase("view.classList", "a part is a string", (k) => classList(k, [{ value: k.classLit("p-2"), when: bool(k) }]), (k) => classList(k, [{ value: k.str("p-2"), when: bool(k) }])),
  exprCase("view.classList", "a part is an option", (k) => classList(k, [{ value: k.classLit("p-2"), when: null }]), (k) => classList(k, [{ value: absent(k, k.styleClass), when: null }])),
  exprCase("view.classList", "a condition is a number", (k) => classList(k, []), (k) => classList(k, [{ value: k.classLit("p-2"), when: k.i32(1) }])),
  exprCase("view.classList", "the type is a string", (k) => classList(k, []), (k) => classList(k, [], k.t.str)),

  attrCase("host-attr", "a class is a string", (k) => classAttr(k.classLit("p-2")), (k) => classAttr(k.str("p-2"))),
  attrCase("host-attr", "a class is a color", (k) => classAttr(absent(k, k.styleClass)), (k) => classAttr(color(k))),
  attrCase("host-attr", "a bound class gives a string", (k, f) => classAttr(f.thunk("class", () => k.classLit("p-2")), true), (k, f) => classAttr(f.thunk("class", () => k.str("p-2")), true)),
  attrCase("host-attr", "an attribute is a node reference", (k) => propAttr("active", absent(k, k.t.bool)), (k) => propAttr("active", node(k))),
  attrCase("host-attr", "a handler is a number", (_, f) => eventAttr("press", handler(f)), (k) => eventAttr("press", k.i32(1))),
  attrCase("host-attr", "an optional handler is a number", (k) => eventAttr("press", absent(k, k.t.fn([], k.t.unit))), (k) => eventAttr("press", absent(k, k.t.i32))),
  attrCase("host-attr", "a style property is a view", (k) => styleAttr(styleProp("opacity", k.f32(1))), (k) => styleAttr(styleProp("opacity", k.solidText("a")))),
  attrCase("host-attr", "a spread of style properties is a number", (k) => styleAttr(styleSpread(look(k, "opacity"))), (k) => styleAttr(styleSpread(k.f32(1)))),
  attrCase("host-attr", "a spread has a property that is an object", (k) => styleAttr(styleSpread(look(k, "opacity"))), (k) => styleAttr(styleSpread(look(k, "opacity", object(k.t, [field("x", k.t.f32)]))))),
  attrCase("host-attr", "the target of ref is a number", (k) => refAttr(node(k)), (k) => refAttr(k.i32(1))),
  attrCase("host-attr", "the target of ref is an absent value and no place", (k, f) => refAttr(box(k, f)), (k) => refAttr(absent(k, k.t.noderef))),

  attrCase("deferred", "a bound class is evaluated in place", (k, f) => classAttr(f.thunk("class", () => k.classLit("p-2")), true), (k) => classAttr(k.classLit("p-2"), true)),
  attrCase("deferred", "a bound attribute is an arrow of the source", (k, f) => propAttr("active", f.thunk("active", () => bool(k)), true), (k, f) => propAttr("active", f.arrow("active", [], k.t.bool, () => bool(k)), true)),
  attrCase("deferred", "a bound handler is the handler itself", (_, f) => eventAttr("press", f.thunk("press", handler), true), (_, f) => eventAttr("press", handler(f), true)),
  attrCase("deferred", "a bound style property is evaluated in place", (k, f) => styleAttr(styleProp("opacity", f.thunk("opacity", () => k.f32(1)), true)), (k) => styleAttr(styleProp("opacity", k.f32(1), true))),
  attrCase("deferred", "a bound spread is evaluated in place", (k, f) => styleAttr(styleSpread(f.thunk("style", () => look(k, "opacity")), true)), (k) => styleAttr(styleSpread(look(k, "opacity"), true))),
  attrCase("deferred", "a handler that is evaluated in place is a thunk", (_, f) => eventAttr("press", handler(f)), (k, f) => eventAttr("press", f.thunk("press", () => k.b.unitLit(SPAN)))),

  named("vocab-attribute", "the element has no such attribute", withAttr((k) => propAttr("focusable", bool(k))), withAttr((k) => propAttr("src", k.str("a.png")))),
  named("vocab-event", "the element has no such event", withAttr((_, f) => eventAttr("press", handler(f))), withAttr((_, f) => eventAttr("delta", handler(f)))),
  named("vocab-style", "the style property does not exist", withAttr((k) => styleAttr(styleProp("opacity", k.f32(1)))), withAttr((k) => styleAttr(styleProp("sparkle", k.f32(1))))),
  named("vocab-style", "a property of a spread does not exist", withAttr((k) => styleAttr(styleSpread(look(k, "opacity")))), withAttr((k) => styleAttr(styleSpread(look(k, "sparkle"))))),
  named("vocab-animatable", "the property cannot be animated", (k) => animate(k, node(k)), (k) => animate(k, node(k), "sparkle")),
];

export const viewCases: readonly RuleCase[] = [...taskCases, ...hostCases];
