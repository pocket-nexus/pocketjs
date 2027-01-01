/**
 * Intrinsics: operations of the source language that are neither syntax nor user code.
 * A call of a `std` function, a method of an array or a string, and a `Math` member all
 * lower to one `intrinsic` expression naming an entry of this table.
 *
 * The behaviour of every entry is the behaviour of the JavaScript operation it stands
 * for (string indices count UTF-16 code units, `Math.round` rounds half up, and so on),
 * except where an entry says otherwise. Result and argument types are on the HIR node;
 * this table holds what the analyses need and the checker does not know.
 *
 * Lengths, positions and character codes are `i32`. A callback receives a prefix of
 * `(element, i32 index, array)`; the callback of `generate` receives `(unit, i32 index)`.
 * The in-place forms of `reverse`, `sort` and `fill` yield `unit`: the frontend writes
 * the receiver again where the source uses the result.
 */

export type IntrinsicEffect =
  /** Computes a result from its arguments and runs its callbacks; nothing else. */
  | "pure"
  /** Writes the places named by `mutates`. */
  | "mutate"
  /** Emits a host command. */
  | "host"
  /** Reads host state that is not a function of the arguments: the clock, the random source. */
  | "hostRead";

/**
 * How the result of an intrinsic shares objects with an argument in JavaScript.
 * - "self": the result is the argument object itself.
 * - "element": the result is one element of the argument (or absent).
 * - "elements": the result is a new array whose elements are elements of the argument.
 * The alias analysis uses this to bind a local to a place instead of a copy, and to
 * reject a mutation that JavaScript would show through the other name.
 */
export interface ResultAlias {
  readonly arg: number;
  readonly via: "self" | "element" | "elements";
}

export interface IntrinsicInfo {
  /** Accepted argument counts, inclusive. */
  readonly arity: readonly [min: number, max: number];
  /** Argument positions that are places written in place. */
  readonly mutates: readonly number[];
  /** Argument positions holding a function value the intrinsic calls before it returns. */
  readonly callbacks: readonly number[];
  readonly effect: IntrinsicEffect;
  /** Empty when the result shares nothing with the arguments. */
  readonly resultAliases: readonly ResultAlias[];
}

const FRESH: readonly ResultAlias[] = [];
const ELEMENT_OF_0: readonly ResultAlias[] = [{ arg: 0, via: "element" }];
const ELEMENTS_OF_0: readonly ResultAlias[] = [{ arg: 0, via: "elements" }];

function pure(min: number, max = min, callbacks: readonly number[] = [], resultAliases = FRESH): IntrinsicInfo {
  return { arity: [min, max], mutates: [], callbacks, effect: "pure", resultAliases };
}

function mutate(min: number, max = min, callbacks: readonly number[] = []): IntrinsicInfo {
  return { arity: [min, max], mutates: [0], callbacks, effect: "mutate", resultAliases: FRESH };
}

function hostRead(arity: number): IntrinsicInfo {
  return { arity: [arity, arity], mutates: [], callbacks: [], effect: "hostRead", resultAliases: FRESH };
}

