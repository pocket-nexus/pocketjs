import type { HirExpr } from "../../../microts/compiler/hir/nodes.ts";
import type { SolidMatch } from "../../../microts/compiler/hir/ops-solid.ts";
import { field, object, optional } from "../types/helpers.ts";
import { classAttr, eventAttr, Kit, propAttr, refAttr, type Sample, SPAN, styleAttr, styleProp } from "./kit.ts";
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
    const next = f.arrow("next", [["c", t.i32]], t.i32, (_, c) => k.bin("add", k.local(c), k.i32(1)));
    f.do(b.expr("solid.setSignal", { setter: k.global(setCount), value: next, updater: true }, t.i32, SPAN));
  });

  m.finish((f) => {
    const pair = f.const("pair", k.createSignal(k.i32(0)), "temp");
    f.add(b.globalInit(count, k.tupleField(k.local(pair), 0, getter), SPAN));
    f.add(b.globalInit(setCount, k.tupleField(k.local(pair), 1, k.setterTy(t.i32)), SPAN));
    const compute = f.arrow("compute", [["previous", t.option(t.i32)]], t.i32, () => k.bin("mul", k.call(k.global(count)), k.i32(2)));
    f.add(b.globalInit(doubled, b.expr("solid.createMemo", { compute, init: null, equals: { kind: "identity" } }, getter, SPAN), SPAN));
    const report = f.lambda("report", { params: [["previous", t.unit]] }, (g) => g.do(k.log("doubled ", k.call(k.global(doubled)))));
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
    f.return(k.textElement(f.insert(() => k.field(k.local(props), "label"))));
  });

  const app = m.fn("App", { exported: true, ret: t.view }, (f) => {
    const [items, setItems] = f.signal("items", "setItems", k.array(item, k.object(item, { id: k.i32(1), label: k.str("one") })));
    const clear = f.fn("clear", {}, (g) => g.do(k.setSignal(k.local(setItems), k.array(item))));

    const list = (g: typeof f): HirExpr => {
      const each = g.thunk("each", () => k.call(k.local(items)));
      const by = g.arrow("by", [["item", item]], t.i32, (_, it) => k.field(k.local(it), "id"));
      const children = g.arrow("row", [["item", t.fn([], item)], ["index", t.fn([], t.i32)]], t.view, (h, it) => {
        const label = h.thunk("label", () => k.field(k.call(k.local(it)), "label"));
        return b.expr("solid.component", { callee: k.fnRef(row), props: [{ kind: "prop", name: "label", value: label, getter: true, span: SPAN }] }, t.view, SPAN);
      });
      return b.expr("solid.for", { flavor: "keyed", each, by, fallback: null, children }, t.view, SPAN);
    };
    const when = f.thunk("when", () => k.bin("gt", k.length(k.call(k.local(items))), k.i32(0)));
    const children = f.thunk("children", list);
    const fallback = f.thunk("fallback", () => k.textElement(k.solidText("Empty")));
    const show = b.expr("solid.show", { when, keyed: false, fallback, children }, t.view, SPAN);
    const attrs = [classAttr(k.classLit("flex-col p-2")), styleAttr(styleProp("opacity", k.f32(1))), propAttr("focusable", b.bool(true, SPAN)), eventAttr("press", k.lambda(clear))];
    f.return(b.expr("solid.element", { element: "View", attrs, children: [show] }, t.view, SPAN));
  });
  m.finish();
  return k.sample("solid-list", { kind: "app", module: m.id, component: app });
}

