// `String.fromCharCode` and `String.fromCodePoint`: the texts of the codes, one after the other.
import type { HirExpr } from "../../hir/nodes.ts";
import type { TyId } from "../../support/ids.ts";
import { intrinsic, isError } from "./exprs-kit.ts";
import { templateOf } from "./exprs-operators.ts";
import type { LibraryCall } from "./intrinsics-kit.ts";
import { isSettled } from "./reread.ts";

const LAST_CODE_POINT = 0x10ffffn;
const HIGH_HALF = 0xd800n;
const LOW_HALF = 0xdc00n;
const AFTER_HALVES = 0xe000n;

export function fromCodePoint(call: LibraryCall): HirExpr {
  const { cx } = call;
  const { hir } = cx;
  return cx.sequence(call.span, () => {
    const codes = allOf(call, (code) => !isCodePoint(call, code));
    for (const code of codes) {
      if (isError(cx, code) || isCodePoint(call, code)) continue;
      const bound = (value: bigint): HirExpr => hir.int(value, code.ty, code.span);
      const isBelow = canBeNegative(call, code.ty) ? hir.binary("lt", again(call, code), bound(0n), code.span) : null;
      const isAbove = bitsOf(call, code.ty) > 16 ? hir.binary("gt", again(call, code), bound(LAST_CODE_POINT), code.span) : null;
      const cond = isBelow !== null && isAbove !== null ? hir.expr("logical", { op: "or", left: isBelow, right: isAbove }, cx.types.bool, code.span) : (isBelow ?? isAbove);
      if (cond === null) continue;
      // The function of JavaScript throws, and the runtime operation gives a replacement character.
      const stop = cx.block(call.span, () => cx.emit(hir.throw(hir.str("the argument of `String.fromCodePoint` is no code point", call.span), call.span)));
      cx.emit({ kind: "if", cond, then: stop, else: null, span: call.span });
    }
    return joined(call, codes.map((code) => text(call, "str.fromCodePoint", code)));
  });
}

/**
 * The units of one call are one text, so the two halves of a surrogate pair that are next to
 * each other make one character. The operation for a single unit has no character for a half.
 */
export function fromCharCode(call: LibraryCall): HirExpr {
  const { cx } = call;
  return cx.sequence(call.span, () => {
    const given = allOf(call, (_, i, all) => startsPair(call, all, i) || startsPair(call, all, i - 1));
    const units = given.map((unit, i) => (startsPair(call, given, i) || startsPair(call, given, i - 1) ? unitOf(call, unit) : unit));
    return joined(call, units.map((unit, i) => characterAt(call, units, unit, i)));
  });
}

function characterAt(call: LibraryCall, units: readonly HirExpr[], unit: HirExpr, i: number): HirExpr {
  const { cx } = call;
  const { hir, types } = cx;
  const { span } = unit;
  const before = units[i - 1];
  const after = units[i + 1];
  const both = (high: HirExpr, low: HirExpr): HirExpr =>
    hir.expr("logical", { op: "and", left: isBetween(call, high, HIGH_HALF, LOW_HALF), right: isBetween(call, low, LOW_HALF, AFTER_HALVES) }, types.bool, span);
  let value = text(call, "str.fromCharCode", again(call, unit));
  if (before !== undefined && startsPair(call, units, i - 1)) value = hir.expr("cond", { cond: both(before, unit), then: hir.str("", span), else: value }, types.str, span);
  if (after === undefined || !startsPair(call, units, i)) return value;
  const int = (constant: bigint): HirExpr => hir.int(constant, types.i32, span);
  // (high - 0xd800) * 0x400 + (low - 0xdc00) + 0x10000
  const pair = hir.binary("add", hir.binary("mul", again(call, unit), int(0x400n), span), again(call, after), span);
  const code = hir.binary("sub", pair, int(HIGH_HALF * 0x400n + LOW_HALF - 0x10000n), span);
  return hir.expr("cond", { cond: both(unit, after), then: text(call, "str.fromCodePoint", code), else: value }, types.str, span);
}

