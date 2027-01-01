// Calls and members of the standard library of MicroTS and of JavaScript that are
// intrinsics.
//
// A member is found by the symbol of its declaration. A user's `push` or `Math` is
// therefore never one of these, and a member without an intrinsic is reported with what to
// write in its place.
import ts from "typescript";
import type { HirExpr } from "../../hir/nodes.ts";
import type { TyId } from "../../support/ids.ts";
import type { Builtin, BuiltinInstance, BuiltinObject } from "../../syntax/wellknown-builtins.ts";
import { isNumeric } from "../../types/ty.ts";
import type { FnContext } from "./context.ts";
import { lowerExpr, synth } from "./dispatch.ts";
import { isError, isNamedAccess, type NamedAccess, presentType, skipParens } from "./exprs-kit.ts";
import { displayed } from "./exprs-operators.ts";
import { ARRAY_ALTERNATIVES, ARRAY_METHODS, newArray } from "./intrinsics-array.ts";
import { builtinOf, castTo, conversionOf, floatFor, ofNumber } from "./intrinsics-convert.ts";
import { type Handler, LibraryCall } from "./intrinsics-kit.ts";
import { elementNumbers, extreme, floatPair, NUMBER_CONSTANTS, numbersOfOneType } from "./intrinsics-math.ts";
import { lowerStandard } from "./intrinsics-std.ts";
import { BOOLEAN_METHODS, NUMBER_ALTERNATIVES, NUMBER_METHODS, STRING_ALTERNATIVES, STRING_METHODS, textOfCodes } from "./intrinsics-string.ts";
import { constantAs, constantOf, isOpenNumber, lowerConstant } from "./numeric.ts";
import type { Denotation } from "./resolve.ts";
import { arrayFrom } from "./intrinsics-generate.ts";

/**
 * A call of the standard library of MicroTS: `push(xs, 1)`, `i32(x)`. `to` is what the
 * callee denotes. Null when it is no intrinsic; nothing was lowered then.
 */
export function lowerIntrinsicCall(cx: FnContext, node: ts.CallExpression, to: Extract<Denotation, { readonly kind: "wellKnown" }>, expected: TyId | null): HirExpr | null {
  const { api } = to;
  if (api.kind === "std") return lowerStandard(new LibraryCall(cx, node, node.arguments, expected, null), api.fn);
  if (api.kind !== "numeric") return null;
  const [argument] = node.arguments;
  return argument === undefined || ts.isSpreadElement(argument) ? cx.unsupported(node, "a conversion without a value") : lowerCast(cx, argument, cx.types[api.ty], node);
}

/** `i32(x)`. A constant the type holds is the constant itself. */
function lowerCast(cx: FnContext, node: ts.Expression, ty: TyId, at: ts.Node): HirExpr {
  const { types } = cx;
  const constant = constantOf(node);
  if (constant !== null) {
    const literal = constantAs(cx, constant, ty, cx.span(at));
    if (literal !== null) return literal;
    // Large enough for the value; the conversion then wraps or truncates it.
    const wide = constant.exact === null ? types.f64 : (constantAs(cx, constant, types.i64, cx.span(at))?.ty ?? types.f64);
    return castTo(cx, lowerConstant(cx, node, constant, wide), ty);
  }
  const value = lowerExpr(cx, node, isOpenNumber(node) ? ty : null);
  return ofNumber(cx.program.typeText(ty), (_, number) => cx.hir.expr("intrinsic", { op: "num.cast", typeArgs: [], args: [number] }, ty, cx.span(at)))(cx, value, node, null);
}

// ------------------------------------------------------------------------------------
// JavaScript's library
// ------------------------------------------------------------------------------------

interface Members {
  readonly methods: ReadonlyMap<string, Handler>;
  readonly alternatives: ReadonlyMap<string, string>;
}

const NOTHING: ReadonlyMap<string, never> = new Map<string, never>();

function membersOf(of: BuiltinInstance): Members {
  switch (of) {
    case "Array":
    case "ReadonlyArray":
      return { methods: ARRAY_METHODS, alternatives: ARRAY_ALTERNATIVES };
    case "String":
      return { methods: STRING_METHODS, alternatives: STRING_ALTERNATIVES };
    case "Number":
      return { methods: NUMBER_METHODS, alternatives: NUMBER_ALTERNATIVES };
    case "Boolean":
      return { methods: BOOLEAN_METHODS, alternatives: NOTHING };
    default:
      return { methods: NOTHING, alternatives: NOTHING };
  }
}

const FUNCTION_ALTERNATIVE = "call the function directly; an arrow function keeps the `this` around it";

