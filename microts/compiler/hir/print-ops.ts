// Dialect operations of the HIR text form.
//
// An operation is a call: positional operands, then the remaining payload in braces
// with the names of the node's fields. A variant of an operation is in angle brackets.
// In a brace list `bind name: value` is a value that is evaluated again when what it read
// has changed. Names the compiler gives a part (`v-key`) are no identifiers, so they are
// told from the props and attributes around them. View content follows the call: children in `[ … ]` and alternatives in `{ … }`, one
// per line.

import { unreachable } from "../support/assert.ts";
import type { HirExpr } from "./nodes.ts";
import type { SolidEquals, SolidExpr, SolidPropInit } from "./ops-solid.ts";
import type { TaskExpr } from "./ops-task.ts";
import type { HostAttr, HostStyleEntry, ViewClassPart, ViewExpr } from "./ops-view.ts";
import type { VueComponentExpr, VueExpr, VueInjectionKey, VuePropBind, VueSlotContent } from "./ops-vue.ts";
import type { BodyPrinter } from "./print-body.ts";
import { propertyKey, quote } from "./print-text.ts";

/** An entry of a brace list: a value that is printed after `label: `, or the label alone. */
interface Entry {
  readonly label: string;
  readonly value?: HirExpr | (() => void);
  readonly bound?: boolean;
}

/** An entry that is left out when it is null. */
type Optional = Entry | null;

