// Scalar operators at every width, against exact arithmetic on bigints.

import { describe, expect, test } from "bun:test";
import { rv } from "../../../microts/compiler/mir/builder.ts";
import type { MirBinaryOp, MirUnaryOp } from "../../../microts/compiler/mir/nodes.ts";
import type { TyId } from "../../../microts/compiler/support/ids.ts";
import type { Value } from "../../../microts/compiler/mir/interp-value.ts";
import { literals } from "../types/helpers.ts";
import { fnNamed, Kit } from "../mir/verify-kit.ts";
import { type Run, runValid } from "./run.ts";

interface Width {
  readonly name: string;
  readonly ty: (k: Kit) => TyId;
  readonly bits: number;
  readonly signed: boolean;
}

const WIDTHS: readonly Width[] = [
  { name: "i8", ty: (k) => k.t.i8, bits: 8, signed: true },
  { name: "i16", ty: (k) => k.t.i16, bits: 16, signed: true },
  { name: "i32", ty: (k) => k.t.i32, bits: 32, signed: true },
  { name: "i64", ty: (k) => k.t.i64, bits: 64, signed: true },
  { name: "u8", ty: (k) => k.t.u8, bits: 8, signed: false },
  { name: "u16", ty: (k) => k.t.u16, bits: 16, signed: false },
  { name: "u32", ty: (k) => k.t.u32, bits: 32, signed: false },
  { name: "u64", ty: (k) => k.t.u64, bits: 64, signed: false },
  { name: "usize", ty: (k) => k.t.usize, bits: 32, signed: false },
];

const wrap = ({ bits, signed }: Width, value: bigint): bigint => (signed ? BigInt.asIntN(bits, value) : BigInt.asUintN(bits, value));
const held = ({ bits }: Width, value: bigint): Value => (bits === 64 ? value : Number(value));

/** The bounds of the type, the values beside them, and some between. */
function samples(width: Width): readonly bigint[] {
  const high = 1n << BigInt(width.bits - 1);
  const all = [0n, 1n, 2n, 3n, 7n, 100n, -1n, -2n, -5n, high, high - 1n, high - 2n, high + 1n, high / 3n, BigInt(width.bits), BigInt(width.bits + 1)];
  return [...new Set(all.map((value) => wrap(width, value)))];
}

const EXACT: Readonly<Partial<Record<MirBinaryOp, (a: bigint, b: bigint, width: Width) => bigint>>> = {
  add: (a, b) => a + b,
  sub: (a, b) => a - b,
  mul: (a, b) => a * b,
  bitAnd: (a, b) => a & b,
  bitOr: (a, b) => a | b,
  bitXor: (a, b) => a ^ b,
  shl: (a, b, { bits }) => a << (b & BigInt(bits - 1)),
  shr: (a, b, { bits }) => a >> (b & BigInt(bits - 1)),
  ushr: (a, b, { bits }) => BigInt.asUintN(bits, a) >> (b & BigInt(bits - 1)),
};

const ORDER: readonly (readonly [op: MirBinaryOp, holds: (a: bigint | number, b: bigint | number) => boolean])[] = [
  ["eq", (a, b) => a === b],
  ["ne", (a, b) => a !== b],
  ["lt", (a, b) => a < b],
  ["le", (a, b) => a <= b],
  ["gt", (a, b) => a > b],
  ["ge", (a, b) => a >= b],
];

/** A program with one function per operator, named after it. */
function binaries(k: Kit, ty: TyId, ops: readonly MirBinaryOp[], ret: TyId): void {
  for (const name of ops) {
    k.fn({ name, params: [{ name: "a", ty }, { name: "b", ty }], ret }, (f, a, b) => f.ret(f.read(f.let(ret, rv.binary(name, f.read(a), f.read(b))))));
  }
}

function unaries(k: Kit, ty: TyId, ops: readonly MirUnaryOp[]): void {
  for (const name of ops) k.fn({ name, params: [{ name: "a", ty }], ret: ty }, (f, a) => f.ret(f.read(f.let(ty, rv.unary(name, f.read(a))))));
}

