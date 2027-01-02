// Library functions of one value: conversions between numbers and texts, and the functions
// of `Math` on one number. A call and a use as a callback lower to the same operation.
import ts from "typescript";
import type { IntrinsicId } from "../../hir/intrinsics.ts";
import type { HirExpr } from "../../hir/nodes.ts";
import { unreachable } from "../../support/assert.ts";
import type { TyId } from "../../support/ids.ts";
import { type Builtin, BUILTINS } from "../../syntax/wellknown-builtins.ts";
import { isInteger, isNumeric } from "../../types/ty.ts";
import { coerceTo } from "./coerce.ts";
import { truthiness } from "./conditions.ts";
import type { FnContext } from "./context.ts";
import { intrinsic, isError, isNamedAccess, isTextType, presentType, toText } from "./exprs-kit.ts";
import { templateOf, textParts } from "./exprs-operators.ts";
import { makeLambda } from "./intrinsics-kit.ts";
import { toNumber } from "./numeric.ts";
import { hasNamedOwner, symbolAt } from "./resolve.ts";

/** What the value becomes. `expected` is the type the position asks for. */
export type Conversion = (cx: FnContext, value: HirExpr, at: ts.Node, expected: TyId | null) => HirExpr;

/** Functions of `Math` and the standard library that compute a float from a float. */
const FLOAT_FUNCTIONS: ReadonlyMap<string, IntrinsicId> = new Map<string, IntrinsicId>([
  ["floor", "math.floor"],
  ["ceil", "math.ceil"],
  ["round", "math.round"],
  ["trunc", "math.trunc"],
  ["sqrt", "math.sqrt"],
  ["cbrt", "math.cbrt"],
  ["sin", "math.sin"],
  ["cos", "math.cos"],
  ["tan", "math.tan"],
  ["asin", "math.asin"],
  ["acos", "math.acos"],
  ["atan", "math.atan"],
  ["exp", "math.exp"],
  ["log", "math.log"],
  ["log2", "math.log2"],
  ["log10", "math.log10"],
]);

/** `floor(x)` of the standard library: a float as an `i32`. */
const ROUNDING: ReadonlyMap<string, IntrinsicId> = new Map<string, IntrinsicId>([
  ["trunc", "num.truncToInt"],
  ["floor", "num.floorToInt"],
  ["ceil", "num.ceilToInt"],
  ["round", "num.roundToInt"],
]);

const TESTS: ReadonlyMap<string, IntrinsicId> = new Map<string, IntrinsicId>([
  ["isNaN", "num.isNaN"],
  ["isFinite", "num.isFinite"],
  ["isInteger", "num.isInteger"],
]);

/** The conversion a library function is. Null for a function of more than one value. */
export function conversionOf(builtin: Builtin): Conversion | null {
  switch (builtin.kind) {
    case "object":
      if (builtin.name === "String") return (cx, value, at) => templateOf(cx, textParts(cx, value, at), at);
      if (builtin.name === "Boolean") return (cx, value, at) => truthiness(cx, value, at);
      return builtin.name === "Number" ? numberFrom : null;
    case "static": {
      if (builtin.of === "Math") return mathOf(builtin.name);
      const test = builtin.of === "Number" ? TESTS.get(builtin.name) : undefined;
      if (test !== undefined) return ofNumber(`Number.${builtin.name}`, (cx, value, at) => intrinsic(cx, test, [value], cx.types.bool, cx.span(at)));
      return builtin.of === "Number" && builtin.name === "parseFloat" ? parsed("num.parseFloat") : null;
    }
    case "global": {
      if (builtin.name === "parseFloat") return parsed("num.parseFloat");
      const test = TESTS.get(builtin.name);
      return test === undefined ? null : ofNumber(builtin.name, (cx, value, at) => intrinsic(cx, test, [value], cx.types.bool, cx.span(at)));
    }
    case "member":
      return null;
    default:
      return unreachable(builtin, "library symbol");
  }
}

function mathOf(name: string): Conversion | null {
  const isRounding = ROUNDING.has(name);
  const op = FLOAT_FUNCTIONS.get(name);
  const shown = `Math.${name}`;
  // A whole number is its own floor.
  if (op !== undefined) return ofFloat(shown, op, isRounding);
  if (name === "abs") return ofNumber(shown, (cx, value, at) => intrinsic(cx, "num.abs", [value], value.ty, cx.span(at)));
  if (name === "sign") return ofNumber(shown, (cx, value, at) => intrinsic(cx, "num.sign", [value], value.ty, cx.span(at)));
  return name === "fround" ? ofNumber(shown, (cx, value) => castTo(cx, value, cx.types.f32)) : null;
}

/** The functions of the standard library with one argument, by name. */
export function standardConversion(name: string): Conversion | null {
  const rounding = ROUNDING.get(name);
  if (rounding !== undefined) {
    return ofNumber(name, (cx, value, at) => (isInteger(cx.types.get(value.ty)) ? castTo(cx, value, cx.types.i32) : intrinsic(cx, rounding, [value], cx.types.i32, cx.span(at))));
  }
  const op = FLOAT_FUNCTIONS.get(name);
  if (op !== undefined) return ofFloat(name, op, false);
  return name === "abs" ? ofNumber(name, (cx, value, at) => intrinsic(cx, "num.abs", [value], value.ty, cx.span(at))) : null;
}

