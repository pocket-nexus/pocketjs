import type { HirExpr } from "../../../microts/compiler/hir/nodes.ts";
import type { HostAttr, HostElement } from "../../../microts/compiler/hir/ops-view.ts";
import type { VueSfcInfo } from "../../../microts/compiler/hir/ops-vue.ts";
import type { DefId, TyId } from "../../../microts/compiler/support/ids.ts";
import { field, object } from "../types/helpers.ts";
import { type Body, classAttr, eventAttr, FnKit, Kit, type ModuleKit, type ParamSpec, type Sample, SPAN, styleAttr, styleProp, styleSpread, type Value } from "./kit.ts";
import { itemTy } from "./samples-core.ts";

export const NO_MACROS: VueSfcInfo = { props: [], emits: [], models: [], slots: [], expose: [] };

/** The Vue operations the samples use more than once. `f` is the function around a template expression. */
export class VueKit extends Kit {
  constructor() {
    super("vue");
  }

  /** A single-file component. `macros` runs first, with the setup function as the parent of its defaults. */
  component(m: ModuleKit, name: string, props: TyId, macros: (f: FnKit) => VueSfcInfo, body: Body): DefId {
    const params: readonly ParamSpec[] = [["props", props]];
    const id = m.declare(name, { role: "sfc-setup", exported: true, params, ret: this.t.view });
    this.define(id, m.id, params, macros(new FnKit(this, m.id, id)), body);
    return id;
  }

  refTy(value: TyId): TyId {
    return this.t.cell(value, "readwrite", "vue-ref");
  }

  ref(init: HirExpr): HirExpr {
    return this.b.expr("vue.ref", { init, shallow: false }, this.refTy(init.ty), SPAN);
  }

  /** `ref<T>()` for an option type. */
  emptyRef(ty: TyId): HirExpr {
    return this.b.expr("vue.ref", { init: null, shallow: false }, this.refTy(ty), SPAN);
  }

  value(ref: HirExpr): HirExpr {
    return this.b.refValue(ref, SPAN);
  }

  /** Template text. A function is an interpolation, which the render function evaluates again. */
  vueText(f: FnKit, ...parts: (string | Value)[]): HirExpr {
    const text = parts.map((part) => (typeof part === "string" ? ({ kind: "text", value: part } as const) : ({ kind: "expr", value: f.thunk("text", part) } as const)));
    return this.b.expr("vue.text", { parts: text }, this.t.view, SPAN);
  }

  textNode(f: FnKit, ...parts: (string | Value)[]): HirExpr {
    return this.element("Text", [], [this.vueText(f, ...parts)]);
  }

  element(element: HostElement, attrs: readonly HostAttr[], children: readonly HirExpr[], { show = null, key = null }: { show?: HirExpr | null; key?: HirExpr | null } = {}): HirExpr {
    return this.b.expr("vue.element", { element, attrs, children, show, key }, this.t.view, SPAN);
  }
}

/** A single-file component with a ref, a computed, `v-if`/`v-else` and a keyed `v-for`. */
export function vueCounter(): Sample {
  const k = new VueKit();
  const { t, b } = k;
  const { i32, str, view } = t;
  const item = itemTy(k);
  // `start` has a default, so a read of it always yields a value.
  const propsTy = object(t, [field("title", str), field("start", i32), field("items", t.array(item))], "CounterProps");
  const m = k.module("Counter");

  const macros = (f: FnKit): VueSfcInfo => ({
    ...NO_MACROS,
    props: [
      { name: "title", ty: str, required: true, absent: "none", default: null, span: SPAN },
      { name: "start", ty: i32, required: false, absent: "default", default: f.thunk("start", () => k.i32(0)), span: SPAN },
      { name: "items", ty: t.array(item), required: true, absent: "none", default: null, span: SPAN },
    ],
    emits: [{ event: "change", params: [i32], span: SPAN }],
  });
  const counter = k.component(m, "Counter", propsTy, macros, (f, props) => {
    const prop = (name: string) => k.field(k.local(props), name);
    const count = f.const("count", k.ref(prop("start")));
    const read = () => k.value(k.local(count));
    const get = f.arrow("get", [], i32, () => k.bin("mul", read(), k.i32(2)));
    const doubled = f.const("doubled", b.expr("vue.computed", { get, set: null }, t.cell(i32, "read", "vue-computed"), SPAN));
    // function press() { count.value++; emit("change", count.value); }
    const press = f.fn("press", {}, (g) => {
      g.do(k.set(read(), k.i32(1), "add"));
      g.do(b.expr("vue.emit", { event: "change", args: [read()] }, t.unit, SPAN));
    });

    // <Text v-for="(item, index) in items" :key="item.id">{{ index }}. {{ item.label }}</Text>
    const list = (g: FnKit): HirExpr => {
      const row = g.arrow("row", [["item", item], ["index", i32]], view, (h, it, index) => k.textNode(h, () => k.local(index), ". ", () => k.field(k.local(it), "label")));
      const key = g.arrow("key", [["item", item], ["index", i32]], i32, (_, it) => k.field(k.local(it), "id"));
      return b.expr("vue.for", { source: g.thunk("source", () => prop("items")), sourceKind: "array", row, key }, view, SPAN);
    };
    const branches = [
      { cond: f.thunk("cond", () => k.bin("gt", read(), k.i32(0))), body: f.thunk("body", list), span: SPAN },
      { cond: null, body: f.thunk("body", (g) => k.textNode(g, "Nothing yet")), span: SPAN },
    ];
    const title = k.textNode(f, () => prop("title"), ": ", () => k.value(k.local(doubled)));
    f.return(k.element("View", [classAttr(k.classLit("p-2")), eventAttr("press", k.lambda(press))], [title, b.expr("vue.if", { branches }, view, SPAN)]));
  });
  m.finish();
  return k.sample("vue-counter", { kind: "app", module: m.id, component: counter });
}

