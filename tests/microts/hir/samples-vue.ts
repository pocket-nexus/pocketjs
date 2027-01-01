import type { HirExpr } from "../../../microts/compiler/hir/nodes.ts";
import type { VueSfcInfo } from "../../../microts/compiler/hir/ops-vue.ts";
import type { TyId } from "../../../microts/compiler/support/ids.ts";
import { field, object, optional } from "../types/helpers.ts";
import { Kit, type Sample, SPAN } from "./kit.ts";
import { itemTy } from "./samples-core.ts";

const NO_MACROS: VueSfcInfo = { props: [], emits: [], models: [], slots: [], expose: [] };

/** The Vue operations the samples use more than once. */
class VueKit extends Kit {
  constructor() {
    super("vue");
  }

  refTy(value: TyId): TyId {
    return this.t.cell(value, "readwrite", "vue-ref");
  }

  ref(init: HirExpr): HirExpr {
    return this.b.expr("vue.ref", { init, shallow: false }, this.refTy(init.ty), SPAN);
  }

  value(ref: HirExpr, ty: TyId): HirExpr {
    return this.b.expr("vue.refValue", { ref }, ty, SPAN);
  }

  vueText(...parts: (string | HirExpr)[]): HirExpr {
    const text = parts.map((part) => (typeof part === "string" ? ({ kind: "text", value: part } as const) : ({ kind: "expr", value: part } as const)));
    return this.b.expr("vue.text", { parts: text }, this.t.view, SPAN);
  }

  textNode(...parts: (string | HirExpr)[]): HirExpr {
    return this.b.expr("vue.element", { element: "Text", attrs: [], children: [this.vueText(...parts)], show: null }, this.t.view, SPAN);
  }
}

/** A single-file component with a ref, a computed, `v-if`/`v-else` and `v-for`. */
export function vueCounter(): Sample {
  const k = new VueKit();
  const { t, b } = k;
  const { i32, str, view } = t;
  const item = itemTy(k);
  const propsTy = object(t, [field("title", str), optional("start", i32), field("items", t.array(item))], "CounterProps");
  const m = k.module("Counter");

  const vue: VueSfcInfo = {
    ...NO_MACROS,
    props: [
      { name: "title", ty: str, required: true, default: null, span: SPAN },
      { name: "start", ty: i32, required: false, default: k.i32(0), span: SPAN },
      { name: "items", ty: t.array(item), required: true, default: null, span: SPAN },
    ],
    emits: [{ event: "change", params: [i32], span: SPAN }],
  };
  const counter = m.fn("Counter", { role: "sfc-setup", exported: true, params: [["props", propsTy]], ret: view, vue }, (f, props) => {
    const count = f.const("count", k.ref(b.narrow("some", "flow", k.field(k.local(props), "start"), i32)));
    const read = () => k.value(k.local(count), i32);
    const get = f.thunk("get", i32, () => k.bin("mul", read(), k.i32(2)));
    const doubled = f.const("doubled", b.expr("vue.computed", { get, set: null }, t.cell(i32, "read", "vue-computed"), SPAN));
    const press = f.lambda("press", {}, (g) => {
      g.do(k.set(read(), k.i32(1), "add"));
      g.do(b.expr("vue.emit", { event: "change", args: [read()] }, t.unit, SPAN));
    });

    const row = f.local("item", item, "binder");
    const index = f.local("index", i32, "binder");
    const rows = b.expr(
      "vue.for",
      {
        source: k.field(k.local(props), "items"),
        sourceKind: "array",
        value: row,
        index,
        key: k.field(k.local(row), "id"),
        children: [k.textNode(k.local(index), ". ", k.field(k.local(row), "label"))],
      },
      view,
      SPAN,
    );
    const branches = [
      { cond: k.bin("gt", read(), k.i32(0)), children: [rows], span: SPAN },
      { cond: null, children: [k.textNode("Nothing yet")], span: SPAN },
    ];
    f.return(
      b.expr(
        "vue.element",
        {
          element: "View",
          attrs: [
            { kind: "class", value: k.classLit("p-2"), span: SPAN },
            { kind: "event", event: "press", handler: press, span: SPAN },
          ],
          children: [
            k.textNode(k.field(k.local(props), "title"), ": ", k.value(k.local(doubled), i32)),
            b.expr("vue.if", { branches }, view, SPAN),
          ],
          show: null,
        },
        view,
        SPAN,
      ),
    );
  });
  m.finish();
  return k.sample("vue-counter", { kind: "app", module: m.id, component: counter });
}

