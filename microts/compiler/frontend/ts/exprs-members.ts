// `a.b` and `a[b]` as values, and what the brackets select.
import ts from "typescript";
import type { HirExpr } from "../../hir/nodes.ts";
import { unreachable } from "../../support/assert.ts";
import type { TyId } from "../../support/ids.ts";
import { callAccessor, isStaticAccessor } from "./calls.ts";
import { constructionField } from "./classes.ts";
import { coerceTo, integerOf } from "./coerce.ts";
import type { FnContext } from "./context.ts";
import { lowerExpr, synth } from "./dispatch.ts";
import { lowerName, lowerWide } from "./exprs.ts";
import { accessedName, isNamedAccess, isPosition, type NamedAccess, skipParens } from "./exprs-kit.ts";
import { builtinMember } from "./intrinsics.ts";
import { constraintOf, elementOf, readProperty, unionField } from "./members.ts";
import { narrowReference, narrowTo } from "./narrow.ts";
import { constantOf, lowerConstant } from "./numeric.ts";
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
  const { types, hir } = cx;
  if (wide.ty === types.error) return wide;
  const narrowed = narrowTo(cx, wide, cx.tsType(node), node);
  const ty = types.get(wide.ty);
  // The checker rejects a member of a value that can be absent.
  if (ty.kind === "option" && types.get(narrowed.ty).kind === "option") return hir.narrow("some", "flow", wide, ty.inner);
  const whole = ty.kind === "option" ? ty.inner : wide.ty;
  const union = types.get(whole);
  if (name === null || narrowed.ty === whole || union.kind !== "union") return narrowed;
  const def = types.unionDef(union.def);
  const left = types.get(narrowed.ty);
  const all = name === def.discriminant ? whole : unionField(cx, def, name, node);
  const part = left.kind === "union" ? unionField(cx, types.unionDef(left.def), name, node) : types.fieldType(narrowed.ty, name);
  const isSame = name === def.discriminant || (all !== null && all === part);
  return !isSame ? narrowed : ty.kind === "option" ? hir.narrow("some", "flow", wide, whole) : wide;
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
  return ty.kind === "object" ? keyOf(cx, owner, key, argument) : unknownKey(cx, argument);
}

/** A key as a value of the closed set the checker finds for it. */
function lowerKey(cx: FnContext, node: ts.Expression): HirExpr {
  const decided = cx.inScope((lowering) => lowering.lowerDecided(cx.tsType(node)));
  const closed = decided !== null && literalsOf(cx.types, decided) !== null ? decided : null;
  const key = lowerExpr(cx, node, closed);
  return closed !== null && key.ty === cx.types.str ? coerceTo(cx, key, closed, node) : key;
}

/** An index as an integer. */
function lowerIndex(cx: FnContext, node: ts.Expression): HirExpr {
  const constant = constantOf(node);
  if (constant !== null) return lowerConstant(cx, node, constant, cx.types.i32);
  const value = synth(cx, node);
  const index = value.ty === cx.types.error ? value : integerOf(cx, value);
  if (index !== null) return index;
  cx.error("MT2008", node, `the index is ${cx.program.typeText(value.ty)}, and an array is indexed by an integer`, { help: "convert it: `i32(…)`" });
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

function unknownKey(cx: FnContext, at: ts.Node): Selector {
  cx.error("MT2002", at, "the name of the property is known at run time only", {
    help: "use a key of an enum type whose every value names a property, or an array of records",
  });
  return { kind: "error", expr: cx.poisoned(at) };
}

/** The one property a key names: a literal, or the name of a constant. Null for any other expression. */
export function constantName(cx: FnContext, node: ts.Expression): string | null {
  const key = skipParens(node);
  if (ts.isStringLiteralLike(key)) return key.text;
  if (ts.isNumericLiteral(key)) return String(Number(key.text));
  // The object of any other access has to be evaluated.
  if (!ts.isIdentifier(key) && !(ts.isPropertyAccessExpression(key) && hasNamedOwner(key))) return null;
  const value = literalValueOf(cx.tsType(key), cx.checker);
  return value === undefined ? null : String(value);
}

/** The name a property is written with in a literal or a pattern. Null when the program computes it. */
export function propertyName(cx: FnContext, name: ts.PropertyName): string | null {
  if (ts.isIdentifier(name)) return name.text;
  if (ts.isComputedPropertyName(name)) return constantName(cx, name.expression);
  return ts.isStringLiteralLike(name) || ts.isNumericLiteral(name) ? constantName(cx, name) : null;
}