export function printOp(p: BodyPrinter, expr: TaskExpr | ViewExpr | SolidExpr | VueExpr): void {
  const { w } = p;
  switch (expr.kind) {
    case "task.frames":
      return call(p, expr.kind, [expr.count]);
    case "task.after":
      return call(p, expr.kind, [expr.ms]);
    case "task.until":
      return call(p, expr.kind, [expr.predicate]);
    case "task.join":
      return call(p, expr.kind, [expr.task]);
    case "task.all":
    case "task.any":
      return call(p, expr.kind, expr.members);
    case "task.cancel":
      return call(p, expr.kind, [expr.target]);
    case "task.animate": {
      const { options } = expr;
      const name = `${expr.kind}<${expr.prop}>`;
      if (options === null) return call(p, name, [expr.node, expr.to]);
      w.write(`${name}(`);
      p.exprs([expr.node, expr.to]);
      w.write(", ");
      braces(p, [opt("duration", options.duration), opt("easing", options.easing), opt("delay", options.delay)].filter((e) => e !== null));
      w.write(")");
      return;
    }
    case "task.jump":
      return call(p, `${expr.kind}<${expr.prop}>`, [expr.node, expr.value]);

    case "view.classLit":
      w.write(`${expr.kind}(${quote(expr.text)})`);
      return;
    case "view.classList":
      w.write(`${expr.kind}(`);
      w.join(expr.parts, ", ", (part) => classPart(p, part));
      w.write(")");
      return;
    case "view.createNodeRef":
      return call(p, expr.kind, []);

    case "solid.createSignal":
      return call(p, expr.kind, list(expr.init), [equals(expr.equals)]);
    case "solid.setSignal":
      return call(p, expr.kind, [expr.setter, expr.value], [flag("updater", expr.updater)]);
    case "solid.createMemo":
      return call(p, expr.kind, [expr.compute], [opt("init", expr.init), equals(expr.equals)]);
    case "solid.createEffect":
      return call(p, `${expr.kind}<${expr.flavor}>`, [expr.fn], [opt("init", expr.init)]);
    case "solid.on": {
      const deps: Optional = { label: "deps", value: () => bracketed(p, expr.deps) };
      return expr.single
        ? call(p, expr.kind, [...expr.deps, expr.fn], [flag("defer", expr.defer)])
        : call(p, expr.kind, [expr.fn], [deps, flag("defer", expr.defer)]);
    }
    case "solid.batch":
    case "solid.untrack":
    case "solid.onMount":
    case "solid.onCleanup":
    case "solid.children":
      return call(p, expr.kind, [expr.fn]);
    case "solid.createContext":
      return call(p, expr.kind, list(expr.default));
    case "solid.useContext":
      return call(p, expr.kind, [expr.context]);
    case "solid.mergeProps":
      return call(p, expr.kind, expr.sources);
    case "solid.splitProps": {
      const keys = expr.groups.map((group) => `[${group.map(quote).join(", ")}]`).join(", ");
      return call(p, expr.kind, [expr.props], [{ label: "groups", value: () => void w.write(`[${keys}]`) }]);
    }
    case "solid.createSelector":
      return call(p, expr.kind, [expr.source]);
    case "solid.element":
      call(p, `${expr.kind}<${expr.element}>`, [], attrs(p, expr.attrs));
      return children(p, expr.children);
    case "solid.text":
      w.write(`${expr.kind}(${quote(expr.value)})`);
      return;
    case "solid.insert":
      return call(p, expr.bound ? "solid.insert<bound>" : expr.kind, [expr.value]);
    case "solid.cond":
      call(p, expr.kind, [expr.test]);
      return alternatives(p, [{ label: "then", value: expr.then }, opt("else", expr.else)]);
    case "solid.fragment":
    case "vue.fragment":
      w.write(expr.kind);
      return children(p, expr.children, true);
    case "solid.component":
      return call(p, expr.kind, [expr.callee], expr.props.map(solidProp));
    case "solid.show":
      call(p, keyed(expr.kind, expr.keyed), [expr.when]);
      return alternatives(p, [{ label: "children", value: expr.children }, opt("fallback", expr.fallback)]);
    case "solid.switch":
      w.write(expr.kind);
      return alternatives(p, [
        ...expr.matches.map((match) => () => {
          call(p, keyed("match", match.keyed), [match.when]);
          alternatives(p, [{ label: "children", value: match.children }]);
        }),
        opt("fallback", expr.fallback),
      ]);
    case "solid.for":
      call(p, `${expr.kind}<${expr.flavor}>`, [expr.each], [opt("by", expr.by)]);
      return alternatives(p, [{ label: "children", value: expr.children }, opt("fallback", expr.fallback)]);
    case "solid.provider":
      call(p, expr.kind, [expr.context, expr.value]);
      return alternatives(p, [{ label: "children", value: expr.children }]);

    case "vue.ref":
      return call(p, expr.shallow ? "vue.ref<shallow>" : expr.kind, list(expr.init));
    case "vue.refValue":
    case "vue.triggerRef":
      return call(p, expr.kind, [expr.ref]);
    case "vue.computed":
      return call(p, expr.kind, [expr.get], [opt("set", expr.set)]);
    case "vue.reactive":
      return call(p, expr.shallow ? "vue.reactive<shallow>" : expr.kind, [expr.value]);
    case "vue.reactiveValue":
      return call(p, expr.kind, [expr.reactive]);
    case "vue.toRef":
      return call(p, expr.kind, [expr.source], [{ label: "key", value: () => void w.write(quote(expr.key)) }]);
    case "vue.watch": {
      const entries = [flag("immediate", expr.immediate), flag("once", expr.once), flag("deep", expr.deep)];
      const name = `${expr.kind}<${expr.flush}>`;
      return expr.single
        ? call(p, name, [...expr.sources, expr.callback], entries)
        : call(p, name, [expr.callback], [{ label: "sources", value: () => bracketed(p, expr.sources) }, ...entries]);
    }
    case "vue.watchEffect":
      return call(p, `${expr.kind}<${expr.flush}>`, [expr.fn]);
    case "vue.onWatcherCleanup":
      return call(p, expr.kind, [expr.fn]);
    case "vue.provide":
      return call(p, `${expr.kind}<${injectionKey(p, expr.key)}>`, [expr.value]);
    case "vue.inject":
      return call(p, `${expr.kind}<${injectionKey(p, expr.key)}>`, list(expr.default));
    case "vue.nextTick":
      return call(p, expr.kind, list(expr.fn));
    case "vue.lifecycle":
      return call(p, `${expr.kind}<${expr.hook}>`, [expr.fn]);
    case "vue.emit":
      return call(p, `${expr.kind}<${quote(expr.event)}>`, expr.args);
    case "vue.model":
    case "vue.hasSlot":
      w.write(`${expr.kind}(${quote(expr.name)})`);
      return;
    case "vue.element":
      call(p, `${expr.kind}<${expr.element}>`, [], [opt("v-key", expr.key), ...attrs(p, expr.attrs), opt("v-show", expr.show)]);
      return children(p, expr.children);
    case "vue.text":
      w.write(`${expr.kind}(`);
      p.template(expr.parts);
      w.write(")");
      return;
    case "vue.if":
      w.write(expr.kind);
      return alternatives(
        p,
        expr.branches.map((branch) => () => {
          if (branch.cond === null) w.write("else");
          else call(p, "branch", [branch.cond]);
          w.write(": ");
          p.expr(branch.body);
        }),
      );
    case "vue.for":
      return call(p, `${expr.kind}<${expr.sourceKind}>`, [expr.source, expr.row], [opt("key", expr.key)]);
    case "vue.component":
      w.write(`${expr.kind}(${p.def(expr.component)}${p.typeArgs(expr.typeArgs)}`);
      return callEnd(p, true, componentBindings(p, expr));
    case "vue.slotOutlet":
      w.write(`${expr.kind}(${quote(expr.name)}`);
      callEnd(p, true, expr.props.map(vueProp));
      if (expr.fallback !== null) alternatives(p, [{ label: "fallback", value: expr.fallback }]);
      return;
    default:
      return unreachable(expr, "dialect operation");
  }
}

