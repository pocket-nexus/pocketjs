// The use of a component in a Vue template, its slots, and what the macros of a component
// declare to its parent. The rule id is the node kind.

import { unreachable } from "../support/assert.ts";
import type { DefId, TyId } from "../support/ids.ts";
import type { FieldDef } from "../types/defs.ts";
import type { HirExpr } from "./nodes.ts";
import type { HostAttr } from "./ops-view.ts";
import type { VueComponentExpr, VuePropBind, VueSfcInfo, VueSlotContent, VueSlotDecl, VueSlotOutletExpr } from "./ops-vue.ts";
import { readOnly } from "./verify-assign.ts";
import { bindTypeParams, type FnScope, type VerifyContext } from "./verify-context.ts";
import { verifyHostAttrs } from "./verify-host.ts";
import { type PropSource, propDefect } from "./verify-props.ts";
import { verifyImported } from "./verify-refs.ts";
import { verifyContent, verifyKeyValue, verifyTest } from "./verify-view.ts";
import { isPlaceExpr } from "./visit.ts";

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
  verifyImported(cx, scope, expr, child);
  const info = child.vue;
  requires(child.typeParams.length === expr.typeArgs.length, `${child.name} takes ${child.typeParams.length} type arguments, not ${expr.typeArgs.length}`);
  for (const arg of expr.typeArgs) if (!cx.usable(arg, scope.enclosing, { kind: "expr", expr }, expr.span)) return;
  const mapping = bindTypeParams(child, expr.typeArgs);
  const concrete = (ty: TyId): TyId => cx.types.substitute(ty, mapping);

  const declared = [...info.props, ...info.models];
  if (declared.every(({ ty }) => cx.isSound(ty))) {
    verifyBinds(cx, expr, expr.props, child.name, declared.map(({ name, ty, required }) => ({ name, ty: concrete(ty), optional: !required })));
  }

  for (const { event, handler } of expr.listeners) {
    const params = eventParams(info, event);
    if (params === null) requires(false, `${child.name} declares an event ${event}`);
    else if (params.every((ty) => cx.isSound(ty))) requires(q.isFn(handler.ty, params.map(concrete), cx.types.unit), `the listener of ${event} is fn(${params.map((ty) => cx.tyText(ty)).join(", ")}) → unit`, handler.ty);
  }

  verifyHostAttrs(cx, expr, null, expr.attrs);
  for (const attr of expr.attrs) requires(!isDeclared(info, attr), `an attribute is one ${child.name} does not declare`);

  const filled = new Set<string>();
  for (const slot of expr.slots) {
    const { name, when } = slot;
    requires(!filled.has(name), `the slot ${name} has one content`);
    filled.add(name);
    if (when !== null) verifyTest(cx, expr, when, `the condition of the slot ${name}`);
    verifySlotContent(cx, expr, slot, info.slots.find((s) => s.name === name), mapping);
  }
  if (expr.key !== null) verifyKeyValue(cx, expr, expr.key);
  if (expr.show !== null) verifyTest(cx, expr, expr.show, "the condition of v-show");
  if (expr.ref !== null) verifyExposed(cx, expr, expr.ref, info, concrete);
}

/** The place may hold less than the child exposes: its type is the one the parent reads it at. */
function verifyExposed(cx: VerifyContext, expr: VueComponentExpr, target: HirExpr, info: VueSfcInfo, concrete: (ty: TyId) => TyId): void {
  const { q } = cx;
  const requires = (ok: boolean, law: string, found?: TyId): void => cx.expr(expr, expr.kind, ok, law, found);
  const inner = q.optionInner(target.ty);
  const fields = inner === null ? null : q.objectFields(inner);
  if (!isPlaceExpr(target) || fields === null) return requires(false, "ref names a place that holds an object or nothing", target.ty);
  const law = readOnly(cx, target, "value");
  if (law !== null) requires(false, `the target of ref is written: ${law}`);
  for (const field of fields) {
    const value = info.expose.find((e) => e.name === field.name)?.value;
    if (value === undefined || !cx.isSound(value.ty)) requires(value !== undefined, `the child exposes ${field.name}`, target.ty);
    // Vue unwraps a ref the object of the child holds.
    else requires([concrete(value.ty), concrete(unwrapped(cx, value.ty))].some((ty) => q.isMaybe(field.ty, ty)), `the exposed ${field.name} has the type ${cx.tyText(value.ty)} or that of the value of the ref`, field.ty);
  }
}