const apply = (run: Run, name: string, ...args: readonly Value[]): Value => run.interp.call(fnNamed(run.program, name).id, args);

describe("integers wrap to their width", () => {
  for (const width of WIDTHS) {
    test(width.name, () => {
      const k = new Kit();
      const ty = width.ty(k);
      const exact = Object.entries(EXACT) as [MirBinaryOp, (a: bigint, b: bigint, width: Width) => bigint][];
      binaries(k, ty, exact.map(([name]) => name), ty);
      binaries(k, ty, ORDER.map(([name]) => name), k.t.bool);
      unaries(k, ty, ["neg", "bitNot"]);
      const run = runValid(k.finish(), k.t);
      const wrong: string[] = [];
      const check = (name: string, args: readonly bigint[], expected: Value): void => {
        const actual = apply(run, name, ...args.map((arg) => held(width, arg)));
        if (!Object.is(actual, expected)) wrong.push(`${name}(${args.join(", ")}) is ${String(actual)}, not ${String(expected)}`);
      };
      for (const a of samples(width)) {
        check("neg", [a], held(width, wrap(width, -a)));
        check("bitNot", [a], held(width, wrap(width, ~a)));
        for (const b of samples(width)) {
          for (const [name, compute] of exact) check(name, [a, b], held(width, wrap(width, compute(a, b, width))));
          for (const [name, holds] of ORDER) check(name, [a, b], holds(a, b));
        }
      }
      expect(wrong).toEqual([]);
    });
  }
});

describe("floats", () => {
  const VALUES = [0, -0, 1, -1.5, 0.1, 1 / 3, 1e-40, 3.4e38, 16777217, Number.NaN, Number.POSITIVE_INFINITY, -7.25];
  const FLOAT: readonly (readonly [MirBinaryOp, (a: number, b: number) => number])[] = [
    ["add", (a, b) => a + b],
    ["sub", (a, b) => a - b],
    ["mul", (a, b) => a * b],
    ["div", (a, b) => a / b],
    ["rem", (a, b) => a % b],
  ];
  for (const [name, single] of [["f64", false], ["f32", true]] as const) {
    test(`${name}: each operation rounds once`, () => {
      const k = new Kit();
      const ty = single ? k.t.f32 : k.t.f64;
      const round = single ? Math.fround : (x: number) => x;
      binaries(k, ty, FLOAT.map(([op]) => op), ty);
      binaries(k, ty, ORDER.map(([op]) => op), k.t.bool);
      unaries(k, ty, ["neg"]);
      const run = runValid(k.finish(), k.t);
      for (const a of VALUES.map(round)) {
        expect(apply(run, "neg", a)).toBe(-a);
        for (const b of VALUES.map(round)) {
          for (const [op, compute] of FLOAT) expect(apply(run, op, a, b)).toBe(round(compute(a, b)));
          for (const [op, holds] of ORDER) expect(apply(run, op, a, b)).toBe(holds(a, b));
        }
      }
    });
  }

  test("an f32 is rounded after each operation, not at the end", () => {
    const k = new Kit();
    const program = k.body(
      (f, a) => {
        const sum = f.let(k.t.f32, rv.binary("add", f.read(a), { kind: "const", value: { kind: "float", value: 1 }, ty: k.t.f32 }));
        f.ret(f.read(f.let(k.t.f32, rv.binary("sub", f.read(sum), f.read(a)))));
      },
      { params: [k.t.f32], ret: k.t.f32 },
    );
    expect(runValid(program, k.t).call("f", "16777216")).toBe("0");
  });
});

