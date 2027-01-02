// The operations of HIR on the values of the evaluator; see evaluate.ts. Every number is a
// JavaScript number, so an integer of 64 bits is exact up to 2^53.
import * as std from "../../../../framework/src/std-microts.ts";
import type { IntrinsicId } from "../../../../microts/compiler/hir/intrinsics.ts";
import type { HirArithOp, HirBinaryOp } from "../../../../microts/compiler/hir/nodes.ts";
import type { Ty } from "../../../../microts/compiler/types/ty.ts";

/** Stops the program the way `throw` does. */
export class Trap extends Error {
  override readonly name = "Trap";
}

/** The HIR means something its types do not allow: a fault of the lowering, not of the program. */
export class Malformed extends Error {
  override readonly name = "Malformed";
}

export type Fn = (...args: readonly unknown[]) => unknown;

export function num(value: unknown): number {
  if (typeof value !== "number") throw new Malformed(`expected a number, found ${typeof value}`);
  return value;
}

export function str(value: unknown): string {
  if (typeof value !== "string") throw new Malformed(`expected a string, found ${typeof value}`);
  return value;
}

export function bool(value: unknown): boolean {
  if (typeof value !== "boolean") throw new Malformed(`expected a boolean, found ${typeof value}`);
  return value;
}

export function arr(value: unknown): unknown[] {
  if (!Array.isArray(value)) throw new Malformed(`expected an array, found ${typeof value}`);
  return value;
}

export function fn(value: unknown): Fn {
  if (typeof value !== "function") throw new Malformed(`expected a function, found ${typeof value}`);
  return (...args) => Reflect.apply(value, undefined, args);
}

/** An object by its properties. */
export function record(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Malformed(`expected an object, found ${Array.isArray(value) ? "an array" : typeof value}`);
  return value as Record<string, unknown>;
}

/** A numeric result in the range and the precision of its type. */
export function stored(value: number, ty: Ty): number {
  if (ty.kind === "float") return ty.bits === 32 ? Math.fround(value) : value;
  if (ty.kind === "usize") return value >>> 0;
  if (ty.kind !== "int" || ty.bits === 64) return value;
  const unused = 32 - ty.bits;
  return ty.signed ? (value << unused) >> unused : (value << unused) >>> unused;
}

export function isArithmetic(op: string): op is HirArithOp {
  return ["add", "sub", "mul", "div", "rem", "bitAnd", "bitOr", "bitXor", "shl", "shr", "ushr"].includes(op);
}

export function binary(op: HirBinaryOp, left: unknown, right: unknown, ty: Ty): unknown {
  if (op === "eq") return left === right;
  if (op === "ne") return left !== right;
  if (typeof left === "string") {
    const other = str(right);
    return op === "lt" ? left < other : op === "le" ? left <= other : op === "gt" ? left > other : left >= other;
  }
  const [a, b] = [num(left), num(right)];
  switch (op) {
    case "lt":
      return a < b;
    case "le":
      return a <= b;
    case "gt":
      return a > b;
    case "ge":
      return a >= b;
    default:
      return stored(arithmetic(op, a, b, ty), ty);
  }
}

function arithmetic(op: HirArithOp, a: number, b: number, ty: Ty): number {
  const isWide = ty.kind === "int" && ty.bits === 64;
  const isInt = ty.kind === "int" || ty.kind === "usize";
  switch (op) {
    case "add":
      return a + b;
    case "sub":
      return a - b;
    case "mul":
      return isInt && !isWide ? Math.imul(a, b) : a * b;
    case "div":
      return a / b;
    case "rem":
      return a % b;
    case "bitAnd":
      return a & b;
    case "bitOr":
      return a | b;
    case "bitXor":
      return a ^ b;
    case "shl":
      return a << b;
    case "shr":
      return ty.kind === "int" && ty.signed ? a >> b : a >>> b;
    case "ushr":
      return a >>> b;
  }
}

/** The kind of the argument, which decides what a conversion to an integer does. */
function cast(value: number, from: Ty, to: Ty): number {
  if (to.kind === "float") return stored(value, to);
  const bits = to.kind === "int" ? to.bits : 32;
  const signed = to.kind === "int" && to.signed;
  const name = `${signed ? "i" : "u"}${bits}`;
  return num(Reflect.apply(std.__convert, undefined, [value, name, from.kind === "float"]));
}

const float = (run: (value: number) => number) => (args: readonly unknown[], ty: Ty): unknown => stored(run(num(args[0])), ty);
const order = (by: unknown): ((a: unknown, b: unknown) => number) | undefined => (by === undefined ? undefined : (a, b) => num(fn(by)(a, b)));
const test = (callback: unknown) => (value: unknown, i: number, all: readonly unknown[]): boolean => bool(fn(callback)(value, i, all));
const visit = (callback: unknown) => (value: unknown, i: number, all: readonly unknown[]): unknown => fn(callback)(value, i, all);
const fold = (callback: unknown) => (sum: unknown, value: unknown, i: number, all: readonly unknown[]): unknown => fn(callback)(sum, value, i, all);
const maybe = (value: unknown): number | undefined => (value === undefined ? undefined : num(value));