export const INTRINSICS = {
  // --- numbers ---------------------------------------------------------------------
  /** `i32(x)`, `f32(x)`, …: conversion to the node's type. Float to integer truncates and saturates, NaN gives 0; integer to integer wraps. */
  "num.cast": pure(1),
  /** std `trunc floor ceil round`: float to `i32`, saturating. */
  "num.truncToInt": pure(1),
  "num.floorToInt": pure(1),
  "num.ceilToInt": pure(1),
  "num.roundToInt": pure(1),
  /** std `idiv imod`: truncating integer division and remainder; a zero divisor gives 0. */
  "num.idiv": pure(2),
  "num.imod": pure(2),
  "num.min": pure(2),
  "num.max": pure(2),
  "num.abs": pure(1),
  "num.clamp": pure(3),
  "num.sign": pure(1),
  /** `Number.isNaN`, `Number.isFinite`, `Number.isInteger`. */
  "num.isNaN": pure(1),
  "num.isFinite": pure(1),
  "num.isInteger": pure(1),
  /** std `fixed(value, digits)` and `value.toFixed(digits)`. */
  "num.toFixed": pure(2),
  /** `parseInt(text, radix?)`, `parseFloat(text)`, `Number(text)`. */
  "num.parseInt": pure(1, 2),
  "num.parseFloat": pure(1),
  /** `Number(text)`: the whole text must be a numeric literal; the empty string is 0, anything else is NaN. */
  "num.fromString": pure(1),
  /** `value.toString(radix)`. */
  "num.toStringRadix": pure(2),

  // --- float math: `Math.*` and the std functions of the same name -----------------
  "math.floor": pure(1),
  "math.ceil": pure(1),
  "math.round": pure(1),
  "math.trunc": pure(1),
  "math.sqrt": pure(1),
  "math.cbrt": pure(1),
  "math.sin": pure(1),
  "math.cos": pure(1),
  "math.tan": pure(1),
  "math.asin": pure(1),
  "math.acos": pure(1),
  "math.atan": pure(1),
  "math.atan2": pure(2),
  "math.exp": pure(1),
  "math.log": pure(1),
  "math.log2": pure(1),
  "math.log10": pure(1),
  "math.pow": pure(2),
  "math.hypot": pure(2),
  /** `Math.imul(a, b)`: 32-bit wrapping multiplication. */
  "math.imul": pure(2),

  // --- strings ---------------------------------------------------------------------
  /** std `len(text)`: the number of code points. */
  "str.codePointCount": pure(1),
  /** `text.length`: the number of UTF-16 code units. */
  "str.length": pure(1),
  "str.at": pure(2),
  "str.charAt": pure(2),
  "str.charCodeAt": pure(2),
  "str.codePointAt": pure(2),
  "str.slice": pure(2, 3),
  "str.substring": pure(2, 3),
  "str.indexOf": pure(2, 3),
  "str.lastIndexOf": pure(2, 3),
  "str.includes": pure(2, 3),
  "str.startsWith": pure(2, 3),
  "str.endsWith": pure(2, 3),
  "str.toUpperCase": pure(1),
  "str.toLowerCase": pure(1),
  "str.trim": pure(1),
  "str.trimStart": pure(1),
  "str.trimEnd": pure(1),
  "str.padStart": pure(2, 3),
  "str.padEnd": pure(2, 3),
  "str.repeat": pure(2),
  /** `text.split(separator)` with a string separator. */
  "str.split": pure(2),
  /** `text.replace(pattern, replacement)` and `replaceAll`, with string patterns. */
  "str.replace": pure(3),
  "str.replaceAll": pure(3),
  /** std `codePoints(text)` and `fromCodePoint(code)`; an invalid code gives U+FFFD. */
  "str.codePoints": pure(1),
  "str.fromCodePoint": pure(1),
  /** `String.fromCharCode(unit)`. */
  "str.fromCharCode": pure(1),
  /** `[...text]` and `for (const ch of text)`: one string per code point. */
  "str.chars": pure(1),

  // --- arrays: reads ---------------------------------------------------------------
  /** `xs.length` and std `len(xs)`. */
  "arr.length": pure(1),
  "arr.at": pure(2, 2, [], ELEMENT_OF_0),
  "arr.includes": pure(2),
  "arr.indexOf": pure(2),
  "arr.lastIndexOf": pure(2),
  "arr.slice": pure(1, 3, [], ELEMENTS_OF_0),
  "arr.concat": pure(2, 2, [], [{ arg: 0, via: "elements" }, { arg: 1, via: "elements" }]),
  "arr.join": pure(1, 2),
  "arr.toReversed": pure(1, 1, [], ELEMENTS_OF_0),
  "arr.toSorted": pure(1, 2, [1], ELEMENTS_OF_0),
  /** `xs.with(index, value)`. */
  "arr.with": pure(3, 3, [], ELEMENTS_OF_0),
  /** `xs.flat()`: one level. */
  "arr.flat": pure(1),
  "arr.map": pure(2, 2, [1]),
  "arr.filter": pure(2, 2, [1], ELEMENTS_OF_0),
  "arr.find": pure(2, 2, [1], ELEMENT_OF_0),
  "arr.findIndex": pure(2, 2, [1]),
  "arr.findLast": pure(2, 2, [1], ELEMENT_OF_0),
  "arr.findLastIndex": pure(2, 2, [1]),
  "arr.some": pure(2, 2, [1]),
  "arr.every": pure(2, 2, [1]),
  "arr.forEach": pure(2, 2, [1]),
  /** `xs.reduce(fn, initial)`; the initial value is required. */
  "arr.reduce": pure(3, 3, [1]),
  "arr.reduceRight": pure(3, 3, [1]),
  /** `Array.from({ length: count }, (_, index) => value)`. */
  "arr.generate": pure(2, 2, [1]),
  "arr.flatMap": pure(2, 2, [1]),
  /** std `fill(count, value)`: a new array of `count` copies; a negative count gives an empty array. */
  "arr.filled": pure(2),
  /** `new Array(count).fill(value)`: the elements are the one value, which an object in them shares. A negative count traps. */
  "arr.filledShared": pure(2),

  // --- arrays: in-place writes; argument 0 is the array place ----------------------
  "arr.push": mutate(2),
  /** `xs.pop()`; the node's type says whether an empty array yields an absent value. */
  "arr.pop": mutate(1),
  "arr.shift": mutate(1),
  "arr.unshift": mutate(2),
  /** std `insert(xs, index, value)`: the index is clamped to `0..=length`. */
  "arr.insert": mutate(3),
  /** std `removeAt(xs, index)`. */
  "arr.removeAt": mutate(2),
  /** `xs.splice(start, deleteCount)`: removes a range and returns it. */
  "arr.removeRange": mutate(3),
  /** `xs.splice(start, deleteCount, ...items)`: argument 3 is the array of inserted items; returns the removed range. */
  "arr.splice": mutate(4),
  "arr.clear": mutate(1),
  "arr.truncate": mutate(2),
  "arr.reverse": mutate(1),
  "arr.sort": mutate(1, 2, [1]),
  /** std `fillRange(xs, start, end, value)`: every element gets a copy of its own. */
  "arr.fillRange": mutate(4),
  /** `xs.fill(value, start?, end?)` with the arguments of `fillRange`: the elements are the one value, which an object in them shares. */
  "arr.fillRangeShared": mutate(4),
  "arr.copyRange": mutate(5, 6),
  "arr.fillRect": mutate(6),
  "arr.copyRect": mutate(8, 9),

  // --- structure -------------------------------------------------------------------
  /** std `copy(value)`: a value that shares nothing with its argument. */
  "val.copy": pure(1),
  /** std `equals(a, b)`: structural equality. */
  "val.equals": pure(2),
  /** The declared capacity of a `Cap` value. */
  "val.capacity": pure(1),
  /** std `embedBytes(path)`: the file's bytes as static data; the argument is a string literal. */
  "val.embedBytes": pure(1),

  // --- host ------------------------------------------------------------------------
  /** `console.log(...)`: a host log command. */
  "host.log": { arity: [0, 255], mutates: [], callbacks: [], effect: "host", resultAliases: FRESH },
  /** `Math.random()`: a float in [0, 1) from the host's random source. */
  "host.random": hostRead(0),
  /** `Date.now()` and `performance.now()`: the model clock in milliseconds. */
  "host.now": hostRead(0),
} as const satisfies Record<string, IntrinsicInfo>;

export type IntrinsicId = keyof typeof INTRINSICS;

export function intrinsicInfo(id: IntrinsicId): IntrinsicInfo {
  return INTRINSICS[id];
}

export function isIntrinsicId(name: string): name is IntrinsicId {
  return Object.hasOwn(INTRINSICS, name);
}
