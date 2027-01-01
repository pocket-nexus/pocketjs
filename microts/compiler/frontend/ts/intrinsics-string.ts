// The methods of strings, numbers and booleans.
import type { IntrinsicId } from "../../hir/intrinsics.ts";
import type { HirExpr } from "../../hir/nodes.ts";
import type { TyId } from "../../support/ids.ts";
import { isInteger } from "../../types/ty.ts";
import { intrinsic, isError } from "./exprs-kit.ts";
import { templateOf, textParts } from "./exprs-operators.ts";
import type { Handler, LibraryCall } from "./intrinsics-kit.ts";
import { toFloat, toNumber } from "./numeric.ts";

/** A method of a text. `text` is the receiver. */
const on = (run: (call: LibraryCall, text: HirExpr) => HirExpr): Handler => (call) => {
  const text = call.asText(call.object(), call.objectNode);
  return isError(call.cx, text) ? text : run(call, text);
};

/** A method whose argument is a position, 0 when it is left out. */
const atPosition = (op: IntrinsicId, type: (call: LibraryCall) => TyId): Handler =>
  on((call, text) => call.make(op, [text, call.args.length > 0 ? call.integer(0) : call.int(0)], type(call)));

/** A method that takes up to two positions. */
const inRange = (op: IntrinsicId): Handler =>
  on((call, text) => call.make(op, [text, ...(call.args.length > 0 ? call.integers(0, 2) : [call.int(0)])], call.cx.types.str));

/** A method that looks for a text, from a position on. */
const searching = (op: IntrinsicId, type: (call: LibraryCall) => TyId): Handler => on((call, text) => call.make(op, [text, call.text(0), ...call.integers(1, 1)], type(call)));

const changing = (op: IntrinsicId): Handler => on((call, text) => call.make(op, [text], call.cx.types.str));
const padding = (op: IntrinsicId): Handler => on((call, text) => call.make(op, [text, call.integer(0), ...(call.args.length > 1 ? [call.text(1)] : [])], call.cx.types.str));
const replacing = (op: IntrinsicId): Handler => on((call, text) => call.make(op, [text, call.text(0), call.text(1)], call.cx.types.str));

const str = (call: LibraryCall): TyId => call.cx.types.str;
const bool = (call: LibraryCall): TyId => call.cx.types.bool;
const i32 = (call: LibraryCall): TyId => call.cx.types.i32;

export const STRING_METHODS: ReadonlyMap<string, Handler> = new Map<string, Handler>([
  ["at", atPosition("str.at", (call) => call.cx.types.option(call.cx.types.str))],
  ["charAt", atPosition("str.charAt", str)],
  ["charCodeAt", atPosition("str.charCodeAt", i32)],
  ["codePointAt", atPosition("str.codePointAt", (call) => call.cx.types.option(call.cx.types.i32))],
  ["slice", inRange("str.slice")],
  ["substring", inRange("str.substring")],
  ["indexOf", searching("str.indexOf", i32)],
  ["lastIndexOf", searching("str.lastIndexOf", i32)],
  ["includes", searching("str.includes", bool)],
  ["startsWith", searching("str.startsWith", bool)],
  ["endsWith", searching("str.endsWith", bool)],
  ["toUpperCase", changing("str.toUpperCase")],
  ["toLowerCase", changing("str.toLowerCase")],
  ["trim", changing("str.trim")],
  ["trimStart", changing("str.trimStart")],
  ["trimEnd", changing("str.trimEnd")],
  ["padStart", padding("str.padStart")],
  ["padEnd", padding("str.padEnd")],
  ["repeat", on((call, text) => call.make("str.repeat", [text, call.integer(0)], call.cx.types.str))],
  ["split", on(split)],
  ["replace", replacing("str.replace")],
  ["replaceAll", replacing("str.replaceAll")],
  ["concat", on((call, text) => templateOf(call.cx, [...textParts(call.cx, text, call.objectNode), ...call.args.flatMap((arg, i) => textParts(call.cx, call.any(i), arg))], call.node))],
  ["toString", on((_, text) => text)],
  ["valueOf", on((_, text) => text)],
]);

