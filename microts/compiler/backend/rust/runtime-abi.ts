// The Rust path and the calling convention of everything the emitter uses from the
// runtime crate (engine/microts-next). No other file of the emitter names a runtime item.
//
// The table is total over RtOp: an operation added to mir/rtops.ts is a type error here
// until it has a form or is listed for the wave that gives it one.

import { bug, unreachable } from "../../support/assert.ts";
import type { TyId } from "../../support/ids.ts";
import type { Operand, TrapReason } from "../../mir/nodes.ts";
import { operandType } from "../../mir/place.ts";
import type { RtOp } from "../../mir/rtops.ts";
import type { TypeInterner } from "../../types/interner.ts";
import { expectKind, isInteger, type Ty } from "../../types/ty.ts";
import type { Expr } from "./ast.ts";
import { call, cast, closure, lit, method, neg, pat, path, ref, tuple, turbofish, ty as rust } from "./build.ts";
import type { NumberForm } from "./emit-const.ts";
import type { RuntimeTrait } from "./emit-traits.ts";

/** Items of the runtime crate that are not operations. */
export const RUNTIME = {
  crate: "microts",
  host: "microts::Host",
  capString: "microts::heapless::String",
  capVec: "microts::heapless::Vec",
  position: "microts::seq::position",
  sortBy: "microts::seq::sort_by",
  take: "microts::val::take",
  equals: "microts::val::equals",
  jsEq: "microts::val::JsEq",
  jsDefault: "microts::val::JsDefault",
  jsEnum: "microts::val::JsEnum",
  jsEnumMacro: "microts::js_enum",
  jsDisplay: "microts::text::JsDisplay",
  canon: "microts::canon::Canon",
  /** The module of the writers for types that admit `null`. */
  canonItems: "microts::canon",
  objectWriter: "microts::canon::ObjectWriter",
} as const;

/** One use of an operation, as the table entries see it. */
export interface RtSite {
  readonly types: TypeInterner;
  readonly args: readonly Operand[];
  /** The declared result type. */
  readonly ty: TyId;
  /** Operand `index`, passed the way RT_OPS says: a value, a shared or an exclusive reference. */
  arg(index: number): Expr;
  /** Operand `index` as a value, a constant in the given form. */
  value(index: number, form: NumberForm): Expr;
  /** The place of operand `index`, for a method call. */
  receiver(index: number): Expr;
  /** The place of operand `index`, for a method that writes it. */
  receiverMut(index: number): Expr;
  /** Operand `index`, of an option type, as an option of a reference. */
  lentOption(index: number): Expr;
  /** Two operands name one place. */
  samePlace(a: number, b: number): boolean;
  /** The reference of the host. */
  host(): Expr;
  /** An option of this type holds its value behind a box. */
  boxedOption(ty: TyId): boolean;
  need(trait: RuntimeTrait, ty: TyId): void;
  /** The output uses `Box`. */
  box(): void;
  /** The output uses `String`. */
  string(): void;
}

/** The waves that add operations the core language does not have. */
export type LaterWave =
  /** Notification and tracking of cells: the reactive runtime. */
  | "reactive"
  /** Unit instances that are not singletons. */
  | "units";

export type RtEmission =
  | { readonly kind: "emit"; readonly emit: (site: RtSite) => Expr }
  | { readonly kind: "later"; readonly wave: LaterWave };

const emit = (form: (site: RtSite) => Expr): RtEmission => ({ kind: "emit", emit: form });
const later = (wave: LaterWave): RtEmission => ({ kind: "later", wave });

/** The traits an operation uses of the elements of its first operand. */
interface CallShape {
  /** Operands that are positions, counts, lengths or codes: the function takes an `i32`. */
  readonly ints?: readonly number[];
  /** Traits the function asks of the elements of operand 0. */
  readonly elems?: readonly RuntimeTrait[];
  /** What the function returns where that is not the declared type of the operation. */
  readonly returns?: "i32" | "f64";
}

/** A call of a runtime function with the operands in their order. */
function fn(target: string, { ints = [], elems = [], returns }: CallShape = {}): RtEmission {
  return emit((site) => {
    needElems(site, elems);
    const result = call(`${RUNTIME.crate}::${target}`, ...site.args.map((_, i) => (ints.includes(i) ? int32(site, i) : site.arg(i))));
    return returns === undefined ? result : number(result, returns, site.types.get(site.ty));
  });
}

