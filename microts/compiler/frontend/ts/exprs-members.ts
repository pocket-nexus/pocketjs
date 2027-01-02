// `a.b` and `a[b]` as values, and what the brackets select.
import ts from "typescript";
import type { HirExpr } from "../../hir/nodes.ts";
import { findNarrowing } from "../../hir/verify-coerce.ts";
import { bug, unreachable } from "../../support/assert.ts";
import type { TyId } from "../../support/ids.ts";
import { ABSENCES } from "../../types/absence.ts";
import { withoutAbsences } from "./absence.ts";
import { callAccessor, isStaticAccessor } from "./calls.ts";
import { constructionField } from "./classes.ts";
import { coerceTo, integerOf } from "./coerce.ts";
import type { FnContext } from "./context.ts";
import { lowerExpr, synth } from "./dispatch.ts";
import { lowerName, lowerWide } from "./exprs.ts";
import { accessedName, isNamedAccess, isNumberType, isOption, isPosition, type NamedAccess, presentType, skipParens } from "./exprs-kit.ts";
import { builtinMember } from "./intrinsics.ts";
import { constraintOf, elementOf, readProperty, unionField } from "./members.ts";
import { narrowReference, narrowTo } from "./narrow.ts";
import { constantOf, lowerConstant } from "./numeric.ts";
import { readerOf, runsCode } from "./reread.ts";
import { hasNamedOwner, resolve } from "./resolve.ts";
import { enumOf, literalsOf, literalValueOf } from "./types-literal.ts";

/** `object.name`, also written `object["name"]`. `wide` leaves the property at its declared type. */
export function lowerPropertyAccess(cx: FnContext, node: NamedAccess, expected: TyId | null, wide = false): HirExpr {
  const finish = (value: HirExpr): HirExpr => (wide || value.ty === cx.types.error ? value : narrowReference(cx, node, value, expected));
  const building = constructionField(cx, node);
  if (building !== null) return finish(building);
  const builtin = builtinMember(cx, node, expected);
  if (builtin !== null) return builtin;
  const to = resolve(cx, node);
  if (to.kind === "accessor") return finish(callAccessor(cx, to.accessor, node, "get", isStaticAccessor(to.accessor) ? null : synth(cx, node.expression)));
  const isMember = to.kind === "property" || to.kind === "library" || to.kind === "unknown";
  const name = accessedName(node);
  return isMember ? finish(readProperty(cx, lowerObject(cx, node.expression, name), name, node)) : lowerName(cx, node, to, expected, wide);
}

/** `object[key]`. */
export function lowerElementAccess(cx: FnContext, node: ts.ElementAccessExpression, expected: TyId | null, wide = false): HirExpr {
  if (isNamedAccess(node)) return lowerPropertyAccess(cx, node, expected, wide);
  const value = readSelected(cx, lowerObject(cx, node.expression, constantName(cx, node.argumentExpression)), node);
  return wide || value.ty === cx.types.error ? value : narrowReference(cx, node, value, expected);
}

/** One link of an optional chain: the member of an object that is already lowered. */
export function readMember(cx: FnContext, object: HirExpr, node: ts.PropertyAccessExpression | ts.ElementAccessExpression): HirExpr {
  if (!isNamedAccess(node)) return readSelected(cx, object, node);
  const to = resolve(cx, node);
  return to.kind === "accessor" ? callAccessor(cx, to.accessor, node, "get", object) : readProperty(cx, object, accessedName(node), node);
}

function readSelected(cx: FnContext, object: HirExpr, node: ts.ElementAccessExpression): HirExpr {
  if (object.ty === cx.types.error) return object;
  const selector = lowerSelector(cx, object, node);
  switch (selector.kind) {
    case "index":
      return elementOf(cx, object, selector.index, node, "read");
    case "name":
      return readProperty(cx, object, selector.name, node);
    case "key":
      return cx.hir.expr("keyedField", { object, key: selector.key }, selector.ty, cx.span(node));
    case "literals":
      return literalByKey(cx, object, selector, node);
    case "error":
      return selector.expr;
    default:
      return unreachable(selector, "selector");
  }
}

/**
 * The object a member is read from. A union is narrowed to the members control flow
 * leaves, unless the property has the same type in all of them: then the union is read as
 * it is stored.
 */
function lowerObject(cx: FnContext, node: ts.Expression, name: string | null): HirExpr {
  return narrowObject(cx, lowerWide(cx, node), node, name);
}