/** What to write instead of a method without an intrinsic. */
export const STRING_ALTERNATIVES: ReadonlyMap<string, string> = new Map([
  ["match", "use `includes`, `indexOf` and `slice`"],
  ["matchAll", "use `indexOf` in a loop"],
  ["search", "use `indexOf`"],
  ["localeCompare", "compare with `<` and `>`"],
  ["normalize", "store the text in one form"],
  ["substr", "use `slice(start, end)`"],
  ["toLocaleUpperCase", "use `toUpperCase`"],
  ["toLocaleLowerCase", "use `toLowerCase`"],
]);

function split(call: LibraryCall, text: HirExpr): HirExpr {
  const { types, hir } = call.cx;
  const ty = types.array(types.str);
  const [, limit] = call.args;
  if (limit !== undefined) return call.reject("the second argument of `split`", "call `slice(0, limit)` on the result", limit);
  if (call.args.length === 0) return hir.expr("array", { parts: [{ kind: "item", value: text }] }, ty, call.span);
  return call.make("str.split", [text, call.text(0)], ty);
}

/** A method of a number. */
const onNumber = (run: (call: LibraryCall, value: HirExpr) => HirExpr): Handler => (call) => {
  const { cx } = call;
  const value = call.object();
  const number = isError(cx, value) ? value : toNumber(cx, value);
  if (number === null) return call.reject(`this method on a value of type ${cx.program.typeText(value.ty)}`, undefined, call.objectNode);
  return isError(cx, number) ? number : run(call, number);
};

export const NUMBER_METHODS: ReadonlyMap<string, Handler> = new Map<string, Handler>([
  ["toString", onNumber(numberText)],
  ["toFixed", onNumber((call, value) => call.make("num.toFixed", [toFloat(call.cx, value), call.args.length > 0 ? call.integer(0) : call.int(0)], call.cx.types.str))],
  ["valueOf", onNumber((_, value) => value)],
]);

export const NUMBER_ALTERNATIVES: ReadonlyMap<string, string> = new Map([
  ["toPrecision", "use `toFixed`"],
  ["toExponential", "use `toFixed`"],
  ["toLocaleString", "use `String(value)` or `toFixed`"],
]);

function numberText(call: LibraryCall, value: HirExpr): HirExpr {
  const { cx } = call;
  const text = (): HirExpr => templateOf(cx, [{ kind: "expr", value }], call.node);
  if (call.args.length === 0) return text();
  const radix = call.integer(0);
  if (radix.kind === "literal" && radix.value.kind === "int" && radix.value.value === 10n) return text();
  if (isError(cx, radix) || isInteger(cx.types.get(value.ty))) return call.make("num.toStringRadix", [value, radix], cx.types.str);
  return call.reject(`\`toString\` with a radix on a value of type ${cx.program.typeText(value.ty)}`, "convert the number to an integer type first: `i32(…)`");
}

export const BOOLEAN_METHODS: ReadonlyMap<string, Handler> = new Map<string, Handler>([
  ["toString", (call) => templateOf(call.cx, textParts(call.cx, call.object(), call.objectNode), call.node)],
  ["valueOf", (call) => call.object()],
]);

/** `String.fromCharCode(a, b)`: the texts of the codes, one after the other. */
export function textOfCodes(op: "str.fromCharCode" | "str.fromCodePoint"): Handler {
  return (call) => {
    const { cx } = call;
    const parts = call.args.map((arg, i) => {
      const code = call.integer(i);
      return isError(cx, code) ? code : intrinsic(cx, op, [code], cx.types.str, cx.span(arg));
    });
    return templateOf(cx, parts.map((value) => ({ kind: "expr", value })), call.node);
  };
}