/** An operation that returns an element as an option. */
function elemOption(target: string, ints: readonly number[] = []): RtEmission {
  return emit((site) => {
    const result = call(`${RUNTIME.crate}::${target}`, ...site.args.map((_, i) => (ints.includes(i) ? int32(site, i) : site.arg(i))));
    if (!site.boxedOption(site.ty)) return result;
    site.box();
    return method(result, "map", path("Box::new"));
  });
}

/** An operation that is a method of `Vec`. A buffer with a capacity has rules of its own, which `other` follows. */
function vecMethod(name: string, other: RtEmission): RtEmission {
  return emit((site) => {
    const [target, ...rest] = site.args;
    const isVec = target !== undefined && site.types.get(operandType(target)).kind === "array" && !site.boxedOption(site.ty);
    if (!isVec) return other.kind === "emit" ? other.emit(site) : bug(`"${name}" has no other form`, { pass: "emit-rust" });
    return method(site.receiverMut(0), name, ...rest.map((_, i) => site.arg(i + 1)));
  });
}

/** A float as an integer: `as` truncates and saturates at the declared type, after the rounding. */
function toInt(i32Target: string, rounding: string | null): RtEmission {
  return emit((site) => {
    const target = site.types.get(site.ty);
    if (target.kind === "int" && target.bits === 32 && target.signed) return call(`${RUNTIME.crate}::${i32Target}`, site.arg(0));
    const rounded = rounding === null ? site.value(0, "receiver") : call(`${RUNTIME.crate}::${rounding}`, site.arg(0));
    return castTo(rounded, target);
  });
}

const copyElems: readonly RuntimeTrait[] = ["clone", "eq"];

