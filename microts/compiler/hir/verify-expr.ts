// The typing rules of the core expressions.

import { unreachable } from "../support/assert.ts";
import type { TyId } from "../support/ids.ts";
import { absencesOf, admits } from "../types/absence.ts";
import type { FieldDef, UnionDef } from "../types/defs.ts";
import type { LiteralValue } from "../types/keys.ts";
import { type Absence, isInteger } from "../types/ty.ts";
import { intrinsicInfo } from "./intrinsics.ts";
import type {
  HirArrayExpr,
  HirCallExpr,
  HirCoreExpr,
  HirFieldExpr,
  HirIndexExpr,
  HirIntrinsicExpr,
  HirKeyedFieldExpr,
  HirLiteralExpr,
  HirObjectExpr,
  HirOptChainExpr,
  HirTupleFieldExpr,
} from "./nodes.ts";
import { readOnly, verifyAssign } from "./verify-assign.ts";
import { coercionIsLegal, integerFits, narrowIsLegal } from "./verify-coerce.ts";
import type { FnScope, VerifyContext } from "./verify-context.ts";
import { verifyIntrinsicTypes } from "./verify-intrinsics.ts";
import { verifyBinary, verifyLogical, verifyUnary } from "./verify-operators.ts";
import { verifyReference } from "./verify-refs.ts";
import { isPlaceExpr } from "./visit.ts";

/**
 * Checks one node against the types of its parts, which have no defect. `written` says
 * the node is the target of an assignment.
 */
export function verifyCoreExpr(cx: VerifyContext, scope: FnScope, expr: HirCoreExpr, written: boolean): void {
  const { q, types } = cx;
  switch (expr.kind) {
    case "literal":
      return verifyLiteral(cx, expr);
    case "enumLit": {
      const ty = q.as(expr.ty, "enum");
      const exists = ty !== null && ty.def === expr.def && expr.variant in types.enumDef(ty.def).variants;
      return cx.expr(expr, "enum-lit", exists, `the type is the enum and has the variant ${expr.variant}`, expr.ty);
    }
    case "local":
    case "global":
    case "fnRef":
    case "lambda":
      return verifyReference(cx, scope, expr);
    case "unary":
      return verifyUnary(cx, expr);
    case "binary":
      return verifyBinary(cx, expr);
    case "logical":
      return verifyLogical(cx, expr);
    case "cond":
      cx.expr(expr, "condition", expr.cond.ty === types.bool, "the condition is a bool", expr.cond.ty);
      cx.expr(expr, "cond", expr.then.ty === expr.ty, "the first branch has the type of the expression", expr.then.ty);
      return cx.expr(expr, "cond", expr.else.ty === expr.ty, "the second branch has the type of the expression", expr.else.ty);
    case "call":
      return verifyCall(cx, expr);
    case "intrinsic":
      return verifyIntrinsic(cx, scope, expr);
    case "field":
      return verifyField(cx, expr);
    case "keyedField":
      return verifyKeyedField(cx, expr);
    case "tupleField":
      return verifyTupleField(cx, expr);
    case "index":
      return verifyIndex(cx, expr, written);
    case "optChain":
      return verifyOptChain(cx, expr);
    case "object":
      return verifyObject(cx, expr);
    case "array":
      return verifyArray(cx, expr);
    case "tuple":
      return cx.expr(expr, "tuple", q.isTupleOf(expr.ty, expr.elems.map((e) => e.ty)), "the type is the tuple of the element types", expr.ty);
    case "template":
      cx.expr(expr, "template", expr.ty === types.str, "the result is a string", expr.ty);
      for (const part of expr.parts) {
        if (part.kind === "expr") cx.expr(part.value, "template", q.isDisplayable(part.value.ty), "a part of a template has a text form", part.value.ty);
      }
      return;
    case "assign":
      return verifyAssign(cx, expr);
    case "coerce":
      return cx.expr(expr, "coerce", coercionIsLegal(types, expr.how, expr.value.ty, expr.ty, (ty) => cx.constraintOf(ty)), `"${expr.how}" takes ${cx.tyText(expr.value.ty)} to the type of the node`, expr.ty);
    case "narrow":
      return cx.expr(expr, "narrow", narrowIsLegal(types, expr.how, expr.value.ty, expr.ty), `"${expr.how}" takes ${cx.tyText(expr.value.ty)} to the type of the node`, expr.ty);
    case "await":
      return cx.expr(expr, "await-type", q.isTaskOf(expr.value.ty, expr.ty), `the operand is a task of ${cx.tyText(expr.ty)}`, expr.value.ty);
    case "seq":
      return cx.expr(expr, "seq-type", expr.value.ty === expr.ty, "the type is that of the last value", expr.ty);
    case "error":
      return;
    default:
      return unreachable(expr, "HIR expression");
  }
}

