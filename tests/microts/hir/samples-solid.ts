import type { HirExpr } from "../../../microts/compiler/hir/nodes.ts";
import { field, object, optional } from "../types/helpers.ts";
import { Kit, type Sample, SPAN } from "./kit.ts";
import { itemTy } from "./samples-core.ts";

/** Module-level signals, a memo, an effect and an exported action. */
export function counter(): Sample {
  const k = new Kit("solid");
  const { t, b } = k;
  const getter = t.fn([], t.i32);
  const m = k.module("counter");
  const count = m.global("count", getter, { exported: true });
  const setCount = m.global("setCount", k.setterTy(t.i32));
  const doubled = m.global("doubled", getter);

  m.fn("increment", { exported: true }, (f) => {
    const next = f.lambda("next", { params: [["c", t.i32]], ret: t.i32 }, (g, c) => g.return(k.bin("add", k.local(c), k.i32(1))));
    f.do(b.expr("solid.setSignal", { setter: k.global(setCount), value: next, updater: true }, t.i32, SPAN));
  });

  m.finish((f) => {
    const pair = f.const("pair", k.createSignal(k.i32(0)), "temp");
    f.add(b.globalInit(count, k.tupleField(k.local(pair), 0, getter), SPAN));
    f.add(b.globalInit(setCount, k.tupleField(k.local(pair), 1, k.setterTy(t.i32)), SPAN));
    const compute = f.thunk("compute", t.i32, () => k.bin("mul", k.call(k.global(count)), k.i32(2)));
    f.add(b.globalInit(doubled, b.expr("solid.createMemo", { compute, init: null, equals: { kind: "identity" } }, getter, SPAN), SPAN));
    const report = f.lambda("report", {}, (g) => g.do(k.log("doubled ", k.call(k.global(doubled)))));
    f.do(b.expr("solid.createEffect", { flavor: "effect", fn: report, init: null }, t.unit, SPAN));
  });
  return k.sample("counter", { kind: "headless", module: m.id });
}

/** A component with host elements, `Show`, a keyed `For` and a child component. */
export function solidList(): Sample {
  const k = new Kit("solid");
  const { t, b } = k;
  const item = itemTy(k);
  const m = k.module("app");

  const rowProps = object(t, [field("label", t.str)], "RowProps");
  const row = m.fn("Row", { params: [["props", rowProps]], ret: t.view }, (f, props) => {
    f.return(k.textElement(k.insert(k.field(k.local(props), "label"))));
  });

  const app = m.fn("App", { exported: true, ret: t.view }, (f) => {
    const first = b.expr("object", { shape: t.internShape([field("id", t.i32), field("label", t.str)]), parts: [{ kind: "field", name: "id", value: k.i32(1), span: SPAN }, { kind: "field", name: "label", value: k.str("one"), span: SPAN }] }, item, SPAN);
    const [items, setItems] = f.signal("items", "setItems", b.expr("array", { parts: [{ kind: "item", value: first }] }, t.array(item), SPAN));
    const empty = b.expr("array", { parts: [] }, t.array(item), SPAN);
    const clear = f.lambda("clear", {}, (g) => g.do(b.expr("solid.setSignal", { setter: k.local(setItems), value: empty, updater: false }, t.array(item), SPAN)));
    const by = f.lambda("by", { params: [["item", item]], ret: t.i32 }, (g, it) => g.return(k.field(k.local(it), "id")));
    const children = f.lambda("children", { params: [["item", t.fn([], item)], ["index", t.fn([], t.i32)]], ret: t.view }, (g, it) => {
      const label = k.field(k.call(k.local(it)), "label");
      g.return(b.expr("solid.component", { callee: k.fnRef(row), typeArgs: [], props: [{ kind: "prop", name: "label", value: label, getter: true, span: SPAN }] }, t.view, SPAN));
    });
    const list = b.expr("solid.for", { flavor: "keyed", each: k.call(k.local(items)), by, fallback: null, children }, t.view, SPAN);
    const show = b.expr("solid.show", { when: k.bin("gt", k.length(k.call(k.local(items))), k.i32(0)), keyed: false, fallback: k.textElement(k.solidText("Empty")), children: list }, t.view, SPAN);
    f.return(
      b.expr(
        "solid.element",
        {
          element: "View",
          attrs: [
            { kind: "class", value: k.classLit("flex-col p-2"), span: SPAN },
            { kind: "style", entries: [{ prop: "opacity", value: k.f32(1), span: SPAN }], span: SPAN },
            { kind: "prop", name: "focusable", value: b.bool(true, SPAN), span: SPAN },
            { kind: "event", event: "press", handler: clear, span: SPAN },
          ],
          children: [show],
        },
        t.view,
        SPAN,
      ),
    );
  });
  m.finish();
  return k.sample("solid-list", { kind: "app", module: m.id, component: app });
}