/** Two components and the Vue operations `vueCounter` does not use. */
export function vueForms(): Sample {
  const k = new VueKit();
  const { t, b } = k;
  const { i32, str, view, unit, bool } = t;
  const stop = t.fn([], unit);

  const fieldModule = k.module("Field");
  const slotProps = object(t, [field("size", i32)], "SlotProps");
  const fieldProps = object(t, [optional("label", str), field("modelValue", i32)], "FieldProps");
  const vue: VueSfcInfo = {
    props: [{ name: "label", ty: str, required: false, default: null, span: SPAN }],
    emits: [{ event: "submit", params: [], span: SPAN }],
    models: [{ name: "modelValue", ty: i32, required: true, default: null, span: SPAN }],
    slots: [{ name: "default", props: t.internShape([field("size", i32)]), span: SPAN }, { name: "footer", props: null, span: SPAN }],
    expose: [{ name: "version", value: k.i32(2), span: SPAN }],
  };
  const fieldDef = fieldModule.fn("Field", { role: "sfc-setup", exported: true, params: [["props", fieldProps]], ret: view, vue }, (f) => {
    const model = f.const("model", b.expr("vue.model", { name: "modelValue" }, t.cell(i32, "readwrite", "vue-computed"), SPAN));
    const theme = f.const("theme", b.expr("vue.inject", { key: { kind: "name", name: "theme" }, default: k.str("light") }, str, SPAN));
    const outlet = b.expr("vue.slotOutlet", { name: "default", props: [{ name: "size", value: k.value(k.local(model), i32), span: SPAN }], fallback: [k.textNode(k.local(theme))] }, view, SPAN);
    const footer = b.expr("vue.slotOutlet", { name: "footer", props: [], fallback: null }, view, SPAN);
    f.return(b.expr("vue.fragment", { children: [outlet, footer] }, view, SPAN));
  });
  fieldModule.finish();

  const m = k.module("App");
  const noProps = object(t, []);
  const stateTy = object(t, [field("open", bool)], "State");
  const app = m.fn("App", { role: "sfc-setup", exported: true, params: [["props", noProps]], ret: view, vue: NO_MACROS }, (f) => {
    const size = f.const("size", k.ref(k.i32(1)));
    const readSize = () => k.value(k.local(size), i32);
    const draft = b.expr("vue.ref", { init: null, shallow: true }, t.cell(t.option(str), "readwrite", "vue-shallow-ref"), SPAN);
    f.const("draft", draft);
    const initial = b.expr("object", { shape: t.internShape([field("open", bool)]), parts: [{ kind: "field", name: "open", value: b.bool(true, SPAN), span: SPAN }] }, stateTy, SPAN);
    const state = f.const("state", b.expr("vue.reactive", { value: initial, shallow: false }, stateTy, SPAN));
    const open = f.const("open", b.expr("vue.toRef", { source: k.local(state), key: "open" }, k.refTy(bool), SPAN));
    f.const("now", b.expr("vue.unref", { value: k.local(size), callGetters: true }, i32, SPAN));

    const set = f.lambda("set", { params: [["value", i32]] }, (g, value) => g.do(k.set(readSize(), k.local(value))));
    const get = f.thunk("get", i32, () => readSize());
    f.const("clamped", b.expr("vue.computed", { get, set }, t.cell(i32, "readwrite", "vue-computed"), SPAN));

    const changed = f.lambda("changed", { params: [["value", i32], ["old", i32]] }, (g, value) => g.do(k.log("size ", k.local(value))));
    f.const("stop", b.expr("vue.watch", { sources: [k.local(size)], single: true, callback: changed, immediate: true, once: false, deep: false, flush: "pre" }, stop, SPAN));
    const pair = t.tuple([i32, bool]);
    const either = f.lambda("either", { params: [["values", pair], ["old", pair]] }, (g) => g.do(k.log("changed")));
    f.do(b.expr("vue.watch", { sources: [k.local(size), k.local(open)], single: false, callback: either, immediate: false, once: true, deep: false, flush: "post" }, stop, SPAN));
    f.do(b.expr("vue.watchEffect", { fn: f.lambda("track", {}, (g) => g.do(k.log("size ", readSize()))), flush: "pre" }, stop, SPAN));
    f.do(b.expr("vue.provide", { key: { kind: "name", name: "theme" }, value: k.str("dark") }, unit, SPAN));
    const mounted = f.lambda("mounted", {}, (g) => g.do(b.expr("vue.nextTick", { fn: g.lambda("settled", {}, (h) => h.do(k.log("settled"))) }, t.task(unit), SPAN)));
    f.do(b.expr("vue.lifecycle", { hook: "mounted", fn: mounted }, unit, SPAN));

    const submit = f.lambda("submit", {}, (g) => g.do(k.set(k.field(k.local(state), "open"), b.bool(false, SPAN))));
    const content = f.lambda("content", { params: [["slot", slotProps]], ret: view }, (g, slot) => g.return(k.textNode("size ", k.field(k.local(slot), "size"))));
    const child = b.expr(
      "vue.component",
      {
        component: fieldDef,
        typeArgs: [],
        props: [{ name: "label", value: b.coerce("some", k.str("Size"), t.option(str)), span: SPAN }],
        models: [{ name: "modelValue", target: readSize(), span: SPAN }],
        listeners: [{ event: "submit", handler: submit, span: SPAN }],
        slots: [{ name: "default", content, span: SPAN }],
      },
      view,
      SPAN,
    );
    const dots = b.expr("vue.for", { source: readSize(), sourceKind: "range", value: null, index: null, key: null, children: [k.textNode(".")] }, view, SPAN);
    f.return(b.expr("vue.element", { element: "View", attrs: [], children: [child, dots], show: k.value(k.local(open), bool) }, view, SPAN));
  });
  m.finish(undefined, [fieldModule.id]);
  return k.sample("vue-forms", { kind: "app", module: m.id, component: app });
}