function verifyLiteral(cx: VerifyContext, expr: HirLiteralExpr): void {
  const { value } = expr;
  const base = cx.q.get(cx.q.underlying(expr.ty));
  const fits = (ok: boolean): void => cx.expr(expr, "literal-type", ok, `a literal of kind "${value.kind}" has that type or a newtype or capacity over it`, expr.ty);
  switch (value.kind) {
    case "bool":
    case "float":
    case "str":
      return fits(base.kind === value.kind);
    case "int":
      if (!isInteger(base)) return fits(false);
      return cx.expr(expr, "literal-range", integerFits(value.value, base), `${value.value} is in the range of the type`, expr.ty);
    case "unit":
      return fits(expr.ty === cx.types.unit);
    case "none":
      return cx.expr(expr, "literal-type", cx.q.as(expr.ty, "option")?.absent === "undefined", "undefined has a type that admits it", expr.ty);
    case "null":
      return cx.expr(expr, "literal-type", admits(cx.types, expr.ty, "null"), "null has a type that admits it", expr.ty);
    default:
      return unreachable(value, "literal");
  }
}

// ------------------------------------------------------------------------------------
// Calls
// ------------------------------------------------------------------------------------

function verifyCall(cx: VerifyContext, expr: HirCallExpr): void {
  const fn = cx.q.as(expr.callee.ty, "fn");
  if (fn === null) return cx.expr(expr, "call-callee", false, "the callee is a function", expr.callee.ty);
  cx.expr(expr, "call-args", fn.params.length === expr.args.length, `a function of ${fn.params.length} parameters gets as many arguments, not ${expr.args.length}`);
  expr.args.forEach((arg, i) => {
    const param = fn.params[i];
    if (param !== undefined) cx.expr(arg, "call-args", arg.ty === param, `argument ${i} has the type ${cx.tyText(param)} of its parameter`, arg.ty);
  });
  const fits = fn.async ? cx.q.isTaskOf(expr.ty, fn.ret) : expr.ty === fn.ret;
  cx.expr(expr, "call-type", fits, `the call yields ${fn.async ? "a task of " : ""}${cx.tyText(fn.ret)}`, expr.ty);
}

function verifyIntrinsic(cx: VerifyContext, scope: FnScope, expr: HirIntrinsicExpr): void {
  for (const arg of expr.typeArgs) if (!cx.usable(arg, scope.enclosing, { kind: "expr", expr }, expr.span)) return;
  const { op, args } = expr;
  const { arity, mutates, callbacks } = intrinsicInfo(op);
  const [min, max] = arity;
  const fits = args.length >= min && args.length <= max;
  cx.expr(expr, "intrinsic-arity", fits, `${op} takes ${min === max ? min : `${min} to ${max}`} arguments, not ${args.length}`);
  for (const i of mutates) {
    const arg = args[i];
    if (arg === undefined) continue;
    cx.expr(arg, "intrinsic-place", isPlaceExpr(arg), `argument ${i} of ${op} is a place`);
    const law = readOnly(cx, arg, "content");
    if (law !== null) cx.expr(arg, "intrinsic-place", false, law);
  }
  for (const i of callbacks) {
    const arg = args[i];
    if (arg !== undefined) cx.expr(arg, "intrinsic-callback", cx.q.is(arg.ty, "fn"), `argument ${i} of ${op} is a function`, arg.ty);
  }
  if (fits) verifyIntrinsicTypes(cx, expr);
}

// ------------------------------------------------------------------------------------
// Members
// ------------------------------------------------------------------------------------

function verifyField(cx: VerifyContext, expr: HirFieldExpr): void {
  const owner = cx.constraintOf(expr.object.ty);
  const union = cx.q.unionDef(owner);
  if (union !== null) return cx.expr(expr, "field", isUnionField(cx, union, expr.name, expr.ty), `every member of ${cx.tyText(owner)} has the property ${expr.name}, and the type joins theirs`, expr.ty);
  const field = cx.q.objectFields(owner)?.find((f) => f.name === expr.name);
  if (field === undefined) return cx.expr(expr, "field", false, `the object has a property ${expr.name}`, owner);
  cx.expr(expr, "field", cx.q.isValueOf(expr.ty, field), `the type is that of a value of the property ${expr.name}`, expr.ty);
}