export const RUNTIME_ABI: { readonly [Op in RtOp]: RtEmission } = {
  "num.truncToInt": toInt("num::trunc_to_int", null),
  "num.floorToInt": toInt("num::floor_to_int", "math::floor"),
  "num.ceilToInt": toInt("num::ceil_to_int", "math::ceil"),
  "num.roundToInt": toInt("num::round_to_int", "math::round"),
  "num.idiv": fn("num::idiv"),
  "num.imod": fn("num::imod"),
  "num.min": fn("num::min"),
  "num.max": fn("num::max"),
  "num.abs": fn("num::abs"),
  "num.clamp": fn("num::clamp"),
  "num.sign": fn("num::sign"),
  "num.isNaN": fn("num::is_nan"),
  "num.isFinite": fn("num::is_finite"),
  "num.isInteger": fn("num::is_integer"),
  "num.parseInt": fn("num::parse_int", { ints: [1], returns: "f64" }),
  "num.parseFloat": fn("num::parse_float", { returns: "f64" }),
  "num.fromString": fn("num::from_string", { returns: "f64" }),
  "math.floor": fn("math::floor"),
  "math.ceil": fn("math::ceil"),
  "math.round": fn("math::round"),
  "math.trunc": fn("math::trunc"),
  "math.sqrt": fn("math::sqrt"),
  "math.cbrt": fn("math::cbrt"),
  "math.sin": fn("math::sin"),
  "math.cos": fn("math::cos"),
  "math.tan": fn("math::tan"),
  "math.asin": fn("math::asin"),
  "math.acos": fn("math::acos"),
  "math.atan": fn("math::atan"),
  "math.atan2": fn("math::atan2"),
  "math.exp": fn("math::exp"),
  "math.log": fn("math::log"),
  "math.log2": fn("math::log2"),
  "math.log10": fn("math::log10"),
  "math.pow": fn("math::pow"),
  "math.hypot": fn("math::hypot"),

  "text.format": emit((site) => formatted(site, textParts(site, 0), "owned")),
  "text.append": emit((site) => {
    const parts = textParts(site, 1);
    return call("microts::text::append", site.arg(0), parts.length === 0 ? tuple(lit.str("")) : partsTuple(parts));
  }),
  "text.toFixed": fn("text::to_fixed", { ints: [1] }),
  "text.fromIntRadix": fn("text::from_int_radix", { ints: [1] }),
  "text.eq": fn("text::eq"),
  // `Ordering` has the discriminants -1, 0 and 1.
  "text.compare": emit((site) => cast(call("microts::text::compare", site.arg(0), site.arg(1)), scalarType(site.types.get(site.ty)))),
  "text.codePointCount": fn("text::code_point_count", { returns: "i32" }),
  "text.length": fn("text::length", { returns: "i32" }),
  "text.at": fn("text::at", { ints: [1] }),
  "text.charAt": fn("text::char_at", { ints: [1] }),
  "text.charCodeAt": fn("text::char_code_at", { ints: [1], returns: "i32" }),
  "text.codePointAt": emit((site) => {
    const { inner } = expectKind(site.types.get(site.ty), "option");
    const code = call("microts::text::code_point_at", site.arg(0), int32(site, 1));
    return isI32(site.types.get(inner)) ? code : method(code, "map", castClosure(site.types.get(inner)));
  }),
  "text.slice": fn("text::slice", { ints: [1, 2] }),
  "text.substring": fn("text::substring", { ints: [1, 2] }),
  "text.indexOf": fn("text::index_of", { ints: [2], returns: "i32" }),
  "text.lastIndexOf": fn("text::last_index_of", { ints: [2], returns: "i32" }),
  "text.includes": fn("text::includes", { ints: [2] }),
  "text.startsWith": fn("text::starts_with", { ints: [2] }),
  "text.endsWith": fn("text::ends_with", { ints: [2] }),
  "text.toUpperCase": fn("text::to_upper_case"),
  "text.toLowerCase": fn("text::to_lower_case"),
  "text.trim": fn("text::trim"),
  "text.trimStart": fn("text::trim_start"),
  "text.trimEnd": fn("text::trim_end"),
  "text.padStart": fn("text::pad_start", { ints: [1] }),
  "text.padEnd": fn("text::pad_end", { ints: [1] }),
  "text.repeat": fn("text::repeat", { ints: [1] }),
  "text.split": fn("text::split"),
  "text.replace": fn("text::replace"),
  "text.replaceAll": fn("text::replace_all"),
  "text.codePoints": emit((site) => {
    const elem = site.types.get(expectKind(site.types.get(site.ty), "array").elem);
    const points = call("microts::text::code_points", site.arg(0));
    if (isI32(elem)) return points;
    const mapped = method(method(points, "into_iter"), "map", castClosure(elem));
    return turbofish(method(mapped, "collect"), rust.path("microts::Vec", rust.infer));
  }),
  "text.chars": fn("text::chars"),
  "text.fromCodePoint": fn("text::from_code_point", { ints: [0] }),
  "text.fromCharCode": fn("text::from_char_code", { ints: [0] }),
  "text.toCap": fn("text::cap_from"),
  "text.enumName": emit((site) => {
    const [operand] = site.args;
    if (operand !== undefined) site.need("enum", operandType(operand));
    site.string();
    return call("String::from", call("microts::text::enum_name", site.arg(0)));
  }),

  "seq.length": emit((site) => {
    const target = site.types.get(site.ty);
    if (target.kind === "usize") return method(site.receiver(0), "len");
    return castTo(method(site.receiver(0), "len"), target);
  }),
  "seq.withCapacity": fn("seq::with_capacity", { ints: [0] }),
  "seq.filled": emit((site) => {
    site.need("clone", expectKind(site.types.get(site.ty), "array").elem);
    return call("microts::seq::filled", int32(site, 0), site.arg(1));
  }),
  "seq.includes": fn("seq::includes", { elems: ["eq"] }),
  "seq.indexOf": fn("seq::index_of", { elems: ["eq"], returns: "i32" }),
  "seq.lastIndexOf": fn("seq::last_index_of", { elems: ["eq"], returns: "i32" }),
  "seq.slice": fn("seq::slice", { ints: [1, 2], elems: ["clone"] }),
  "seq.concat": fn("seq::concat", { elems: ["clone"] }),
  "seq.join": fn("seq::join", { elems: ["display"] }),
  "seq.flat": emit((site) => {
    site.need("clone", expectKind(site.types.get(site.ty), "array").elem);
    return call("microts::seq::flat", site.arg(0));
  }),
  "seq.push": vecMethod("push", fn("seq::push")),
  "seq.pop": vecMethod("pop", elemOption("seq::pop")),
  "seq.shift": elemOption("seq::shift"),
  "seq.unshift": fn("seq::unshift"),
  "seq.insert": fn("seq::insert", { ints: [1] }),
  "seq.removeAt": elemOption("seq::remove_at", [1]),
  "seq.removeRange": fn("seq::remove_range", { ints: [1, 2] }),
  "seq.splice": fn("seq::splice", { ints: [1, 2] }),
  "seq.clear": vecMethod("clear", fn("seq::clear")),
  "seq.truncate": fn("seq::truncate", { ints: [1] }),
  "seq.reverse": vecMethod("reverse", fn("seq::reverse")),
  "seq.swap": fn("seq::swap", { ints: [1, 2] }),
  "seq.fillRange": fn("seq::fill_range", { ints: [1, 2], elems: ["clone"] }),
  "seq.copyRange": emit((site) => copyWindow(site, "seq::copy_range", { source: 2, skip: 5 })),
  "seq.fillRect": fn("seq::fill_rect", { ints: [1, 2, 3, 4], elems: ["clone"] }),
  "seq.copyRect": emit((site) => copyWindow(site, "seq::copy_rect", { source: 3, skip: 8 })),
  "seq.copyRangeWithin": emit((site) => copyInside(site, "seq::copy_range_within", 4)),
  "seq.copyRectWithin": emit((site) => copyInside(site, "seq::copy_rect_within", 7)),
  "seq.toCap": fn("seq::cap_from"),
  "seq.fromCap": fn("seq::from_cap"),
  "seq.capacity": fn("seq::capacity", { returns: "i32" }),

  "val.equals": emit((site) => {
    const [operand] = site.args;
    if (operand !== undefined) site.need("eq", operandType(operand));
    return call(RUNTIME.equals, site.arg(0), site.arg(1));
  }),
  "val.default": emit((site) => {
    site.need("default", site.ty);
    return call("microts::val::default");
  }),

  "cell.notify": later("reactive"),
  "cell.track": later("reactive"),
  "unit.erase": later("units"),
  "unit.cast": later("units"),

  // The operands follow each other, as in text.format.
  "host.log": emit((site) => method(site.host(), "log", formatted(site, textParts(site, 0), "lent"))),
  "host.random": emit((site) => number(method(site.host(), "random"), "f64", site.types.get(site.ty))),
  "host.now": emit((site) => number(method(site.host(), "now"), "f64", site.types.get(site.ty))),
};