/** The same for the value of `node` that is lowered at its declared type, or for the value behind `?.` of it. */
export function narrowObject(cx: FnContext, wide: HirExpr, node: ts.Expression, name: string | null): HirExpr {
  const { types } = cx;
  if (wide.ty === types.error) return wide;
  const narrowed = narrowTo(cx, wide, cx.tsType(node), node);
  const present = withoutAbsences(cx, wide, ABSENCES, "flow");
  // The checker rejects a member of a value that can be absent.
  if (isOption(cx, narrowed.ty)) return present;
  const whole = present.ty;
  const union = types.get(whole);
  if (name === null || narrowed.ty === whole || union.kind !== "union") return narrowed;
  const def = types.unionDef(union.def);
  const left = types.get(narrowed.ty);
  const all = name === def.discriminant ? whole : unionField(cx, def, name, node);
  const part = left.kind === "union" ? unionField(cx, types.unionDef(left.def), name, node) : types.fieldType(narrowed.ty, name);
  const isSame = name === def.discriminant || (all !== null && all === part);
  return isSame ? present : narrowed;
}

// ------------------------------------------------------------------------------------
// Keys
// ------------------------------------------------------------------------------------

/** What `object[…]` selects. */
export type Selector =
  | { readonly kind: "index"; readonly index: HirExpr }
  | { readonly kind: "name"; readonly name: string }
  /** One property per value of the key; `ty` is the type of all of them. */
  | { readonly kind: "key"; readonly key: HirExpr; readonly ty: TyId }
  /** The same for properties of literal types, which together are the type `ty`. */
  | { readonly kind: "literals"; readonly key: HirExpr; readonly ty: TyId }
  /** Reported. */
  | { readonly kind: "error"; readonly expr: HirExpr };

export function lowerSelector(cx: FnContext, object: HirExpr, node: ts.ElementAccessExpression): Selector {
  const { types } = cx;
  const argument = node.argumentExpression;
  if (object.ty === types.error) return { kind: "error", expr: object };
  const owner = constraintOf(cx, object.ty);
  const ty = types.get(owner);
  const name = constantName(cx, argument);
  const hasPositions = ty.kind !== "object" && ty.kind !== "union";
  if (name !== null && !(hasPositions && isPosition(name))) return { kind: "name", name };
  if (hasPositions) {
    const position = ty.kind === "tuple" && name !== null ? Number(name) : null;
    const index = Number.isInteger(position) && position !== null ? cx.hir.int(BigInt(position), types.i32, cx.span(argument)) : lowerIndex(cx, argument);
    return index.ty === types.error ? { kind: "error", expr: index } : { kind: "index", index };
  }
  const key = lowerKey(cx, argument);
  if (key.ty === types.error) return { kind: "error", expr: key };
  return ty.kind === "object" ? keyOf(cx, owner, narrowKey(cx, owner, key, argument), argument) : unknownKey(cx, argument);
}

/** A key as a value of the closed set the checker finds for it. */
function lowerKey(cx: FnContext, node: ts.Expression): HirExpr {
  const decided = cx.inScope((lowering) => lowering.lowerDecided(cx.tsType(node)));
  const closed = decided !== null && literalsOf(cx.types, decided) !== null ? decided : null;
  const key = lowerExpr(cx, node, closed);
  return closed !== null && key.ty === cx.types.str ? coerceTo(cx, key, closed, node) : key;
}

/**
 * A key whose type has values no property is named by, with the values control flow leaves.
 * Where a call may have assigned the name since the test, another value is a trap.
 */
function narrowKey(cx: FnContext, owner: TyId, key: HirExpr, node: ts.Expression): HirExpr {
  const { types, hir } = cx;
  const ty = types.get(owner);
  const isNamed = (id: TyId): boolean => ty.kind === "object" && (literalsOf(types, id)?.every((value) => types.fieldType(owner, String(value)) !== undefined) ?? false);
  if (isNamed(key.ty)) return key;
  const left = cx.inScope((lowering) => lowering.lowerDecided(cx.tsType(node)));
  const how = left === null || !isNamed(left) ? null : findNarrowing(types, key.ty, left);
  return left === null || how === null ? key : hir.narrow(how, cx.program.settled.isSettled(node) ? cx.claims.proofAt(node) : "claim", key, left);
}

/** An index as an integer. */
function lowerIndex(cx: FnContext, node: ts.Expression): HirExpr {
  const constant = constantOf(node);
  if (constant !== null) return lowerConstant(cx, node, constant, cx.types.i32);
  const value = synth(cx, node);
  const index = value.ty === cx.types.error ? value : integerOf(cx, value);
  if (index !== null) return index;
  const isParam = cx.types.get(value.ty).kind === "param";
  // `K extends keyof T`: the constraint has been reported.
  if (isParam && constraintOf(cx, value.ty) === cx.types.error) return cx.poisoned(node);
  const isAbsentNumber = isNumberType(cx, presentType(cx, value.ty));
  cx.error("MT2008", node, `the index is ${cx.program.typeText(value.ty)}, and an array is indexed by an integer`, {
    help: isParam ? "write one function for each property, or pass a function that reads it: `(o) => o.name`" : isAbsentNumber ? `test it first, or give a fallback: \`${node.getText()} ?? …\`` : "convert it: `i32(…)`",
  });
  return cx.poisoned(node);
}