/** Static functions without a conversion of one value: see `conversionOf` for those. */
function staticOf(of: BuiltinObject): ReadonlyMap<string, Handler> {
  switch (of) {
    case "Math":
      return MATH;
    case "Number":
      return NUMBER;
    case "String":
      return STRING;
    case "Array":
      return ARRAY;
    case "console":
      return CONSOLE;
    case "Date":
    case "performance":
      return CLOCK;
    default:
      return NOTHING;
  }
}

const MATH: ReadonlyMap<string, Handler> = new Map<string, Handler>([
  ["min", (call) => extreme(call, "num.min")],
  ["max", (call) => extreme(call, "num.max")],
  ["atan2", (call) => floatPair(call, "Math.atan2", "math.atan2")],
  ["pow", (call) => floatPair(call, "Math.pow", "math.pow")],
  ["hypot", (call) => (call.args.length > 2 ? call.reject("`Math.hypot` with more than two arguments", "use `Math.sqrt` of the sum of the squares") : floatPair(call, "Math.hypot", "math.hypot"))],
  ["imul", (call) => numbersOfOneType(call, 2, "math.imul", "integer")],
  ["random", (call) => call.make("host.random", [], floatFor(call.cx, call.expected))],
]);

const NUMBER: ReadonlyMap<string, Handler> = new Map<string, Handler>([["parseInt", parseInteger]]);

const STRING: ReadonlyMap<string, Handler> = new Map<string, Handler>([
  ["fromCharCode", textOfCodes("str.fromCharCode")],
  ["fromCodePoint", textOfCodes("str.fromCodePoint")],
]);

const ARRAY: ReadonlyMap<string, Handler> = new Map<string, Handler>([["from", arrayFrom]]);

const CONSOLE: ReadonlyMap<string, Handler> = new Map<string, Handler>((["log", "info", "warn", "error", "debug"] as const).map((name) => [name, log]));

const CLOCK: ReadonlyMap<string, Handler> = new Map<string, Handler>([["now", now]]);

/** What to write instead of a static function or a global one. */
const ALTERNATIVES: ReadonlyMap<string, string> = new Map([
  ["Object.keys", "name the properties, or keep an array of the keys"],
  ["Object.values", "name the properties, or keep an array of the values"],
  ["Object.entries", "name the properties, or keep an array of records"],
  ["Object.assign", "assign each property, or write `{ ...a, ...b }`"],
  ["Object.freeze", "declare the properties `readonly`"],
  ["JSON.stringify", "build the text from the properties"],
  ["JSON.parse", "read the text with `split` and `parseInt`"],
  ["Array.isArray", "give the members of the union a property that tells them apart"],
  ["Array.of", "write an array literal"],
  ["eval", "write the code in a module"],
  ["structuredClone", "use `copy` of the standard library"],
  ["setTimeout", "use `after` of the standard library in an asynchronous function"],
  ["setInterval", "use `frames` of the standard library in an asynchronous function"],
]);

/** A call of JavaScript's library. Null when the callee is no part of it. `receiver` is the object where it is lowered. */
export function builtinCall(cx: FnContext, node: ts.CallExpression, callee: ts.Expression, receiver: HirExpr | null, expected: TyId | null): HirExpr | null {
  const builtin = builtinOf(cx, callee);
  if (builtin === undefined) return null;
  const object = isNamedAccess(callee) ? { node: callee.expression, value: receiver } : null;
  const call = new LibraryCall(cx, node, node.arguments, expected, object);
  const [first] = node.arguments;
  if (builtin.kind === "member") {
    const { methods, alternatives } = membersOf(builtin.of);
    const handler = methods.get(builtin.name);
    if (handler !== undefined) return handler(call);
    // The type of a `Map` has been reported where the value was made.
    const value = call.object();
    if (isError(cx, value)) return value;
    const isFunction = builtin.of === "Function" || builtin.of === "CallableFunction" || builtin.of === "NewableFunction";
    return call.reject(`the method \`${builtin.name}\` of ${describe(builtin.of)}`, isFunction ? FUNCTION_ALTERNATIVE : alternatives.get(builtin.name));
  }
  const conversion = conversionOf(builtin);
  if (conversion !== null && first !== undefined && !ts.isSpreadElement(first)) return conversion(cx, convertedArgument(call, builtin, first), node, expected);
  const name = nameOf(builtin);
  const handler = builtin.kind === "static" ? staticOf(builtin.of).get(builtin.name) : builtin.kind === "global" && builtin.name === "parseInt" ? parseInteger : builtin.kind === "object" && builtin.name === "Array" ? newArray : undefined;
  if (handler !== undefined) return handler(call);
  if (conversion !== null && builtin.kind === "object") return emptyConversion(call, builtin.name);
  return call.reject(`the call of \`${name}\``, ALTERNATIVES.get(name));
}

