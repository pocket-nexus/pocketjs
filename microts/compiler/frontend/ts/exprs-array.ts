// Array and tuple literals.
import ts from "typescript";
import type { HirArrayPart, HirExpr } from "../../hir/nodes.ts";
import type { TyId } from "../../support/ids.ts";
import { skipWrappers } from "../../syntax/ts-util.ts";
import type { Joined } from "./coerce-join.ts";
import { coerceTo, commonType, widenInferred } from "./coerce.ts";
import type { FnContext } from "./context.ts";
import { check, lowerExpr, synth } from "./dispatch.ts";
import { atSequence, intrinsic, isError, isTextType, presentType, toText } from "./exprs-kit.ts";
import { readElement } from "./members.ts";
import { hintFrom, isOpenNumber } from "./numeric.ts";
import { readerOf } from "./reread.ts";

export function lowerArrayLiteral(cx: FnContext, node: ts.ArrayLiteralExpression, expected: TyId | null): HirExpr {
  const { types } = cx;
  const target = expected === null ? null : presentType(cx, expected);
  const ty = target === null ? null : types.get(target);
  switch (ty?.kind) {
    case "array":
      return arrayOf(cx, node, ty.elem);
    case "cap": {
      const elem = types.elementType(ty.inner);
      return elem === undefined ? inferArray(cx, node) : arrayOf(cx, node, elem);
    }
    case "fixed":
      return tupleOf(cx, node, Array.from({ length: ty.len }, () => ty.elem));
    case "tuple":
      return tupleOf(cx, node, ty.elems);
    case "view":
      return arrayOf(cx, node, types.view);
    case "newtype":
      // The elements have the types of the base. The value is then converted.
      return lowerArrayLiteral(cx, node, types.newtype(ty.def).base);
    case "error":
      // The type of the position was reported. The elements can have reports of their own.
      for (const element of node.elements) lowerExpr(cx, ts.isSpreadElement(element) ? element.expression : element, types.error);
      return cx.poisoned(node);
    default:
      // No type of an array is expected: the literal has a type of its own, which is then converted or reported.
      return inferArray(cx, node);
  }
}

/** The items at the types of the targets they are stored in; null where the item decides. */
export function lowerTupleLiteral(cx: FnContext, node: ts.ArrayLiteralExpression, wanted: readonly (TyId | null)[]): HirExpr {
  const items = node.elements.map((element, i) => {
    const ty = wanted[i] ?? null;
    return ty === null ? widenInferred(cx, synth(cx, element)) : check(cx, element, ty);
  });
  return aggregate(cx, items, node);
}

/** The value of a fixed number of items: a tuple, or a fixed array when they have one type. */
function aggregate(cx: FnContext, items: readonly HirExpr[], node: ts.Node): HirExpr {
  const { types, hir } = cx;
  const failed = items.find((item) => isError(cx, item));
  if (failed !== undefined) return failed;
  const ty = types.tuple(items.map((item) => item.ty));
  const span = cx.span(node);
  if (types.get(ty).kind === "tuple" && items.length > 0) return hir.expr("tuple", { elems: items }, ty, span);
  return hir.expr("array", { parts: items.map((value): HirArrayPart => ({ kind: "item", value })) }, ty, span);
}

function tupleOf(cx: FnContext, node: ts.ArrayLiteralExpression, elems: readonly TyId[]): HirExpr {
  if (!node.elements.some(ts.isSpreadElement)) {
    return aggregate(cx, node.elements.map((element, i) => check(cx, element, elems[i] ?? cx.types.error)), node);
  }
  return cx.sequence(cx.span(node), () => {
    const items: HirExpr[] = [];
    const add = (value: HirExpr, at: ts.Node): void => {
      const coerced = coerceTo(cx, value, elems[items.length] ?? cx.types.error, at);
      items.push(isError(cx, coerced) ? coerced : cx.hir.localRef(cx.temp(coerced, "item"), coerced.span));
    };
    for (const element of node.elements) {
      if (!ts.isSpreadElement(element)) {
        add(lowerExpr(cx, element, elems[items.length] ?? null), element);
        continue;
      }
      const source = atSequence(cx, synth(cx, element.expression));
      if (isError(cx, source)) return source;
      const ty = cx.types.get(source.ty);
      const length = ty.kind === "fixed" ? ty.len : ty.kind === "tuple" ? ty.elems.length : null;
      if (length === null) return cx.unsupported(element, "a spread of an array with any number of elements in a tuple", "write the elements");
      const read = readerOf(cx, source, false);
      for (let position = 0; position < length; position++) add(readElement(cx, read(), position, element), element);
    }
    return aggregate(cx, items, node);
  });
}

function arrayOf(cx: FnContext, node: ts.ArrayLiteralExpression, elem: TyId): HirExpr {
  const parts = node.elements.map((element): HirArrayPart =>
    ts.isSpreadElement(element) ? { kind: "spread", value: toSpread(cx, synth(cx, element.expression), elem, element.expression) } : { kind: "item", value: check(cx, element, elem) },
  );
  return literalOf(cx, node, parts, elem);
}