/** A key with several values selects one of as many properties, which have one type. */
function keyOf(cx: FnContext, owner: TyId, key: HirExpr, at: ts.Node): Selector {
  const { types, hir, program } = cx;
  const ty = types.get(owner);
  const values = literalsOf(types, key.ty);
  if (ty.kind !== "object" || values === null) return unknownKey(cx, at);
  const { fields } = types.shape(ty.shape);
  const selected = values.map((value) => fields.find((field) => field.name === String(value)));
  const [first] = fields;
  if (first === undefined || selected.includes(undefined)) return unknownKey(cx, at);
  const member = types.valueType(first);
  if (!fields.every((field) => types.valueType(field) === member)) {
    const all = selected.flatMap((field) => (field === undefined ? [] : (literalsOf(types, types.valueType(field)) ?? [])));
    const isLiterals = selected.every((field) => field !== undefined && types.get(types.valueType(field)).kind === "enum") && all.every((value) => typeof value === typeof all[0]);
    if (isLiterals) return { kind: "literals", key, ty: enumOf(types, all) };
    cx.error("MT2002", at, `the key selects one of several properties of ${program.typeText(owner)}, which have different types`, { help: "compare the key and name the property" });
    return { kind: "error", expr: cx.poisoned(at) };
  }
  if (member === types.error) return { kind: "error", expr: cx.poisoned(at) };
  if (fields.length === values.length) return { kind: "key", key, ty: member };
  // The key has fewer values than the table has properties.
  const isNumeric = values.every((value) => typeof value === "number");
  const all = enumOf(types, fields.map(({ name }) => values.find((value) => String(value) === name) ?? (isNumeric ? Number(name) : name)));
  return { kind: "key", key: hir.coerce("enum-widen", key, all), ty: member };
}

/**
 * `SIZES[key]` for `{ small: 1, large: 2 } as const`. Each property is stored at the type of its
 * own literal, so there is no one place the key selects: every property is read by its name.
 */
function literalByKey(cx: FnContext, object: HirExpr, { key, ty }: Extract<Selector, { readonly kind: "literals" }>, node: ts.ElementAccessExpression): HirExpr {
  const { types, hir } = cx;
  const span = cx.span(node);
  const keys = types.get(key.ty);
  if (keys.kind !== "enum") return bug("a key without values selects a property");
  return cx.sequence(span, () => {
    const again = readerOf(cx, object, !runsCode(node.argumentExpression), "table");
    const held = cx.temp(key, "key");
    const values = types.enumDef(keys.def).variants.map((variant) => ({ variant, value: coerceTo(cx, readProperty(cx, again(), String(variant), node), ty, node) }));
    const [last, ...others] = values.reverse();
    if (last === undefined) return bug("a key without values selects a property");
    return others.reduce<HirExpr>((rest, { variant, value }) => {
      const cond = hir.binary("eq", hir.localRef(held, span), hir.enumLit(keys.def, variant, span), span);
      return hir.expr("cond", { cond, then: value, else: rest }, ty, span);
    }, last.value);
  });
}

function unknownKey(cx: FnContext, at: ts.Node): Selector {
  cx.error("MT2002", at, "the name of the property is known at run time only", {
    help: "use a key of an enum type whose every value names a property, or an array of records",
  });
  return { kind: "error", expr: cx.poisoned(at) };
}

/**
 * The one property a key names: a literal, also a number with a sign, or a name whose type no code can make untrue. Null
 * for any other expression: a variable that is assigned is read, whatever the checker takes it for.
 */
export function constantName(cx: FnContext, node: ts.Expression): string | null {
  const key = skipParens(node);
  if (ts.isStringLiteralLike(key)) return key.text;
  // `-1` is a literal as well: the checker names a property by it.
  const isSigned = ts.isPrefixUnaryExpression(key) && ts.isNumericLiteral(key.operand) && (key.operator === ts.SyntaxKind.MinusToken || key.operator === ts.SyntaxKind.PlusToken);
  const number = ts.isNumericLiteral(key) || isSigned ? constantOf(key) : null;
  if (number !== null) return String(number.value);
  // The object of any other access has to be evaluated.
  if (!ts.isIdentifier(key) && !(ts.isPropertyAccessExpression(key) && hasNamedOwner(key))) return null;
  const value = literalValueOf(cx.tsType(key), cx.checker);
  if (value !== undefined && !cx.program.settled.isSettled(key)) return null;
  return value === undefined ? null : String(value);
}

/** The name a property is written with in a literal or a pattern. Null when the program computes it. */
export function propertyName(cx: FnContext, name: ts.PropertyName): string | null {
  if (ts.isIdentifier(name)) return name.text;
  if (ts.isComputedPropertyName(name)) return constantName(cx, name.expression);
  return ts.isStringLiteralLike(name) || ts.isNumericLiteral(name) ? constantName(cx, name) : null;
}
