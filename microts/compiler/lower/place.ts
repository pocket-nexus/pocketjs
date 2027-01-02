// Place expressions.
//
// `lowerPlace` gives the location an expression names, for a use that can write it or keep a
// name of it. `lowerReadPlace` is for a use that reads: it differs for a property that the
// members of a union declare with different types. Its value is read in a `match` over the
// members, and a use that needs the location itself is not supported.

import { type HirExpr, type HirFieldExpr, type HirIndexExpr, type HirNarrowExpr, isCoreExpr } from "../hir/nodes.ts";
import { changesAbsence } from "../hir/visit.ts";
import { op, proj, rv } from "../mir/construct.ts";
import type { Operand, Place } from "../mir/nodes.ts";
import { operandType } from "../mir/place.ts";
import { bug, unreachable } from "../support/assert.ts";
import type { TyId } from "../support/ids.ts";
import { expectKind } from "../types/ty.ts";
import { operandValue, type PlaceRef, type Target, target } from "./binding.ts";
import { lowerCallPlace } from "./call.ts";
import { convert } from "./coerce-convert.ts";
import { testPresent, testVariants } from "./coerce-narrow.ts";
import type { FnCx } from "./context.ts";
import { lowerAssign } from "./expr-assign.ts";
import { lowerExpr, unreachedValue } from "./expr.ts";
import { lowerIntrinsicPlace } from "./intrinsics.ts";
import { asConstant, holdAcross } from "./notes.ts";
import { lowerChainPlace } from "./place-chain.ts";
import { lowerStmt } from "./stmt.ts";
import type { Shared } from "./shared.ts";
import { insideNewtype, keyedTarget, memberTarget, optionalOf, projectTarget, refOf, valueOf, withTarget } from "./targets.ts";
import { unsupported } from "./unsupported.ts";

/** Whether the location itself is needed ("name") or its value alone ("read"). */
export type PlaceUse = "name" | "read";

/**
 * The location an expression names. An expression that makes a new value gives the
 * temporary that holds it. The index and key operands are evaluated here, once.
 */
export function lowerPlace(cx: FnCx, expr: HirExpr): PlaceRef {
  return placeFor(cx, expr, "name");
}

/** As `lowerPlace`, for a use that reads the value at once and keeps no name of the location. */
export function lowerReadPlace(cx: FnCx, expr: HirExpr): PlaceRef {
  return locate(cx, expr, "read");
}

/** The location of an object that is present: the base of a property or an element. */
export function lowerObject(cx: FnCx, expr: HirExpr): Target {
  return objectFor(cx, expr, "name");
}

/** As `lowerObject`, for a use that reads. The object can have a type with more members than the expression. */
export function lowerReadObject(cx: FnCx, expr: HirExpr): Target {
  return objectFor(cx, expr, "read");
}

/**
 * The location for a use that can come after other code of the expression. Where that code
 * puts another object in the place, the use is for the object that is there now: the alias
 * analysis asks for its value, and a temporary holds it.
 */
export function placeFor(cx: FnCx, expr: HirExpr, use: PlaceUse): PlaceRef {
  if (cx.shared.alias.hold(expr.id) === "place") return locate(cx, expr, use);
  return refOf(cx, operandValue(cx.temp(cx.ty(expr), rv.use(lowerExpr(cx, expr)))));
}

function locate(cx: FnCx, expr: HirExpr, use: PlaceUse): PlaceRef {
  if (cx.isLeftOut(expr)) return refOf(cx, operandValue(unreachedValue(cx, expr)));
  if (!isCoreExpr(expr)) return refOf(cx, operandValue(lowerExpr(cx, expr)));
  switch (expr.kind) {
    case "local": {
      const binding = cx.lookup(expr.local);
      return binding.kind === "static" ? bug("a function without a run-time value is used as a place") : refOf(cx, binding);
    }
    case "global": {
      const place = cx.shared.alias.modulePlace(expr.def);
      return place === null ? target(cx.shared.state.global(cx.f, expr.def)) : asConstant(cx, expr.def, placeFor(cx, place, use));
    }
    case "field":
      return property(cx, expr, use);
    case "tupleField": {
      const tuple = objectFor(cx, expr.object, use);
      return projectTarget(cx, tuple, cx.shared.types.get(tuple.ty).kind === "tuple" ? proj.tupleField(expr.index) : proj.index(cx.f.i32(expr.index)));
    }
    case "keyedField": {
      const object = holdAcross(cx, objectFor(cx, expr.object, use), [expr.key]);
      return keyedTarget(cx, object, lowerExpr(cx, expr.key));
    }
    case "index":
      return element(cx, expr, use);
    case "narrow":
      return narrowed(cx, expr, use);
    case "optChain":
      return lowerChainPlace(cx, expr, use);
    case "coerce": {
      if (expr.how === "newtype-unwrap") {
        const ref = placeFor(cx, expr.value, use);
        return ref.kind === "target" ? insideNewtype(cx, ref) : bug("a newtype that can be absent is unwrapped without a narrowing");
      }
      if (expr.how !== "some") return refOf(cx, operandValue(lowerExpr(cx, expr)));
      const payload = placeFor(cx, expr.value, use);
      const ty = cx.ty(expr);
      const { inner } = expectKind(cx.shared.types.get(ty), "option");
      // The payload of another type is a new value, and so is an option inside the option.
      if (payload.kind === "target" && payload.ty === inner) return { kind: "optional", ty, present: cx.f.bool(true), payload, stored: false };
      return refOf(cx, operandValue(convert(cx, valueOf(cx, payload), ty)));
    }
    case "logical": {
      if (!changesAbsence(cx.shared.types, expr)) return refOf(cx, operandValue(lowerExpr(cx, expr)));
      const { present, payload } = optionalOf(cx, placeFor(cx, expr.left, use));
      return { kind: "optional", ty: cx.ty(expr), present, payload, stored: false };
    }
    case "seq":
      for (const stmt of expr.stmts) lowerStmt(cx, stmt);
      return placeFor(cx, expr.value, use);
    case "assign":
      return refOf(cx, lowerAssign(cx, expr)());
    case "call":
      return lowerCallPlace(cx, expr);
    case "intrinsic":
      return lowerIntrinsicPlace(cx, expr);
    // These give a value without a place of its own.
    case "cond":
    case "literal":
    case "enumLit":
    case "fnRef":
    case "lambda":
    case "unary":
    case "binary":
    case "object":
    case "array":
    case "tuple":
    case "template":
    case "await":
    case "error":
      return refOf(cx, operandValue(lowerExpr(cx, expr)));
    default:
      return unreachable(expr, "expression");
  }
}


