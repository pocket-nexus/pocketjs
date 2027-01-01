// Typing and structure of the Solid operations. The rule id is the node kind. The views
// are in `verify-solid-view.ts`.

import { unreachable } from "../support/assert.ts";
import type { TyId } from "../support/ids.ts";
import type { HirExpr } from "./nodes.ts";
import type {
  SolidCreateEffectExpr,
  SolidCreateMemoExpr,
  SolidCreateSignalExpr,
  SolidEquals,
  SolidExpr,
  SolidMergePropsExpr,
  SolidOnExpr,
  SolidSetSignalExpr,
  SolidSplitPropsExpr,
  SolidUseContextExpr,
} from "./ops-solid.ts";
import type { VerifyContext } from "./verify-context.ts";
import { type PropSource, propDefect } from "./verify-props.ts";
import { verifySolidView } from "./verify-solid-view.ts";

export function verifySolidOp(cx: VerifyContext, expr: SolidExpr): void {
  const { q, types } = cx;
  const requires = (ok: boolean, law: string, found?: TyId): void => cx.expr(expr, expr.kind, ok, law, found);
  const yieldsUnit = (): void => requires(expr.ty === types.unit, "the result is unit", expr.ty);
  switch (expr.kind) {
    case "solid.createSignal":
      return verifyCreateSignal(cx, expr);
    case "solid.setSignal":
      return verifySetSignal(cx, expr);
    case "solid.createMemo":
      return verifyCreateMemo(cx, expr);
    case "solid.createEffect":
      verifyRerun(cx, expr, expr.fn, expr.init, null);
      return yieldsUnit();
    case "solid.on":
      return verifyOn(cx, expr);
    case "solid.batch":
    case "solid.untrack":
      requires(q.getterValue(expr.fn.ty) !== null, "the operand is a function without parameters", expr.fn.ty);
      return requires(q.getterValue(expr.fn.ty) === expr.ty, "the result is that of the function", expr.ty);
    case "solid.onMount":
    case "solid.onCleanup":
      requires(q.isFn(expr.fn.ty, [], types.unit), "the operand is fn() → unit", expr.fn.ty);
      return yieldsUnit();
    case "solid.createContext": {
      const inner = q.contextValue(expr.ty);
      if (inner === null) return requires(false, "the type is a context", expr.ty);
      if (expr.default !== null) requires(expr.default.ty === inner, `the default has the type ${cx.tyText(inner)} of the context`, expr.default.ty);
      return;
    }
    case "solid.useContext":
      return verifyUseContext(cx, expr);
    case "solid.children":
      requires(q.isFn(expr.fn.ty, [], types.view), "the operand is fn() → view", expr.fn.ty);
      return requires(q.isFn(expr.ty, [], types.view), "the result is fn() → view", expr.ty);
    case "solid.mergeProps":
      return verifyMergeProps(cx, expr);
    case "solid.splitProps":
      return verifySplitProps(cx, expr);
    case "solid.createSelector": {
      const value = q.getterValue(expr.source.ty);
      if (value === null) return requires(false, "the source is an accessor", expr.source.ty);
      return requires(q.isFn(expr.ty, [value], types.bool), `the result is fn(${cx.tyText(value)}) → bool`, expr.ty);
    }
    case "solid.element":
    case "solid.text":
    case "solid.insert":
    case "solid.cond":
    case "solid.fragment":
    case "solid.component":
    case "solid.show":
    case "solid.switch":
    case "solid.for":
    case "solid.provider":
      return verifySolidView(cx, expr);
    default:
      return unreachable(expr, "Solid operation");
  }
}

function verifyEquals(cx: VerifyContext, expr: SolidCreateSignalExpr | SolidCreateMemoExpr, equals: SolidEquals, value: TyId): void {
  switch (equals.kind) {
    case "identity":
    case "never":
      return;
    case "fn":
      return cx.expr(expr, expr.kind, cx.q.isFn(equals.fn.ty, [value, value], cx.types.bool), `equals is fn(previous, next) → bool over ${cx.tyText(value)}`, equals.fn.ty);
    default:
      return unreachable(equals, "equals option");
  }
}

