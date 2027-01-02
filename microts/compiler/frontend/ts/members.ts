// Members of values that are already lowered: reads for expressions, destructuring and
// desugaring, and the same paths as targets of writes.
import ts from "typescript";
import type { HirExpr } from "../../hir/nodes.ts";
import type { TyId } from "../../support/ids.ts";
import { absencesOf, withAbsences } from "../../types/absence.ts";
import type { UnionDef } from "../../types/defs.ts";
import type { Absence } from "../../types/ty.ts";
import { converts } from "./coerce.ts";
import type { FnContext } from "./context.ts";
import { atSequence, intrinsic, isInert, isOption, isTextType, presentType, toText } from "./exprs-kit.ts";
import { enumOf, literalsOf } from "./types-literal.ts";

/**
 * The property `name` of an object or of every member of a union. `object` is a fresh
 * expression: a reference to a temporary when the value is read more than once.
 */
export function readProperty(cx: FnContext, object: HirExpr, name: string, at: ts.Node): HirExpr {
  const { types } = cx;
  if (object.ty === types.error) return object;
  if (name === "length") {
    const length = lengthOf(cx, object, at);
    if (length !== null) return length;
  }
  return fieldOf(cx, object, name, at);
}

/** The place or value `object.name`. Its type is that of the property as it is declared. */
export function fieldOf(cx: FnContext, object: HirExpr, name: string, at: ts.Node): HirExpr {
  const { types, hir, program } = cx;
  if (object.ty === types.error) return object;
  const span = cx.span(at);
  const ty = types.get(constraintOf(cx, object.ty));
  if (ty.kind === "object") {
    const field = types.fieldOf(ty.shape, name);
    if (field !== undefined) return field.ty === types.error ? cx.poisoned(at) : hir.expr("field", { object, name }, types.valueType(field), span);
  }
  if (ty.kind === "union") {
    const joined = unionField(cx, types.unionDef(ty.def), name, at);
    if (joined !== null) return hir.expr("field", { object, name }, joined, span);
    return cx.unsupported(at, `the property ${name}, which has types without a common one in the members of ${program.typeText(object.ty)},`, "test the discriminant of the union first");
  }
  return cx.unsupported(at, `the property ${name} of a value of type ${program.typeText(object.ty)}`);
}

/** A type parameter has the members of its constraint. */
export function constraintOf(cx: FnContext, ty: TyId): TyId {
  const found = cx.types.get(ty);
  if (found.kind !== "param") return ty;
  for (let scope = cx.typeScope; scope !== null; scope = scope.outer) {
    for (const [symbol, def] of scope.params) {
      const constraint = def === found.def ? symbol.declarations?.find(ts.isTypeParameterDeclaration)?.constraint : undefined;
      if (constraint !== undefined) return constraintOf(cx, cx.lowerTypeNode(constraint));
    }
  }
  return ty;
}

/** The type of a property all members of a union declare; null when they have no common type. */
export function unionField(cx: FnContext, { variants }: UnionDef, name: string, at: ts.Node): TyId | null {
  const { types } = cx;
  const fields = variants.map(({ shape }) => types.fieldOf(shape, name));
  const parts: TyId[] = [];
  const absences = new Set<Absence>();
  for (const field of fields) {
    if (field === undefined) return null;
    if (field.optional) absences.add("undefined");
    if (isOption(cx, field.ty)) for (const absent of absencesOf(types, field.ty)) absences.add(absent);
    parts.push(presentType(cx, field.ty));
  }
  const joined = joinParts(cx, [...new Set(parts)], at);
  return joined === null ? null : withAbsences(types, joined, [...absences]);
}