/**
 * The type of a property that every member declares: their common type; for enums, such
 * as the discriminant, the enum of all their variants; for objects, a union of them. It
 * is an option when the property can be absent in a member.
 */
function isUnionField(cx: VerifyContext, union: UnionDef, name: string, ty: TyId): boolean {
  const { q } = cx;
  const target = q.is(ty, "option") ? q.presentPart(ty) : ty;
  const absences = new Set<Absence>();
  const parts: TyId[] = [];
  for (const { shape } of union.variants) {
    const field = q.fields(shape).find((f) => f.name === name);
    if (field === undefined) return false;
    if (field.optional) absences.add("undefined");
    const isOption = q.is(field.ty, "option");
    if (isOption) for (const absence of absencesOf(q.types, field.ty)) absences.add(absence);
    parts.push(isOption ? q.presentPart(field.ty) : field.ty);
  }
  const admitted = q.is(ty, "option") ? absencesOf(q.types, ty) : [];
  if (admitted.length !== absences.size || !admitted.every((absence) => absences.has(absence))) return false;
  if (parts.every((part) => part === target)) return true;

  const all = q.literals(target);
  if (all !== null) {
    const found = new Set<LiteralValue>();
    for (const part of parts) {
      const literals = q.literals(part);
      if (literals === null) return false;
      for (const literal of literals) found.add(literal);
    }
    return found.size === all.length && all.every((literal) => found.has(literal));
  }
  return parts.every((part) => part === target || coercionIsLegal(cx.types, "variant-to-union", part, target) || coercionIsLegal(cx.types, "union-widen", part, target));
}

function verifyKeyedField(cx: VerifyContext, expr: HirKeyedFieldExpr): void {
  const fields = cx.fieldsOf(expr.object.ty);
  if (fields === null) return cx.expr(expr, "keyed-field", false, "the operand is an object", expr.object.ty);
  const keys = cx.q.enumDef(expr.key.ty);
  if (keys === null) return cx.expr(expr, "keyed-field", false, "the key is an enum", expr.key.ty);
  cx.expr(expr, "keyed-field", fields.length === keys.variants.length, `the object has ${keys.variants.length} properties, one per value of ${cx.tyText(expr.key.ty)}`, expr.object.ty);
  for (const variant of keys.variants) {
    const field = fields.find((f) => f.name === String(variant));
    cx.expr(expr, "keyed-field", field !== undefined && cx.q.isValueOf(expr.ty, field), `the object has a property ${variant} of the type of the node`, expr.ty);
  }
}

function verifyTupleField(cx: VerifyContext, expr: HirTupleFieldExpr): void {
  const elems = cx.q.tupleElems(expr.object.ty);
  if (elems === null) return cx.expr(expr, "tuple-field", false, "the operand is a tuple", expr.object.ty);
  const elem = elems[expr.index];
  if (elem === undefined) return cx.expr(expr, "tuple-field", false, `the tuple has an element ${expr.index}`, expr.object.ty);
  cx.expr(expr, "tuple-field", expr.ty === elem, `the type is that of element ${expr.index}, ${cx.tyText(elem)}`, expr.ty);
}

function verifyIndex(cx: VerifyContext, expr: HirIndexExpr, written: boolean): void {
  const { object, index, ty } = expr;
  const elem = cx.q.element(object.ty);
  if (elem === null) return cx.expr(expr, "index", false, "the operand is an array", object.ty);
  cx.expr(expr, "index", cx.q.isInteger(index.ty), "the index is an integer", index.ty);
  if (written) return cx.expr(expr, "index", ty === elem, `the target of an assignment has the element type ${cx.tyText(elem)}`, ty);
  if (isInsideFixed(cx, expr)) return cx.expr(expr, "index", ty === elem, `a read at a constant position inside the array yields ${cx.tyText(elem)}`, ty);
  cx.expr(expr, "index", cx.q.isOptionOf(ty, elem), `a read yields ${cx.tyText(elem)} or an absent value`, ty);
}

