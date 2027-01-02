// Typing and structure of the Vue operations. The rule id is the node kind. The template
// forms are in `verify-vue-view.ts`.

import { unreachable } from "../support/assert.ts";
import type { TyId } from "../support/ids.ts";
import type { CellFlavor, TyOf } from "../types/ty.ts";
import type { HirExpr } from "./nodes.ts";
import type { VueEmitExpr, VueExpr, VueInjectionKey, VueModelDecl, VueWatchExpr } from "./ops-vue.ts";
import type { FnScope, VerifyContext } from "./verify-context.ts";
import { eventParams } from "./verify-vue-component.ts";
import { verifyVueView } from "./verify-vue-view.ts";
import { isPlaceExpr } from "./visit.ts";

export function verifyVueOp(cx: VerifyContext, scope: FnScope, expr: VueExpr): void {
  const { q, types } = cx;
  const requires = (ok: boolean, law: string, found?: TyId): void => cx.expr(expr, expr.kind, ok, law, found);
  const yieldsUnit = (): void => requires(expr.ty === types.unit, "the result is unit", expr.ty);
  const callback = (fn: HirExpr): void => requires(q.isFn(fn.ty, [], types.unit), "the operand is fn() → unit", fn.ty);
  const yieldsStop = (): void => requires(q.isFn(expr.ty, [], types.unit), "the result is the stop handle, fn() → unit", expr.ty);
  switch (expr.kind) {
    case "vue.ref": {
      const flavor: CellFlavor = expr.shallow ? "vue-shallow-ref" : "vue-ref";
      const cell = q.as(expr.ty, "cell");
      if (cell === null || cell.flavor !== flavor || cell.access !== "readwrite") return requires(false, `the result is a writable cell of flavor "${flavor}"`, expr.ty);
      if (expr.init === null) return requires(q.is(cell.inner, "option"), "the value of a ref without an initial value can be absent", cell.inner);
      return requires(expr.init.ty === cell.inner, `the initial value has the type ${cx.tyText(cell.inner)} of the ref`, expr.init.ty);
    }
    case "vue.refValue": {
      const cell = refCell(cx, expr.ref.ty);
      if (cell === null) return requires(false, "the operand is a ref", expr.ref.ty);
      return requires(expr.ty === cell.inner, `the value has the type ${cx.tyText(cell.inner)} of the ref`, expr.ty);
    }
    case "vue.computed": {
      const cell = q.as(expr.ty, "cell");
      const access = expr.set === null ? "read" : "readwrite";
      if (cell === null || cell.flavor !== "vue-computed" || cell.access !== access) return requires(false, `the result is a ${access === "read" ? "read-only" : "writable"} computed ref`, expr.ty);
      const { inner } = cell;
      requires(q.isFn(expr.get.ty, [], inner), `the getter is fn() → ${cx.tyText(inner)}`, expr.get.ty);
      if (expr.set !== null) requires(q.isFn(expr.set.ty, [inner], types.unit), `the setter is fn(${cx.tyText(inner)}) → unit`, expr.set.ty);
      return;
    }
    case "vue.reactive": {
      const { value } = expr;
      requires(q.is(value.ty, "object") || q.is(value.ty, "array"), "the operand is an object or an array", value.ty);
      return requires(q.isCell(expr.ty, value.ty, "readwrite", "vue-reactive"), `the result is a writable cell of flavor "vue-reactive" over ${cx.tyText(value.ty)}`, expr.ty);
    }
    case "vue.reactiveValue": {
      const inner = reactiveValue(cx, expr.reactive.ty);
      if (inner === null) return requires(false, "the operand is a reactive cell", expr.reactive.ty);
      return requires(expr.ty === inner, `the value has the type ${cx.tyText(inner)} of the object`, expr.ty);
    }
    case "vue.toRef": {
      requires(isPlaceExpr(expr.source), `the source is a place, not a "${expr.source.kind}"`);
      const field = cx.fieldsOf(expr.source.ty)?.find((f) => f.name === expr.key);
      if (field === undefined) return requires(false, `the source has a property ${expr.key}`, expr.source.ty);
      const cell = q.as(expr.ty, "cell");
      const fits = cell !== null && cell.flavor === "vue-ref" && cell.access === "readwrite" && q.isValueOf(cell.inner, field);
      return requires(fits, `the result is a ref of the value of the property ${expr.key}`, expr.ty);
    }
    case "vue.triggerRef":
      requires(refCell(cx, expr.ref.ty) !== null, "the operand is a ref", expr.ref.ty);
      return yieldsUnit();
    case "vue.watch":
      verifyWatch(cx, expr);
      return yieldsStop();
    case "vue.watchEffect":
      callback(expr.fn);
      return yieldsStop();
    case "vue.onWatcherCleanup":
      callback(expr.fn);
      return yieldsUnit();
    case "vue.provide":
      verifyKey(cx, expr, expr.key);
      return yieldsUnit();
    case "vue.inject":
      verifyKey(cx, expr, expr.key);
      if (expr.default === null) return requires(q.is(expr.ty, "option"), "an injection without a default can be absent", expr.ty);
      return requires(expr.default.ty === expr.ty, `the default has the type ${cx.tyText(expr.ty)} of the result`, expr.default.ty);
    case "vue.nextTick":
      if (expr.fn !== null) callback(expr.fn);
      return requires(q.isTaskOf(expr.ty, types.unit), "the result is a task without a value", expr.ty);
    case "vue.lifecycle":
      callback(expr.fn);
      return yieldsUnit();
    case "vue.emit":
      verifyEmit(cx, scope, expr);
      return yieldsUnit();
    case "vue.model": {
      const decl = scope.sfc?.vue?.models.find((m) => m.name === expr.name);
      if (decl === undefined) return requires(false, `the component declares a model ${expr.name}`);
      const cell = q.as(expr.ty, "cell");
      const fits = cell !== null && cell.flavor === "vue-computed" && cell.access === "readwrite" && isModelValue(cx, cell.inner, decl);
      return requires(fits, `the result is a writable ref of ${cx.tyText(decl.ty)}`, expr.ty);
    }
    case "vue.hasSlot":
      requires(scope.sfc?.vue?.slots.some((slot) => slot.name === expr.name) === true, `the component declares a slot ${expr.name}`);
      return requires(expr.ty === types.bool, "the result is a bool", expr.ty);
    case "vue.element":
    case "vue.text":
    case "vue.if":
    case "vue.for":
    case "vue.component":
    case "vue.slotOutlet":
    case "vue.fragment":
      return verifyVueView(cx, scope, expr);
    default:
      return unreachable(expr, "Vue operation");
  }
}

