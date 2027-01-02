// The functions of `@pocketjs/framework/*/std`.
import ts from "typescript";
import type { HirExpr } from "../../hir/nodes.ts";
import { unreachable } from "../../support/assert.ts";
import type { TyId } from "../../support/ids.ts";
import type { StdFunction } from "../../syntax/wellknown-modules.ts";
import { coerceTo, commonType } from "./coerce.ts";
import { lowerExpr } from "./dispatch.ts";
import { isUndetermined } from "./exprs-array.ts";
import { lowerWide } from "./exprs.ts";
import { elementNumbers, floatPair, numbersOfOneType } from "./intrinsics-math.ts";
import { atSequence, isError, isTextType, presentType } from "./exprs-kit.ts";
import { standardConversion } from "./intrinsics-convert.ts";
import type { LibraryCall } from "./intrinsics-kit.ts";
import { constraintOf } from "./members.ts";
import { narrowTo } from "./narrow.ts";
import { toFloat, toNumber } from "./numeric.ts";

export function lowerStandard(call: LibraryCall, fn: StdFunction): HirExpr {
  const { cx } = call;
  const { types } = cx;
  const { i32, str, bool, unit } = types;
  switch (fn) {
    case "len": {
      const value = atSequence(cx, call.any(0));
      if (isError(cx, value)) return value;
      if (isTextType(cx, value.ty) || constraintOf(cx, value.ty) === str) return call.make("str.codePointCount", [call.asText(value, call.node)], i32);
      const isArray = types.elementType(constraintOf(cx, value.ty)) !== undefined;
      return isArray ? call.make("arr.length", [value], i32) : call.reject(`\`len\` of a value of type ${cx.program.typeText(value.ty)}`, "pass a string or an array");
    }

    // Numbers
    case "trunc":
    case "floor":
    case "ceil":
    case "round":
    case "abs":
    case "sqrt":
    case "sin":
    case "cos":
    case "tan":
    case "asin":
    case "acos":
    case "atan":
    case "exp":
    case "log": {
      const convert = standardConversion(fn);
      const isFloat = fn !== "abs";
      const value = elementNumbers(call, 1, isFloat ? "float" : "any")[0] ?? call.integer(0);
      return convert === null ? call.reject(`\`${fn}\``) : convert(cx, value, call.node, call.expected);
    }
    case "idiv":
    case "imod":
      return numbersOfOneType(call, 2, fn === "idiv" ? "num.idiv" : "num.imod", "integer");
    case "min":
    case "max":
      return numbersOfOneType(call, 2, fn === "min" ? "num.min" : "num.max", "any");
    case "clamp":
      return numbersOfOneType(call, 3, "num.clamp", "any");
    case "atan2":
      return floatPair(call, fn, "math.atan2");
    case "pow":
      return floatPair(call, fn, "math.pow");
    case "hypot":
      return floatPair(call, fn, "math.hypot");
    case "fixed": {
      const value = elementNumbers(call, 1, "float")[0];
      const number = value === undefined || isError(cx, value) ? value : toNumber(cx, value);
      return number == null ? call.reject("`fixed` of this value", "pass a number") : call.make("num.toFixed", [isError(cx, number) ? number : toFloat(cx, number), call.integer(1)], str);
    }

    // Arrays: in place
    case "push":
      return onTarget(call, (xs, elem) => call.make("arr.push", [xs, call.value(1, elem)], unit));
    case "pop":
      return onTarget(call, (xs, elem) => removed(call, call.make("arr.pop", [xs], types.option(elem)), elem));
    case "insert":
      return onTarget(call, (xs, elem) => call.make("arr.insert", [xs, call.integer(1), call.value(2, elem)], unit));
    case "removeAt":
      return onTarget(call, (xs, elem) => removed(call, call.make("arr.removeAt", [xs, call.integer(1)], types.option(elem)), elem));
    case "clear":
      return onTarget(call, (xs) => call.make("arr.clear", [xs], unit));
    case "truncate":
      return onTarget(call, (xs) => call.make("arr.truncate", [xs, call.integer(1)], unit));
    case "fillRange":
      return onTarget(call, (xs, elem) => call.make("arr.fillRange", [xs, call.integer(1), call.integer(2), call.value(3, elem)], unit));
    case "fillRect":
      return onTarget(call, (xs, elem) => call.make("arr.fillRect", [xs, ...call.integers(1, 4), call.value(5, elem)], unit));
    case "copyRange":
      return onTarget(call, (xs, elem) => call.make("arr.copyRange", [xs, call.integer(1), source(call, 2, elem), ...call.integers(3, 2), ...skipped(call, 5, elem)], unit));
    case "copyRect":
      return onTarget(call, (xs, elem) => call.make("arr.copyRect", [xs, ...call.integers(1, 2), source(call, 3, elem), ...call.integers(4, 4), ...skipped(call, 8, elem)], unit));

    // Arrays: new values
    case "fill": {
      const wanted = call.expected === null ? undefined : types.elementType(presentType(cx, call.expected));
      const count = call.integer(0);
      const value = wanted === undefined ? call.any(1) : call.value(1, wanted);
      return call.make("arr.filled", [count, value], types.array(value.ty));
    }
    case "map":
      return onElements(call, (xs, elem) => {
        const wanted = call.expected === null ? null : (types.elementType(presentType(cx, call.expected)) ?? null);
        const callback = call.callback(1, [elem, i32], wanted);
        const fn = types.get(callback.ty);
        return call.make("arr.map", [xs, callback], types.array(fn.kind === "fn" ? fn.ret : types.error));
      });
    case "filter":
      return onElements(call, (xs, elem) => call.make("arr.filter", [xs, call.callback(1, [elem, i32], bool)], types.array(elem)));
    case "find":
      return onElements(call, (xs, elem) => narrowTo(cx, call.make("arr.find", [xs, call.callback(1, [elem, i32], bool)], types.option(elem)), cx.tsType(call.node), call.node));
    case "some":
      return onElements(call, (xs, elem) => call.make("arr.some", [xs, call.callback(1, [elem, i32], bool)], bool));

    // Values
    case "copy": {
      const value = call.any(0, call.expected);
      return call.make("val.copy", [value], value.ty);
    }
    case "equals":
      return call.make("val.equals", compared(call), bool);
    case "codePoints":
      return call.make("str.codePoints", [call.text(0)], types.array(i32));
    case "fromCodePoint":
      return call.make("str.fromCodePoint", [call.integer(0)], str);
    case "embedBytes": {
      const [path] = call.args;
      if (path === undefined || !ts.isStringLiteralLike(path)) return call.reject("`embedBytes` with a path that is no string literal", "write the path of the file as a string", path ?? call.node);
      return call.make("val.embedBytes", [call.text(0)], types.array(types.u8));
    }
    default:
      return unreachable(fn, "function of the standard library");
  }
}