function objectFor(cx: FnCx, expr: HirExpr, use: PlaceUse): Target {
  // A union of fewer members is a type of its own in the output. A part below it is the same
  // part of the union it was narrowed from.
  if (expr.kind === "narrow" && expr.how === "subunion") {
    const union = objectFor(cx, expr.value, use);
    if (expr.proof !== "flow") withTarget(cx, union, (at) => testVariants(cx, at, variantsIn(cx, union.ty, cx.ty(expr)), expr.proof));
    return union;
  }
  const ref = placeFor(cx, expr, use);
  return ref.kind === "target" ? ref : bug("a part of an optional location is used without a narrowing");
}

// ------------------------------------------------------------------------------------
// Properties
// ------------------------------------------------------------------------------------

function property(cx: FnCx, expr: HirFieldExpr, use: PlaceUse): Target {
  const object = objectFor(cx, expr.object, use);
  const ty = cx.shared.types.get(object.ty);
  if (ty.kind !== "union") return projectTarget(cx, object, proj.field(expr.name));
  const members = membersWith(cx.shared, object.ty, expr.name);
  const [first] = members;
  if (first === undefined) return bug(`no member of a union has the property "${expr.name}"`);
  if (members.every((member) => member.ty === first.ty)) return memberTarget(cx, object, expr.name, members.map((member) => member.name));
  if (use === "name") return unsupported(`the property "${expr.name}" that members of a union declare with different types, as a place that is written or named,`, expr.span);
  return target(joinedProperty(cx, object, expr.name, members, cx.ty(expr)));
}

/** The value of a property that the members declare with different types, in a local of the joined type. */
function joinedProperty(cx: FnCx, object: Target, name: string, members: readonly Member[], ty: TyId): Place {
  const { f } = cx;
  const value = cx.slot(ty, name);
  withTarget(cx, object, (at) => {
    const covers = members.length === variantNames(cx.shared, object.ty).length;
    const arms = members.map((member) => ({
      pattern: { kind: "variant" as const, name: member.name },
      body: () => f.assign(value, rv.use(convert(cx, op.read(f.project(at, proj.variant(member.name), proj.field(name))), ty))),
    }));
    // The narrowing that gave the type has excluded the other members.
    f.match(at, covers ? arms : [...arms, { pattern: { kind: "default" as const }, body: () => f.trap("unreachable") }], { exhaustive: true });
  });
  return value;
}

/** The names of the variants of a union, in their order. */
export function variantNames({ types, b }: Shared, union: TyId): readonly string[] {
  return b.types.unions.get(expectKind(types.get(union), "union").def).variantNames;
}

/** A member of a union that has a property: the name of its variant and the type of the property. */
export interface Member {
  readonly name: string;
  readonly ty: TyId;
}

export function membersWith(shared: Shared, union: TyId, property: string): readonly Member[] {
  const { types } = shared;
  const names = variantNames(shared, union);
  return types.unionDef(expectKind(types.get(union), "union").def).variants.flatMap(({ shape }, i) => {
    const field = types.fieldOf(shape, property);
    return field === undefined ? [] : [{ name: names[i] ?? bug("a member of a union without a name"), ty: types.valueType(field) }];
  });
}

