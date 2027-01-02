// Object literals.
//
// The position gives the shape: of an object type, or of the one member of a union that
// the discriminant in the literal selects. Without a position the properties do.
import ts from "typescript";
import type { HirExpr, HirObjectPart } from "../../hir/nodes.ts";
import type { ShapeId, TyId } from "../../support/ids.ts";
import { withoutAbsence } from "../../types/absence.ts";
import type { FieldDef } from "../../types/defs.ts";
import { canBe, chain } from "./absence.ts";
import { coerceTo, converts, expectedFn, widenInferred } from "./coerce.ts";
import { lowerCondition } from "./conditions.ts";
import type { FnContext } from "./context.ts";
import { check, synth } from "./dispatch.ts";
import { isError, presentType, skipParens } from "./exprs-kit.ts";
import { propertyName } from "./exprs-members.ts";
import { lowerReference } from "./exprs.ts";
import { lowerLambda } from "./lambdas.ts";
import { literalValueOf } from "./types-literal.ts";

export function lowerObjectLiteral(cx: FnContext, node: ts.ObjectLiteralExpression, expected: TyId | null): HirExpr {
  const { types } = cx;
  const shape = expected === null ? null : shapeFor(cx, node, presentType(cx, expected));
  return shape === "reported" ? cx.poisoned(node) : shape === null ? inferObject(cx, node) : objectOf(cx, node, shape, types.object(shape));
}

/** The shape the position asks for. Null where it asks for no object. */
function shapeFor(cx: FnContext, node: ts.ObjectLiteralExpression, expected: TyId): ShapeId | "reported" | null {
  const { types, checker, program } = cx;
  const ty = types.get(expected);
  const ofClass = (shape: ShapeId): ShapeId | "reported" => {
    if (!types.isClass(shape)) return shape;
    cx.error("MT2016", node, `an object literal is stored at type ${program.typeText(types.object(shape))}, which is a class`, {
      help: "make the value with `new`, or declare an object type with the properties",
    });
    return "reported";
  };
  if (ty.kind === "object") return ofClass(ty.shape);
  if (ty.kind !== "union") return null;
  const { discriminant, variants } = types.unionDef(ty.def);
  const property = checker.getPropertyOfType(cx.tsType(node), discriminant);
  const tag = property === undefined ? undefined : literalValueOf(checker.getTypeOfSymbolAtLocation(property, node), checker);
  const member = variants.find((variant) => variant.tag === tag);
  if (member !== undefined) return ofClass(member.shape);
  cx.unsupported(node, `an object literal whose ${discriminant} does not select one member of ${program.typeText(expected)}`, `write one literal per value of ${discriminant}`);
  return "reported";
}

// ------------------------------------------------------------------------------------
// The properties
// ------------------------------------------------------------------------------------

/** The name of a property. Null after a report. */
function nameOf(cx: FnContext, name: ts.PropertyName): string | null {
  const known = propertyName(cx, name);
  if (known !== null) return known;
  cx.error("MT2002", name, "the name of the property is known at run time only", { help: "write one assignment per name, or an array of records" });
  return null;
}

/** Reports the members of a literal that are no properties with a value. */
function isProperty(cx: FnContext, member: ts.ObjectLiteralElementLike): member is ts.PropertyAssignment | ts.ShorthandPropertyAssignment | ts.MethodDeclaration {
  if (ts.isGetAccessorDeclaration(member) || ts.isSetAccessorDeclaration(member)) {
    const word = ts.isGetAccessorDeclaration(member) ? "get" : "set";
    cx.unsupported(member, `\`${word}\` in an object literal`, "write a function property, or declare a class");
    return false;
  }
  return !ts.isSpreadAssignment(member);
}

function valueOf(cx: FnContext, member: ts.PropertyAssignment | ts.ShorthandPropertyAssignment | ts.MethodDeclaration, expected: TyId | null): HirExpr {
  if (ts.isMethodDeclaration(member)) {
    const fn = lowerLambda(cx, member, expectedFn(cx, expected));
    return expected === null ? fn : coerceTo(cx, fn, expected, member);
  }
  if (ts.isShorthandPropertyAssignment(member)) {
    const value = lowerReference(cx, member.name, expected);
    return expected === null ? widenInferred(cx, value) : coerceTo(cx, value, expected, member.name);
  }
  return expected === null ? widenInferred(cx, synth(cx, member.initializer)) : check(cx, member.initializer, expected);
}

