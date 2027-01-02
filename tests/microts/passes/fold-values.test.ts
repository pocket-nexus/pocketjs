// The pass that folds constants and the interpreter are two implementations of the operators
// and conversions. Each operator runs on each scalar type over the values at the edges of the
// type through both, and the results are the same. An operation that is not folded is one of
// the kinds `leftOut` names, so a fold that stops working shows too.

import { describe, expect, test } from "bun:test";
import { rv } from "../../../microts/compiler/mir/construct.ts";
import { applyBinary, applyUnary, convertNumber } from "../../../microts/compiler/mir/interp-num.ts";
import type { Value } from "../../../microts/compiler/mir/interp-value.ts";
import type { MirBinaryOp, MirConst, MirUnaryOp, Operand } from "../../../microts/compiler/mir/nodes.ts";
import { foldRvalue } from "../../../microts/compiler/passes/simplify-fold.ts";
import type { TyId } from "../../../microts/compiler/support/ids.ts";
import { TypeInterner } from "../../../microts/compiler/types/interner.ts";

const types = new TypeInterner();
const BITS = [8, 16, 32, 64] as const;
const INTS: readonly { readonly ty: TyId; readonly bits: number; readonly signed: boolean }[] = BITS.flatMap((bits) => [true, false].map((signed) => ({ ty: types.int(bits, signed), bits, signed })));
const USIZE_VALUES = [0n, 1n, 2n, 31n, 32n, 33n, 63n, 64n, 2n ** 31n - 1n, 2n ** 31n, 2n ** 32n - 1n];
const FLOATS = [0, -0, 1, -1, 0.5, -0.5, 1.5, 0.1, 3, 2 ** 24, 2 ** 24 + 1, 2 ** 31 - 1, 2 ** 31, -(2 ** 31), -(2 ** 31) - 1, 2 ** 32 - 1, 2 ** 32, 2 ** 53, 2 ** 63, -(2 ** 63), 2 ** 64, 127.9, -128.9, 255.9, 256, 3.4028234663852886e38, 1e39, -1e39, 1e-46, 5e-324, Number.MAX_VALUE, Infinity, -Infinity, NaN];

const BINARY: readonly MirBinaryOp[] = ["add", "sub", "mul", "div", "rem", "bitAnd", "bitOr", "bitXor", "shl", "shr", "ushr", "eq", "ne", "lt", "le", "gt", "ge"];
const ON_INTEGERS = new Set<MirBinaryOp>(["bitAnd", "bitOr", "bitXor", "shl", "shr", "ushr"]);
const ON_FLOATS = new Set<MirBinaryOp>(["div", "rem"]);

interface Scalar {
  readonly name: string;
  readonly ty: TyId;
  readonly values: readonly MirConst[];
}

function edges(bits: number, signed: boolean): readonly bigint[] {
  const [least, greatest] = signed ? [-(2n ** BigInt(bits - 1)), 2n ** BigInt(bits - 1) - 1n] : [0n, 2n ** BigInt(bits) - 1n];
  const near = [least, least + 1n, least / 2n, greatest / 2n, greatest - 1n, greatest, 0n, 1n, 2n, 3n, 7n, BigInt(bits - 1), BigInt(bits), BigInt(bits + 1), -1n, -2n, -BigInt(bits), 2n ** 24n + 1n, 2n ** 53n + 1n, 2n ** 60n + 2n ** 36n + 1n];
  return [...new Set(near)].filter((value) => value >= least && value <= greatest);
}

const int = (value: bigint): MirConst => ({ kind: "int", value });
const SCALARS: readonly Scalar[] = [
  ...INTS.map(({ ty, bits, signed }) => ({ name: `${signed ? "i" : "u"}${bits}`, ty, values: edges(bits, signed).map(int) })),
  { name: "usize", ty: types.usize, values: USIZE_VALUES.map(int) },
  { name: "f32", ty: types.float(32), values: FLOATS.map((value): MirConst => ({ kind: "float", value: Math.fround(value) })) },
  { name: "f64", ty: types.float(64), values: FLOATS.map((value): MirConst => ({ kind: "float", value })) },
  { name: "bool", ty: types.bool, values: [false, true].map((value): MirConst => ({ kind: "bool", value })) },
];

const constant = (value: MirConst, ty: TyId): Operand => ({ kind: "const", value, ty });

/** As the interpreter holds it: an integer of 64 bits is a bigint, every other number a double. */
function held(value: MirConst, ty: TyId): number | bigint | boolean {
  const { kind, ...of } = types.get(ty);
  switch (value.kind) {
    case "int":
      return kind === "int" && "bits" in of && of.bits === 64 ? value.value : Number(value.value);
    case "float":
    case "bool":
      return value.value;
    default:
      throw new Error(`no scalar: ${value.kind}`);
  }
}

const isFloat = (ty: TyId) => types.get(ty).kind === "float";

/** What both give; an entry for each pair of values that are no more the same. */
function differences(name: string, folded: ReturnType<typeof foldRvalue>, run: () => Value, leftOut: boolean): readonly string[] {
  if (folded === null) return leftOut ? [] : [`${name} is not folded`];
  const expected = run();
  const value = held(folded.value, folded.ty);
  return Object.is(value, expected) ? [] : [`${name}: folded ${String(value)}, interpreted ${String(expected)}`];
}

const text = (value: MirConst) => ("value" in value ? String(value.value) : value.kind);

describe.each(SCALARS.map((scalar) => [scalar.name, scalar] as const))("%s", (_, { ty, values }) => {
  test("binary operators", () => {
    const found: string[] = [];
    for (const op of BINARY) {
      const isComparison = ["eq", "ne", "lt", "le", "gt", "ge"].includes(op);
      if (!isComparison && (ty === types.bool || (isFloat(ty) ? ON_INTEGERS.has(op) : ON_FLOATS.has(op)))) continue;
      for (const a of values) {
        for (const b of values) {
          // The width of `usize` is that of the target.
          const leftOut = ty === types.usize && !isComparison;
          const folded = foldRvalue(types, rv.binary(op, constant(a, ty), constant(b, ty)));
          found.push(...differences(`${text(a)} ${op} ${text(b)}`, folded, () => applyBinary(op, held(a, ty), held(b, ty), types.get(ty)), leftOut));
        }
      }
    }
    expect(found).toEqual([]);
  });

  test("unary operators", () => {
    const ops: readonly MirUnaryOp[] = ty === types.bool ? ["not"] : isFloat(ty) ? ["neg"] : ["neg", "bitNot"];
    const found = ops.flatMap((op) => values.flatMap((a) => differences(`${op} ${text(a)}`, foldRvalue(types, rv.unary(op, constant(a, ty))), () => applyUnary(op, held(a, ty), types.get(ty)), ty === types.usize)));
    expect(found).toEqual([]);
  });

  test.skipIf(ty === types.bool)("conversions", () => {
    const found = SCALARS.filter((to) => to.ty !== types.bool).flatMap((to) =>
      values.flatMap((a) => {
        // To single precision through a double that is rounded already would round twice.
        const exceeds = a.kind === "int" && (a.value < 0n ? -a.value : a.value) > BigInt(Number.MAX_SAFE_INTEGER);
        const leftOut = to.ty === types.usize || (exceeds && to.ty === types.float(32));
        const run = () => convertNumber(held(a, ty) as number | bigint, types.get(ty), types.get(to.ty));
        return differences(`${text(a)} as ${to.name}`, foldRvalue(types, rv.cast(constant(a, ty), to.ty)), run, leftOut);
      }),
    );
    expect(found).toEqual([]);
  });
});