function verifyCreateSignal(cx: VerifyContext, expr: SolidCreateSignalExpr): void {
  const { q } = cx;
  const [getter, setter, ...more] = q.tupleElems(expr.ty) ?? [];
  const value = getter === undefined ? null : q.getterValue(getter);
  if (value === null || setter === undefined || more.length > 0 || !q.isCell(setter, value, "write", "solid-signal")) {
    return cx.expr(expr, expr.kind, false, "the result is the pair of a getter and the setter of one signal", expr.ty);
  }
  if (expr.init === null) cx.expr(expr, expr.kind, q.is(value, "option"), "the value of a signal without an initial value can be absent", value);
  else cx.expr(expr, expr.kind, expr.init.ty === value, `the initial value has the type ${cx.tyText(value)} of the signal`, expr.init.ty);
  verifyEquals(cx, expr, expr.equals, value);
}

function verifySetSignal(cx: VerifyContext, expr: SolidSetSignalExpr): void {
  const { q } = cx;
  const cell = q.as(expr.setter.ty, "cell");
  if (cell === null || cell.flavor !== "solid-signal" || cell.access !== "write") return cx.expr(expr, expr.kind, false, "the callee is a signal setter", expr.setter.ty);
  const value = cell.inner;
  const fits = expr.updater ? q.isFn(expr.value.ty, [value], value) : expr.value.ty === value;
  const law = expr.updater ? `the updater is a function from ${cx.tyText(value)} to itself` : `the value has the type ${cx.tyText(value)} of the signal`;
  cx.expr(expr, expr.kind, fits, law, expr.value.ty);
  cx.expr(expr, expr.kind, expr.ty === value, `the result has the type ${cx.tyText(value)} of the signal`, expr.ty);
}

function verifyCreateMemo(cx: VerifyContext, expr: SolidCreateMemoExpr): void {
  const value = cx.q.getterValue(expr.ty);
  if (value === null) return cx.expr(expr, expr.kind, false, "the result is a getter", expr.ty);
  verifyRerun(cx, expr, expr.compute, expr.init, value);
  verifyEquals(cx, expr, expr.equals, value);
}

/**
 * The function of a memo or an effect, `fn(previous) → T`. The first run gets the initial
 * value, or an absent one when there is none. `value` is `T` where the node fixes it.
 */
function verifyRerun(cx: VerifyContext, expr: SolidCreateMemoExpr | SolidCreateEffectExpr, run: HirExpr, init: HirExpr | null, value: TyId | null): void {
  const { q } = cx;
  const requires = (ok: boolean, law: string, found: TyId): void => cx.expr(expr, expr.kind, ok, law, found);
  const fn = q.fnOf(run.ty, 1);
  const [previous] = fn?.params ?? [];
  if (fn === null || previous === undefined) return requires(false, "the function is fn(previous) → T", run.ty);
  if (value !== null) requires(fn.ret === value, `the function yields the type ${cx.tyText(value)} of the memo`, run.ty);
  if (init === null) return requires(q.isOptionOf(previous, fn.ret), `the parameter is the previous ${cx.tyText(fn.ret)}, absent in the first run`, previous);
  requires(q.isMaybe(previous, fn.ret), `the parameter is the previous ${cx.tyText(fn.ret)}`, previous);
  requires(init.ty === previous, `the initial value has the type ${cx.tyText(previous)} of the parameter`, init.ty);
}

