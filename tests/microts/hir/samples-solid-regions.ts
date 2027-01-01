import type { SolidPropInit } from "../../../microts/compiler/hir/ops-solid.ts";
import { field, object, optional } from "../types/helpers.ts";
import { classAttr, eventAttr, type FnKit, Kit, propAttr, refAttr, type Sample, SPAN, styleAttr, styleProp, styleSpread } from "./kit.ts";
import { itemTy } from "./samples-core.ts";

/** The Solid views whose parts are deferred in different ways: conditions, lists, class lists, styles and a component with every form of prop. */
export function solidRegions(): Sample {
  const k = new Kit("solid");
  const { t, b } = k;
  const { view, unit, i32, str, bool } = t;
  const item = itemTy(k);
  const items = t.array(item);
  const look = object(t, [optional("opacity", t.f32), optional("gap", t.f32)], "Look");
  const m = k.module("regions");

  const cardProps = object(t, [field("title", str), field("look", look), optional("note", str), optional("onSelect", t.fn([], unit)), optional("children", view)], "CardProps");
  const card = m.fn("Card", { params: [["props", cardProps]], ret: view }, (f, props) => {
    const prop = (name: string) => k.field(k.local(props), name);
    // let box: NodeRef | undefined;
    const box = f.local("box", t.option(t.noderef), "let", true);
    f.add(b.let(box, null, SPAN));
    const mounted = f.lambda("mounted", {}, (g) => {
      const jump = g.block(() => g.do(b.expr("task.jump", { node: k.present(k.local(box)), prop: "opacity", value: k.f32(1) }, unit, SPAN)));
      g.add(b.stmt("if", { cond: k.isSome(k.local(box)), then: jump, else: null }, SPAN));
    });
    f.do(b.expr("solid.onMount", { fn: mounted }, unit, SPAN));

    // {props.note && <Text>{props.note}</Text>}
    const test = f.thunk("test", () => {
      const nonEmpty = k.bin("ne", k.present(prop("note")), k.str(""));
      return b.expr("logical", { op: "and", left: k.isSome(prop("note")), right: nonEmpty }, bool, SPAN);
    });
    const note = b.expr("solid.cond", { test, then: f.thunk("then", (g) => k.textElement(g.insert(() => k.present(prop("note"))))), else: null }, view, SPAN);

    const attrs = [
      refAttr(k.local(box)),
      styleAttr(styleSpread(f.thunk("style", () => prop("look")), true), styleProp("zIndex", k.i32(1))),
      eventAttr("press", f.thunk("press", () => prop("onSelect")), true),
    ];
    const children = [k.textElement(f.insert(() => prop("title"))), note, f.insert(() => prop("children"))];
    f.return(b.expr("solid.element", { element: "View", attrs, children }, view, SPAN));
  });

  const app = m.fn("App", { exported: true, ret: view }, (f) => {
    const optionalSignal = (get: string, set: string, value: typeof item) =>
      f.signalPair(get, set, value, b.expr("solid.createSignal", { init: null, equals: { kind: "identity" } }, k.signalTy(value), SPAN));
    const [list] = optionalSignal("list", "setList", t.option(items));
    const [current] = optionalSignal("current", "setCurrent", t.option(item));
    const [on, setOn] = f.signal("on", "setOn", b.bool(false, SPAN));
    const isOn = () => k.call(k.local(on));
    const heading = f.const("heading", k.str("Cards"));
    const base = f.const("base", k.object(look, { gap: k.some(k.f32(4)) }));
    const extra = f.const("extra", k.object(object(t, [field("note", str)]), { note: k.str("new") }));
    // const toggle = () => { setOn(!on()); };
    const toggle = f.fn("toggle", {}, (g) => g.do(k.setSignal(k.local(setOn), k.not(isOn()))));

    // <For each={list()}>{(item, index) => <Text>{index()}{item.label}</Text>}</For>
    const stable = f.arrow("row", [["item", item], ["index", t.fn([], i32)]], view, (g, it, index) =>
      k.textElement(g.insert(() => k.call(k.local(index))), g.insert(() => k.field(k.local(it), "label"))),
    );
    const forItems = b.expr("solid.for", { flavor: "for", each: f.thunk("each", () => k.call(k.local(list))), by: null, fallback: f.thunk("fallback", () => k.textElement(k.solidText("Empty"))), children: stable }, view, SPAN);

    // <Index each={list() ?? []}>{(item, index) => <Text>{index}{item().label}</Text>}</Index>
    const positional = f.arrow("row", [["item", t.fn([], item)], ["index", i32]], view, (g, it, index) =>
      k.textElement(k.insert(k.local(index)), g.insert(() => k.field(k.call(k.local(it)), "label"))),
    );
    const forPositions = b.expr("solid.for", { flavor: "index", each: f.thunk("each", () => k.coalesce(k.call(k.local(list)), k.array(item))), by: null, fallback: null, children: positional }, view, SPAN);

    // <Show when={current()} keyed>{(item) => <Text>{item.label}</Text>}</Show>
    const when = (g: FnKit) => g.thunk("when", () => k.call(k.local(current)));
    const ofValue = f.arrow("children", [["item", item]], view, (g, it) => k.textElement(g.insert(() => k.field(k.local(it), "label"))));
    const show = b.expr("solid.show", { when: when(f), keyed: true, fallback: null, children: ofValue }, view, SPAN);

    // <Switch><Match when={current()}>{(item) => <Text>{item().label}</Text>}</Match></Switch>
    const ofAccessor = f.arrow("children", [["item", t.fn([], item)]], view, (g, it) => k.textElement(g.insert(() => k.field(k.call(k.local(it)), "label"))));
    const choice = b.expr("solid.switch", { fallback: null, matches: [{ when: when(f), keyed: false, children: ofAccessor, span: SPAN }] }, view, SPAN);

    // {on() ? <Text>on</Text> : "off"}
    const state = b.expr(
      "solid.cond",
      { test: f.thunk("test", isOn), then: f.thunk("then", () => k.textElement(k.solidText("on"))), else: f.thunk("else", () => k.view(k.str("off"))) },
      view,
      SPAN,
    );

    // <Card title={current()?.label ?? heading} look={base} onSelect={toggle} {...extra}>{on() && <Text>on</Text>}</Card>
    const title = f.thunk("title", (g) => {
      const value = g.local("value", item, "binder");
      return k.coalesce(b.optChain(k.call(k.local(current)), value, k.field(k.local(value), "label"), SPAN), k.local(heading));
    });
    const content = f.thunk("children", (g) =>
      k.some(b.expr("solid.cond", { test: g.thunk("test", isOn), then: g.thunk("then", () => k.textElement(k.solidText("on"))), else: null }, view, SPAN)),
    );
    const props: SolidPropInit[] = [
      { kind: "prop", name: "title", value: title, getter: true, span: SPAN },
      { kind: "prop", name: "look", value: k.local(base), getter: false, span: SPAN },
      { kind: "prop", name: "onSelect", value: k.some(k.lambda(toggle)), getter: false, span: SPAN },
      { kind: "spread", value: k.local(extra), span: SPAN },
      { kind: "prop", name: "children", value: content, getter: true, span: SPAN },
    ];
    const child = b.expr("solid.component", { callee: k.fnRef(card), props }, view, SPAN);

    // <ActionHandler button={BTN.CIRCLE} active={on()} onPress={(pressed) => { setOn(pressed === 0); }} />
    const pressed = f.lambda("pressed", { params: [["pressed", i32], ["buttons", i32]] }, (g, mask) => g.do(k.setSignal(k.local(setOn), k.bin("eq", k.local(mask), k.i32(0)))));
    const input = b.expr("solid.element", { element: "ActionHandler", attrs: [propAttr("button", k.i32(0x2000)), propAttr("active", f.thunk("active", isOn), true), eventAttr("press", pressed)], children: [] }, view, SPAN);

    const classes = f.thunk("class", () =>
      b.expr("view.classList", { parts: [{ value: k.classLit("p-2"), when: null }, { value: k.classLit("bg-active"), when: isOn() }] }, k.styleClass, SPAN),
    );
    const opacity = f.thunk("opacity", () => k.cond(isOn(), k.f32(1), k.f32(0.5)));
    const attrs = [classAttr(classes, true), styleAttr(styleSpread(k.local(base)), styleProp("opacity", opacity, true)), propAttr("debugName", k.local(heading)), eventAttr("press", k.lambda(toggle))];
    const children = [k.textElement(k.insert(k.local(heading))), input, forItems, forPositions, show, choice, state, child];
    f.return(b.expr("solid.element", { element: "View", attrs, children }, view, SPAN));
  });
  m.finish();
  return k.sample("solid-regions", { kind: "app", module: m.id, component: app });
}