describe("casts", () => {
  function cast(from: (k: Kit) => TyId, to: (k: Kit) => TyId, value: Value): Value {
    const k = new Kit();
    const [source, target] = [from(k), to(k)];
    const program = k.body((f, x) => f.ret(f.read(f.let(target, rv.cast(f.read(x), target)))), { params: [source], ret: target });
    return apply(runValid(program, k.t), "f", value);
  }

  test("an integer wraps to a narrower type and keeps its value in a wider one", () => {
    for (const from of WIDTHS) {
      for (const to of WIDTHS) {
        for (const value of samples(from)) expect(cast(from.ty, to.ty, held(from, value))).toBe(held(to, wrap(to, value)));
      }
    }
  });

  test("a float is truncated, limited to the range, and NaN gives 0", () => {
    for (const to of WIDTHS) {
      const least = to.signed ? -(1n << BigInt(to.bits - 1)) : 0n;
      const greatest = (1n << BigInt(to.signed ? to.bits - 1 : to.bits)) - 1n;
      for (const [value, expected] of [[1.9, 1n], [-0.9, 0n], [-3.7, to.signed ? -3n : 0n], [Number.NaN, 0n], [1e300, greatest], [Number.NEGATIVE_INFINITY, least]] as const) {
        expect(cast((k) => k.t.f64, to.ty, value)).toBe(held(to, expected));
      }
    }
  });

  test("the result of a conversion to a float is the nearest one", () => {
    expect(cast((k) => k.t.i32, (k) => k.t.f32, 16777217)).toBe(16777216);
    expect(cast((k) => k.t.f64, (k) => k.t.f32, 0.1)).toBe(Math.fround(0.1));
    expect(cast((k) => k.t.f32, (k) => k.t.f64, Math.fround(0.1))).toBe(Math.fround(0.1));
    expect(cast((k) => k.t.u64, (k) => k.t.f64, 2n ** 64n - 1n)).toBe(2 ** 64);
    // The double nearest to this integer lies halfway between two f32 values; the integer does not.
    const [low, high] = [2n ** 60n, 2n ** 60n + 2n ** 37n];
    expect(cast((k) => k.t.i64, (k) => k.t.f32, low + 2n ** 36n + 1n)).toBe(Number(high));
    expect(cast((k) => k.t.i64, (k) => k.t.f32, -(low + 2n ** 36n + 1n))).toBe(-Number(high));
  });

  test("an enum of integers gives its literal", () => {
    const k = new Kit();
    const ty = literals(k.t, 1, 200);
    const def = k.t.get(ty);
    if (def.kind === "enum") k.b.addEnum({ def: def.def, name: "Code", variantNames: ["A", "B"] });
    const program = k.body((f, x) => f.ret(f.read(f.let(k.t.i8, rv.cast(f.read(x), k.t.i8)))), { params: [ty], ret: k.t.i8 });
    const run = runValid(program, k.t);
    expect(run.call("f", "1")).toBe("1");
    expect(run.call("f", "200")).toBe("-56");
  });
});

test("bools and enums compare by their values", () => {
  const k = new Kit();
  // The variants are in the order of their text; the literals compare as numbers.
  const ty = literals(k.t, 10, 9);
  const def = k.t.get(ty);
  if (def.kind === "enum") k.b.addEnum({ def: def.def, name: "Size", variantNames: k.t.enumDef(def.def).variants.map((literal) => `V${String(literal)}`) });
  binaries(k, ty, ["eq", "lt"], k.t.bool);
  k.fn({ name: "same", params: [{ name: "a", ty: k.t.bool }, { name: "b", ty: k.t.bool }], ret: k.t.bool }, (f, a, b) => {
    const same = f.let(k.t.bool, rv.binary("eq", f.read(a), f.read(b)));
    f.ret(f.read(f.let(k.t.bool, rv.unary("not", f.read(same)))));
  });
  const run = runValid(k.finish(), k.t);
  expect([run.call("lt", "9", "10"), run.call("lt", "10", "9"), run.call("eq", "9", "9")]).toEqual(["true", "false", "true"]);
  expect([run.call("same", "true", "false"), run.call("same", "true", "true")]).toEqual(["true", "false"]);
});