function joinParts(cx: FnContext, parts: readonly TyId[], at: ts.Node): TyId | null {
  const { types } = cx;
  const [first] = parts;
  if (first === undefined || parts.length === 1) return first ?? null;
  const literals = parts.map((ty) => literalsOf(types, ty));
  if (literals.every((values) => values !== null)) return enumOf(types, literals.flat());
  const decided = cx.inScope((lowering) => lowering.lowerDecided(cx.tsType(at)));
  const whole = decided === null ? null : presentType(cx, decided);
  return whole !== null && types.get(whole).kind === "union" && parts.every((part) => converts(cx, part, whole)) ? whole : null;
}

/** `length` of a string or an array. Null for a value without one. */
function lengthOf(cx: FnContext, object: HirExpr, at: ts.Node): HirExpr | null {
  const { types, hir } = cx;
  const value = atSequence(cx, object);
  const span = cx.span(at);
  const owner = constraintOf(cx, value.ty);
  const ty = types.get(owner);
  if (isTextType(cx, owner)) return intrinsic(cx, "str.length", [ty.kind === "enum" || ty.kind === "newtype" ? toText(cx, value) : value], types.i32, span);
  // The length of a tuple is a part of its type.
  if (ty.kind === "tuple") {
    const length = hir.int(BigInt(ty.elems.length), types.i32, span);
    return isInert(value) ? length : hir.expr("seq", { stmts: [hir.exprStmt(value)], value: length }, length.ty, span);
  }
  return types.elementType(owner) === undefined ? null : intrinsic(cx, "arr.length", [value], types.i32, span);
}

/** The element at a constant position: of a tuple its type, of an array an option. */
export function readElement(cx: FnContext, array: HirExpr, position: number, at: ts.Node): HirExpr {
  const { types, hir } = cx;
  const span = cx.span(at);
  return elementOf(cx, array, hir.int(BigInt(position), types.i32, span), at, "read");
}

/** `array[index]` for an integer index. As a target the type is that of an element. */
export function elementOf(cx: FnContext, object: HirExpr, index: HirExpr, at: ts.Node, use: "read" | "write"): HirExpr {
  const { types, hir, program } = cx;
  const array = atSequence(cx, object);
  if (array.ty === types.error) return array;
  if (index.ty === types.error) return index;
  const span = cx.span(at);
  const owner = constraintOf(cx, array.ty);
  const ty = types.get(owner);
  const position = index.kind === "literal" && index.value.kind === "int" ? Number(index.value.value) : null;
  if (ty.kind === "tuple") {
    const elem = position === null ? undefined : ty.elems[position];
    if (elem !== undefined && position !== null) return hir.expr("tupleField", { object: array, index: position }, elem, span);
    return cx.unsupported(at, `an element of ${program.typeText(array.ty)} at a position that is no constant`, "write the position as a number, or use an array with one element type");
  }
  if (types.elementType(owner) !== undefined) return use === "read" ? hir.index(array, index, span) : hir.indexTarget(array, index, span);
  if (use === "read" && isTextType(cx, owner)) return characterAt(cx, toText(cx, array), index, position !== null && position >= 0, span);
  return cx.unsupported(at, `an element of a value of type ${program.typeText(array.ty)}`);
}

/** `text[index]`. `str.at` counts a negative index from the end, and an index operator finds nothing there. */
function characterAt(cx: FnContext, text: HirExpr, index: HirExpr, isInside: boolean, span: HirExpr["span"]): HirExpr {
  const { types, hir } = cx;
  const result = types.option(types.str);
  const integer = types.get(index.ty);
  if (isInside || integer.kind === "usize" || (integer.kind === "int" && !integer.signed)) return intrinsic(cx, "str.at", [text, index], result, span);
  return cx.sequence(span, () => {
    const held = cx.temp(text, "text");
    const at = cx.temp(index, "at");
    const cond = hir.binary("ge", hir.localRef(at, span), hir.int(0n, index.ty, span), span);
    const found = intrinsic(cx, "str.at", [hir.localRef(held, span), hir.localRef(at, span)], result, span);
    return hir.expr("cond", { cond, then: found, else: hir.none(result, span) }, result, span);
  });
}