type Operation = (args: readonly unknown[], ty: Ty, types: readonly Ty[]) => unknown;

/** Each operation as the JavaScript it stands for, or the function of the standard library. */
export const OPERATIONS: Partial<Record<IntrinsicId, Operation>> = {
  "num.cast": ([x], ty, [from]) => cast(num(x), from ?? ty, ty),
  "num.truncToInt": ([x]) => std.trunc(num(x)),
  "num.floorToInt": ([x]) => std.floor(num(x)),
  "num.ceilToInt": ([x]) => std.ceil(num(x)),
  "num.roundToInt": ([x]) => std.round(num(x)),
  "num.idiv": ([a, b], ty) => stored(std.idiv(num(a), num(b)), ty),
  "num.imod": ([a, b], ty) => stored(std.imod(num(a), num(b)), ty),
  "num.min": ([a, b]) => Math.min(num(a), num(b)),
  "num.max": ([a, b]) => Math.max(num(a), num(b)),
  "num.abs": ([x], ty) => stored(Math.abs(num(x)), ty),
  "num.clamp": ([x, low, high]) => std.clamp(num(x), num(low), num(high)),
  "num.sign": ([x]) => Math.sign(num(x)),
  "num.isNaN": ([x]) => Number.isNaN(num(x)),
  "num.isFinite": ([x]) => Number.isFinite(num(x)),
  "num.isInteger": ([x]) => Number.isInteger(num(x)),
  "num.toFixed": ([x, digits]) => num(x).toFixed(num(digits)),
  "num.parseInt": ([text, radix]) => Number.parseInt(str(text), maybe(radix)),
  "num.parseFloat": ([text]) => Number.parseFloat(str(text)),
  "num.fromString": ([text]) => Number(str(text)),
  "num.toStringRadix": ([x, radix]) => num(x).toString(num(radix)),

  "math.floor": float(Math.floor),
  "math.ceil": float(Math.ceil),
  "math.round": float(Math.round),
  "math.trunc": float(Math.trunc),
  "math.sqrt": float(Math.sqrt),
  "math.cbrt": float(Math.cbrt),
  "math.sin": float(Math.sin),
  "math.cos": float(Math.cos),
  "math.tan": float(Math.tan),
  "math.asin": float(Math.asin),
  "math.acos": float(Math.acos),
  "math.atan": float(Math.atan),
  "math.exp": float(Math.exp),
  "math.log": float(Math.log),
  "math.log2": float(Math.log2),
  "math.log10": float(Math.log10),
  "math.atan2": ([a, b], ty) => stored(Math.atan2(num(a), num(b)), ty),
  "math.pow": ([a, b], ty) => stored(num(a) ** num(b), ty),
  "math.hypot": ([a, b], ty) => stored(Math.hypot(num(a), num(b)), ty),
  "math.imul": ([a, b], ty) => stored(Math.imul(num(a), num(b)), ty),

  "str.codePointCount": ([text]) => std.len(str(text)),
  "str.length": ([text]) => str(text).length,
  "str.at": ([text, at]) => str(text).at(num(at)),
  "str.charAt": ([text, at]) => str(text).charAt(num(at)),
  "str.charCodeAt": ([text, at]) => {
    const code = str(text).charCodeAt(num(at));
    if (Number.isNaN(code)) throw new Trap("the index is outside the text");
    return code;
  },
  "str.codePointAt": ([text, at]) => str(text).codePointAt(num(at)),
  "str.slice": ([text, from, to]) => str(text).slice(num(from), maybe(to)),
  "str.substring": ([text, from, to]) => str(text).substring(num(from), maybe(to)),
  "str.indexOf": ([text, part, from]) => str(text).indexOf(str(part), maybe(from)),
  "str.lastIndexOf": ([text, part, from]) => str(text).lastIndexOf(str(part), maybe(from)),
  "str.includes": ([text, part, from]) => str(text).includes(str(part), maybe(from)),
  "str.startsWith": ([text, part, from]) => str(text).startsWith(str(part), maybe(from)),
  "str.endsWith": ([text, part, to]) => str(text).endsWith(str(part), maybe(to)),
  "str.toUpperCase": ([text]) => str(text).toUpperCase(),
  "str.toLowerCase": ([text]) => str(text).toLowerCase(),
  "str.trim": ([text]) => str(text).trim(),
  "str.trimStart": ([text]) => str(text).trimStart(),
  "str.trimEnd": ([text]) => str(text).trimEnd(),
  "str.padStart": ([text, length, fill]) => str(text).padStart(num(length), fill === undefined ? undefined : str(fill)),
  "str.padEnd": ([text, length, fill]) => str(text).padEnd(num(length), fill === undefined ? undefined : str(fill)),
  "str.repeat": ([text, count]) => str(text).repeat(num(count)),
  "str.split": ([text, separator]) => str(text).split(str(separator)),
  "str.replace": ([text, part, by]) => str(text).replace(str(part), str(by)),
  "str.replaceAll": ([text, part, by]) => str(text).replaceAll(str(part), str(by)),
  "str.codePoints": ([text]) => std.codePoints(str(text)),
  "str.fromCodePoint": ([code]) => std.fromCodePoint(num(code)),
  "str.fromCharCode": ([unit]) => String.fromCharCode(num(unit)),
  "str.chars": ([text]) => [...str(text)],

  "arr.length": ([xs]) => arr(xs).length,
  "arr.at": ([xs, at]) => arr(xs).at(num(at)),
  "arr.includes": ([xs, x]) => arr(xs).includes(x),
  "arr.indexOf": ([xs, x]) => arr(xs).indexOf(x),
  "arr.lastIndexOf": ([xs, x]) => arr(xs).lastIndexOf(x),
  "arr.slice": ([xs, from, to]) => arr(xs).slice(maybe(from), maybe(to)),
  "arr.concat": ([xs, ys]) => [...arr(xs), ...arr(ys)],
  "arr.join": ([xs, separator]) => arr(xs).join(separator === undefined ? undefined : str(separator)),
  "arr.toReversed": ([xs]) => arr(xs).toReversed(),
  "arr.toSorted": ([xs, by]) => arr(xs).toSorted(order(by)),
  "arr.with": ([xs, at, x]) => arr(xs).with(num(at), x),
  "arr.flat": ([xs]) => arr(xs).flatMap((part) => arr(part)),
  "arr.map": ([xs, f]) => arr(xs).map(visit(f)),
  "arr.filter": ([xs, f]) => arr(xs).filter(test(f)),
  "arr.find": ([xs, f]) => arr(xs).find(test(f)),
  "arr.findIndex": ([xs, f]) => arr(xs).findIndex(test(f)),
  "arr.findLast": ([xs, f]) => arr(xs).findLast(test(f)),
  "arr.findLastIndex": ([xs, f]) => arr(xs).findLastIndex(test(f)),
  "arr.some": ([xs, f]) => arr(xs).some(test(f)),
  "arr.every": ([xs, f]) => arr(xs).every(test(f)),
  "arr.forEach": ([xs, f]) => arr(xs).forEach(visit(f)),
  "arr.reduce": ([xs, f, first]) => arr(xs).reduce(fold(f), first),
  "arr.reduceRight": ([xs, f, first]) => arr(xs).reduceRight(fold(f), first),
  "arr.generate": ([count, f]) => Array.from({ length: num(count) }, (_, i) => fn(f)(undefined, i)),
  "arr.flatMap": ([xs, f]) => arr(xs).flatMap((x, i, all) => arr(fn(f)(x, i, all))),
  "arr.filledShared": ([count, x]) => new Array<unknown>(num(count)).fill(x),
  "arr.filled": ([count, x]) => std.fill(num(count), x),

  "arr.push": ([xs, x]) => arr(xs).push(x),
  "arr.pop": ([xs]) => arr(xs).pop(),
  "arr.shift": ([xs]) => arr(xs).shift(),
  "arr.unshift": ([xs, x]) => arr(xs).unshift(x),
  "arr.insert": ([xs, at, x]) => std.insert(arr(xs), num(at), x),
  "arr.removeAt": ([xs, at]) => (num(at) in arr(xs) ? arr(xs).splice(num(at), 1)[0] : undefined),
  "arr.removeRange": ([xs, from, count]) => arr(xs).splice(num(from), num(count)),
  "arr.splice": ([xs, from, count, items]) => arr(xs).splice(num(from), num(count), ...arr(items)),
  "arr.clear": ([xs]) => std.clear(arr(xs)),
  "arr.truncate": ([xs, length]) => std.truncate(arr(xs), num(length)),
  "arr.reverse": ([xs]) => void arr(xs).reverse(),
  "arr.sort": ([xs, by]) => void arr(xs).sort(order(by)),
  "arr.fillRangeShared": ([xs, from, to, x]) => void arr(xs).fill(x, num(from), num(to)),
  "arr.fillRange": ([xs, from, to, x]) => std.fillRange(arr(xs), num(from), num(to), x),
  "arr.copyRange": ([xs, to, ys, from, count, ...skip]) => std.copyRange(arr(xs), num(to), arr(ys), num(from), num(count), ...(skip.length > 0 ? ([skip[0]] as const) : ([] as const))),
  "arr.fillRect": ([xs, from, stride, width, height, x]) => std.fillRect(arr(xs), num(from), num(stride), num(width), num(height), x),
  "arr.copyRect": ([xs, to, stride, ys, from, other, width, height, ...skip]) =>
    std.copyRect(arr(xs), num(to), num(stride), arr(ys), num(from), num(other), num(width), num(height), ...(skip.length > 0 ? ([skip[0]] as const) : ([] as const))),

  "val.copy": ([x]) => std.copy(x),
  "val.equals": ([a, b]) => std.equals(a, b),

  "host.random": (_, ty) => stored(Math.random(), ty),
  "host.now": () => Date.now(),
};