/** The props helpers, contexts, effects with options and `Switch`. `solidRegions` has the other views. */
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
    const defaults = k.object(sizeProps, { size: k.some(k.i32(4)) });
    const merged = f.const("merged", b.expr("solid.mergeProps", { sources: [defaults, k.local(props)] }, panelProps, SPAN));
    const split = f.const("split", b.expr("solid.splitProps", { props: k.local(merged), groups: [["size"]] }, t.tuple([sizeProps, restProps]), SPAN), "temp");
    const rest = f.const("rest", k.tupleField(k.local(split), 1, restProps));
    const resolve = f.arrow("resolve", [], view, () => k.view(k.field(k.local(props), "children")));
    const content = f.const("content", b.expr("solid.children", { fn: resolve }, t.fn([], view), SPAN));
    const color = f.const("color", b.expr("solid.useContext", { context: k.global(theme) }, str, SPAN));
    const title = k.textElement(f.insert(() => k.field(k.local(rest), "title")), k.insert(k.local(color)));
    f.return(b.expr("solid.fragment", { children: [title, f.insert(() => k.call(k.local(content)))] }, view, SPAN));
  });

  const app = m.fn("App", { exported: true, ret: view }, (f) => {
    const [page, setPage] = f.signal("page", "setPage", k.i32(0));
    const equals = f.arrow("equals", [["a", i32], ["b", i32]], t.bool, (_, x, y) => k.bin("eq", k.local(x), k.local(y)));
    f.const("loose", b.expr("solid.createSignal", { init: null, equals: { kind: "never" } }, k.signalTy(t.option(i32)), SPAN));
    f.const("exact", b.expr("solid.createSignal", { init: k.i32(0), equals: { kind: "fn", fn: equals } }, k.signalTy(i32), SPAN));
    const selected = f.const("selected", b.expr("solid.createSelector", { source: k.local(page) }, t.fn([i32], t.bool), SPAN));

    const changed = f.lambda("changed", { params: [["value", i32], ["previousValue", t.option(i32)], ["previous", unit]] }, (g, value) => g.do(k.log("page ", k.local(value))));
    const on = b.expr("solid.on", { deps: [k.local(page)], single: true, fn: changed, defer: true }, t.fn([unit], unit), SPAN);
    f.do(b.expr("solid.createEffect", { flavor: "render", fn: on, init: null }, unit, SPAN));
    // createComputed((previous) => previous + page(), 0);
    const sum = f.arrow("sum", [["previous", i32]], i32, (_, previous) => k.bin("add", k.local(previous), k.call(k.local(page))));
    f.do(b.expr("solid.createEffect", { flavor: "computed", fn: sum, init: k.i32(0) }, unit, SPAN));

    // const go = () => { setPage(1); };
    const go = f.fn("go", {}, (g) => g.do(k.setSignal(k.local(setPage), k.i32(1))));
    f.do(b.expr("solid.onMount", { fn: f.lambda("mounted", {}, (g) => g.do(b.expr("solid.batch", { fn: k.lambda(go) }, unit, SPAN))) }, unit, SPAN));
    f.do(b.expr("solid.onCleanup", { fn: f.lambda("cleanup", {}, (g) => g.do(k.log("page ", b.expr("solid.untrack", { fn: k.local(page) }, i32, SPAN)))) }, unit, SPAN));

    const node = f.const("node", b.expr("view.createNodeRef", {}, t.noderef, SPAN));
    const child = (g: typeof f): HirExpr => {
      const pages = g.thunk("children", (h) => {
        const match = (index: number, src: string): SolidMatch => ({
          when: h.thunk("when", () => k.call(k.local(selected), k.i32(index))),
          keyed: false,
          children: h.thunk("children", () => b.expr("solid.element", { element: "Image", attrs: [refAttr(k.local(node)), propAttr("src", k.str(src))], children: [] }, view, SPAN)),
          span: SPAN,
        });
        const fallback = h.thunk("fallback", () => k.view(k.str("none")));
        return k.some(b.expr("solid.switch", { fallback, matches: [match(0, "./first.png"), match(1, "./second.png")] }, view, SPAN));
      });
      const props = [
        { kind: "prop", name: "title", value: k.str("Pages"), getter: false, span: SPAN },
        { kind: "prop", name: "children", value: pages, getter: true, span: SPAN },
      ] as const;
      return b.expr("solid.component", { callee: k.fnRef(panel), props }, view, SPAN);
    };
    f.return(b.expr("solid.provider", { context: k.global(theme), value: k.str("dark"), children: f.thunk("children", child) }, view, SPAN));
  });
  m.finish((f) => f.add(b.globalInit(theme, b.expr("solid.createContext", { default: k.str("light") }, contextTy, SPAN), SPAN)));
  return k.sample("solid-forms", { kind: "app", module: m.id, component: app });
}