// ---------------------------------------------------------------- traps

/** Stops the program. `message` is a string slice, or null for the text of the reason: a `throw` alone has one. */
export function trapCall(reason: TrapReason, message: Expr | null): Expr {
  return message === null ? call("microts::trap::stop", path(`microts::trap::Reason::${reasonName(reason)}`)) : call("microts::trap::throw", message);
}

function reasonName(reason: TrapReason): string {
  switch (reason) {
    case "unreachable":
      return "Unreachable";
    case "assert-present":
      return "AssertPresent";
    case "assert-variant":
      return "AssertVariant";
    case "narrowing-mismatch":
      return "NarrowingMismatch";
    case "index-out-of-range":
      return "IndexOutOfRange";
    case "recursion-limit":
      return "RecursionLimit";
    case "throw":
      return "Throw";
    default:
      return unreachable(reason, "trap reason");
  }
}

// ---------------------------------------------------------------- numbers

export function scalarType(ty: Ty) {
  if (ty.kind === "usize") return rust.usize;
  if (ty.kind === "int") return rust[`${ty.signed ? "i" : "u"}${ty.bits}`];
  return expectKind(ty, "float").bits === 32 ? rust.f32 : rust.f64;
}

/**
 * `as` between integers keeps the low bits, and from a float truncates and saturates. A
 * `usize` counts as a 32-bit integer, whatever the target's is: the program behaves the
 * same on every target.
 */
export function castTo(value: Expr, to: Ty): Expr {
  return to.kind === "usize" ? cast(cast(value, rust.u32), rust.usize) : cast(value, scalarType(to));
}

function isI32(ty: Ty): boolean {
  return ty.kind === "int" && ty.bits === 32 && ty.signed;
}

/** A number the runtime returns, in the declared type. */
function number(value: Expr, from: "i32" | "f64", to: Ty): Expr {
  const same = from === "i32" ? isI32(to) : to.kind === "float" && to.bits === 64;
  return same ? value : castTo(value, to);
}

const castClosure = (to: Ty): Expr => closure([pat.bind("code")], castTo(path("code"), to));

/** An operand of any integer type as `i32`. What does not fit becomes the nearest `i32`. */
function int32(site: RtSite, index: number): Expr {
  const operand = site.args[index];
  const ty = operand === undefined ? undefined : site.types.get(operandType(operand));
  if (operand === undefined || ty === undefined || !isInteger(ty)) return site.arg(index);
  if (operand.kind === "const" && operand.value.kind === "int") {
    const { value } = operand.value;
    const limit = 2n ** 31n;
    const near = value < -limit ? -limit : value >= limit ? limit - 1n : value;
    return near < 0n ? neg(lit.int(-near)) : lit.int(near);
  }
  if (isI32(ty)) return site.arg(index);
  const narrow = ty.kind === "int" && ty.bits < 32;
  return call(narrow ? "i32::from" : "microts::num::to_i32", site.arg(index));
}

