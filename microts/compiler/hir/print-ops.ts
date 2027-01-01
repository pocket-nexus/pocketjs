// Dialect operations of the HIR text form.
//
// An operation is a call: positional operands, then the remaining payload in braces
// with the names of the node's fields. A variant of an operation is in angle brackets.
// View content follows the call: children in `[ … ]` and alternatives in `{ … }`, one
// per line.

import { unreachable } from "../support/assert.ts";
import type { HirExpr } from "./nodes.ts";
import type { SolidEquals, SolidExpr, SolidPropInit } from "./ops-solid.ts";
import type { TaskExpr } from "./ops-task.ts";
import type { HostAttr, ViewExpr } from "./ops-view.ts";
import type { VueComponentExpr, VueExpr, VueInjectionKey, VuePropBind } from "./ops-vue.ts";
import type { BodyPrinter } from "./print-body.ts";
import { propertyKey, quote } from "./print-text.ts";

/** An entry of a brace list: a value that is printed after `label: `, or the label alone. */
interface Entry {
  readonly label: string;
  readonly value?: HirExpr | (() => void);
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
      const entries = options === null ? [] : [opt("duration", options.duration), opt("easing", options.easing), opt("delay", options.delay)];
      return call(p, `${expr.kind}<${expr.prop}>`, [expr.node, expr.to], entries);
    }
    case "task.jump":
      return call(p, `${expr.kind}<${expr.prop}>`, [expr.node, expr.value]);

    case "view.classLit":
      w.write(`${expr.kind}(${quote(expr.text)})`);
      return;
    case "view.imageLit":
      w.write(`${expr.kind}(${quote(expr.path)})`);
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
      return call(p, expr.kind, [expr.value]);
    case "solid.fragment":
    case "vue.fragment":
      w.write(expr.kind);
      return children(p, expr.children, true);
    case "solid.component":
      return call(p, `${expr.kind}${p.typeArgs(expr.typeArgs)}`, [expr.callee], expr.props.map(solidProp));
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
      return call(p, expr.kind, [expr.ref]);
    case "vue.computed":
      return call(p, expr.kind, [expr.get], [opt("set", expr.set)]);
    case "vue.reactive":
      return call(p, expr.shallow ? "vue.reactive<shallow>" : expr.kind, [expr.value]);
    case "vue.unref":
      return call(p, expr.kind, [expr.value], [flag("callGetters", expr.callGetters)]);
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
      w.write(`${expr.kind}(${quote(expr.name)})`);
      return;
    case "vue.element":
      call(p, `${expr.kind}<${expr.element}>`, [], [...attrs(p, expr.attrs), opt("v-show", expr.show)]);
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
          children(p, branch.children, true);
        }),
      );
    case "vue.for": {
      const { value, index } = expr;
      call(p, `${expr.kind}<${expr.sourceKind}>`, [expr.source], [
        value === null ? null : { label: "value", value: () => void w.write(p.binding(value)) },
        index === null ? null : { label: "index", value: () => void w.write(p.binding(index)) },
        opt("key", expr.key),
      ]);
      return children(p, expr.children, true);
    }
    case "vue.component":
      w.write(`${expr.kind}(${p.def(expr.component)}${p.typeArgs(expr.typeArgs)}`);
      return callEnd(p, true, componentBindings(expr));
    case "vue.slotOutlet":
      w.write(`${expr.kind}(${quote(expr.name)}`);
      callEnd(p, true, expr.props.map(propBind));
      if (expr.fallback !== null) children(p, expr.fallback, true);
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

/** An event is `@name`, so that it cannot be taken for an attribute. */
function attrs(p: BodyPrinter, list: readonly HostAttr[]): Entry[] {
  return list.map((attr) => {
    switch (attr.kind) {
      case "class":
        return { label: "class", value: attr.value };
      case "style":
        return { label: "style", value: () => braces(p, attr.entries.map((e) => ({ label: propertyKey(e.prop), value: e.value }))) };
      case "prop":
        return { label: propertyKey(attr.name), value: attr.value };
      case "event":
        return { label: `@${propertyKey(attr.event)}`, value: attr.handler };
      case "ref":
        return { label: "ref", value: attr.target };
      default:
        return unreachable(attr, "host attribute");
    }
  });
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

function propBind({ name, value }: VuePropBind): Entry {
  return { label: propertyKey(name), value };
}

/** Bindings have the prefixes of the template syntax. */
function componentBindings({ props, models, listeners, slots }: VueComponentExpr): Entry[] {
  return [
    ...props.map(propBind),
    ...models.map(({ name, target }) => ({ label: `v-model:${propertyKey(name)}`, value: target })),
    ...listeners.map(({ event, handler }) => ({ label: `@${propertyKey(event)}`, value: handler })),
    ...slots.map(({ name, content }) => ({ label: `#${propertyKey(name)}`, value: content })),
  ];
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

function entry(p: BodyPrinter, { label, value }: Entry): void {
  p.w.write(label);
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