/** Whether the units `i` and `i + 1` can be the halves of a pair. */
function startsPair(call: LibraryCall, units: readonly HirExpr[], i: number): boolean {
  const high = units[i];
  const low = units[i + 1];
  return high !== undefined && low !== undefined && canBeIn(call, high, HIGH_HALF, LOW_HALF) && canBeIn(call, low, LOW_HALF, AFTER_HALVES);
}

function canBeIn(call: LibraryCall, unit: HirExpr, from: bigint, to: bigint): boolean {
  if (isError(call.cx, unit)) return false;
  const value = literalOf(unit);
  return value === null ? bitsOf(call, unit.ty) > 8 : (value & 0xffffn) >= from && (value & 0xffffn) < to;
}

function isBetween(call: LibraryCall, unit: HirExpr, from: bigint, to: bigint): HirExpr {
  const { hir, types } = call.cx;
  const int = (constant: bigint): HirExpr => hir.int(constant, types.i32, unit.span);
  return hir.expr("logical", { op: "and", left: hir.binary("ge", again(call, unit), int(from), unit.span), right: hir.binary("lt", again(call, unit), int(to), unit.span) }, types.bool, unit.span);
}

/** The low 16 bits of a code as `i32`. */
function unitOf(call: LibraryCall, code: HirExpr): HirExpr {
  const { cx } = call;
  const { hir, types } = cx;
  const constant = literalOf(code);
  if (constant !== null) return hir.int(constant & 0xffffn, types.i32, code.span);
  const number = code.ty === types.i32 ? code : intrinsic(cx, "num.cast", [code], types.i32, code.span);
  return hir.localRef(cx.temp(hir.binary("bitAnd", number, hir.int(0xffffn, types.i32, code.span), code.span), "unit"), code.span);
}

/** The arguments, each evaluated once. `isRepeated` has the ones that are read more than once. */
function allOf(call: LibraryCall, isRepeated: (code: HirExpr, i: number, all: readonly HirExpr[]) => boolean): readonly HirExpr[] {
  const { cx } = call;
  const codes = call.args.map((_, i) => call.integer(i));
  const last = codes.findLastIndex((code, i) => !isError(cx, code) && isRepeated(code, i, codes));
  // A value that is read after the temporaries is a temporary too: the arguments run in order.
  return codes.map((code) => (last < 0 || code.kind === "literal" || (code.kind === "local" && isSettled(cx, code)) || isError(cx, code) ? code : cx.hir.localRef(cx.temp(code, "code"), code.span)));
}

/** A literal or a temporary of `allOf` once more. */
function again({ cx }: LibraryCall, code: HirExpr): HirExpr {
  return code.kind === "local" ? cx.hir.localRef(code.local, code.span) : code.kind === "literal" ? cx.hir.literal(code.value, code.ty, code.span) : code;
}

function text({ cx }: LibraryCall, op: "str.fromCharCode" | "str.fromCodePoint", code: HirExpr): HirExpr {
  return isError(cx, code) ? code : intrinsic(cx, op, [code], cx.types.str, code.span);
}

function joined(call: LibraryCall, parts: readonly HirExpr[]): HirExpr {
  return templateOf(call.cx, parts.map((value) => ({ kind: "expr", value })), call.node);
}

function literalOf(code: HirExpr): bigint | null {
  return code.kind === "literal" && code.value.kind === "int" ? code.value.value : null;
}

/** Whether the value is a code point in every run. */
function isCodePoint(call: LibraryCall, code: HirExpr): boolean {
  const value = literalOf(code);
  return value === null ? !canBeNegative(call, code.ty) && bitsOf(call, code.ty) <= 16 : value >= 0n && value <= LAST_CODE_POINT;
}

function canBeNegative({ cx }: LibraryCall, ty: TyId): boolean {
  const type = cx.types.get(ty);
  return type.kind === "int" && type.signed;
}

function bitsOf({ cx }: LibraryCall, ty: TyId): number {
  const type = cx.types.get(ty);
  return type.kind === "int" ? type.bits : 32;
}