/** The name of the variant that holds the objects of a type. */
export function variantOfMember(cx: FnCx, union: TyId, member: TyId): string {
  const { types } = cx.shared;
  const { variants } = types.unionDef(expectKind(types.get(union), "union").def);
  const { shape } = expectKind(types.get(member), "object");
  return variantNames(cx.shared, union)[variants.findIndex((variant) => variant.shape === shape)] ?? bug("a union has no member of the type");
}

/** The variants of a union that are the members of a union of some of them. */
function variantsIn(cx: FnCx, union: TyId, part: TyId): readonly string[] {
  const { types } = cx.shared;
  return types.unionDef(expectKind(types.get(part), "union").def).variants.map(({ shape }) => variantOfMember(cx, union, types.object(shape)));
}

// ------------------------------------------------------------------------------------
// Elements
// ------------------------------------------------------------------------------------

/**
 * An element. As a value it exists only where the index is inside the array, so it is an
 * optional location; as the target of an operator it is the place, whose use outside the
 * array is a trap.
 */
function element(cx: FnCx, expr: HirIndexExpr, use: PlaceUse): PlaceRef {
  const { types } = cx.shared;
  const { f } = cx;
  const array = holdAcross(cx, objectFor(cx, expr.object, use), [expr.index]);
  const index = cx.atom(lowerExpr(cx, expr.index), "index");
  const at = projectTarget(cx, array, proj.index(index));
  const present = insideOf(cx, array, index);
  if (present.kind === "const" && present.value.kind === "bool" && present.value.value && types.get(array.ty).kind === "fixed") return at;
  const ty = cx.ty(expr);
  if (ty !== at.ty) return types.option(at.ty) === ty ? { kind: "optional", ty, present, payload: at, stored: false } : at;
  const option = types.get(ty);
  if (option.kind !== "option" || option.absent !== "undefined") return at;
  // `undefined` in an array reads like an element that is not there.
  const found = cx.slot(types.bool, "present");
  f.if_(
    present,
    () => f.assign(found, rv.use(optionalOf(cx, at).present)),
    () => f.assign(found, rv.use(f.bool(false))),
  );
  return { kind: "optional", ty, present: op.read(found), payload: projectTarget(cx, at, proj.some), stored: false };
}

/** Whether an array has an element at the index. */
function insideOf(cx: FnCx, array: Target, index: Operand): Operand {
  const ty = cx.shared.types.get(array.ty);
  if (index.kind === "const" && index.value.kind === "int") {
    if (index.value.value < 0n) return cx.f.bool(false);
    if (ty.kind === "fixed") return cx.f.bool(index.value.value < BigInt(ty.len));
  }
  const position = positionOf(cx, index);
  return cx.temp(cx.shared.types.bool, rv.binary("lt", position, lengthOf(cx, array, operandType(position))));
}

/**
 * An index in an unsigned type, for one comparison with the length. A negative index is
 * larger than every length there.
 */
export function positionOf(cx: FnCx, index: Operand): Operand {
  const { types } = cx.shared;
  const from = types.get(operandType(index));
  const wide = from.kind === "int" && from.bits === 64 ? types.u64 : types.usize;
  if (index.kind === "const" && index.value.kind === "int" && index.value.value >= 0n) return op.int(index.value.value, wide);
  return operandType(index) === wide ? index : cx.temp(wide, rv.cast(index, wide));
}

/** The number of elements of an array, in an integer type. */
export function lengthOf(cx: FnCx, array: Target, ty: TyId): Operand {
  const sequence = cx.shared.types.get(array.ty);
  if (sequence.kind === "fixed") return op.int(sequence.len, ty);
  if (sequence.kind === "tuple") return op.int(sequence.elems.length, ty);
  if (array.steps.length === 0) return cx.temp(ty, rv.rt("seq.length", [op.read(array.base)], ty), "length");
  const length = cx.slot(ty, "length");
  withTarget(cx, array, (at) => cx.f.assign(length, rv.rt("seq.length", [op.read(at)], ty)));
  return op.read(length);
}

// ------------------------------------------------------------------------------------
// Narrowings
// ------------------------------------------------------------------------------------

/** A narrowing that selects a part of the storage. Every other one gives a new value. */
function narrowed(cx: FnCx, expr: HirNarrowExpr, use: PlaceUse): PlaceRef {
  switch (expr.how) {
    case "some": {
      const ref = placeFor(cx, expr.value, use);
      testPresent(cx, ref, expr.proof);
      return ref.kind === "optional" ? ref.payload : projectTarget(cx, ref, proj.some);
    }
    case "variant": {
      const union = objectFor(cx, expr.value, use);
      const name = variantOfMember(cx, union.ty, cx.ty(expr));
      if (expr.proof !== "flow") withTarget(cx, union, (at) => testVariants(cx, at, [name], expr.proof));
      return projectTarget(cx, union, proj.variant(name));
    }
    case "subunion":
    case "subenum":
    case "never":
    case "int-to-enum":
    case "str-to-enum":
    case "map-array":
      return refOf(cx, operandValue(lowerExpr(cx, expr)));
    default:
      return unreachable(expr.how, "narrowing");
  }
}
