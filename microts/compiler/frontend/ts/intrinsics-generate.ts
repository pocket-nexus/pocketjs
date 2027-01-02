// `Array.from`.
import ts from "typescript";
import type { HirExpr } from "../../hir/nodes.ts";
import type { TyId } from "../../support/ids.ts";
import { synth } from "./dispatch.ts";
import { atSequence, intrinsic, isError, isTextType, presentType, skipParens, toText } from "./exprs-kit.ts";
import type { LibraryCall } from "./intrinsics-kit.ts";
import { constraintOf } from "./members.ts";

/** `Array.from({ length: n }, (_, i) => …)`, and a copy of an array or of the characters of a text. */
export function arrayFrom(call: LibraryCall): HirExpr {
  const { cx, args } = call;
  const { types } = cx;
  const [source, mapper] = args;
  if (source === undefined || ts.isSpreadElement(source)) return call.reject("`Array.from` without a source");
  const length = lengthOf(source);
  if (length !== undefined) {
    if (mapper === undefined) return call.reject("`Array.from({ length })` without a function", "pass the function that makes each element: `(_, i) => …`");
    const count = call.withArguments([length]).integer(0);
    const callback = call.callback(1, [types.unit, types.i32], wantedElement(call));
    return call.make("arr.generate", [count, callback], types.array(resultOf(call, callback)));
  }

  const value = synth(cx, source);
  if (isError(cx, value)) return value;
  const array = isTextType(cx, value.ty) ? intrinsic(cx, "str.chars", [toText(cx, value)], types.array(types.str), value.span) : atSequence(cx, value);
  const elem = types.elementType(constraintOf(cx, array.ty));
  if (elem === undefined) return call.reject(`\`Array.from\` of a value of type ${cx.program.typeText(value.ty)}`, "pass an array, a string or `{ length: n }`", source);
  if (mapper === undefined) return isTextType(cx, value.ty) ? array : call.make("arr.slice", [array], types.array(elem));
  const callback = call.callback(1, [elem, types.i32], wantedElement(call));
  return call.make("arr.map", [array, callback], types.array(resultOf(call, callback)));
}

/** `n` in `{ length: n }`. */
function lengthOf(node: ts.Expression): ts.Expression | undefined {
  const source = skipParens(node);
  const [property, second] = ts.isObjectLiteralExpression(source) ? source.properties : [];
  if (property === undefined || second !== undefined || property.name === undefined || !ts.isIdentifier(property.name) || property.name.text !== "length") return undefined;
  return ts.isPropertyAssignment(property) ? property.initializer : ts.isShorthandPropertyAssignment(property) ? property.name : undefined;
}

function wantedElement({ cx, node, expected }: LibraryCall): TyId | null {
  const { types } = cx;
  const written = node.typeArguments?.at(-1);
  if (written !== undefined) return cx.lowerTypeNode(written);
  const wanted = expected === null ? undefined : types.elementType(presentType(cx, expected));
  if (wanted !== undefined) return wanted;
  const decided = cx.inScope((lowering) => lowering.lowerDecided(cx.tsType(node)));
  const own = decided === null ? undefined : types.elementType(decided);
  return own === undefined || own === types.never ? null : own;
}

function resultOf({ cx }: LibraryCall, callback: HirExpr): TyId {
  const fn = cx.types.get(callback.ty);
  return fn.kind === "fn" ? fn.ret : cx.types.error;
}
