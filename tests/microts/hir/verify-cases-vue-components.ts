// Verifier cases for Vue components: what the macros declare, the events, models and slots
// of a component, and its use in the template of another.

import type { HirExprFields } from "../../../microts/compiler/hir/builder.ts";
import type { HirExpr } from "../../../microts/compiler/hir/nodes.ts";
import type { VueModelDecl, VuePropBind, VuePropDecl, VueSfcInfo, VueSlotContent } from "../../../microts/compiler/hir/ops-vue.ts";
import { hostVocab } from "../../../microts/compiler/hir/vocab.ts";
import type { TyId } from "../../../microts/compiler/support/ids.ts";
import { field, object, optional } from "../types/helpers.ts";
import { classAttr, eventAttr, FnKit, Kit, propAttr, refAttr, type Sample, SPAN } from "./kit.ts";
import { inFn, type RuleCase } from "./verify-kit.ts";

const NOTHING: VueSfcInfo = { props: [], emits: [], models: [], slots: [], expose: [] };
const text = (k: Kit): HirExpr => k.b.expr("vue.text", { parts: [] }, k.t.view, SPAN);

/** The type of the props object: a prop that can be absent is an optional property. */
function propsOf(k: Kit, { props }: VueSfcInfo): TyId {
  return object(k.t, props.map(({ name, ty, required, absent }) => field(name, ty, { optional: !required && absent === "none" })));
}

/** A component with the given macros. `body` runs before its template is returned. */
function sample(macros: (k: Kit, f: FnKit) => VueSfcInfo, body: (k: Kit, f: FnKit) => void = () => {}): Sample {
  const k = new Kit("vue");
  const m = k.module("App");
  const root = m.item("App", false, k.b.declareFn({ name: "App", module: m.id, span: SPAN, role: "sfc-setup", parent: null, async: false, exported: false }));
  const vue = macros(k, new FnKit(k, m.id, root));
  const props = propsOf(k, vue);
  k.b.setSignature(root, { typeParams: [], params: [props], ret: k.t.view });
  k.define(root, m.id, [["props", props]], vue, (f) => {
    body(k, f);
    f.return(text(k));
  });
  m.finish();
  return k.sample("component", { kind: "app", module: m.id, component: root });
}

// Macros

const withProp = (prop: (k: Kit, f: FnKit) => Pick<VuePropDecl, "ty" | "absent" | "default">) => (): Sample =>
  sample((k, f) => ({ ...NOTHING, props: [{ name: "start", required: false, span: SPAN, ...prop(k, f) }] }));

const withModel = (model: (k: Kit, f: FnKit) => Pick<VueModelDecl, "default">) => (): Sample =>
  sample((k, f) => ({ ...NOTHING, models: [{ name: "size", ty: k.t.i32, required: false, span: SPAN, ...model(k, f) }] }));

const zero = withProp((k, f) => ({ ty: k.t.i32, absent: "default", default: f.thunk("start", () => k.i32(0)) }));

const macroCases: readonly RuleCase[] = [
  { rule: "sfc-default", when: "a default has another type than the prop", valid: zero, broken: withProp((k, f) => ({ ty: k.t.i32, absent: "default", default: f.thunk("start", () => k.str("0")) })) },
  { rule: "sfc-default", when: "a default has another type than the model", valid: withModel((k, f) => ({ default: f.thunk("size", () => k.i32(0)) })), broken: withModel((k, f) => ({ default: f.thunk("size", () => k.str("0")) })) },
  { rule: "deferred", when: "the default of a prop is a value", valid: zero, broken: withProp((k) => ({ ty: k.t.i32, absent: "default", default: k.i32(0) })) },
  { rule: "deferred", when: "the default of a model is a value", valid: withModel(() => ({ default: null })), broken: withModel((k) => ({ default: k.i32(0) })) },
  { rule: "sfc-absent", when: "an absent value is the default and there is none", valid: zero, broken: withProp((k) => ({ ty: k.t.i32, absent: "default", default: null })) },
  { rule: "sfc-absent", when: "a default is never used", valid: withProp((k) => ({ ty: k.t.i32, absent: "none", default: null })), broken: withProp((k, f) => ({ ty: k.t.i32, absent: "none", default: f.thunk("start", () => k.i32(0)) })) },
  { rule: "sfc-absent", when: "an absent number is false", valid: withProp((k) => ({ ty: k.t.bool, absent: "false", default: null })), broken: withProp((k) => ({ ty: k.t.i32, absent: "false", default: null })) },
];

// Inside a component