// ------------------------------------------------------------------------------------
// Payloads
// ------------------------------------------------------------------------------------

function equals(equals: SolidEquals): Optional {
  switch (equals.kind) {
    case "identity":
      return null;
    case "never":
      return { label: "equals: never" };
    case "fn":
      return { label: "equals", value: equals.fn };
    default:
      return unreachable(equals, "equals option");
  }
}

function classPart(p: BodyPrinter, { value, when }: ViewClassPart): void {
  p.expr(value);
  if (when === null) return;
  p.w.write(" when ");
  p.expr(when);
}

/** An event is `@name`, so that it cannot be taken for an attribute. */
function attrs(p: BodyPrinter, list: readonly HostAttr[]): Entry[] {
  return list.map((attr) => {
    switch (attr.kind) {
      case "class":
        return { label: "class", value: attr.value, bound: attr.bound };
      case "style":
        return { label: "style", value: () => braces(p, attr.entries.map(styleEntry)) };
      case "prop":
        return { label: propertyKey(attr.name), value: attr.value, bound: attr.bound };
      case "event":
        return { label: `@${propertyKey(attr.event)}`, value: attr.handler, bound: attr.bound };
      case "ref":
        return { label: "ref", value: attr.target };
      default:
        return unreachable(attr, "host attribute");
    }
  });
}

function styleEntry(entry: HostStyleEntry): Entry {
  switch (entry.kind) {
    case "prop":
      return { label: propertyKey(entry.prop), value: entry.value, bound: entry.bound };
    case "spread":
      return { label: "...", value: entry.value, bound: entry.bound };
    default:
      return unreachable(entry, "style entry");
  }
}

function solidProp(prop: SolidPropInit): Entry {
  switch (prop.kind) {
    case "prop":
      return { label: `${prop.getter ? "get " : ""}${propertyKey(prop.name)}`, value: prop.value };
    case "spread":
      return { label: "...", value: prop.value };
    default:
      return unreachable(prop, "Solid prop");
  }
}