// ---------------------------------------------------------------- text

/** A piece of a text: known at compile time, or the reference to a value that is formatted. */
type TextPart = { readonly kind: "text"; readonly text: string } | { readonly kind: "value"; readonly expr: Expr; readonly isStr: boolean };

/** FormatParts is implemented for tuples up to this length. */
const MAX_PARTS = 12;

/** The operands from `from` on. Adjacent constants are one part. */
function textParts(site: RtSite, from: number): readonly TextPart[] {
  const parts: TextPart[] = [];
  const text = (added: string) => {
    const last = parts.at(-1);
    if (last?.kind === "text") parts[parts.length - 1] = { kind: "text", text: last.text + added };
    else if (added !== "") parts.push({ kind: "text", text: added });
  };
  for (const [offset, operand] of site.args.slice(from).entries()) {
    const known = constantText(operand, site.types);
    if (known !== null) {
      text(known);
      continue;
    }
    const ty = operandType(operand);
    site.need("display", ty);
    parts.push({ kind: "value", expr: site.arg(from + offset), isStr: site.types.get(ty).kind === "str" });
  }
  return parts;
}

/** The text of a constant whose formatting is that of this compiler's own engine. */
function constantText(operand: Operand, types: TypeInterner): string | null {
  if (operand.kind !== "const") return null;
  const { value } = operand;
  // Two halves of a pair do not become one character when two texts are joined.
  if (value.kind === "str") return value.value.toWellFormed();
  if (value.kind === "int" || value.kind === "bool") return String(value.value);
  if (value.kind !== "float") return null;
  // The shortest text of an `f32` is not that of the `f64` with its value.
  return expectKind(types.get(operand.ty), "float").bits === 64 ? String(value.value) : null;
}

/** The whole text, as a new string or as a reference to one. */
function formatted(site: RtSite, parts: readonly TextPart[], as: "owned" | "lent"): Expr {
  const [only] = parts;
  const single = only === undefined ? lit.str("") : parts.length > 1 ? null : only.kind === "text" ? lit.str(only.text) : only.isStr ? only.expr : null;
  if (single !== null && as === "lent") return single;
  if (single !== null) {
    site.string();
    return only === undefined ? call("String::new") : call("String::from", single);
  }
  const text = call("microts::text::format", partsTuple(parts));
  return as === "owned" ? text : ref(text);
}

function partsTuple(parts: readonly TextPart[]): Expr {
  return nested(parts.map((part) => (part.kind === "text" ? lit.str(part.text) : part.expr)));
}

/** A tuple no longer than the runtime accepts: longer lists are split into groups. */
function nested(parts: readonly Expr[]): Expr {
  if (parts.length <= MAX_PARTS) return tuple(...parts);
  const groups: Expr[] = [];
  for (let at = 0; at < parts.length; at += MAX_PARTS) groups.push(ref(call("microts::text::Group", tuple(...parts.slice(at, at + MAX_PARTS)))));
  return nested(groups);
}

// ---------------------------------------------------------------- windows of arrays

/**
 * A copy between two arrays, or within one: the source operand names the target then, and
 * the function that takes the array once is called.
 */
function copyWindow(site: RtSite, target: string, at: { readonly source: number; readonly skip: number }): Expr {
  needElems(site, copyElems);
  const within = site.samePlace(0, at.source);
  const args = site.args.flatMap((_, i) => {
    if (i === at.source) return within ? [] : [site.arg(i)];
    return i === 0 ? [site.arg(0)] : [i === at.skip ? site.lentOption(i) : int32(site, i)];
  });
  return call(`${RUNTIME.crate}::${target}${within ? "_within" : ""}`, ...args);
}

/** A copy within the array of operand 0. */
function copyInside(site: RtSite, target: string, skip: number): Expr {
  needElems(site, copyElems);
  const args = site.args.map((_, i) => (i === 0 ? site.arg(0) : i === skip ? site.lentOption(i) : int32(site, i)));
  return call(`${RUNTIME.crate}::${target}`, ...args);
}

function needElems(site: RtSite, traits: readonly RuntimeTrait[]): void {
  const [operand] = site.args;
  const elem = operand === undefined ? undefined : site.types.elementType(operandType(operand));
  if (elem !== undefined) for (const trait of traits) site.need(trait, elem);
}