/** An object of a shape that is known. */
function objectOf(cx: FnContext, node: ts.ObjectLiteralExpression, shape: ShapeId, ty: TyId): HirExpr {
  const { types, program } = cx;
  const parts: HirObjectPart[] = [];
  let failed: HirExpr | null = null;
  for (const [i, member] of node.properties.entries()) {
    const span = cx.span(member);
    if (ts.isSpreadAssignment(member)) {
      const later = new Set(node.properties.slice(i + 1).flatMap((other) => (ts.isSpreadAssignment(other) || other.name === undefined ? [] : [textOf(cx, other.name)])));
      const value = lowerSpread(cx, member.expression, shape, later, namesIn(cx, parts));
      if (isError(cx, value)) failed ??= value;
      else parts.push({ kind: "spread", value, span });
      continue;
    }
    const name = isProperty(cx, member) && member.name !== undefined ? nameOf(cx, member.name) : null;
    const field = name === null ? undefined : types.fieldOf(shape, name);
    if (name === null || !isValueMember(member)) {
      failed ??= cx.poisoned(member);
      continue;
    }
    if (field === undefined) {
      cx.error("MT2008", member, `the type ${program.typeText(ty)} of this object has no property ${name}`, { help: "remove the property" });
      failed ??= cx.poisoned(member);
      continue;
    }
    const value = valueOf(cx, member, types.valueType(field));
    if (isError(cx, value)) failed ??= value;
    else parts.push({ kind: "field", name, value, span });
  }
  return failed ?? missingProperties(cx, node, shape, parts) ?? cx.hir.expr("object", { shape, parts }, ty, cx.span(node));
}

/** The properties the parts give, in some cases or in every one. */
function namesIn({ types }: FnContext, parts: readonly HirObjectPart[]): ReadonlySet<string> {
  const given = new Set<string>();
  for (const part of parts) {
    if (part.kind === "field") given.add(part.name);
    const spread = part.kind === "spread" ? types.get(part.value.ty) : null;
    if (spread?.kind === "object") for (const { name } of types.shape(spread.shape).fields) given.add(name);
  }
  return given;
}

/** The report for a literal that leaves out a required property, as in `{} as Row`. Null for a complete one. */
function missingProperties(cx: FnContext, node: ts.ObjectLiteralExpression, shape: ShapeId, parts: readonly HirObjectPart[]): HirExpr | null {
  const { types, program } = cx;
  const given = namesIn(cx, parts);
  const missing = types.shape(shape).fields.filter(({ name, optional }) => !optional && !given.has(name));
  if (missing.length === 0) return null;
  const names = missing.map(({ name }) => `\`${name}\``).join(", ");
  cx.error("MT2008", node, `the object has no value for ${names} of the type ${program.typeText(types.object(shape))}`, {
    help: "write every property of the type, or declare as optional those that get their value later",
  });
  return cx.poisoned(node);
}

function isValueMember(member: ts.ObjectLiteralElementLike): member is ts.PropertyAssignment | ts.ShorthandPropertyAssignment | ts.MethodDeclaration {
  return ts.isPropertyAssignment(member) || ts.isShorthandPropertyAssignment(member) || ts.isMethodDeclaration(member);
}

/** The name without a report. */
function textOf(cx: FnContext, name: ts.PropertyName): string | null {
  if (ts.isIdentifier(name) || ts.isStringLiteralLike(name)) return name.text;
  if (ts.isNumericLiteral(name)) return String(Number(name.text));
  const value = ts.isComputedPropertyName(name) ? literalValueOf(cx.tsType(name.expression), cx.checker) : undefined;
  return value === undefined ? null : String(value);
}

// ------------------------------------------------------------------------------------
// Spreads
// ------------------------------------------------------------------------------------

/**
 * The value of `...value` with properties that fit `shape`. The names in `later` are written
 * again after it, and the parts before it give those in `earlier`.
 */