/** `T` of the cell a `reactive(…)` call gives. */
function reactiveValue(cx: VerifyContext, id: TyId): TyId | null {
  const cell = cx.q.as(id, "cell");
  return cell !== null && cell.flavor === "vue-reactive" && cell.access === "readwrite" ? cell.inner : null;
}

/** A cell whose value the program reads as `.value`. */
function refCell(cx: VerifyContext, id: TyId): TyOf<"cell"> | null {
  const cell = cx.q.as(id, "cell");
  return cell !== null && cell.access !== "write" && isRefFlavor(cell.flavor) ? cell : null;
}

function isRefFlavor(flavor: CellFlavor): boolean {
  switch (flavor) {
    case "vue-ref":
    case "vue-shallow-ref":
    case "vue-computed":
      return true;
    case "solid-signal":
    case "solid-memo":
    case "vue-reactive":
    case "context":
      return false;
    default:
      return unreachable(flavor, "cell flavor");
  }
}

/** A model the parent may leave out, without a default, can be absent. */
function isModelValue(cx: VerifyContext, id: TyId, decl: VueModelDecl): boolean {
  return decl.required || decl.default !== null ? id === decl.ty : cx.q.isOptionOf(id, decl.ty);
}

function verifyWatch(cx: VerifyContext, expr: VueWatchExpr): void {
  const { q } = cx;
  const { sources, single, immediate } = expr;
  const requires = (ok: boolean, law: string, found?: TyId): void => cx.expr(expr, expr.kind, ok, law, found);
  requires(single ? sources.length === 1 : sources.length > 0, `there is ${single ? "one source when it is not written as an array" : "a source"}`);
  const values: TyId[] = [];
  for (const source of sources) {
    const value = refCell(cx, source.ty)?.inner ?? reactiveValue(cx, source.ty) ?? q.getterValue(source.ty);
    if (value === null) return requires(false, "a source is a ref, a reactive object or a getter", source.ty);
    values.push(value);
  }
  const callback = q.fnOf(expr.callback.ty, 2);
  const [value, old] = callback?.params ?? [];
  if (callback?.ret !== cx.types.unit || value === undefined || old === undefined) return requires(false, "the callback is fn(value, oldValue) → unit", expr.callback.ty);
  requires(single ? value === values[0] : q.isTupleOf(value, values), "the first parameter of the callback is the value of the source, or the tuple of the values", value);
  // The run at the creation of an immediate watcher has no old value.
  const absent = q.isOptionOf(old, value) || (!single && isTupleOfOptions(cx, old, values));
  const law = `the second parameter of the callback is an earlier value${immediate ? " or absent, since the first run has none" : ""}`;
  requires(absent || (!immediate && old === value), law, old);
}

/** Vue types the old values of several sources one by one: each can be absent. */
function isTupleOfOptions({ q }: VerifyContext, id: TyId, values: readonly TyId[]): boolean {
  const elems = q.tupleElems(id);
  return elems !== null && elems.length === values.length && values.every((value, i) => elems[i] !== undefined && q.isOptionOf(elems[i], value));
}

/** An `InjectionKey` is held by a module-level constant. */
function verifyKey(cx: VerifyContext, expr: VueExpr, key: VueInjectionKey): void {
  if (key.kind === "name") return;
  const def = cx.defAt(key.def);
  if (def === null) return cx.expr(expr, "dangling-id", false, `definition ${key.def} exists`);
  cx.expr(expr, expr.kind, def.kind === "global" && !def.mutable, `the key ${def.name} is a module-level constant`);
}

function verifyEmit(cx: VerifyContext, { sfc }: FnScope, expr: VueEmitExpr): void {
  const params = sfc === null || sfc.vue === null ? null : eventParams(sfc.vue, expr.event);
  if (params === null) return cx.expr(expr, expr.kind, false, `the component declares an event ${expr.event}`);
  cx.expr(expr, expr.kind, params.length === expr.args.length, `the event ${expr.event} has ${params.length} arguments, not ${expr.args.length}`);
  expr.args.forEach((arg, i) => {
    const param = params[i];
    if (param !== undefined && cx.isSound(param)) cx.expr(expr, expr.kind, arg.ty === param, `argument ${i} of ${expr.event} has the type ${cx.tyText(param)}`, arg.ty);
  });
}