function verifyOn(cx: VerifyContext, expr: SolidOnExpr): void {
  const { q } = cx;
  const { deps, single } = expr;
  const requires = (ok: boolean, law: string, found?: TyId): void => cx.expr(expr, expr.kind, ok, law, found);
  requires(!single || deps.length === 1, "there is one dependency when it is not written as an array");
  const inputs = deps.map((dep) => q.getterValue(dep.ty)).filter((value) => value !== null);
  if (inputs.length !== deps.length) return requires(false, "every dependency is an accessor");

  const fn = q.fnOf(expr.fn.ty, 3);
  const [input, previousInput, previous] = fn?.params ?? [];
  if (fn === null || input === undefined || previousInput === undefined || previous === undefined) return requires(false, "the callback is fn(input, previousInput, previous) → T", expr.fn.ty);
  requires(single ? input === inputs[0] : q.isTupleOf(input, inputs), "the input is the value of the dependency, or the tuple of the values", input);
  requires(q.isOptionOf(previousInput, input), "the previous input is an input, and absent in the first run", previousInput);
  requires(q.isMaybe(previous, fn.ret), `the previous result has the type ${cx.tyText(fn.ret)}, or is absent`, previous);
  requires(q.isFn(expr.ty, [previous], fn.ret), `the result is fn(${cx.tyText(previous)}) → ${cx.tyText(fn.ret)}`, expr.ty);
}

function verifyUseContext(cx: VerifyContext, expr: SolidUseContextExpr): void {
  const inner = cx.q.contextValue(expr.context.ty);
  if (inner === null) return cx.expr(expr, expr.kind, false, "the operand is a context", expr.context.ty);
  cx.expr(expr, expr.kind, cx.q.isMaybe(expr.ty, inner), `the result is ${cx.tyText(inner)} or an option of it`, expr.ty);
}

function verifyMergeProps(cx: VerifyContext, expr: SolidMergePropsExpr): void {
  const { q } = cx;
  const fields = q.objectFields(expr.ty);
  if (fields === null) return cx.expr(expr, expr.kind, false, "the result is a props object", expr.ty);
  const named = new Map<string, PropSource[]>();
  for (const source of expr.sources) {
    const given = cx.fieldsOf(q.withoutOption(source.ty));
    if (given === null) return cx.expr(expr, expr.kind, false, "every source is a props object", source.ty);
    // A source that is absent has none of its properties.
    const mayBeAbsent = q.is(source.ty, "option");
    for (const { name, ty, optional } of given) named.set(name, [...(named.get(name) ?? []), { ty, optional: optional || mayBeAbsent }]);
  }
  for (const field of fields) {
    const given = named.get(field.name) ?? [];
    cx.expr(expr, expr.kind, given.length > 0, `the property ${field.name} of the result comes from a source`, expr.ty);
    if (given.length === 0) continue;
    const defect = propDefect(q, field, given, "absent");
    cx.expr(expr, expr.kind, defect !== "type", `the property ${field.name} has the type of the sources that give it`, field.ty);
    cx.expr(expr, expr.kind, defect !== "absent", `the property ${field.name} can be absent, as it can in every source`, field.ty);
  }
  for (const name of named.keys()) cx.expr(expr, expr.kind, fields.some((f) => f.name === name), `the result has the property ${name} of a source`, expr.ty);
}

function verifySplitProps(cx: VerifyContext, expr: SolidSplitPropsExpr): void {
  const { q } = cx;
  const fields = q.objectFields(expr.props.ty);
  if (fields === null) return cx.expr(expr, expr.kind, false, "the operand is a props object", expr.props.ty);
  const parts = q.tupleElems(expr.ty);
  if (parts === null || parts.length !== expr.groups.length + 1) return cx.expr(expr, expr.kind, false, `the result is a tuple of ${expr.groups.length + 1} props objects`, expr.ty);
  const taken = expr.groups.flat();
  for (const name of taken) cx.expr(expr, expr.kind, fields.some((field) => field.name === name), `the key ${name} is a property of the props`, expr.props.ty);
  const rest = fields.filter((field) => !taken.includes(field.name)).map((field) => field.name);
  [...expr.groups, rest].forEach((names, i) => {
    const part = parts[i];
    const found = part === undefined ? null : q.objectFields(part);
    const wanted = fields.filter((field) => names.includes(field.name));
    const same = found !== null && found.length === new Set(names).size && wanted.every((field) => found.some((f) => f.name === field.name && f.ty === field.ty && f.optional === field.optional));
    cx.expr(expr, expr.kind, same, `part ${i} of the result has the properties ${names.join(", ") || "that are left, none"}`, part);
  });
}