/** What `Child` and `App` declare: one of everything. */
function declarations(k: Kit): VueSfcInfo {
  const { i32, str, bool } = k.t;
  return {
    props: [
      { name: "label", ty: str, required: true, absent: "none", default: null, span: SPAN },
      { name: "wide", ty: bool, required: false, absent: "false", default: null, span: SPAN },
    ],
    emits: [{ event: "change", params: [i32], span: SPAN }],
    models: [{ name: "size", ty: i32, required: true, default: null, span: SPAN }],
    slots: [
      { name: "row", props: k.t.internShape([field("index", i32)]), span: SPAN },
      { name: "footer", props: null, span: SPAN },
    ],
    expose: [{ name: "version", value: k.i32(2), span: SPAN }],
  };
}

/** A component that evaluates `build`. */
const inside = (build: (k: Kit, f: FnKit) => HirExpr) => (): Sample => sample(declarations, (k, f) => f.do(build(k, f)));

const emit = (k: Kit, event: string, ...args: HirExpr[]): HirExpr => k.b.expr("vue.emit", { event, args }, k.t.unit, SPAN);
const model = (k: Kit, name: string): HirExpr => k.b.expr("vue.model", { name }, k.t.cell(k.t.i32, "readwrite", "vue-computed"), SPAN);
const hasSlot = (k: Kit, name: string, ty = k.t.bool): HirExpr => k.b.expr("vue.hasSlot", { name }, ty, SPAN);
const outlet = (k: Kit, props: readonly VuePropBind[], fallback: HirExpr | null = null): HirExpr => k.b.expr("vue.slotOutlet", { name: "row", props, fallback }, k.t.view, SPAN);
const bind = (name: string, value: HirExpr, bound = false): VuePropBind => ({ kind: "prop", name, value, bound, span: SPAN });
const spread = (value: HirExpr): VuePropBind => ({ kind: "spread", value, span: SPAN });
/** A thunk of an object with one property. */
const oneProp = (k: Kit, f: FnKit, name: string, value: HirExpr): HirExpr => f.thunk("bind", () => k.object(object(k.t, [field(name, value.ty)]), { [name]: value }));

/** An expression in a function of a module, outside any component. */
function outside(build: (k: Kit) => HirExpr): Sample {
  return inFn((_, k) => build(k), {}, "vue");
}

const insideCases: readonly RuleCase[] = [
  { rule: "vue.emit", when: "the event is not declared", valid: inside((k) => emit(k, "change", k.i32(1))), broken: inside((k) => emit(k, "close")) },
  { rule: "vue.emit", when: "an argument has another type", valid: inside((k) => emit(k, "update:size", k.i32(1))), broken: inside((k) => emit(k, "change", k.str("1"))) },
  { rule: "vue.model", when: "the model is not declared", valid: inside((k) => model(k, "size")), broken: inside((k) => model(k, "color")) },
  { rule: "vue.hasSlot", when: "the slot is not declared", valid: inside((k) => hasSlot(k, "footer")), broken: inside((k) => hasSlot(k, "header")) },
  { rule: "vue.hasSlot", when: "the result is a view", valid: inside((k) => hasSlot(k, "row")), broken: inside((k) => hasSlot(k, "row", k.t.view)) },
  { rule: "vue.hasSlot", when: "the function is in no component", valid: inside((k, f) => f.arrow("has", [], k.t.bool, () => hasSlot(k, "footer"))), broken: () => outside((k) => hasSlot(k, "footer")) },
  { rule: "vue.slotOutlet", when: "the slot has no such prop", valid: inside((k) => outlet(k, [bind("index", k.i32(1))])), broken: inside((k) => outlet(k, [bind("color", k.i32(1))])) },
  { rule: "vue.slotOutlet", when: "a spread prop has another type", valid: inside((k, f) => outlet(k, [spread(oneProp(k, f, "index", k.i32(1)))])), broken: inside((k, f) => outlet(k, [spread(oneProp(k, f, "index", k.str("1")))])) },
  { rule: "vue.slotOutlet", when: "a prop of the slot is not given", valid: inside((k) => outlet(k, [bind("index", k.i32(1))])), broken: inside((k) => outlet(k, [])) },
  {
    rule: "vue.slotOutlet",
    when: "the function is in no component",
    // `defineSlots` is optional: a slot without a declaration takes any props.
    valid: inside((k) => k.b.expr("vue.slotOutlet", { name: "header", props: [bind("any", k.i32(1))], fallback: null }, k.t.view, SPAN)),
    broken: () => outside((k) => outlet(k, [])),
  },
  { rule: "vue.slotOutlet", when: "the fallback gives a string", valid: inside((k, f) => outlet(k, [bind("index", k.i32(0))], f.thunk("fallback", () => text(k)))), broken: inside((k, f) => outlet(k, [bind("index", k.i32(0))], f.thunk("fallback", () => k.str("a")))) },
  { rule: "deferred", when: "the fallback of a slot is a view", valid: inside((k, f) => outlet(k, [bind("index", k.i32(0))], f.thunk("fallback", () => text(k)))), broken: inside((k) => outlet(k, [bind("index", k.i32(0))], text(k))) },
];