/** A constant index inside a fixed array: the read cannot miss. */
function isInsideFixed(cx: VerifyContext, { object, index }: HirIndexExpr): boolean {
  const fixed = cx.q.as(object.ty, "fixed");
  if (fixed === null || index.kind !== "literal" || index.value.kind !== "int") return false;
  return index.value.value >= 0n && index.value.value < BigInt(fixed.len);
}

function verifyOptChain(cx: VerifyContext, expr: HirOptChainExpr): void {
  const base = expr.base.ty;
  if (!cx.q.is(base, "option")) return cx.expr(expr, "opt-chain", false, "the base is an option", base);
  const binder = cx.localAt(expr.binder);
  if (binder !== null && cx.isSound(binder.ty)) cx.expr(expr, "opt-chain", narrowIsLegal(cx.types, "some", base, binder.ty), `the binder has the type of ${cx.tyText(base)} without an absent value`, binder.ty);
  cx.expr(expr, "opt-chain", cx.q.isOptionOf(expr.ty, expr.body.ty), `the type is an option of ${cx.tyText(expr.body.ty)}`, expr.ty);
}

// ------------------------------------------------------------------------------------
// Aggregates
// ------------------------------------------------------------------------------------

function verifyObject(cx: VerifyContext, expr: HirObjectExpr): void {
  const { q } = cx;
  const ty = q.as(expr.ty, "object");
  // Without this the shape of the node may not be in the table.
  if (ty === null || ty.shape !== expr.shape) return cx.expr(expr, "object-type", false, "the type is the object type of the shape", expr.ty);

  const fields = q.fields(ty.shape);
  const set = new Set<string>();
  expr.parts.forEach((part, i) => {
    switch (part.kind) {
      case "field": {
        const field = fields.find((f) => f.name === part.name);
        if (field === undefined) return cx.expr(expr, "object-part", false, `the shape has a property ${part.name}`, expr.ty);
        set.add(part.name);
        return cx.expr(part.value, "object-part", q.isValueOf(part.value.ty, field), `the value has the type of the property ${part.name}`, part.value.ty);
      }
      case "spread": {
        const sources = q.objectFields(part.value.ty);
        if (sources === null) return cx.expr(part.value, "object-part", false, "a spread value is an object", part.value.ty);
        const overridden = (name: string): boolean => expr.parts.slice(i + 1).some((later) => later.kind === "field" && later.name === name);
        for (const source of sources) {
          const field = fields.find((f) => f.name === source.name);
          const fits = field !== undefined && (overridden(source.name) || spreadFits(cx, source, field));
          cx.expr(part.value, "object-part", fits, `the property ${source.name} of a spread value is a property of the shape, of the same type`, part.value.ty);
          // An optional property of the source may be absent, and then sets nothing.
          if (!source.optional) set.add(source.name);
        }
        return;
      }
      default:
        return unreachable(part, "object part");
    }
  });
  for (const field of fields) cx.expr(expr, "object-missing", field.optional || set.has(field.name), `the required property ${field.name} is set`);
}

/**
 * Whether a property of a spread value may set `field`. A property of an option type sets
 * an absent value; an optional one that is absent sets nothing.
 */
function spreadFits({ q }: VerifyContext, source: FieldDef, field: FieldDef): boolean {
  if (q.withoutOption(field.ty) !== q.withoutOption(source.ty)) return false;
  return q.optionInner(source.ty) === null || field.optional || q.optionInner(field.ty) !== null;
}

function verifyArray(cx: VerifyContext, expr: HirArrayExpr): void {
  const ty = cx.q.get(expr.ty);
  const { parts } = expr;
  if (ty.kind !== "array" && ty.kind !== "fixed") {
    const isEmpty = ty.kind === "tuple" && ty.elems.length === 0 && parts.length === 0;
    return cx.expr(expr, "array", isEmpty, "the type is an array or a fixed array", expr.ty);
  }
  const counted = ty.kind === "array" || (ty.len === parts.length && parts.every((part) => part.kind === "item"));
  cx.expr(expr, "array", counted, "a fixed array has one item per element and no spread", expr.ty);
  for (const { kind, value } of parts) {
    if (kind === "item") cx.expr(value, "array", value.ty === ty.elem, `an item has the element type ${cx.tyText(ty.elem)}`, value.ty);
    else cx.expr(value, "array", cx.q.element(value.ty) === ty.elem, `a spread value is an array of ${cx.tyText(ty.elem)}`, value.ty);
  }
}
