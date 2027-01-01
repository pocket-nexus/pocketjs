// The use of a component in a Vue template, its slots, and what the macros of a component
// declare to its parent. The rule id is the node kind.

import { unreachable } from "../support/assert.ts";
import type { ShapeId, TyId } from "../support/ids.ts";
import type { FieldDef } from "../types/defs.ts";
import type { HostAttr } from "./ops-view.ts";
import type { VueComponentExpr, VuePropBind, VueSfcInfo, VueSlotContent, VueSlotDecl, VueSlotOutletExpr } from "./ops-vue.ts";
import { bindTypeParams, type FnScope, type VerifyContext } from "./verify-context.ts";
import { verifyContent, verifyHostAttrs, verifyTest } from "./verify-view.ts";
import { isPlaceExpr } from "./visit.ts";

/** Whether a declaration admits a value of the type. */
type Admits = (ty: TyId) => boolean;

/**
 * A component gets a value for what it declares, of the declared type. What it does not
 * declare is in `attrs`.
 */
export function verifyComponent(cx: VerifyContext, scope: FnScope, expr: VueComponentExpr): void {
  const { q } = cx;
  const requires = (ok: boolean, law: string, found?: TyId): void => cx.expr(expr, expr.kind, ok, law, found);
  const child = cx.defAt(expr.component);
  if (child === null) return cx.expr(expr, "dangling-id", false, `definition ${expr.component} exists`);
  if (child.kind !== "fn" || child.vue === null) return requires(false, `${child.name} is the setup function of a component`);
  const info = child.vue;
  requires(child.typeParams.length === expr.typeArgs.length, `${child.name} takes ${child.typeParams.length} type arguments, not ${expr.typeArgs.length}`);
  for (const arg of expr.typeArgs) if (!cx.usable(arg, scope.enclosing, { kind: "expr", expr }, expr.span)) return;
  const mapping = bindTypeParams(child, expr.typeArgs);
  const concrete = (ty: TyId): TyId => cx.types.substitute(ty, mapping);

  verifyBinds(cx, expr, expr.props, child.name, (name) => {
    const decl = [...info.props, ...info.models].find((d) => d.name === name);
    if (decl === undefined) return null;
    // The value of an optional prop may be given as it is or as an option.
    return (ty) => !cx.isSound(decl.ty) || ty === concrete(decl.ty) || (!decl.required && q.isOptionOf(ty, concrete(decl.ty)));
  });

  for (const { event, handler } of expr.listeners) {
    const params = eventParams(info, event);
    if (params === null) requires(false, `${child.name} declares an event ${event}`);
    else if (params.every((ty) => cx.isSound(ty))) requires(q.isFn(handler.ty, params.map(concrete), cx.types.unit), `the listener of ${event} is fn(${params.map((ty) => cx.tyText(ty)).join(", ")}) → unit`, handler.ty);
  }

  verifyHostAttrs(cx, expr, null, expr.attrs);
  for (const attr of expr.attrs) requires(!isDeclared(info, attr), `an attribute is one ${child.name} does not declare`);

  for (const slot of expr.slots) {
    const { name, when } = slot;
    if (when !== null) verifyTest(cx, expr, when, `the condition of the slot ${name}`);
    verifySlotContent(cx, expr, slot, info.slots.find((s) => s.name === name), child.typeParams.length > 0);
  }
  if (expr.key !== null) cx.deferred(expr.key, "the key");
  if (expr.show !== null) verifyTest(cx, expr, expr.show, "the condition of v-show");
  if (expr.ref !== null) {
    const exposed = q.objectFields(q.optionInner(expr.ref.ty) ?? expr.ref.ty);
    const holds = q.is(expr.ref.ty, "option") && exposed?.every((field) => info.expose.some((e) => e.name === field.name)) === true;
    requires(isPlaceExpr(expr.ref) && holds, `ref names a place that holds what ${child.name} exposes, or nothing`, expr.ref.ty);
  }
}

