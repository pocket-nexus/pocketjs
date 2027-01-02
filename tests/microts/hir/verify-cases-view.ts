// Verifier cases for the operations of both dialects: `task.*`, `view.*` and host attributes.

import type { HirExprFields } from "../../../microts/compiler/hir/builder.ts";
import type { HirExpr } from "../../../microts/compiler/hir/nodes.ts";
import type { HostAttr, HostElement, ViewClassPart } from "../../../microts/compiler/hir/ops-view.ts";
import type { TyId } from "../../../microts/compiler/support/ids.ts";
import { hostVocab } from "../../../microts/compiler/hir/vocab.ts";
import type { FieldDef, NewtypeUnit } from "../../../microts/compiler/types/defs.ts";
import { field, literals, object, optional } from "../types/helpers.ts";
import { classAttr, eventAttr, type FnKit, Kit, propAttr, refAttr, SPAN, styleAttr, styleProp, styleSpread } from "./kit.ts";
import { exprCase, type RuleCase } from "./verify-kit.ts";

// Tasks

const wait = (k: Kit): TyId => k.t.task(k.t.unit);
const frames = (k: Kit, count: HirExpr = k.i32(1), ty: TyId = wait(k)): HirExpr => k.b.expr("task.frames", { count }, ty, SPAN);
const node = (k: Kit): HirExpr => k.b.expr("view.createNodeRef", {}, k.t.noderef, SPAN);

function join(k: Kit, value: TyId | null, discriminant = "kind", ...cancelled: FieldDef[]): HirExpr {
  const member = (tag: string, ...fields: FieldDef[]) => ({ tag, shape: k.t.internShape([field(discriminant, literals(k.t, tag)), ...fields]) });
  const done = member("done", ...(value === null ? [] : [field("value", value)]));
  return k.b.expr("task.join", { task: frames(k) }, k.t.task(k.t.unionOf(k.t.internUnion(discriminant, [done, member("cancelled", ...cancelled)]))), SPAN);
}

/** A number of a unit type. */
const quantity = (k: Kit, name: string, unit: NewtypeUnit): HirExpr => {
  const def = k.t.internNewtype(name, k.t.f32, unit);
  return k.b.coerce("newtype-wrap", k.f32(1), k.t.newtypeOf(def));
};

type AnimateFields = Partial<HirExprFields<"task.animate">>;
const animate = (k: Kit, target: HirExpr, prop = "opacity", fields: AnimateFields = {}, outcomes: readonly string[] = ["ended", "replaced", "dropped"]): HirExpr =>
  k.b.expr("task.animate", { node: target, prop, to: k.f32(1), options: null, ...fields }, k.t.task(literals(k.t, ...outcomes)), SPAN);
/** The options of a tween with one of them given. */
const timing = (options: Partial<NonNullable<AnimateFields["options"]>>): AnimateFields => ({ options: { duration: null, delay: null, easing: null, span: SPAN, ...options } });
const easing = (k: Kit, name: string): HirExpr => k.b.enumLit(k.t.internEnum([name]), name, SPAN);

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
  exprCase(
    "task.after",
    "the delay is a distance",
    (k) => k.b.expr("task.after", { ms: quantity(k, "Ms", "ms") }, wait(k), SPAN),
    (k) => k.b.expr("task.after", { ms: quantity(k, "Px", "px") }, wait(k), SPAN),
  ),
  exprCase("task.join", "the result holds another value", (k) => join(k, null), (k) => join(k, k.t.i32)),
  exprCase("task.join", "the members are told apart by another property", (k) => join(k, null), (k) => join(k, null, "state")),
  exprCase("task.join", "a cancelled task has a reason", (k) => join(k, null), (k) => join(k, null, "kind", field("reason", k.t.str))),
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
  exprCase("task.animate", "the outcome lacks a case", (k) => animate(k, node(k)), (k) => animate(k, node(k), "opacity", {}, ["ended", "replaced"])),
  exprCase("task.animate", "the duration is an angle", (k) => animate(k, node(k), "opacity", timing({ duration: quantity(k, "Ms", "ms") })), (k) => animate(k, node(k), "opacity", timing({ duration: quantity(k, "Deg", "deg") }))),
  exprCase("task.animate", "the easing is a string", (k) => animate(k, node(k), "opacity", timing({ easing: easing(k, "linear") })), (k) => animate(k, node(k), "opacity", timing({ easing: k.str("linear") }))),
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

/** An input handler with the attribute it requires. */
const input = (name: HostElement, first: (k: Kit) => HostAttr, second: (k: Kit, f: FnKit) => HostAttr): Build => (k, f) => k.b.expr("solid.element", { element: name, attrs: [first(k), second(k, f)], children: [] }, k.t.view, SPAN);
const word = (k: Kit, text: string): HirExpr => k.b.enumLit(k.t.internEnum([text]), text, SPAN);
const onButton = (second: (k: Kit, f: FnKit) => HostAttr): Build => input("ActionHandler", (k) => propAttr("button", k.i32(1)), second);
const onMotion = (value: string, second: (k: Kit, f: FnKit) => HostAttr): Build => input("MotionHandler", (k) => propAttr("value", word(k, value)), second);
const taking = (f: FnKit, ...params: TyId[]): HirExpr => f.lambda("handler", { params: params.map((ty, i) => [`p${i}`, ty]) }, () => {});