/** The type of the value of a ref or a reactive cell; any other type itself. */
function unwrapped(cx: VerifyContext, ty: TyId): TyId {
  return cx.q.as(ty, "cell")?.inner ?? ty;
}

/** A prop a component or a slot declares. */
type PropField = Pick<FieldDef, "name" | "ty" | "optional">;

/** Checks that `owner` declares what is given and gets a value of the type for each of `fields`. */
function verifyBinds(cx: VerifyContext, expr: VueComponentExpr | VueSlotOutletExpr, binds: readonly VuePropBind[], owner: string, fields: readonly PropField[]): void {
  const requires = (ok: boolean, law: string, found?: TyId): void => cx.expr(expr, expr.kind, ok, law, found);
  const written = new Set<string>();
  const named = new Map<string, PropSource[]>();
  const give = (name: string, source: PropSource): void => {
    requires(fields.some((field) => field.name === name), `${owner} declares a prop ${name}`);
    named.set(name, [...(named.get(name) ?? []), source]);
  };
  for (const bind of binds) {
    switch (bind.kind) {
      case "prop": {
        const ty = cx.valueOf(bind.value, bind.bound, `the prop ${bind.name}`);
        if (ty === null) return;
        requires(!written.has(bind.name), `the prop ${bind.name} is written once`);
        written.add(bind.name);
        give(bind.name, { ty, optional: false });
        break;
      }
      case "spread": {
        const ty = cx.deferred(bind.value, "the operand of v-bind");
        if (ty === null) return;
        const given = cx.fieldsOf(ty);
        if (given === null) return requires(false, "the operand of v-bind is an object", ty);
        for (const { name, ty: value, optional } of given) give(name, { ty: value, optional });
        break;
      }
      default:
        unreachable(bind, "Vue prop");
    }
  }
  for (const field of fields) {
    const defect = propDefect(cx.q, field, named.get(field.name) ?? [], "missing");
    requires(defect !== "type", `the value of the prop ${field.name} has the declared type ${cx.tyText(field.ty)}`);
    requires(defect !== "absent", `${owner} gets its required prop ${field.name}`);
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

/**
 * `defineSlots` is optional, so a slot without a declaration has no props to compare.
 * `mapping` holds the type arguments of the child: the props of its slots may depend on them.
 */
function verifySlotContent(cx: VerifyContext, expr: VueComponentExpr, { name, content }: VueSlotContent, decl: VueSlotDecl | undefined, mapping: ReadonlyMap<DefId, TyId>): void {
  const { q, types } = cx;
  const requires = (ok: boolean, law: string, found?: TyId): void => cx.expr(expr, expr.kind, ok, law, found);
  requires(content.kind === "lambda", `the content of the slot ${name} is a lambda`);
  const fn = q.as(content.ty, "fn");
  if (fn === null || fn.async || fn.ret !== types.view || fn.params.length > 1) return requires(false, `the content of the slot ${name} is fn(props) → view, or fn() → view`, content.ty);
  const [param] = fn.params;
  const declared = slotFields(cx, decl);
  if (decl === undefined || declared === null) return;
  if (param === undefined || decl.props === null) return requires(param === undefined && decl.props === null, `the content of the slot ${name} has a parameter exactly when the slot has props`, content.ty);
  // The instance of a generic shape has a shape of its own, with the fields of the declared one.
  const fields = q.objectFields(param);
  const same = fields?.length === declared.length && declared.every((field) => fields.some((f) => f.name === field.name && f.optional === field.optional && f.ty === types.substitute(field.ty, mapping)));
  requires(same, `the parameter is the props object the slot ${name} declares`, param);
}

export function verifySlotOutlet(cx: VerifyContext, { sfc }: FnScope, expr: VueSlotOutletExpr): void {
  if (expr.fallback !== null) verifyContent(cx, expr, expr.fallback, "the fallback");
  const decl = sfc?.vue?.slots.find((s) => s.name === expr.name);
  cx.expr(expr, expr.kind, sfc !== null, "a slot is in a single-file component");
  const fields = slotFields(cx, decl);
  if (fields !== null) verifyBinds(cx, expr, expr.props, `the slot ${expr.name}`, fields);
}

/** Null for no slot, and for a shape with a defect, which is reported with the macros. */
function slotFields(cx: VerifyContext, decl: VueSlotDecl | undefined): readonly FieldDef[] | null {
  if (decl === undefined) return null;
  if (decl.props === null) return [];
  const fields = cx.q.isShape(decl.props) ? cx.q.fields(decl.props) : null;
  return fields?.every((field) => cx.isSound(field.ty)) === true ? fields : null;
}