/** `i32(x)`: the number in another type, without a node where it has the type. */
export function castTo(cx: FnContext, value: HirExpr, ty: TyId): HirExpr {
  return value.ty === ty || isError(cx, value) ? value : intrinsic(cx, "num.cast", [value], ty, value.span);
}

/** A function of a number. Reports any other value. */
export function ofNumber(name: string, build: Conversion): Conversion {
  return (cx, value, at, expected) => {
    if (isError(cx, value)) return value;
    const number = toNumber(cx, value);
    if (number !== null) return build(cx, number, at, expected);
    return cx.unsupported(at, `\`${name}\` of a value of type ${cx.program.typeText(value.ty)}`, "pass a number");
  };
}

function ofFloat(name: string, op: IntrinsicId, keepsInteger: boolean): Conversion {
  return ofNumber(name, (cx, value, at) => {
    if (!isInteger(cx.types.get(value.ty))) return intrinsic(cx, op, [value], value.ty, cx.span(at));
    return keepsInteger ? value : notFloat(cx, name, value, at);
  });
}

/** Reports an integer where a function computes in floats. */
export function notFloat(cx: FnContext, name: string, value: HirExpr, at: ts.Node): HirExpr {
  cx.error("MT2007", at, `\`${name}\` takes a float, and the argument is ${cx.program.typeText(value.ty)}`, { help: `convert it: \`${name}(f64(…))\`` });
  return cx.poisoned(at);
}

/** The float type a position asks for, and `f64` where it asks for none. */
export function floatFor(cx: FnContext, expected: TyId | null): TyId {
  const ty = expected === null ? null : presentType(cx, expected);
  return ty !== null && cx.types.get(ty).kind === "float" ? ty : cx.types.f64;
}

function parsed(op: "num.parseFloat" | "num.fromString"): Conversion {
  return (cx, value, at, expected) => {
    if (isError(cx, value)) return value;
    if (!isTextType(cx, value.ty)) return cx.unsupported(at, `reading a number from a value of type ${cx.program.typeText(value.ty)}`, "pass a string");
    return intrinsic(cx, op, [toText(cx, value)], floatFor(cx, expected), cx.span(at));
  };
}

/** `Number(x)`: a text is read as a whole, a number is itself, and a boolean is 1 or 0. */
function numberFrom(cx: FnContext, value: HirExpr, at: ts.Node, expected: TyId | null): HirExpr {
  const { types, hir } = cx;
  if (isError(cx, value)) return value;
  const number = toNumber(cx, value);
  if (number !== null) return number;
  if (value.ty !== types.bool) return parsed("num.fromString")(cx, value, at, expected);
  const ty = expected !== null && isNumeric(types.get(presentType(cx, expected))) ? presentType(cx, expected) : types.i32;
  const constant = (bit: 0 | 1): HirExpr => (isInteger(types.get(ty)) ? hir.int(BigInt(bit), ty, value.span) : hir.float(bit, ty, value.span));
  return hir.expr("cond", { cond: value, then: constant(1), else: constant(0) }, ty, cx.span(at));
}

// ------------------------------------------------------------------------------------
// As callbacks
// ------------------------------------------------------------------------------------

/** What a name or a member access is in JavaScript's library. */
export function builtinOf(cx: FnContext, node: ts.Expression): Builtin | undefined {
  if (!ts.isIdentifier(node) && !isNamedAccess(node)) return undefined;
  const builtin = cx.program.session.table(BUILTINS).classify(symbolAt(cx.program.program, node));
  return builtin?.kind === "member" || hasNamedOwner(node) ? builtin : undefined;
}

/** The conversion a name stands for: of JavaScript's library, or of the standard library of MicroTS. */
function conversionAt(cx: FnContext, node: ts.Expression): Conversion | null {
  const builtin = builtinOf(cx, node);
  if (builtin !== undefined) return conversionOf(builtin);
  const api = ts.isIdentifier(node) || ts.isPropertyAccessExpression(node) ? cx.program.known.classifyExpression(node) : undefined;
  if (api?.kind === "numeric") return ofNumber(api.ty, (inner, value) => castTo(inner, value, inner.types[api.ty]));
  return api?.kind === "std" ? standardConversion(api.fn) : null;
}

/** `String` in `xs.map(String)`: a lambda that converts its argument. Null for any other expression. */
export function builtinFunction(cx: FnContext, node: ts.Expression, param: TyId, ret: TyId | null): HirExpr | null {
  const conversion = conversionAt(cx, node);
  if (conversion === null) return null;
  return makeLambda(cx, "conversion", [param], node, (inner, [value]) => {
    if (value === undefined) return inner.poisoned(node);
    const converted = conversion(inner, value, node, ret);
    return ret === null ? converted : coerceTo(inner, converted, ret, node);
  });
}