/** Values the vocabulary gives a type. Each pair differs in that type. */
const vocabCases: readonly RuleCase[] = [
  named("vocab-attribute", "a required attribute is missing", onButton((k) => propAttr("active", bool(k))), withAttr((k) => propAttr("active", bool(k)), "ActionHandler")),
  named("host-attr", "a bool attribute is a number", withAttr((k) => propAttr("focusable", bool(k))), withAttr((k) => propAttr("focusable", k.i32(1)))),
  named("host-attr", "a text attribute is a number", withAttr((k) => propAttr("debugName", k.str("a"))), withAttr((k) => propAttr("debugName", k.i32(1)))),
  named("host-attr", "a time is a distance", onButton((k) => propAttr("holdMs", quantity(k, "Ms", "ms"))), onButton((k) => propAttr("holdMs", quantity(k, "Px", "px")))),
  named("host-attr", "a button is a string", onButton((k) => propAttr("latched", bool(k))), withAttr((k) => propAttr("button", k.str("CIRCLE")), "ActionHandler")),
  named("host-attr", "an axis does not exist", withAttr((k) => propAttr("axis", word(k, "primary")), "AxisHandler"), withAttr((k) => propAttr("axis", word(k, "sparkle")), "AxisHandler")),
  named("host-attr", "a motion value does not exist", withAttr((k) => propAttr("value", word(k, "inclination")), "MotionHandler"), withAttr((k) => propAttr("value", word(k, "sparkle")), "MotionHandler")),
  named("host-attr", "a motion value is any string", withAttr((k) => propAttr("value", k.str("inclination")), "MotionHandler"), withAttr((k) => propAttr("value", k.text(k.str("inclination"))), "MotionHandler")),
  named("host-attr", "a handler takes another number of values", onButton((k, f) => eventAttr("press", taking(f, k.t.i32, k.t.i32))), onButton((k, f) => eventAttr("press", taking(f, k.t.i32)))),
  named("host-attr", "a handler takes values of another type", onButton((k, f) => eventAttr("press", taking(f, k.t.i32, k.t.i32))), onButton((k, f) => eventAttr("press", taking(f, k.t.f32, k.t.f32)))),
  named("host-attr", "a motion handler takes the values of another motion", onMotion("inclination", (k, f) => eventAttr("update", taking(f, k.t.f32, k.t.u8, k.t.u64))), onMotion("heading", (k, f) => eventAttr("update", taking(f, k.t.f32, k.t.u8, k.t.u64)))),
  named("host-attr", "a style property has another unit", withAttr((k) => styleAttr(styleProp("width", quantity(k, "Px", "px")))), withAttr((k) => styleAttr(styleProp("width", quantity(k, "Deg", "deg"))))),
  named("host-attr", "a number property is a name", withAttr((k) => styleAttr(styleProp("display", word(k, "flex")))), withAttr((k) => styleAttr(styleProp("opacity", word(k, "flex"))))),
  named("vocab-style", "another element has the style property", withAttr((k) => styleAttr(styleProp("width", k.f32(1)))), withAttr((k) => styleAttr(styleProp("width", k.f32(1))), "Text")),
  named("task.animate", "the target value has another unit", (k) => animate(k, node(k), "rotate", { to: quantity(k, "Deg", "deg") }), (k) => animate(k, node(k), "rotate", { to: quantity(k, "Px", "px") })),
  named("vocab-easing", "the easing does not exist", (k) => animate(k, node(k), "opacity", timing({ easing: easing(k, "linear") })), (k) => animate(k, node(k), "opacity", timing({ easing: easing(k, "sparkle") }))),
];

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
  attrCase("host-attr", "a handler is async", (_, f) => eventAttr("press", handler(f)), (_, f) => eventAttr("press", f.lambda("handler", { async: true }, () => {}))),
  attrCase("host-attr", "a handler has a result", (_, f) => eventAttr("press", handler(f)), (k, f) => eventAttr("press", f.arrow("handler", [], k.t.i32, () => k.i32(1)))),
  attrCase("host-attr", "the class is written as another attribute", (k) => classAttr(k.classLit("p-2")), (k) => propAttr("class", k.str("p-2"))),
  exprCase(
    "host-attr",
    "an attribute is given twice",
    input("View", (k) => propAttr("focusable", bool(k)), (k) => propAttr("debugName", k.str("a"))),
    input("View", (k) => propAttr("focusable", bool(k)), (k) => propAttr("focusable", bool(k))),
  ),
  attrCase("host-attr", "the target of ref is a constant", (k, f) => refAttr(box(k, f)), (k, f) => refAttr(k.local(f.const("box", absent(k, k.t.noderef))))),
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

export const viewCases: readonly RuleCase[] = [...taskCases, ...vocabCases, ...hostCases];
