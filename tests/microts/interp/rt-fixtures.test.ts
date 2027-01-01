// Every row of the fixtures of the runtime crate against the runtime operations of the
// interpreter. The crate passes the same rows, so the two implementations agree.

import { describe, expect, test } from "bun:test";
import { canonText } from "../../../microts/compiler/mir/interp-canon.ts";
import { rtImpl } from "../../../microts/compiler/mir/interp-rt/index.ts";
import { ValueTypes } from "../../../microts/compiler/mir/interp-types.ts";
import { seq, UNIT, type Value } from "../../../microts/compiler/mir/interp-value.ts";
import { MirBuilder } from "../../../microts/compiler/mir/builder.ts";
import { isRtOp, type RtOp, rtParamMode } from "../../../microts/compiler/mir/rtops.ts";
import { bug } from "../../../microts/compiler/support/assert.ts";
import type { TyId } from "../../../microts/compiler/support/ids.ts";
import { TypeInterner } from "../../../microts/compiler/types/interner.ts";
import type { FieldDef } from "../../../microts/compiler/types/defs.ts";
import { emptyInit } from "../mir/samples-kit.ts";
import { field } from "../types/helpers.ts";
import { RecordingHost } from "./run.ts";
import { type Row, readRows, type RowValue, sameValue, typeOf, valueOf } from "./rows.ts";

const t = new TypeInterner();
const INTEGERS: ReadonlyMap<string, TyId> = new Map([
  ["i8", t.i8], ["i16", t.i16], ["i32", t.i32], ["i64", t.i64],
  ["u8", t.u8], ["u16", t.u16], ["u32", t.u32], ["u64", t.u64], ["usize", t.usize],
]);

/** Operations whose result is an option even where a row has a present one. */
const OPTIONAL: ReadonlySet<RtOp> = new Set(["text.at", "text.codePointAt", "seq.pop", "seq.shift", "seq.removeAt"]);
/** Operations that change an array without a result of their own: the row has the array alone. */
const WRITES: ReadonlySet<RtOp> = new Set(["seq.fillRange", "seq.fillRect", "seq.copyRange", "seq.copyRect"]);
/** The position of the source array and of the value to leave out. */
const COPIES: ReadonlyMap<RtOp, readonly [source: number, skip: number]> = new Map([["seq.copyRange", [2, 5]], ["seq.copyRect", [3, 8]]]);
/** Operations with a second operand of the element type or of the same type. */
const SEARCHES: ReadonlySet<RtOp> = new Set(["seq.includes", "seq.indexOf", "seq.lastIndexOf"]);

/** The operation for a source that is the target. It takes the operands of the row as they are. */
const WITHIN: ReadonlyMap<RtOp, RtOp> = new Map([["seq.copyRange", "seq.copyRangeWithin"], ["seq.copyRect", "seq.copyRectWithin"]]);

function assertWithin(row: Row, op: RtOp, types: ValueTypes): void {
  const list = typeOf(t, row.args.slice(0, 1), t.i32);
  const args = row.args.map((_, i) => (i === 0 ? list : i === row.args.length - 1 ? t.option(t.i32) : t.i32));
  const [target = UNIT, ...rest] = row.args.map((value, i) => valueOf(t, value, args[i] ?? bug(row.line)));
  const impl = rtImpl(op);
  const actual = impl.kind === "update" ? impl.run(target, rest, { types, host: new RecordingHost(), args, ty: t.unit }).value : bug(`${op} changes its target`);
  if (!sameValue(actual, valueOf(t, row.expected, list))) bug(`${op}: ${row.line}`);
}

interface Checked {
  readonly actual: Value;
  readonly expected: Value;
}

function runRow(row: Row, types: ValueTypes): Checked {
  const [name = "", suffix] = row.op.split(":");
  const op = isRtOp(name) ? name : bug(`the fixture has the unknown operation "${row.op}"`);
  const int = INTEGERS.get(suffix ?? "i32") ?? t.i32;
  const copy = COPIES.get(op);
  const inside = suffix === "within" ? WITHIN.get(op) : undefined;
  if (inside !== undefined) assertWithin(row, inside, types);
  // A copy within one array has no source argument.
  const given = copy !== undefined && suffix === "within" ? row.args.toSpliced(copy[0], 0, row.args[0] ?? bug(row.line)) : row.args;
  const args = argTypes(op, given, int, copy);
  const values = given.map((value, i) => valueOf(t, value, args[i] ?? bug(row.line)));
  const impl = rtImpl(op);
  const use = (ty: TyId) => ({ types, host: new RecordingHost(), args, ty });
  switch (impl.kind) {
    case "pure": {
      const ty = resultType(op, row.expected, int);
      return { actual: impl.run(values, use(ty)), expected: valueOf(t, row.expected, ty) };
    }
    case "update": {
      const [target = UNIT, ...rest] = values;
      const list = args[0] ?? t.i32;
      if (WRITES.has(op)) return { actual: impl.run(target, rest, use(t.unit)).value, expected: valueOf(t, row.expected, list) };
      const [returned, after] = row.expected.kind === "list" ? row.expected.items : [];
      if (returned === undefined || after === undefined) return bug(row.line);
      // A value without a result is written as an absent one.
      const ty = returned.kind === "absent" && !OPTIONAL.has(op) ? t.unit : resultType(op, returned, int);
      const { value, result } = impl.run(target, rest, use(ty));
      return { actual: seq([result, value]), expected: seq([valueOf(t, returned, ty), valueOf(t, after, list)]) };
    }
    case "later":
      return bug(`${op} is not implemented`);
  }
}