function lowerSpread(cx: FnContext, node: ts.Expression, shape: ShapeId, later: ReadonlySet<string | null>, earlier: ReadonlySet<string>): HirExpr {
  const { types, hir } = cx;
  const inner = skipParens(node);
  const span = cx.span(node);
  // `...(c ? { a } : {})` and `...(c && { a })`: the properties are there in one case.
  const isAnd = ts.isBinaryExpression(inner) && inner.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken;
  if (isAnd || ts.isConditionalExpression(inner)) {
    const [condition, whenTrue, whenFalse] = ts.isBinaryExpression(inner) ? [inner.left, inner.right, null] : [inner.condition, inner.whenTrue, inner.whenFalse];
    const ambiguous = [whenTrue, ...(whenFalse === null ? [] : [whenFalse])].map((value) => writesUndefined(cx, value, earlier, later)).find((name) => name !== null);
    if (ambiguous != null) return rejectUndefined(cx, node, ambiguous);
    const part = types.object(types.internShape(optionalPart(cx, [whenTrue, ...(whenFalse === null ? [] : [whenFalse])], shape, later)));
    const cond = lowerCondition(cx, condition);
    const then = asPart(cx, check(cx, whenTrue, part), part, whenTrue);
    const otherwise = whenFalse === null ? emptyObject(cx, part, node) : asPart(cx, check(cx, whenFalse, part), part, whenFalse);
    const failed = [cond, then, otherwise].find((value) => isError(cx, value));
    return failed ?? hir.expr("cond", { cond, then, else: otherwise }, part, span);
  }

  const value = synth(cx, node);
  if (isError(cx, value)) return value;
  const ty = types.get(value.ty);
  if (ty.kind === "option") {
    const source = types.get(presentType(cx, value.ty));
    if (source.kind !== "object") return notSpread(cx, value, node);
    const ambiguous = writesUndefined(cx, node, earlier, later);
    if (ambiguous !== null) return rejectUndefined(cx, node, ambiguous);
    const part = types.object(types.internShape(partOf(cx, source.shape, shape, later).map((field) => ({ ...field, optional: true }))));
    const present = chain(cx, value, (found) => coerceTo(cx, found, part, node), span);
    return isError(cx, present) ? present : hir.expr("logical", { op: "coalesce", left: present, right: emptyObject(cx, part, node) }, part, span);
  }
  if (ty.kind !== "object") return notSpread(cx, value, node);
  const sources = types.shape(ty.shape).fields;
  const fits = sources.every((source) => {
    const field = types.fieldOf(shape, source.name);
    if (field === undefined || later.has(source.name)) return field !== undefined;
    const isSame = withoutAbsence(types, field.ty, "undefined") === withoutAbsence(types, source.ty, "undefined");
    return isSame && (!canBe(cx, source.ty, "undefined") || field.optional || canBe(cx, field.ty, "undefined"));
  });
  return fits ? value : coerceTo(cx, value, types.object(types.internShape(partOf(cx, ty.shape, shape, later))), node);
}

/**
 * A property that a value which is spread in one case alone gives as `undefined`, and that a
 * part before it gives as well. The spread has every property as an optional one, whose
 * `undefined` leaves the earlier value.
 */
function writesUndefined(cx: FnContext, value: ts.Expression, earlier: ReadonlySet<string>, later: ReadonlySet<string | null>): string | null {
  const admits = (type: ts.Type): boolean => (type.flags & ts.TypeFlags.Undefined) !== 0 || (type.isUnion() && type.types.some(admits));
  const properties = cx.checker.getNonNullableType(cx.tsType(value)).getProperties();
  const found = properties.find((property) => (property.flags & ts.SymbolFlags.Optional) === 0 && earlier.has(property.name) && !later.has(property.name) && admits(cx.checker.getTypeOfSymbolAtLocation(property, value)));
  return found?.name ?? null;
}

function rejectUndefined(cx: FnContext, at: ts.Node, name: string): HirExpr {
  return cx.unsupported(at, `a spread in one case alone that can give \`${name}\` the value undefined over an earlier one`, `write the property with both cases: \`${name}: condition ? … : …\``);
}