function vueProp(prop: VuePropBind): Entry {
  switch (prop.kind) {
    case "prop":
      return { label: propertyKey(prop.name), value: prop.value, bound: prop.bound };
    case "spread":
      return { label: "...", value: prop.value };
    default:
      return unreachable(prop, "Vue prop");
  }
}

/** Bindings have the prefixes of the template syntax. */
function componentBindings(p: BodyPrinter, { props, listeners, slots, attrs: rest, key, show, ref }: VueComponentExpr): Optional[] {
  return [
    opt("v-key", key),
    ...props.map(vueProp),
    rest.length === 0 ? null : { label: "v-attrs", value: () => braces(p, attrs(p, rest)) },
    ...listeners.map(({ event, handler }) => ({ label: `@${propertyKey(event)}`, value: handler })),
    opt("v-ref", ref),
    ...slots.map((slot) => ({ label: `#${propertyKey(slot.name)}`, value: () => slotContent(p, slot) })),
    opt("v-show", show),
  ];
}

function slotContent(p: BodyPrinter, { content, when }: VueSlotContent): void {
  p.expr(content);
  if (when === null) return;
  p.w.write(" when ");
  p.expr(when);
}

function injectionKey(p: BodyPrinter, key: VueInjectionKey): string {
  switch (key.kind) {
    case "name":
      return quote(key.name);
    case "symbol":
      return p.def(key.def);
    default:
      return unreachable(key, "injection key");
  }
}

function keyed(name: string, on: boolean): string {
  return on ? `${name}<keyed>` : name;
}

// ------------------------------------------------------------------------------------
// Layout
// ------------------------------------------------------------------------------------

function opt(label: string, value: HirExpr | null): Optional {
  return value === null ? null : { label, value };
}

function flag(label: string, on: boolean): Optional {
  return on ? { label: `${label}: true` } : null;
}

function list(expr: HirExpr | null): readonly HirExpr[] {
  return expr === null ? [] : [expr];
}

/** `name(args…, { entries… })`; without entries there are no braces. */
function call(p: BodyPrinter, name: string, args: readonly HirExpr[], entries: readonly Optional[] = []): void {
  p.w.write(`${name}(`);
  p.exprs(args);
  callEnd(p, args.length > 0, entries);
}

function callEnd(p: BodyPrinter, hasArgs: boolean, entries: readonly Optional[]): void {
  const present = entries.filter((e) => e !== null);
  if (present.length > 0) {
    if (hasArgs) p.w.write(", ");
    braces(p, present);
  }
  p.w.write(")");
}

function braces(p: BodyPrinter, entries: readonly Entry[]): void {
  if (entries.length === 0) {
    p.w.write("{}");
    return;
  }
  p.w.write("{ ");
  p.w.join(entries, ", ", (e) => entry(p, e));
  p.w.write(" }");
}

function entry(p: BodyPrinter, { label, value, bound = false }: Entry): void {
  p.w.write(bound ? `bind ${label}` : label);
  if (value === undefined) return;
  // `...value` has no colon.
  if (label !== "...") p.w.write(": ");
  if (typeof value === "function") value();
  else p.expr(value);
}

function bracketed(p: BodyPrinter, exprs: readonly HirExpr[]): void {
  p.w.write("[");
  p.exprs(exprs);
  p.w.write("]");
}

/** ` [`, one child per line, `]`. An empty list is left out unless `always`. */
function children(p: BodyPrinter, exprs: readonly HirExpr[], always = false): void {
  if (exprs.length === 0) {
    if (always) p.w.write(" []");
    return;
  }
  p.w.enclose(" [", "]", () => {
    for (const expr of exprs) {
      p.expr(expr);
      p.w.line();
    }
  });
}

/** ` {`, one entry per line, `}`. A function writes its own line. */
function alternatives(p: BodyPrinter, entries: readonly (Optional | (() => void))[]): void {
  p.w.enclose(" {", "}", () => {
    for (const e of entries) {
      if (e === null) continue;
      if (typeof e === "function") e();
      else entry(p, e);
      p.w.line();
    }
  });
}
