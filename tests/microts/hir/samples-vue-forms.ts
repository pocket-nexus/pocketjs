import type { DefId, TyId } from "../../../microts/compiler/support/ids.ts";
import { field, object, optional } from "../types/helpers.ts";
import { classAttr, eventAttr, type ModuleKit, refAttr, type Sample, SPAN } from "./kit.ts";
import { NO_MACROS, VueKit } from "./samples-vue.ts";

interface Field {
  readonly def: DefId;
  readonly slotProps: TyId;
  readonly exposed: TyId;
}

/** Two components that use every form of binding between a parent and a child, and the rest of the reactivity API. */
export function vueForms(): Sample {
  const k = new VueKit();
  const { t, b } = k;
  const { i32, str, view, unit, bool } = t;
  const stop = t.fn([], unit);

  const fieldModule = k.module("Field");
  const child = fieldComponent(k, fieldModule);
  fieldModule.finish();

  const m = k.module("App");
  const stateTy = object(t, [field("open", bool)], "State");
  const app = k.component(m, "App", object(t, []), () => NO_MACROS, (f) => {
    const size = f.const("size", k.ref(k.i32(1)));
    const readSize = () => k.value(k.local(size));
    const name = f.const("name", k.ref(k.str("")));
    const readName = () => k.value(k.local(name));
    const draft = f.const("draft", b.expr("vue.ref", { init: null, shallow: true }, t.cell(t.option(str), "readwrite", "vue-shallow-ref"), SPAN));
    const box = f.const("box", k.emptyRef(t.option(t.noderef)));
    const control = f.const("control", k.emptyRef(t.option(child.exposed)));

    const created = b.expr("vue.reactive", { value: k.object(stateTy, { open: b.bool(true, SPAN) }), shallow: false }, t.cell(stateTy, "readwrite", "vue-reactive"), SPAN);
    const state = f.const("state", created);
    const readState = () => b.reactiveValue(k.local(state), SPAN);
    const open = f.const("open", b.expr("vue.toRef", { source: readState(), key: "open" }, k.refTy(bool), SPAN));

    const get = f.arrow("get", [], i32, readSize);
    const set = f.lambda("set", { params: [["value", i32]] }, (g, value) => g.do(k.set(readSize(), k.local(value))));
    f.const("clamped", b.expr("vue.computed", { get, set }, t.cell(i32, "readwrite", "vue-computed"), SPAN));

    // The first run has no old value.
    const changed = f.lambda("changed", { params: [["value", i32], ["old", t.option(i32)]] }, (g, value, old) => g.do(k.log("size ", k.local(value), " was ", k.local(old))));
    f.const("stop", b.expr("vue.watch", { sources: [k.local(size)], single: true, callback: changed, immediate: true, once: false, deep: false, flush: "pre" }, stop, SPAN));
    const pair = t.tuple([i32, bool]);
    const either = f.lambda("either", { params: [["values", pair], ["old", pair]] }, (g) => g.do(k.log("changed")));
    f.do(b.expr("vue.watch", { sources: [k.local(size), k.local(open)], single: false, callback: either, immediate: false, once: true, deep: false, flush: "post" }, stop, SPAN));
    const stateChanged = f.lambda("stateChanged", { params: [["value", stateTy], ["old", stateTy]] }, (g, value) => g.do(k.log("open ", k.field(k.local(value), "open"))));
    f.do(b.expr("vue.watch", { sources: [k.local(state)], single: true, callback: stateChanged, immediate: false, once: false, deep: true, flush: "pre" }, stop, SPAN));
    const track = f.lambda("track", {}, (g) => {
      g.do(k.log("size ", readSize()));
      g.do(b.expr("vue.onWatcherCleanup", { fn: g.lambda("cleanup", {}, (h) => h.do(k.log("again"))) }, unit, SPAN));
    });
    f.do(b.expr("vue.watchEffect", { fn: track, flush: "pre" }, stop, SPAN));
    f.do(b.expr("vue.provide", { key: { kind: "name", name: "theme" }, value: k.str("dark") }, unit, SPAN));
    const mounted = f.lambda("mounted", {}, (g) => g.do(b.expr("vue.nextTick", { fn: g.lambda("settled", {}, (h) => h.do(k.log("settled"))) }, t.task(unit), SPAN)));
    f.do(b.expr("vue.lifecycle", { hook: "mounted", fn: mounted }, unit, SPAN));

    const submit = f.fn("submit", {}, (g) => g.do(k.set(k.field(readState(), "open"), b.bool(false, SPAN))));
    const refresh = f.fn("refresh", {}, (g) => {
      g.do(k.set(k.value(k.local(draft)), k.some(k.str("draft"))));
      g.do(b.expr("vue.triggerRef", { ref: k.local(draft) }, unit, SPAN));
    });
    const shared = f.const("shared", k.object(object(t, [field("disabled", bool)]), { disabled: b.bool(true, SPAN) }));

    const isOpen = () => k.value(k.local(open));
    const scoped = f.arrow("default", [["slot", child.slotProps]], view, (g, slot) => k.textNode(g, "size ", () => k.field(k.local(slot), "size")));
    const footer = f.arrow("footer", [], view, (g) => k.textNode(g, "done"));
    // `v-model="name"`: the listener assigns what the event carries.
    const update = f.lambda("update", { params: [["$event", str]] }, (g, event) => g.do(k.set(readName(), k.local(event))));
    // <Field :key="size" v-bind="shared" label="Size" :size="size" v-model="name" class="m-2" @press="refresh"
    //        @submit="submit" ref="control" v-show="state.open">
    const component = b.expr(
      "vue.component",
      {
        component: child.def,
        typeArgs: [],
        key: f.thunk("key", readSize),
        props: [
          { kind: "spread", value: f.thunk("bind", () => k.local(shared)), span: SPAN },
          { kind: "prop", name: "label", value: k.some(k.str("Size")), bound: false, span: SPAN },
          { kind: "prop", name: "size", value: f.thunk("size", () => k.some(readSize())), bound: true, span: SPAN },
          { kind: "prop", name: "modelValue", value: f.thunk("modelValue", () => k.some(readName())), bound: true, span: SPAN },
        ],
        attrs: [classAttr(k.classLit("m-2")), eventAttr("press", k.lambda(refresh))],
        listeners: [
          { event: "submit", handler: k.lambda(submit), span: SPAN },
          { event: "update:modelValue", handler: update, span: SPAN },
        ],
        slots: [
          { name: "default", content: scoped, when: null, span: SPAN },
          { name: "footer", content: footer, when: f.thunk("when", isOpen), span: SPAN },
        ],
        show: f.thunk("show", () => k.field(readState(), "open")),
        ref: k.value(k.local(control)),
      },
      view,
      SPAN,
    );
    f.return(k.element("View", [refAttr(k.value(k.local(box)))], [component], { show: f.thunk("show", isOpen), key: f.thunk("key", readSize) }));
  });
  m.finish(undefined, [fieldModule.id]);
  return k.sample("vue-forms", { kind: "app", module: m.id, component: app });
}