// The use of a component

type ComponentFields = Partial<HirExprFields<"vue.component">>;

/** `App`, whose setup evaluates a `<Child>` with the given fields. */
const use = (fields: (k: Kit, f: FnKit) => ComponentFields, omit: readonly string[] = []) => (): Sample => {
  const k = new Kit("vue");
  const m = k.module("App");
  const setup = (vue: VueSfcInfo) => ({ role: "sfc-setup", params: [["props", propsOf(k, vue)]], ret: k.t.view, vue }) as const;
  const component = m.fn("Child", setup(declarations(k)), (f) => f.return(text(k)));
  const root = m.fn("App", setup(NOTHING), (f) => {
    const none = { component, typeArgs: [], listeners: [], slots: [], attrs: [], key: null, show: null, ref: null };
    const { props = [], ...rest } = fields(k, f);
    // What the child requires and the case does not name.
    const named = (name: string): boolean => omit.includes(name) || props.some((p) => p.kind === "prop" && p.name === name);
    const required = [...(named("label") ? [] : [bind("label", k.str(""))]), ...(named("size") ? [] : [bind("size", k.i32(0))])];
    f.do(k.b.expr("vue.component", { ...none, ...rest, props: [...required, ...props] }, k.t.view, SPAN));
    f.return(text(k));
  });
  m.finish();
  return k.sample("use", { kind: "app", module: m.id, component: root });
};

const handler = (f: FnKit, ...params: TyId[]): HirExpr => f.lambda("handler", { params: params.map((ty, i) => [`p${i}`, ty]) }, () => {});
const listen = (event: string, fn: HirExpr): ComponentFields => ({ listeners: [{ event, handler: fn, span: SPAN }] });
const prop = (...props: VuePropBind[]): ComponentFields => ({ props });
const content = (name: string, value: HirExpr, when: HirExpr | null = null): VueSlotContent => ({ name, content: value, when, span: SPAN });
/** Slot content that takes an object with the property `index` of each given type. */
const scoped = (k: Kit, f: FnKit, ...index: TyId[]): HirExpr => f.arrow("slot", index.map((ty, i) => [`p${i}`, object(k.t, [field("index", ty)])]), k.t.view, () => text(k));

/** A variable that holds an object with the property `name`, or nothing. */
const instance = (k: Kit, f: FnKit, name: string, ty = k.t.i32): HirExpr => k.local(f.var("child", k.b.none(k.t.option(object(k.t, [field(name, ty)])), SPAN)));

/** `<List<i32>>` whose slot has the prop `item: T`, with content that takes `{ item: ty }`. */
const genericSlot = (ty: (k: Kit) => TyId) => (): Sample => {
  const k = new Kit("vue");
  const m = k.module("App");
  const component = m.item("List", false, k.b.declareFn({ name: "List", module: m.id, span: SPAN, role: "sfc-setup", parent: null, async: false, exported: false }));
  const param = k.b.typeParam({ name: "T", span: SPAN, owner: component, constraint: null });
  const props = object(k.t, []);
  k.b.setSignature(component, { typeParams: [param], params: [props], ret: k.t.view });
  const slots = [{ name: "row", props: k.t.internShape([field("item", k.t.param(param))]), span: SPAN }];
  k.define(component, m.id, [["props", props]], { ...NOTHING, slots }, (f) => f.return(text(k)));
  const root = m.fn("App", { role: "sfc-setup", params: [["props", props]], ret: k.t.view, vue: NOTHING }, (f) => {
    const value = f.arrow("slot", [["props", object(k.t, [field("item", ty(k))])]], k.t.view, () => text(k));
    f.do(k.b.expr("vue.component", { component, typeArgs: [k.t.i32], props: [], listeners: [], slots: [content("row", value)], attrs: [], key: null, show: null, ref: null }, k.t.view, SPAN));
    f.return(text(k));
  });
  m.finish();
  return k.sample("generic-slot", { kind: "app", module: m.id, component: root });
};