function notSpread(cx: FnContext, value: HirExpr, at: ts.Node): HirExpr {
  return cx.unsupported(at, `a spread of a value of type ${cx.program.typeText(value.ty)} in an object`, "test the discriminant of the union first, or write the properties");
}

function asPart(cx: FnContext, value: HirExpr, part: TyId, at: ts.Node): HirExpr {
  return isError(cx, value) ? value : coerceTo(cx, value, part, at);
}

function emptyObject(cx: FnContext, ty: TyId, at: ts.Node): HirExpr {
  const { types, hir } = cx;
  const object = types.get(ty);
  return object.kind === "object" ? hir.expr("object", { shape: object.shape, parts: [] }, ty, cx.span(at)) : cx.poisoned(at);
}

/** The properties of `source` that the literal takes from it, with the types they have in `shape`. */
function partOf(cx: FnContext, source: ShapeId, shape: ShapeId, later: ReadonlySet<string | null>): FieldDef[] {
  const { types } = cx;
  return types.shape(source).fields.flatMap((field) => {
    const target = later.has(field.name) ? undefined : types.fieldOf(shape, field.name);
    return target === undefined ? [] : [{ name: field.name, ty: target.ty, optional: field.optional, readonly: false }];
  });
}

/** The same for values of which one is spread: every property can be missing. */
function optionalPart(cx: FnContext, values: readonly ts.Expression[], shape: ShapeId, later: ReadonlySet<string | null>): FieldDef[] {
  const names = new Set(values.flatMap((value) => cx.checker.getNonNullableType(cx.tsType(value)).getProperties().map(({ name }) => name)));
  return cx.types.shape(shape).fields.flatMap(({ name, ty }) => (names.has(name) && !later.has(name) ? [{ name, ty, optional: true, readonly: false }] : []));
}

// ------------------------------------------------------------------------------------
// Without an expected type
// ------------------------------------------------------------------------------------

/** The shape has the properties in the literal, each with the type of its value. */
function inferObject(cx: FnContext, node: ts.ObjectLiteralExpression): HirExpr {
  const { types } = cx;
  const decided = cx.inScope((lowering) => lowering.lowerDecided(cx.tsType(node)));
  const own = decided === null ? null : types.get(decided);
  if (own?.kind === "object") return objectOf(cx, node, own.shape, types.object(own.shape));

  const fields = new Map<string, FieldDef>();
  const parts: HirObjectPart[] = [];
  let failed: HirExpr | null = null;
  for (const member of node.properties) {
    const span = cx.span(member);
    if (ts.isSpreadAssignment(member)) {
      const value = synth(cx, member.expression);
      const ty = types.get(value.ty);
      if (ty.kind !== "object") {
        failed ??= isError(cx, value) ? value : notSpread(cx, value, member.expression);
        continue;
      }
      // A spread copies properties, and a private name of an instance is none.
      const properties = types.properties(ty.shape);
      const record = properties.length === types.shape(ty.shape).fields.length ? value.ty : types.object(types.internShape(properties));
      for (const field of properties) fields.set(field.name, joinField(cx, fields.get(field.name), field));
      parts.push({ kind: "spread", value: coerceTo(cx, value, record, member.expression), span });
      continue;
    }
    const name = isProperty(cx, member) && member.name !== undefined ? nameOf(cx, member.name) : null;
    if (name === null || !isValueMember(member)) {
      failed ??= cx.poisoned(member);
      continue;
    }
    const value = valueOf(cx, member, null);
    if (isError(cx, value)) {
      failed ??= value;
      continue;
    }
    fields.set(name, { name, ty: value.ty, optional: false, readonly: false });
    parts.push({ kind: "field", name, value, span });
  }
  if (failed !== null) return failed;
  const shape = types.internShape([...fields.values()]);
  return cx.hir.expr("object", { shape, parts }, types.object(shape), cx.span(node));
}

/** An optional property of a spread value leaves what was there before it. */
function joinField(cx: FnContext, before: FieldDef | undefined, field: FieldDef): FieldDef {
  const own = { ...field, readonly: false };
  return before === undefined || !field.optional ? own : { ...own, optional: before.optional && converts(cx, before.ty, field.ty) };
}