/** The child of `vueForms`: a prop with each rule for an absent value, a model, slots and an exposed value. */
function fieldComponent(k: VueKit, m: ModuleKit): Field {
  const { t, b } = k;
  const { i32, str, view, bool } = t;
  const slotShape = t.internShape([field("size", i32), field("kind", str)], { name: "SlotProps" });
  const propsTy = object(t, [optional("label", str), field("disabled", bool), field("size", i32)], "FieldProps");
  const def = k.component(
    m,
    "Field",
    propsTy,
    (f) => ({
      props: [
        { name: "label", ty: str, required: false, absent: "none", default: null, span: SPAN },
        { name: "disabled", ty: bool, required: false, absent: "false", default: null, span: SPAN },
        { name: "size", ty: i32, required: false, absent: "default", default: f.thunk("size", () => k.i32(12)), span: SPAN },
      ],
      emits: [{ event: "submit", params: [], span: SPAN }],
      models: [{ name: "modelValue", ty: str, required: false, default: f.thunk("modelValue", () => k.str("")), span: SPAN }],
      slots: [
        { name: "default", props: slotShape, span: SPAN },
        { name: "footer", props: null, span: SPAN },
      ],
      expose: [{ name: "version", value: k.i32(2), span: SPAN }],
    }),
    (f, props) => {
      const model = f.const("model", b.expr("vue.model", { name: "modelValue" }, t.cell(str, "readwrite", "vue-computed"), SPAN));
      const theme = f.const("theme", b.expr("vue.inject", { key: { kind: "name", name: "theme" }, default: k.str("light") }, str, SPAN));

      // <slot :size="size" kind="field"><Text>{{ theme }} {{ model }}</Text></slot>
      const outlet = b.expr(
        "vue.slotOutlet",
        {
          name: "default",
          props: [
            { kind: "prop", name: "size", value: f.thunk("size", () => k.field(k.local(props), "size")), bound: true, span: SPAN },
            { kind: "prop", name: "kind", value: k.str("field"), bound: false, span: SPAN },
          ],
          fallback: f.thunk("fallback", (g) => k.textNode(g, () => k.local(theme), " ", () => k.value(k.local(model)))),
        },
        view,
        SPAN,
      );
      // <View v-if="$slots.footer" @press="emit('submit')"><slot name="footer" /></View>
      const press = (g: typeof f) => g.lambda("press", {}, (h) => h.do(b.expr("vue.emit", { event: "submit", args: [] }, t.unit, SPAN)));
      const footer = f.thunk("body", (g) => k.element("View", [eventAttr("press", press(g))], [b.expr("vue.slotOutlet", { name: "footer", props: [], fallback: null }, view, SPAN)]));
      const cond = f.thunk("cond", () => b.expr("vue.hasSlot", { name: "footer" }, bool, SPAN));
      f.return(b.expr("vue.fragment", { children: [outlet, b.expr("vue.if", { branches: [{ cond, body: footer, span: SPAN }] }, view, SPAN)] }, view, SPAN));
    },
  );
  return { def, slotProps: t.object(slotShape), exposed: object(t, [field("version", i32)]) };
}