/** Checks the values given to named props. `find` gives null for a prop `owner` does not declare. */
function verifyBinds(cx: VerifyContext, expr: VueComponentExpr | VueSlotOutletExpr, binds: readonly VuePropBind[], owner: string, find: (name: string) => Admits | null): void {
  const given = (name: string, ty: TyId | null): void => {
    const admits = find(name);
    if (admits === null) cx.expr(expr, expr.kind, false, `${owner} declares a prop ${name}`);
    else if (ty !== null) cx.expr(expr, expr.kind, admits(ty), `the value of the prop ${name} has the declared type`, ty);
  };
  for (const bind of binds) {
    switch (bind.kind) {
      case "prop":
        given(bind.name, cx.valueOf(bind.value, bind.bound, `the prop ${bind.name}`));
        break;
      case "spread": {
        const ty = cx.deferred(bind.value, "the operand of v-bind");
        if (ty === null) break;
        const fields = cx.fieldsOf(ty);
        if (fields === null) cx.expr(expr, expr.kind, false, "the operand of v-bind is an object", ty);
        for (const field of fields ?? []) given(field.name, field.ty);
        break;
      }
      default:
        unreachable(bind, "Vue prop");
    }
  }
}

/** Whether the component takes the attribute as a prop or an event of its own, or the node has a field for it. */
function isDeclared(info: VueSfcInfo, attr: HostAttr): boolean {
  const isProp = (name: string): boolean => info.props.some((p) => p.name === name) || info.models.some((m) => m.name === name);
  switch (attr.kind) {
    case "class":
    case "style":
      return isProp(attr.kind);
    case "prop":
      return isProp(attr.name);
    case "event":
      return eventParams(info, attr.event) !== null;
    case "ref":
      return true;
    default:
      return unreachable(attr, "host attribute");
  }
}

/** The parameters of an event a component declares, with `update:name` for a model; null for no such event. */
export function eventParams(info: VueSfcInfo, event: string): readonly TyId[] | null {
  const declared = info.emits.find((emit) => emit.event === event);
  if (declared !== undefined) return declared.params;
  const model = info.models.find((m) => `update:${m.name}` === event);
  return model === undefined ? null : [model.ty];
}

// ------------------------------------------------------------------------------------
// Slots
// ------------------------------------------------------------------------------------

/** The props of a slot of a generic component are known after instantiation, so only their presence is checked. */
function verifySlotContent(cx: VerifyContext, expr: VueComponentExpr, { name, content }: VueSlotContent, decl: VueSlotDecl | undefined, generic: boolean): void {
  const { q, types } = cx;
  const requires = (ok: boolean, law: string, found?: TyId): void => cx.expr(expr, expr.kind, ok, law, found);
  requires(content.kind === "lambda", `the content of the slot ${name} is a lambda`);
  const fn = q.as(content.ty, "fn");
  if (fn === null || fn.async || fn.ret !== types.view || fn.params.length > 1) return requires(false, `the content of the slot ${name} is fn(props) → view, or fn() → view`, content.ty);
  if (decl === undefined) return;
  const [param] = fn.params;
  if (decl.props === null || param === undefined) return requires(decl.props === null && param === undefined, `the content of the slot ${name} has a parameter exactly when the slot has props`, content.ty);
  requires(generic || q.as(param, "object")?.shape === decl.props, `the parameter is the props object the slot ${name} declares`, param);
}

export function verifySlotOutlet(cx: VerifyContext, { sfc }: FnScope, expr: VueSlotOutletExpr): void {
  if (expr.fallback !== null) verifyContent(cx, expr, expr.fallback, "the fallback");
  cx.expr(expr, expr.kind, sfc !== null, "a slot is in a single-file component");
  const decl = sfc?.vue?.slots.find((s) => s.name === expr.name);
  const fields = decl === undefined ? null : slotFields(cx, decl.props);
  verifyBinds(cx, expr, expr.props, `the slot ${expr.name}`, (name) => {
    if (fields === null) return () => true;
    const field = fields.find((f) => f.name === name);
    return field === undefined ? null : (ty) => ty === field.ty || cx.q.isValueOf(ty, field);
  });
}

/** Null for a shape without a definition, which is reported with the macros. */
function slotFields(cx: VerifyContext, shape: ShapeId | null): readonly FieldDef[] | null {
  if (shape === null) return [];
  return cx.types.isShapeDefined(shape) ? cx.q.fields(shape) : null;
}