/**
 * An element that `pop` or `removeAt` took out. The functions promise an element, so a use of
 * the result asserts that there was one; a call whose result is dropped does nothing then.
 */
function removed({ cx, isDropped }: LibraryCall, value: HirExpr, elem: TyId): HirExpr {
  return isDropped || value.ty === elem || isError(cx, value) ? value : cx.hir.narrow("some", "assert", value, elem);
}

/** The array argument 0 names, as the place the function changes. */
function onTarget(call: LibraryCall, run: (xs: HirExpr, elem: TyId) => HirExpr): HirExpr {
  return call.cx.sequence(call.span, () => withElements(call, call.targetAt(0), run));
}

function onElements(call: LibraryCall, run: (xs: HirExpr, elem: TyId) => HirExpr): HirExpr {
  return withElements(call, atSequence(call.cx, call.any(0)), run);
}

function withElements(call: LibraryCall, xs: HirExpr, run: (xs: HirExpr, elem: TyId) => HirExpr): HirExpr {
  const { cx } = call;
  if (isError(cx, xs)) return xs;
  const elem = cx.types.elementType(constraintOf(cx, xs.ty));
  return elem === undefined ? call.reject(`this function on a value of type ${cx.program.typeText(xs.ty)}`, "pass an array with one element type") : run(xs, elem);
}

/** An array that is read, with elements of the type `elem`. */
function source(call: LibraryCall, i: number, elem: TyId): HirExpr {
  const { cx } = call;
  const value = call.any(i, cx.types.array(elem));
  const node = call.args[i] ?? call.node;
  return isError(cx, value) || cx.types.elementType(value.ty) === elem ? value : coerceTo(cx, value, cx.types.array(elem), node);
}

/** The value a copy leaves out, where it is given. */
function skipped(call: LibraryCall, i: number, elem: TyId): readonly HirExpr[] {
  return call.args.length > i ? [call.value(i, call.cx.types.option(elem))] : [];
}

/**
 * The operands of `equals` at the type they have in common. The first one has its declared
 * type: what a test before the call excluded for it can still be the value of the second.
 */
function compared(call: LibraryCall): readonly HirExpr[] {
  const { cx, node } = call;
  const [first, second] = call.args;
  if (first === undefined || second === undefined) return [call.any(0), call.any(1)];
  const beside = (other: HirExpr): TyId | null => (isError(cx, other) ? null : other.ty);
  const pair = (left: HirExpr, right: HirExpr): readonly HirExpr[] => {
    const common = commonType(cx, [left, right], node);
    return common === null ? [cx.poisoned(node)] : [coerceTo(cx, left, common, first), coerceTo(cx, right, common, second)];
  };
  if (isUndetermined(first) && !isUndetermined(second)) {
    const right = lowerWide(cx, second);
    return pair(lowerExpr(cx, first, beside(right)), right);
  }
  const left = lowerWide(cx, first);
  return pair(left, lowerExpr(cx, second, beside(left)));
}