/** The Solid operations the other samples do not use. */
export function solidForms(): Sample {
  const k = new Kit("solid");
  const { t, b } = k;
  const { view, unit, i32, str } = t;
  const contextTy = t.cell(str, "read", "context");
  const m = k.module("forms");
  const theme = m.global("theme", contextTy);

  const panelProps = object(t, [field("title", str), optional("size", i32), optional("children", view)], "PanelProps");
  const sizeProps = object(t, [optional("size", i32)]);
  const restProps = object(t, [field("title", str), optional("children", view)]);
  const panel = m.fn("Panel", { params: [["props", panelProps]], ret: view }, (f, props) => {
    const defaults = b.expr("object", { shape: t.internShape([optional("size", i32)]), parts: [{ kind: "field", name: "size", value: b.coerce("some", k.i32(4), t.option(i32)), span: SPAN }] }, sizeProps, SPAN);
    const merged = f.const("merged", b.expr("solid.mergeProps", { sources: [defaults, k.local(props)] }, panelProps, SPAN));
    const split = f.const("split", b.expr("solid.splitProps", { props: k.local(merged), groups: [["size"]] }, t.tuple([sizeProps, restProps]), SPAN));
    const rest = f.const("rest", k.tupleField(k.local(split), 1, restProps));
    const resolve = f.thunk("resolve", t.option(view), () => k.field(k.local(props), "children"));
    const content = f.const("content", b.expr("solid.children", { fn: resolve }, t.fn([], view), SPAN));
    const color = f.const("color", b.expr("solid.useContext", { context: k.global(theme) }, str, SPAN));
    const title = k.textElement(k.insert(k.field(k.local(rest), "title")), k.insert(k.local(color)));
    f.return(b.expr("solid.fragment", { children: [title, k.insert(k.call(k.local(content)))] }, view, SPAN));
  });

  const app = m.fn("App", { exported: true, ret: view }, (f) => {
    const [page, setPage] = f.signal("page", "setPage", k.i32(0));
    const equals = f.lambda("equals", { params: [["a", i32], ["b", i32]], ret: t.bool }, (g, x, y) => g.return(k.bin("eq", k.local(x), k.local(y))));
    f.const("loose", b.expr("solid.createSignal", { init: null, equals: { kind: "never" } }, k.signalTy(t.option(i32)), SPAN));
    f.const("exact", b.expr("solid.createSignal", { init: k.i32(0), equals: { kind: "fn", fn: equals } }, k.signalTy(i32), SPAN));
    const selected = f.const("selected", b.expr("solid.createSelector", { source: k.local(page) }, t.fn([i32], t.bool), SPAN));

    const changed = f.lambda("changed", { params: [["value", i32]] }, (g, value) => g.do(k.log("page ", k.local(value))));
    const on = b.expr("solid.on", { deps: [k.local(page)], single: true, fn: changed, defer: true }, t.fn([], unit), SPAN);
    f.do(b.expr("solid.createEffect", { flavor: "render", fn: on, init: null }, unit, SPAN));
    const go = f.const("go", f.lambda("go", {}, (g) => g.do(b.expr("solid.setSignal", { setter: k.local(setPage), value: k.i32(1), updater: false }, i32, SPAN))));
    f.do(b.expr("solid.onMount", { fn: f.lambda("mounted", {}, (g) => g.do(b.expr("solid.batch", { fn: k.local(go) }, unit, SPAN))) }, unit, SPAN));
    f.do(b.expr("solid.onCleanup", { fn: f.lambda("cleanup", {}, (g) => g.do(k.log("page ", b.expr("solid.untrack", { fn: k.local(page) }, i32, SPAN)))) }, unit, SPAN));

    const node = f.const("node", b.expr("view.createNodeRef", {}, t.noderef, SPAN));
    const image = () => b.expr(
      "solid.element",
      {
        element: "Image",
        attrs: [
          { kind: "ref", target: k.local(node), span: SPAN },
          { kind: "prop", name: "src", value: b.expr("view.imageLit", { path: "./logo.png" }, str, SPAN), span: SPAN },
        ],
        children: [],
      },
      view,
      SPAN,
    );
    const match = (index: number, children: HirExpr) => ({ when: k.call(k.local(selected), k.i32(index)), keyed: false, children, span: SPAN });
    const pages = b.expr("solid.switch", { fallback: k.solidText("none"), matches: [match(0, image()), match(1, image())] }, view, SPAN);
    const props = [
      { kind: "prop", name: "title", value: k.str("Pages"), getter: false, span: SPAN },
      { kind: "prop", name: "children", value: pages, getter: true, span: SPAN },
    ] as const;
    const child = b.expr("solid.component", { callee: k.fnRef(panel), typeArgs: [], props }, view, SPAN);
    f.return(b.expr("solid.provider", { context: k.global(theme), value: k.str("dark"), children: child }, view, SPAN));
  });
  m.finish((f) => f.add(b.globalInit(theme, b.expr("solid.createContext", { default: k.str("light") }, contextTy, SPAN), SPAN)));
  return k.sample("solid-forms", { kind: "app", module: m.id, component: app });
}