function argTypes(op: RtOp, args: readonly RowValue[], int: TyId, copy: readonly [source: number, skip: number] | undefined): readonly TyId[] {
  const [first, second] = args;
  if (copy !== undefined) {
    const [source, skip] = copy;
    const lists = [args[0], args[source]].filter((list) => list !== undefined);
    const list = typeOf(t, lists, int);
    return args.map((_, i) => (i === 0 || i === source ? list : i === skip ? t.option(t.elementType(list) ?? int) : int));
  }
  if (op === "val.equals" && first !== undefined && second !== undefined) {
    const ty = typeOf(t, [first, second], int);
    return [ty, ty];
  }
  if (SEARCHES.has(op) && first?.kind === "list" && second !== undefined) {
    const elem = typeOf(t, [...first.items, second], int);
    return [t.array(elem), elem];
  }
  // An integer among the operands of text and seq operations is a position.
  return args.map((arg) => typeOf(t, [arg], int === t.i32 ? undefined : int));
}

function resultType(op: RtOp, expected: RowValue, int: TyId): TyId {
  if (!OPTIONAL.has(op)) return typeOf(t, [expected], int);
  return t.option(op === "text.at" ? t.str : int);
}

const b = new MirBuilder(t, "solid");
const objects = canonObjects();
const types = new ValueTypes(b.finish({ init: emptyInit(b) }), t);

/** All rows that differ, in one message. */
function differing(file: string, run: (row: Row) => Checked, same: (row: Row, checked: Checked) => boolean = (_, { actual, expected }) => sameValue(actual, expected)): string[] {
  const rows = readRows(file);
  expect(rows.length).toBeGreaterThan(300);
  return rows.flatMap((row) => {
    const checked = run(row);
    return same(row, checked) ? [] : [`${row.line}\n    actual ${Bun.inspect(checked.actual)}`];
  });
}

describe("the runtime operations equal the fixtures", () => {
  for (const file of ["num.tsv", "text.tsv", "format.tsv", "seq.tsv"]) {
    test(file, () => expect(differing(file, (row) => runRow(row, types))).toEqual([]));
  }

  // ECMAScript leaves the last digits of these functions to the engine.
  test("math-approximate.tsv", () => {
    const close = (row: Row, { actual, expected }: Checked): boolean => {
      if (typeof actual !== "number" || typeof expected !== "number") return false;
      if (!Number.isFinite(actual) || !Number.isFinite(expected) || (actual === 0 && expected === 0)) return Object.is(actual, expected);
      const tolerance = row.op === "math.tan" ? 3n : 1n;
      const ordinal = row.expected.kind === "f32" ? ordinal32 : ordinal64;
      const distance = ordinal(actual) - ordinal(expected);
      return distance <= tolerance && distance >= -tolerance;
    };
    expect(differing("math-approximate.tsv", (row) => runRow(row, types), close)).toEqual([]);
  });

  test("canon.tsv", () => {
    const text = (row: Row): Value => {
      const [arg] = row.args;
      if (arg === undefined) return bug(row.line);
      if (row.op === "canon.object") return arg.kind === "int" ? canonText(...(objects[Number(arg.value)] ?? bug(row.line)), types) : bug(row.line);
      const ty = typeOf(t, [arg]);
      return canonText(valueOf(t, arg, ty), ty, types);
    };
    expect(differing("canon.tsv", (row) => ({ actual: text(row), expected: valueOf(t, row.expected, t.str) }))).toEqual([]);
  });

  test("a fixture covers every operation that computes, except those that rt-ops.test.ts covers", () => {
    const covered = new Set(["num.tsv", "text.tsv", "format.tsv", "seq.tsv", "math-approximate.tsv"].flatMap((file) => readRows(file).map(({ op }) => op.split(":")[0])));
    expect(covered.has("text.append")).toBe(false);
    for (const op of covered) expect(isRtOp(op ?? "") && rtParamMode(op as RtOp, 0)).not.toBeFalsy();
  });
});

const view = new DataView(new ArrayBuffer(8));

/** Counts the representable values from zero. */
function ordinal64(value: number): bigint {
  view.setFloat64(0, value);
  const bits = view.getBigInt64(0);
  return bits < 0n ? -(2n ** 63n) - bits : bits;
}

function ordinal32(value: number): bigint {
  view.setFloat32(0, value);
  const bits = BigInt(view.getInt32(0));
  return bits < 0n ? -(2n ** 31n) - bits : bits;
}

/** The objects of `object_text` in engine/microts-next/tests/canon.rs. */
function canonObjects(): readonly (readonly [Value, TyId])[] {
  let count = 0;
  const object = (...entries: readonly (readonly [name: string, ty: TyId, value: Value])[]): readonly [Value, TyId] => {
    const fields: FieldDef[] = entries.map(([name, ty]) => field(name, ty));
    const ty = b.addStructOf(t.internShape(fields), `Object${count++}`);
    return [{ kind: "struct", fields: new Map(entries.map(([name, , value]) => [name, value])) }, ty];
  };
  const ints = (...names: readonly string[]) => object(...names.map((name, i) => [name, t.i32, i + 1] as const));
  const [nested, nestedTy] = object(["z", t.bool, true], ["y", t.option(t.i32), { kind: "none" }]);
  const [center, centerTy] = object(["y", t.f64, -0], ["x", t.f64, Number.NaN]);
  return [
    object(["b", t.i32, 1], ["a", t.str, "x"], ["list", t.array(t.i32), seq([1, 2])], ["nested", nestedTy, nested]),
    object(["kind", t.str, "circle"], ["radius", t.f32, 1.5], ["center", centerTy, center]),
    ints("\uffff", "\u{1f600}", "a-b", "a10", "a9", "A"),
    object(),
    object(["a:1,b", t.i32, 2]),
    ints("a", "b"),
    ints("", "2x", "$", "_1", "\n\u0001", "a b", "\u00e9", '"', "x$9_Z"),
  ];
}