function literalOf(cx: FnContext, node: ts.ArrayLiteralExpression, parts: readonly HirArrayPart[], elem: TyId): HirExpr {
  const failed = parts.find(({ value }) => isError(cx, value));
  return failed?.value ?? cx.hir.expr("array", { parts }, cx.types.array(elem), cx.span(node));
}

/** The value of `...value` as an array with elements of the type `elem`. */
export function toSpread(cx: FnContext, value: HirExpr, elem: TyId, at: ts.Node): HirExpr {
  const { types } = cx;
  const source = charactersOf(cx, value);
  if (isError(cx, source) || types.elementType(source.ty) === elem) return source;
  return coerceTo(cx, source, types.array(elem), at);
}

/** The array a value is spread as: of a string its code points. */
function charactersOf(cx: FnContext, value: HirExpr): HirExpr {
  const { types } = cx;
  return isTextType(cx, value.ty) ? intrinsic(cx, "str.chars", [toText(cx, value)], types.array(types.str), value.span) : atSequence(cx, value);
}

/** Without an expected type the elements decide, the constants last. */
function inferArray(cx: FnContext, node: ts.ArrayLiteralExpression): HirExpr {
  const { types, program, checker } = cx;
  const type = cx.tsType(node);
  // At a parameter `[A, B]` of a generic function the checker has made the literal a tuple.
  if (checker.isTupleType(type) && node.elements.length > 0 && !node.elements.some(ts.isSpreadElement)) return lowerTupleLiteral(cx, node, []);
  const decided = cx.inScope((lowering) => lowering.lowerDecided(type));
  const own = decided === null ? undefined : types.elementType(decided);
  // The checker's type is complete: an object in it has the properties of every element.
  if (own !== undefined && types.get(own).kind !== "never") return arrayOf(cx, node, own);
  if (node.elements.length === 0) return undeterminedElements(cx, node);

  const values = new Map<ts.Expression, HirExpr>();
  const undetermined = node.elements.filter((element) => !isOpenNumber(element) && isUndetermined(element));
  // `[[1], []]`: the other elements give an empty array its type, so it comes after them.
  const late = new Set(undetermined.length < node.elements.length ? undetermined : []);
  const closed = node.elements.filter((element) => !isOpenNumber(element) && !late.has(element));
  for (const element of closed) values.set(element, ts.isSpreadElement(element) ? charactersOf(cx, synth(cx, element.expression)) : widenInferred(cx, synth(cx, element)));
  const [first] = closed;
  const hint = first === undefined ? null : (values.get(first)?.ty ?? null);
  for (const element of node.elements) if (!values.has(element) && !late.has(element)) values.set(element, lowerExpr(cx, element, hint === null || (first !== undefined && ts.isSpreadElement(first)) ? null : hintFrom(cx, hint, element)));

  const failed = [...values.values()].find((value) => isError(cx, value));
  if (failed !== undefined) return failed;
  const samples: Joined[] = [];
  for (const [element, value] of values) {
    const elem = ts.isSpreadElement(element) ? types.elementType(value.ty) : null;
    if (elem === undefined) return cx.unsupported(element, `a spread of a value of type ${program.typeText(value.ty)}`);
    samples.push(elem === null ? value : { ty: elem });
  }
  const elem = commonType(cx, samples, node);
  if (elem === null || elem === types.error) return cx.poisoned(node);
  for (const element of late) values.set(element, lowerExpr(cx, element, elem));
  const parts = node.elements.map((element): HirArrayPart => {
    const value = values.get(element) ?? cx.poisoned(element);
    return ts.isSpreadElement(element) ? { kind: "spread", value: toSpread(cx, value, elem, element) } : { kind: "item", value: coerceTo(cx, value, elem, element) };
  });
  return literalOf(cx, node, parts, elem);
}

/** Whether the syntax leaves a part of its type open: a number, or the elements of an empty array. */
export function isUndetermined(node: ts.Expression): boolean {
  if (isOpenNumber(node)) return true;
  const inner = skipWrappers(node);
  if (ts.isArrayLiteralExpression(inner)) return inner.elements.length === 0 || inner.elements.some((element) => !isOpenNumber(element) && isUndetermined(element));
  return ts.isObjectLiteralExpression(inner) && inner.properties.some((property) => ts.isPropertyAssignment(property) && !isOpenNumber(property.initializer) && isUndetermined(property.initializer));
}

/** Reports an empty array that neither its position nor a later use gives a type. */
export function undeterminedElements(cx: FnContext, node: ts.Node): HirExpr {
  cx.error("MT2014", node, `the type of the elements of \`${node.getText()}\` is not determined here`, { help: "annotate the variable, for example `const xs: i32[] = []`" });
  return cx.poisoned(node);
}