const useCases: readonly RuleCase[] = [
  { rule: "vue.component", when: "a prop has another type", valid: use((k) => prop(bind("label", k.str("a")))), broken: use((k) => prop(bind("label", k.i32(1)))) },
  { rule: "vue.component", when: "a bound prop gives another type", valid: use((k, f) => prop(bind("label", f.thunk("label", () => k.str("a")), true))), broken: use((k, f) => prop(bind("label", f.thunk("label", () => k.i32(1)), true))) },
  { rule: "vue.component", when: "a required prop can be absent", valid: use((k) => prop(bind("wide", k.b.none(k.t.option(k.t.bool), SPAN)))), broken: use((k) => prop(bind("label", k.b.none(k.t.option(k.t.str), SPAN)))) },
  { rule: "vue.component", when: "a prop is not declared", valid: use((k) => prop(bind("size", k.i32(1)))), broken: use((k) => prop(bind("color", k.i32(1)))) },
  { rule: "vue.component", when: "a spread has a property that is not declared", valid: use((k, f) => prop(spread(oneProp(k, f, "label", k.str("a"))))), broken: use((k, f) => prop(spread(oneProp(k, f, "color", k.i32(1))))) },
  { rule: "vue.component", when: "a spread value is a number", valid: use((k, f) => prop(spread(oneProp(k, f, "label", k.str("a"))))), broken: use((k, f) => prop(spread(f.thunk("bind", () => k.i32(1))))) },
  { rule: "vue.component", when: "a required prop is not given", valid: use(() => ({})), broken: use(() => ({}), ["label"]) },
  { rule: "vue.component", when: "a required model is not given", valid: use(() => ({})), broken: use(() => ({}), ["size"]) },
  { rule: "vue.component", when: "a prop is written twice", valid: use((k) => prop(bind("wide", k.b.bool(true, SPAN)))), broken: use((k) => prop(bind("wide", k.b.bool(true, SPAN)), bind("wide", k.b.bool(true, SPAN)))) },
  {
    rule: "vue.component",
    when: "a spread may lack a required prop",
    valid: use((k, f) => prop(bind("label", k.str("a")), spread(f.thunk("bind", () => k.object(object(k.t, [optional("label", k.t.str)]), {}))))),
    broken: use((k, f) => prop(spread(f.thunk("bind", () => k.object(object(k.t, [optional("label", k.t.str)]), {})))), ["label"]),
  },
  {
    rule: "vue.component",
    when: "a spread replaces a required prop by an absent value",
    // The later part gives the value, and it is present.
    valid: use((k, f) => prop(spread(oneProp(k, f, "label", k.b.none(k.t.option(k.t.str), SPAN))), bind("label", k.str("a")))),
    broken: use((k, f) => prop(bind("label", k.str("a")), spread(oneProp(k, f, "label", k.b.none(k.t.option(k.t.str), SPAN))))),
  },
  { rule: "deferred", when: "a bound prop is a value", valid: use((k) => prop(bind("label", k.str("a")))), broken: use((k) => prop(bind("label", k.str("a"), true))) },
  { rule: "deferred", when: "a literal prop is a thunk", valid: use((k) => prop(bind("label", k.str("a")))), broken: use((k, f) => prop(bind("label", f.thunk("label", () => k.str("a"))))) },
  { rule: "deferred", when: "a spread is an object", valid: use((k, f) => prop(spread(oneProp(k, f, "label", k.str("a"))))), broken: use((k) => prop(spread(k.object(object(k.t, [field("label", k.t.str)]), { label: k.str("a") })))) },

  { rule: "vue.component", when: "a listener takes another type than the event gives", valid: use((k, f) => listen("change", handler(f, k.t.i32))), broken: use((k, f) => listen("change", handler(f, k.t.str))) },
  { rule: "vue.component", when: "a listener takes nothing of the event", valid: use((k, f) => listen("update:size", handler(f, k.t.i32))), broken: use((_, f) => listen("change", handler(f))) },
  { rule: "vue.component", when: "an event is not declared", valid: use(() => ({})), broken: use((_, f) => listen("close", handler(f))) },

  { rule: "vue.component", when: "slot content takes other props", valid: use((k, f) => ({ slots: [content("row", scoped(k, f, k.t.i32))] })), broken: use((k, f) => ({ slots: [content("row", scoped(k, f, k.t.str))] })) },
  { rule: "vue.component", when: "content of a slot with props takes nothing", valid: use((k, f) => ({ slots: [content("footer", scoped(k, f))] })), broken: use((k, f) => ({ slots: [content("row", scoped(k, f))] })) },
  { rule: "vue.component", when: "content of a slot without props takes some", valid: use((k, f) => ({ slots: [content("footer", scoped(k, f))] })), broken: use((k, f) => ({ slots: [content("footer", scoped(k, f, k.t.i32))] })) },
  { rule: "vue.component", when: "a slot has two contents", valid: use((k, f) => ({ slots: [content("row", scoped(k, f, k.t.i32)), content("footer", scoped(k, f))] })), broken: use((k, f) => ({ slots: [content("footer", scoped(k, f)), content("footer", scoped(k, f))] })) },
  { rule: "vue.component", when: "the slot of a generic component takes the props of another instance", valid: genericSlot((k) => k.t.i32), broken: genericSlot((k) => k.t.str) },
  {
    rule: "vue.component",
    when: "the condition of slot content is a number",
    valid: use((k, f) => ({ slots: [content("footer", scoped(k, f), f.thunk("when", () => k.b.bool(true, SPAN)))] })),
    broken: use((k, f) => ({ slots: [content("footer", scoped(k, f), f.thunk("when", () => k.i32(1)))] })),
  },
  {
    rule: "deferred",
    when: "the condition of slot content is a value",
    valid: use((k, f) => ({ slots: [content("footer", scoped(k, f), f.thunk("when", () => k.b.bool(true, SPAN)))] })),
    broken: use((k, f) => ({ slots: [content("footer", scoped(k, f), k.b.bool(true, SPAN))] })),
  },

  { rule: "vue.component", when: "an attribute is a prop of the component", valid: use((k) => ({ attrs: [propAttr("debugName", k.str("a"))] })), broken: use((k) => ({ attrs: [propAttr("label", k.str("a"))] })) },
  { rule: "vue.component", when: "an attribute is an event of the component", valid: use((_, f) => ({ attrs: [eventAttr("press", handler(f))] })), broken: use((k, f) => ({ attrs: [eventAttr("change", handler(f, k.t.i32))] })) },
  { rule: "vue.component", when: "ref is an attribute", valid: use((k) => ({ attrs: [classAttr(k.classLit("p-2"))] })), broken: use((k) => ({ attrs: [refAttr(k.b.expr("view.createNodeRef", {}, k.t.noderef, SPAN))] })) },
  { rule: "host-attr", when: "the class of a component is a string", valid: use((k) => ({ attrs: [classAttr(k.classLit("p-2"))] })), broken: use((k) => ({ attrs: [classAttr(k.str("p-2"))] })) },
  {
    rule: "vocab-event",
    when: "no element has the event",
    valid: use((_, f) => ({ attrs: [eventAttr("press", handler(f))] })),
    broken: use((_, f) => ({ attrs: [eventAttr("sparkle", handler(f))] })),
    options: { vocab: hostVocab },
  },

  { rule: "vue.component", when: "v-show tests a number", valid: use((k, f) => ({ show: f.thunk("show", () => k.b.bool(true, SPAN)) })), broken: use((k, f) => ({ show: f.thunk("show", () => k.i32(1)) })) },
  { rule: "deferred", when: "the key of a component is a value", valid: use((k, f) => ({ key: f.thunk("key", () => k.i32(1)) })), broken: use((k) => ({ key: k.i32(1) })) },
  { rule: "vue.component", when: "ref names no place", valid: use((k, f) => ({ ref: instance(k, f, "version") })), broken: use((k) => ({ ref: k.b.none(k.t.option(object(k.t, [field("version", k.t.i32)])), SPAN) })) },
  { rule: "vue.component", when: "the key of a component is a list", valid: use((k, f) => ({ key: f.thunk("key", () => k.i32(1)) })), broken: use((k, f) => ({ key: f.thunk("key", () => k.array(k.t.i32)) })) },
  { rule: "vue.component", when: "ref is a constant", valid: use((k, f) => ({ ref: instance(k, f, "version") })), broken: use((k, f) => ({ ref: k.local(f.const("child", k.b.none(k.t.option(object(k.t, [field("version", k.t.i32)])), SPAN))) })) },
  { rule: "vue.component", when: "ref holds an exposed value at another type", valid: use((k, f) => ({ ref: instance(k, f, "version") })), broken: use((k, f) => ({ ref: instance(k, f, "version", k.t.str) })) },
  { rule: "vue.component", when: "ref holds a value that is not exposed", valid: use((k, f) => ({ ref: instance(k, f, "version") })), broken: use((k, f) => ({ ref: instance(k, f, "color") })) },
];

export const vueComponentCases: readonly RuleCase[] = [...macroCases, ...insideCases, ...useCases];