/** A list whose rows write through their item, a chain of three conditions, a range and bound attributes. */
export function vueTasks(): Sample {
  const k = new VueKit();
  const { t, b } = k;
  const { i32, str, view, bool } = t;
  const task = object(t, [field("id", i32), field("text", str), field("done", bool)], "Task");
  const m = k.module("Tasks");
  const tasks = k.component(m, "Tasks", object(t, []), () => NO_MACROS, (f) => {
    const list = f.const("list", k.ref(k.array(task, k.object(task, { id: k.i32(1), text: k.str("one"), done: b.bool(false, SPAN) }))));
    const pages = f.const("pages", k.ref(k.i32(3)));
    const base = f.const("base", k.object(object(t, [field("gap", t.f32)]), { gap: k.f32(4) }));
    const items = () => k.value(k.local(list));
    const count = () => k.length(items());

    // <View v-for="task in list" :key="task.id" :class="['row', { done: task.done }]" @press="task.done = !task.done">
    const rows = (g: FnKit): HirExpr => {
      const row = g.arrow("row", [["task", task], ["index", i32]], view, (h, it) => {
        const done = () => k.field(k.local(it), "done");
        const flip = h.lambda("press", {}, (p) => p.do(k.set(done(), k.not(done()))));
        const classes = h.thunk("class", () => b.expr("view.classList", { parts: [{ value: k.classLit("row"), when: null }, { value: k.classLit("done"), when: done() }] }, k.styleClass, SPAN));
        return k.element("View", [classAttr(classes, true), eventAttr("press", flip)], [k.textNode(h, () => k.field(k.local(it), "text"))]);
      });
      const key = g.arrow("key", [["task", task], ["index", i32]], i32, (_, it) => k.field(k.local(it), "id"));
      return b.expr("vue.for", { source: g.thunk("source", items), sourceKind: "array", row, key }, view, SPAN);
    };
    const branches = [
      { cond: f.thunk("cond", () => k.bin("eq", count(), k.i32(0))), body: f.thunk("body", (g) => k.textNode(g, "Nothing to do")), span: SPAN },
      { cond: f.thunk("cond", () => k.bin("gt", count(), k.i32(9))), body: f.thunk("body", (g) => k.textNode(g, count, " tasks")), span: SPAN },
      { cond: null, body: f.thunk("body", rows), span: SPAN },
    ];
    // <Text v-for="page in pages">{{ page }}</Text>
    const dot = f.arrow("row", [["page", i32], ["index", i32]], view, (g, page) => k.textNode(g, () => k.local(page)));
    const dots = b.expr("vue.for", { source: f.thunk("source", () => k.value(k.local(pages))), sourceKind: "range", row: dot, key: null }, view, SPAN);

    // <View :style="[base, { opacity: list.length > 0 ? 1 : 0.5 }]">
    const opacity = f.thunk("opacity", () => k.cond(k.bin("gt", count(), k.i32(0)), k.f32(1), k.f32(0.5)));
    const style = styleAttr(styleSpread(f.thunk("style", () => k.local(base)), true), styleProp("opacity", opacity, true));
    f.return(k.element("View", [style], [b.expr("vue.if", { branches }, view, SPAN), dots]));
  });
  m.finish();
  return k.sample("vue-tasks", { kind: "app", module: m.id, component: tasks });
}