/** The argument of a conversion. A function of floats takes a constant as a float. */
function convertedArgument(call: LibraryCall, builtin: Builtin, node: ts.Expression): HirExpr {
  const isMath = builtin.kind === "static" && builtin.of === "Math";
  if (!isOpenNumber(node)) return lowerExpr(call.cx, node, null);
  const isFloat = isMath && builtin.name !== "abs" && builtin.name !== "sign";
  return elementNumbers(call, 1, isFloat ? "float" : "any")[0] ?? call.cx.poisoned(node);
}

/** `String()`, `Number()` and `Boolean()`. */
function emptyConversion(call: LibraryCall, name: BuiltinObject): HirExpr {
  const { hir } = call.cx;
  return name === "String" ? hir.str("", call.span) : name === "Boolean" ? hir.bool(false, call.span) : call.int(0);
}

function describe(of: BuiltinInstance): string {
  return of === "Array" || of === "ReadonlyArray" ? "an array" : of === "String" ? "a string" : of === "Number" ? "a number" : of === "Object" ? "an object" : of === "Boolean" ? "a boolean" : `\`${of}\``;
}

function nameOf(builtin: Exclude<Builtin, { readonly kind: "member" }>): string {
  return builtin.kind === "static" ? `${builtin.of}.${builtin.name}` : builtin.name;
}

function parseInteger(call: LibraryCall): HirExpr {
  return call.make("num.parseInt", [call.text(0), ...call.integers(1, 1)], floatFor(call.cx, call.expected));
}

function log(call: LibraryCall): HirExpr {
  const { cx } = call;
  const values = call.args.map((arg, i) => (ts.isSpreadElement(arg) ? call.reject("a spread argument of this function", "log the array itself", arg) : displayed(cx, call.any(i), arg)));
  return call.make("host.log", values, cx.types.unit);
}

/** The clock in the number type of its position. */
function now(call: LibraryCall): HirExpr {
  const { cx, expected } = call;
  const ty = expected === null ? null : presentType(cx, expected);
  return call.make("host.now", [], ty !== null && isNumeric(cx.types.get(ty)) ? ty : cx.types.f64);
}

// ------------------------------------------------------------------------------------
// Members and constructors
// ------------------------------------------------------------------------------------

/** `NaN`, `Infinity`, and a library object or function used as a value. Null for any other name. */
export function builtinReference(cx: FnContext, node: ts.Expression, expected: TyId | null): HirExpr | null {
  const builtin = builtinOf(cx, node);
  if (builtin === undefined) return null;
  if (builtin.kind === "member") {
    const object = isNamedAccess(node) ? synth(cx, node.expression) : null;
    if (object !== null && isError(cx, object)) return object;
    return cx.unsupported(node, `the method \`${builtin.name}\` as a value`, "write a function that calls it");
  }
  const name = nameOf(builtin);
  const isNumber = builtin.kind === "global" || (builtin.kind === "static" && (builtin.of === "Math" || builtin.of === "Number"));
  const constant = isNumber ? NUMBER_CONSTANTS.get(builtin.name) : undefined;
  if (constant !== undefined) return cx.hir.float(constant, floatFor(cx, expected), cx.span(node));
  return cx.unsupported(node, `\`${name}\` as a value`, "write a function that calls it");
}

/** The same for a member access, except for `length`, which the type of the object gives. */
export function builtinMember(cx: FnContext, node: NamedAccess, expected: TyId | null): HirExpr | null {
  const builtin = builtinOf(cx, node);
  const isLength = builtin?.kind === "member" && builtin.name === "length" && builtin.of !== "Function";
  return builtin === undefined || isLength ? null : builtinReference(cx, node, expected);
}

/** `new` on a constructor of the library. Null for any other. */
export function builtinNew(cx: FnContext, node: ts.NewExpression, expected: TyId | null): HirExpr | null {
  const builtin = builtinOf(cx, skipParens(node.expression));
  if (builtin?.kind !== "object") return null;
  if (builtin.name === "Array") return newArray(new LibraryCall(cx, node, node.arguments ?? [], expected, null));
  const isErrorType = builtin.name === "Error" || builtin.name === "TypeError" || builtin.name === "RangeError";
  return isErrorType ? cx.unsupported(node, `\`${node.expression.getText()}\` as a value`, "throw it where it is made: `throw new Error(message)`, or return a string") : null;
}
